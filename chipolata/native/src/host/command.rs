use super::{LIMIT, Refusal, Result, canonical_root, reject_hard_links};
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const SANDBOX: &str = "/usr/bin/sandbox-exec";
const EMPTY: &str = "/private/var/empty";
const SYSTEM: &[&str] = &[
    "/System/Library",
    "/System/Cryptexes/OS",
    "/usr/bin",
    "/usr/lib",
    "/usr/libexec",
    "/usr/share",
    "/bin",
    "/private/var/db/dyld",
];
const PROTECTED: &str = "/([^/]*[.]git|[.]((omp|claude|codex|chipolata-codex|chipolata-sessions|chipolata-reviews|ssh|aws|gnupg|netrc|npmrc)|env([.][^/]*)?)|[^/]+[.](pem|p12|key))(/|$)|/[.]scratch/orchestration(/|$)|/[.]cargo/credentials([.]toml)?(/|$)";
const INSTALL: &str = "/[.]chipolata(/|$)";
const TOOLCHAIN_NEXT: &str = "Install the pinned Rust toolchain with `rustup toolchain install 1.99.1 --profile minimal` and select an installed macOS SDK with xcode-select.";
const COMMAND_NEXT: &str = "Review the confined command error before retrying.";
pub(super) static NEVER_CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug)]
pub enum OutputStream {
    Stdout,
    Stderr,
}

#[derive(Debug)]
pub struct CommandOutput {
    pub status: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub refusal: Option<Refusal>,
}

fn refused(err: impl std::fmt::Display) -> Refusal {
    Refusal::new(
        "sandbox-unavailable",
        format!("Confined process failed: {err}"),
        "Repair the macOS sandbox launcher. Do not run the command unrestricted.",
    )
}

pub(super) fn cancelled() -> Refusal {
    Refusal::new(
        "command-cancelled",
        "Command cancelled",
        "Retry only if you still need the command.",
    )
}

fn filter(kind: &str, path: &Path) -> Result<String> {
    let text = path
        .to_str()
        .filter(|s| !s.bytes().any(|b| b.is_ascii_control()))
        .ok_or_else(|| refused("Invalid sandbox path"))?;
    Ok(format!(
        "({kind} {})",
        serde_json::to_string(text).map_err(refused)?
    ))
}

fn pattern(expr: &str) -> String {
    let mut insensitive = String::with_capacity(expr.len() * 4);
    for ch in expr.chars() {
        if ch.is_ascii_lowercase() {
            insensitive.extend(['[', ch, ch.to_ascii_uppercase(), ']']);
        } else {
            insensitive.push(ch);
        }
    }
    format!("(regex #\"{insensitive}\")")
}

fn base_profile(root: &Path) -> Result<String> {
    let mut profile = "(version 1)\n(deny default)\n(allow sysctl-read)\n".to_string();
    profile.push_str(
        "(allow file-read* (literal \"/\") (literal \"/dev/null\") (literal \"/dev/urandom\")",
    );
    for system in SYSTEM {
        profile.push_str(&format!(" (subpath \"{system}\")"));
    }
    profile.push(' ');
    profile.push_str(&filter("subpath", root)?);
    profile.push_str(")\n");
    // realpath inspects each parent; its metadata does not grant directory listing or file reads.
    for parent in root
        .ancestors()
        .skip(1)
        .take_while(|parent| *parent != Path::new("/"))
    {
        profile.push_str(&format!(
            "(allow file-read-metadata {})\n",
            filter("literal", parent)?
        ));
    }
    Ok(profile)
}

fn protected_policy(
    profile: &mut String,
    root: &Path,
    installation_reads: &[String],
) -> Result<()> {
    let nested_stations = filter("subpath", &root.join(".stations"))?;
    profile.push_str(&format!(
        "(deny file-read* file-write* {} {nested_stations})\n",
        pattern(PROTECTED)
    ));
    profile.push_str(&format!("(deny file-write* {})\n", pattern(INSTALL)));
    let install = pattern(INSTALL);
    if installation_reads.is_empty() {
        profile.push_str(&format!("(deny file-read* {install})\n"));
    } else {
        profile.push_str(&format!("(deny file-read* (require-all {install}"));
        for read in installation_reads {
            profile.push_str(&format!(" (require-not {read})"));
        }
        profile.push_str("))\n");
    }
    Ok(())
}

pub(super) fn file_profile(executable: &Path, root: &Path, writes: &[&Path]) -> Result<String> {
    let mut profile = base_profile(root)?;
    let exe = filter("literal", executable)?;
    profile.push_str(&format!(
        "(allow process-exec {exe})\n(allow file-read* {exe})\n"
    ));
    if !writes.is_empty() {
        profile.push_str("(allow file-write*");
        for path in writes {
            profile.push(' ');
            profile.push_str(&filter("literal", path)?);
        }
        profile.push_str(")\n");
    }
    protected_policy(&mut profile, root, &[exe])?;
    Ok(profile)
}

fn command_profile(
    root: &Path,
    scratch: &Path,
    bun: Option<&Path>,
    cargo: Option<&CargoToolchain>,
    tools: &[&Path],
    witness: Option<&str>,
) -> Result<String> {
    let mut profile = base_profile(root)?;
    let writable = filter("subpath", scratch)?;
    profile.push_str(&format!(
        "(allow process-fork)\n(allow file-read* file-write* {writable})\n"
    ));
    let mut exec = vec![
        "(subpath \"/bin\")".to_string(),
        "(subpath \"/usr/bin\")".to_string(),
    ];
    let mut read = Vec::new();
    for tool in tools {
        let item = filter("subpath", tool)?;
        exec.push(item.clone());
        read.push(item);
    }
    if let Some(bun) = bun {
        let bun = filter("literal", bun)?;
        exec.push(bun.clone());
        read.push(bun);
    }
    if let Some(cargo) = cargo {
        for executable in &cargo.executables {
            let item = filter("literal", executable)?;
            exec.push(item.clone());
            read.push(item);
        }
        for path in &cargo.read {
            read.push(filter("subpath", path)?);
        }
        for name in ["tmp", "target"] {
            exec.push(filter("subpath", &scratch.join(name))?);
        }
        read.extend([
            "(literal \"/private/etc/ssl/openssl.cnf\")".into(),
            "(literal \"/private/var/select/sh\")".into(),
        ]);
    }
    if cargo.is_some() || !tools.is_empty() {
        profile.push_str("(allow file-read-metadata");
        let mut parents = std::collections::BTreeSet::new();
        for path in std::iter::once(root)
            .chain(std::iter::once(scratch))
            .chain(cargo.into_iter().flat_map(|c| c.read.iter().chain(&c.executables)).map(PathBuf::as_path))
            .chain(tools.iter().copied())
        {
            for parent in path
                .ancestors()
                .skip(1)
                .take_while(|p| *p != Path::new("/"))
            {
                parents.insert(parent);
            }
        }
        for parent in parents {
            profile.push(' ');
            profile.push_str(&filter("literal", parent)?);
        }
        profile.push_str(")\n");
    }
    profile.push_str(&format!("(allow process-exec {})\n", exec.join(" ")));
    if !read.is_empty() {
        profile.push_str(&format!("(allow file-read* {})\n", read.join(" ")));
    }
    protected_policy(&mut profile, root, &read)?;
    if let Some(marker) = witness {
        // Seatbelt logs each write it denies under the project, and each network connection, with this run's marker,
        // which is the evidence the witness reads. The operation fails; the witness then stops the command.
        profile.push_str(&format!(
            "(deny file-write* (with message \"{marker}\") {})\n(deny network-outbound (with message \"{marker}\"))\n",
            filter("subpath", root)?
        ));
    }
    Ok(profile)
}

fn preparation(cwd: &Path, executable: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .current_dir(cwd)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", EMPTY)
        .env("TMPDIR", EMPTY)
        .env("NODE_ENV", "development")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    command
}

pub(super) fn launch(
    cwd: &Path,
    profile: &str,
    executable: &Path,
    args: &[impl AsRef<OsStr>],
    env: Option<&[(OsString, OsString)]>,
) -> Result<Child> {
    let mut command = preparation(cwd, Path::new(SANDBOX));
    if let Some(env) = env {
        command.envs(env.iter().map(|(k, v)| (k, v)));
    }
    command
        .arg("-p")
        .arg(profile)
        .arg(executable)
        .args(args)
        .spawn()
        .map_err(refused)
}

fn nonblock(fd: RawFd) -> io::Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags == -1 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn exited(pid: u32) -> io::Result<bool> {
    // Keep the group leader unreaped until its process group has been stopped.
    let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
    let status = unsafe {
        libc::waitid(
            libc::P_PID,
            pid as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    };
    if status == 0 {
        Ok(unsafe { info.si_pid() } != 0)
    } else {
        let err = io::Error::last_os_error();
        if err.kind() == io::ErrorKind::Interrupted {
            Ok(false)
        } else {
            Err(err)
        }
    }
}

pub(super) fn capture(
    child: &mut Child,
    input: &[u8],
    limit: Duration,
    cancel: &AtomicBool,
    on_output: &mut dyn FnMut(OutputStream, &[u8]),
) -> Result<CommandOutput> {
    capture_until(child, input, limit, cancel, None, on_output)
}

/// capture, which also stops the command's group itself once `denied` is set: the sandbox witness only reports a
/// denial, and the loop that owns the child is the one that kills its group.
fn capture_until(
    child: &mut Child,
    mut input: &[u8],
    limit: Duration,
    cancel: &AtomicBool,
    denied: Option<&AtomicBool>,
    on_output: &mut dyn FnMut(OutputStream, &[u8]),
) -> Result<CommandOutput> {
    let start = Instant::now();
    let mut stdin = child.stdin.take();
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let (mut out, mut err, mut total) = (Vec::new(), Vec::new(), 0);
    let mut buffer = [0; 8192];
    let outcome: Result<Option<Refusal>> = (|| {
        let mut exit = crate::poll::child_exit_event(child.id()).map_err(refused)?;
        let mut leader_done = false;
        for fd in [
            stdin.as_ref().map(AsRawFd::as_raw_fd),
            stdout.as_ref().map(AsRawFd::as_raw_fd),
            stderr.as_ref().map(AsRawFd::as_raw_fd),
        ]
        .into_iter()
        .flatten()
        {
            nonblock(fd).map_err(refused)?;
        }
        loop {
            if cancel.load(Ordering::Acquire) {
                return Ok(Some(cancelled()));
            }
            if start.elapsed() >= limit {
                return Ok(Some(Refusal::new(
                    "command-timeout",
                    "Confined command timed out",
                    "Narrow the command or split the check.",
                )));
            }
            if denied.is_some_and(|d| d.load(Ordering::Acquire)) {
                return Ok(Some(sandbox_denied()));
            }
            if input.is_empty() {
                stdin = None;
            }
            if !leader_done
                && (exit.is_none() || stdout.is_none() && stderr.is_none())
                && exited(child.id()).map_err(refused)?
            {
                // The group leader remains unreaped until its inherited pipes are drained.
                unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
                leader_done = true;
                stdin = None;
            }
            if leader_done && stdout.is_none() && stderr.is_none() {
                return Ok(None);
            }
            let mut fds = [
                libc::pollfd {
                    fd: stdin.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                    events: libc::POLLOUT,
                    revents: 0,
                },
                libc::pollfd {
                    fd: stdout.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: stderr.as_ref().map_or(-1, AsRawFd::as_raw_fd),
                    events: libc::POLLIN,
                    revents: 0,
                },
                crate::poll::fd(exit.as_ref().map_or(-1, AsRawFd::as_raw_fd), libc::POLLIN),
            ];
            if leader_done {
                // Drain buffered data without waiting for a writer outside the stopped group.
                fds[1].revents = if stdout.is_some() { libc::POLLIN } else { 0 };
                fds[2].revents = if stderr.is_some() { libc::POLLIN } else { 0 };
            } else if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, 20) } < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(refused(error));
            }
            if fds[3].revents != 0 {
                exit = None;
            }
            if fds[0].revents != 0 {
                match stdin.as_mut().expect("polled stdin is open").write(input) {
                    Ok(n) => input = &input[n..],
                    Err(err)
                        if matches!(
                            err.kind(),
                            io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
                        ) =>
                    {
                        ()
                    }
                    Err(err) if err.kind() == io::ErrorKind::BrokenPipe => stdin = None,
                    Err(err) => return Err(refused(err)),
                }
            }
            for (which, fd, sink) in [
                (OutputStream::Stdout, fds[1].revents, &mut out),
                (OutputStream::Stderr, fds[2].revents, &mut err),
            ] {
                if fd == 0 {
                    continue;
                }
                let read = match which {
                    OutputStream::Stdout => stdout
                        .as_mut()
                        .expect("polled stdout is open")
                        .read(&mut buffer),
                    OutputStream::Stderr => stderr
                        .as_mut()
                        .expect("polled stderr is open")
                        .read(&mut buffer),
                };
                match read.or_else(|err| {
                    if leader_done && err.kind() == io::ErrorKind::WouldBlock {
                        Ok(0)
                    } else {
                        Err(err)
                    }
                }) {
                    Ok(0) => match which {
                        OutputStream::Stdout => stdout = None,
                        OutputStream::Stderr => stderr = None,
                    },
                    Ok(n) => {
                        let keep = n.min(LIMIT - total);
                        if keep > 0 {
                            sink.extend_from_slice(&buffer[..keep]);
                            on_output(which, &buffer[..keep]);
                            total += keep;
                        }
                        if keep < n {
                            return Ok(Some(Refusal::new(
                                "command-output-limit",
                                "Confined command exceeded 1 MiB of output",
                                "Run a narrower command or limit its output.",
                            )));
                        }
                    }
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
                        ) =>
                    {
                        ()
                    }
                    Err(error) => return Err(refused(error)),
                }
            }
        }
    })();
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
    }
    drop((stdin, stdout, stderr));
    let status = child.wait().map_err(refused)?;
    let refusal = outcome?.or_else(|| {
        if err.starts_with(b"sandbox-exec:") {
            Some(refused(String::from_utf8_lossy(&err).trim()))
        } else {
            status.signal().map(|signal| {
                Refusal::new(
                    "command-stopped",
                    format!("Confined process stopped by signal {signal}"),
                    COMMAND_NEXT,
                )
            })
        }
    });
    Ok(CommandOutput {
        status: if refusal.is_none() {
            status.code()
        } else {
            None
        },
        stdout: out,
        stderr: err,
        refusal,
    })
}

fn scratch(managed: bool) -> Result<PathBuf> {
    // Installed-project checks require a scratch home whose ancestors are not writable by other users.
    let root = if managed {
        let mut path = [0u8; libc::PATH_MAX as usize];
        let len = unsafe {
            libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, path.as_mut_ptr().cast(), path.len())
        };
        if len == 0 || len > path.len() {
            return Err(refused("No private account temporary folder"));
        }
        fs::canonicalize(OsStr::from_bytes(&path[..len - 1])).map_err(refused)?
    } else {
        PathBuf::from("/private/tmp")
    };
    let mut template = root.join("chipolata-XXXXXXXX").into_os_string().into_vec();
    template.push(0);
    if unsafe { libc::mkdtemp(template.as_mut_ptr().cast()) }.is_null() {
        return Err(refused(io::Error::last_os_error()));
    }
    template.pop();
    Ok(OsString::from_vec(template).into())
}

fn trusted(path: &Path, root: &Path) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    if !path.is_absolute()
        || path.as_os_str().as_bytes().contains(&b':')
        || path.starts_with(root)
        || root.starts_with(path)
        || (meta.uid() != 0 && meta.uid() != unsafe { libc::geteuid() })
        || meta.mode() & 0o022 != 0
    {
        return Err(io::Error::other(format!(
            "Untrusted toolchain path: {}",
            path.display()
        )));
    }
    Ok(meta)
}

fn directory(path: &Path, parent: &Path, root: &Path, allow_link: bool) -> io::Result<PathBuf> {
    let real = fs::canonicalize(path)?;
    if (!allow_link && real != path) || !real.starts_with(parent) || !trusted(&real, root)?.is_dir()
    {
        return Err(io::Error::other(format!(
            "Untrusted toolchain directory: {}",
            path.display()
        )));
    }
    Ok(real)
}

fn executable(path: &Path, parent: &Path, root: &Path) -> io::Result<PathBuf> {
    let real = fs::canonicalize(path)?;
    let meta = trusted(&real, root)?;
    if !real.starts_with(parent) || !meta.is_file() || meta.mode() & 0o111 == 0 {
        return Err(io::Error::other(format!(
            "Untrusted toolchain executable: {}",
            path.display()
        )));
    }
    Ok(real)
}

fn home() -> io::Result<PathBuf> {
    let home =
        std::env::var_os("HOME").ok_or_else(|| io::Error::other("No owner home directory"))?;
    fs::canonicalize(home)
}

fn installed_bun(root: &Path) -> Option<PathBuf> {
    let exe = fs::canonicalize(std::env::current_exe().ok()?).ok()?;
    let install = exe.parent()?.parent()?;
    let libexec = directory(&install.join("libexec"), install, root, false).ok()?;
    executable(&libexec.join("bun"), &libexec, root).ok()
}

pub fn check_uses_cargo(brief: &str) -> Result<bool> {
    let mut fields = brief.lines().filter(|line| {
        let mut words = line
            .trim_start()
            .trim_start_matches(|c: char| ">*_`+-".contains(c))
            .split_ascii_whitespace();
        words
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("check"))
            && words.next().is_some_and(|word| {
                word.get(..9)
                    .is_some_and(|s| s.eq_ignore_ascii_case("toolchain"))
                    && word[9..]
                        .chars()
                        .next()
                        .is_none_or(|ch| !ch.is_ascii_alphanumeric() && ch != '_')
            })
    });
    match (fields.next(), fields.next()) {
        (None, _) => Ok(false),
        (Some("Check toolchain: cargo"), None) => Ok(true),
        _ => Err(Refusal::new(
            "station-toolchain",
            "Malformed or duplicate Check toolchain field",
            "Use a single literal `Check toolchain: cargo` line or omit the field.",
        )),
    }
}

pub struct CargoToolchain {
    bin: PathBuf,
    rustc: PathBuf,
    rustdoc: PathBuf,
    developer: PathBuf,
    sdk: PathBuf,
    clang: PathBuf,
    clangxx: PathBuf,
    allocate: PathBuf,
    node: Option<PathBuf>,
    vendor: Option<PathBuf>,
    read: Vec<PathBuf>,
    executables: Vec<PathBuf>,
}

impl CargoToolchain {
    pub fn discover(root: &Path) -> Result<Self> {
        Self::find(root)
            .map_err(|err| Refusal::new("station-toolchain", err.to_string(), TOOLCHAIN_NEXT))
    }

    fn find(root: &Path) -> crate::Result<Self> {
        let home = home()?;
        let target = "aarch64-apple-darwin";
        let rust = directory(
            &home.join(format!(".rustup/toolchains/1.99.1-{target}")),
            &home,
            root,
            false,
        )?;
        let bin = directory(&rust.join("bin"), &rust, root, false)?;
        let cargo = executable(&bin.join("cargo"), &bin, root)?;
        let rustc = executable(&bin.join("rustc"), &bin, root)?;
        let rustdoc = executable(&bin.join("rustdoc"), &bin, root)?;
        let rust_lib = directory(&rust.join("lib"), &rust, root, false)?;
        let objcopy = executable(
            &rust_lib.join(format!("rustlib/{target}/bin/rust-objcopy")),
            &rust_lib,
            root,
        )?;
        let mut child = preparation(Path::new("/"), Path::new("/usr/bin/xcode-select"))
            .arg("-p")
            .spawn()?;
        let out = capture(
            &mut child,
            &[],
            Duration::from_secs(5),
            &NEVER_CANCEL,
            &mut |_, _| {},
        )?;
        if out.status != Some(0) || out.stdout.len() > 4096 {
            return Err("No Apple developer tools are selected".into());
        }
        let selection = String::from_utf8(out.stdout)?;
        let selected = Path::new(selection.trim());
        let developer = directory(selected, selected, root, false)?;
        let clt = developer == Path::new("/Library/Developer/CommandLineTools");
        let apple = directory(
            &developer.join(if clt {
                "usr"
            } else {
                "Toolchains/XcodeDefault.xctoolchain/usr"
            }),
            &developer,
            root,
            false,
        )?;
        let apple_bin = directory(&apple.join("bin"), &apple, root, false)?;
        let sdk = directory(
            &developer.join(if clt {
                "SDKs/MacOSX.sdk"
            } else {
                "Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
            }),
            &developer,
            root,
            true,
        )?;
        let clang = executable(&apple_bin.join("clang"), &apple_bin, root)?;
        let clangxx = apple_bin.join("clang++");
        let allocate = executable(&apple_bin.join("codesign_allocate"), &apple_bin, root)?;
        let mut executables = vec![
            cargo,
            rustc.clone(),
            rustdoc.clone(),
            objcopy,
            clang.clone(),
            executable(&clangxx, &apple_bin, root)?,
            executable(&apple_bin.join("ld"), &apple_bin, root)?,
            executable(&apple_bin.join("ar"), &apple_bin, root)?,
            allocate.clone(),
        ];
        let mut read = vec![
            rust_lib,
            sdk.clone(),
            directory(&apple.join("lib"), &apple, root, false)?,
        ];
        let tools = home.join(".chipolata/libexec");
        let node_path = tools.join("node");
        let node = if fs::symlink_metadata(&node_path).is_ok() {
            Some(executable(
                &node_path,
                &directory(&tools, &home, root, false)?,
                root,
            )?)
        } else {
            None
        };
        if let Some(node) = &node {
            executables.push(node.clone());
        }
        let vendor_path = tools.join("cargo-vendor");
        let vendor = if fs::symlink_metadata(&vendor_path).is_ok() {
            Some(directory(&vendor_path, &home, root, false)?)
        } else {
            None
        };
        if let Some(vendor) = &vendor {
            read.push(vendor.clone());
        }
        Ok(Self {
            bin,
            rustc,
            rustdoc,
            developer,
            sdk,
            clang,
            clangxx,
            allocate,
            node,
            vendor,
            read,
            executables,
        })
    }
}

fn path_entries<'a>(
    bun: Option<&'a Path>,
    cargo: Option<&'a CargoToolchain>,
) -> impl Iterator<Item = &'a Path> {
    cargo
        .into_iter()
        .flat_map(|c| {
            std::iter::once(c.bin.as_path()).chain(c.node.as_deref().and_then(Path::parent))
        })
        .chain(bun.and_then(Path::parent))
        .chain([Path::new("/usr/bin"), Path::new("/bin")])
}

fn env(
    scratch: &Path,
    path_entries: impl IntoIterator<Item = impl AsRef<OsStr>>,
    cargo: Option<&CargoToolchain>,
) -> crate::Result<Vec<(OsString, OsString)>> {
    let mut vars = vec![(
        "PATH".into(),
        std::env::join_paths(path_entries)?,
    )];
    let mut path = |key: &str, value: &Path| vars.push((key.into(), value.as_os_str().to_owned()));
    if let Some(cargo) = cargo {
        for (key, suffix) in [
            ("HOME", "home"),
            ("TMPDIR", "tmp"),
            ("CARGO_HOME", "cargo"),
            ("CARGO_TARGET_DIR", "target"),
        ] {
            let dir = scratch.join(suffix);
            if suffix != "target" {
                fs::DirBuilder::new().mode(0o700).create(&dir)?;
            }
            path(key, &dir);
        }
        for (key, value) in [
            ("DEVELOPER_DIR", &cargo.developer),
            ("SDKROOT", &cargo.sdk),
            ("CC", &cargo.clang),
            ("CXX", &cargo.clangxx),
            ("CODESIGN_ALLOCATE", &cargo.allocate),
            ("RUSTC", &cargo.rustc),
            ("RUSTDOC", &cargo.rustdoc),
            ("CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER", &cargo.clang),
        ] {
            path(key, value);
        }
        vars.extend([
            ("CARGO_NET_OFFLINE".into(), "true".into()),
            ("CARGO_BUILD_JOBS".into(), "1".into()),
        ]);
        if let Some(vendor) = &cargo.vendor {
            let mut config = OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(scratch.join("cargo/config.toml"))?;
            let directory = serde_json::to_string(vendor.to_str().ok_or("Invalid vendor path")?)?;
            write!(
                config,
                "[source.crates-io]\nreplace-with = \"chipolata-vendor\"\n[source.chipolata-vendor]\ndirectory = {directory}\n"
            )?;
        }
    } else {
        path("HOME", scratch);
        path("TMPDIR", scratch);
    }
    Ok(vars)
}

fn resolve(argv: &[String], bun: Option<&Path>, cargo: Option<&CargoToolchain>) -> Result<PathBuf> {
    let invalid = || {
        Refusal::new(
            "invalid-command",
            "An approved command executable is required",
            "Supply the trusted executable followed by its arguments.",
        )
    };
    let command = argv
        .first()
        .filter(|s| !s.is_empty() && !s.starts_with('-'))
        .ok_or_else(invalid)?;
    if argv.iter().any(|s| s.contains('\0')) {
        return Err(invalid());
    }
    let path = Path::new(command);
    let candidates: Vec<PathBuf> = if path.is_absolute() {
        vec![path.into()]
    } else if command.contains('/') {
        return Err(invalid());
    } else {
        path_entries(bun, cargo).map(|dir| dir.join(path)).collect()
    };
    for candidate in candidates {
        let Ok(real) = fs::canonicalize(&candidate) else {
            continue;
        };
        if real.starts_with("/usr/bin")
            || real.starts_with("/bin")
            || bun == Some(real.as_path())
            || cargo.is_some_and(|c| c.executables.contains(&real))
        {
            if fs::metadata(&real).is_ok_and(|meta| meta.is_file() && meta.mode() & 0o111 != 0) {
                return Ok(candidate);
            }
        }
    }
    Err(Refusal::new(
        "command-unavailable",
        "The approved command executable is unavailable",
        "Use an installed, authorised executable.",
    ))
}

pub fn verify_argv(argv: &[String], cargo: Option<&CargoToolchain>) -> Result<()> {
    let bun = installed_bun(Path::new("/private/var/empty"));
    resolve(argv, bun.as_deref(), cargo).map(|_| ())
}

/// Seatbelt's own record of a denial. A confined shell's deny rules carry a fresh marker; Seatbelt logs each operation
/// it denies with that marker, and no other process can write a kernel Sandbox record. So a denial line in a stream of
/// the log for the marker is confirmed evidence. The witness only reports it: the capture loop that owns the command
/// sees the report on its next pass and stops the command's process group. Two probes bracket the command: a denied
/// `mkdir` of a probe path before it, which shows the stream is live, and one after it, which shows the stream has
/// read every denial the command caused. Both come from the same kernel source as any denial.
struct Witness {
    marker: String,
    denied: std::sync::Arc<AtomicBool>,
    seen: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    stream: Child,
    reader: Option<std::thread::JoinHandle<()>>,
}

impl Witness {
    fn start() -> Result<Self> {
        use std::io::BufRead;
        use std::sync::{Arc, Mutex};
        let mut nonce = [0u8; 16];
        fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut nonce))
            .map_err(refused)?;
        let marker = format!(
            "chipolata-deny-{}",
            nonce.iter().map(|b| format!("{b:02x}")).collect::<String>()
        );
        let mut stream = Command::new("/usr/bin/log")
            .args(["stream", "--style", "compact", "--predicate"])
            .arg(format!("eventMessage CONTAINS \"{marker}\""))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(refused)?;
        let out = stream
            .stdout
            .take()
            .ok_or_else(|| refused("no log stream"))?;
        let denied = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let probe = format!(".{marker}-probe-");
        let reader = {
            let (denied, seen) = (denied.clone(), seen.clone());
            std::thread::spawn(move || {
                for line in io::BufReader::new(out).lines().map_while(io::Result::ok) {
                    if !(line.contains("Sandbox:") && line.contains(" deny(")) {
                        continue;
                    }
                    if let Some(at) = line.find(&probe) {
                        let name = line[at + probe.len()..].trim().to_owned();
                        seen.lock().unwrap_or_else(|e| e.into_inner()).push(name);
                        continue;
                    }
                    denied.store(true, Ordering::Release);
                }
            })
        };
        Ok(Self {
            marker,
            denied,
            seen,
            stream,
            reader: Some(reader),
        })
    }

    /// Has the sandbox deny one probe write under the project, and waits up to `wait` until the stream shows it.
    fn probe(&self, cwd: &Path, profile: &str, name: &str, wait: Duration) -> Result<()> {
        let path = cwd.join(format!(".{}-probe-{name}", self.marker));
        let mut child = launch(
            cwd,
            profile,
            Path::new("/bin/mkdir"),
            &[path.as_os_str()],
            None,
        )?;
        capture(
            &mut child,
            &[],
            Duration::from_secs(5),
            &NEVER_CANCEL,
            &mut |_, _| {},
        )?;
        let deadline = Instant::now() + wait;
        while Instant::now() < deadline {
            if self
                .seen
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .any(|seen| seen == name)
            {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Err(Refusal::new(
            "sandbox-witness",
            "The sandbox's log did not show its own probe, so a denial could not be confirmed",
            COMMAND_NEXT,
        ))
    }

    /// Waits until the stream is live: a probe made once it may have connected shows in it.
    fn ready(&self, cwd: &Path, profile: &str) -> Result<()> {
        let mut tried = Ok(());
        for attempt in 0..10 {
            tried = self.probe(
                cwd,
                profile,
                &format!("start-{attempt}"),
                Duration::from_millis(500),
            );
            if tried.is_ok() {
                break;
            }
        }
        tried
    }

    /// Whether Seatbelt denied anything the command did, once the closing probe has been read.
    fn finish(mut self, cwd: &Path, profile: &str) -> Result<bool> {
        let closed = self.probe(cwd, profile, "end", Duration::from_secs(10));
        let _ = self.stream.kill();
        let _ = self.stream.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        closed.map(|()| self.denied.load(Ordering::Acquire))
    }
}

impl Drop for Witness {
    fn drop(&mut self) {
        let _ = self.stream.kill();
        let _ = self.stream.wait();
    }
}

#[derive(PartialEq)]
enum CommandMode {
    Check,
    ManagedCheck,
    ConfinedShell,
}

fn run(
    cwd: &Path,
    argv: &[String],
    cargo: Option<&CargoToolchain>,
    cancel: &AtomicBool,
    on_output: &mut dyn FnMut(OutputStream, &[u8]),
    mode: CommandMode,
) -> crate::Result<CommandOutput> {
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled().into());
    }
    let cwd = canonical_root(cwd)?;
    reject_hard_links(&cwd, &cwd.join(".stations"), cancel)?;
    let bun = installed_bun(&cwd);
    let executable = resolve(argv, bun.as_deref(), cargo)?;
    let managed = mode == CommandMode::ManagedCheck;
    let go = managed.then(|| pinned_go(&cwd).ok()).flatten();
    let extra_cargo = (managed && cargo.is_none())
        .then(|| CargoToolchain::find(&cwd).ok())
        .flatten();
    let check_cargo = cargo.or(extra_cargo.as_ref());
    let scratch = scratch(managed)?;
    let witness = match (mode == CommandMode::ConfinedShell).then(Witness::start).transpose() {
        Ok(witness) => witness,
        Err(err) => {
            fs::remove_dir(&scratch)?;
            return Err(err.into());
        }
    };
    let marker = witness.as_ref().map(|w| w.marker.as_str());
    let profile = if managed {
        check_profile_with_tools(&cwd, &scratch, bun.as_deref(), check_cargo, go.as_deref())
    } else {
        command_profile(&cwd, &scratch, bun.as_deref(), cargo, &[], marker)
    };
    let profile = match profile {
        Ok(profile) => profile,
        Err(err) => {
            fs::remove_dir(&scratch)?;
            return Err(err.into());
        }
    };
    let turn = (|| -> crate::Result<CommandOutput> {
        let env = if managed {
            let go_bin = go.as_ref().map(|go| go.join("bin"));
            let path = bun
                .as_deref()
                .and_then(Path::parent)
                .into_iter()
                .chain(go_bin.as_deref())
                .chain(check_cargo.map(|cargo| cargo.bin.as_path()))
                .chain([Path::new("/usr/bin"), Path::new("/bin")]);
            let mut env = env(&scratch, path, cargo)?;
            env.push(("LC_ALL".into(), "C".into()));
            if cargo.is_none() {
                env.push((
                    "DEVELOPER_DIR".into(),
                    "/Library/Developer/CommandLineTools".into(),
                ));
            }
            env
        } else {
            env(&scratch, path_entries(bun.as_deref(), cargo), cargo)?
        };
        if cancel.load(Ordering::Acquire) {
            return Err(cancelled().into());
        }
        if let Some(witness) = &witness {
            witness.ready(&cwd, &profile)?;
        }
        let mut child = launch(&cwd, &profile, &executable, &argv[1..], Some(&env))?;
        let timeout = if managed { 300 } else { 30 };
        Ok(capture_until(
            &mut child,
            &[],
            Duration::from_secs(timeout),
            cancel,
            witness.as_ref().map(|w| &*w.denied),
            on_output,
        )?)
    })();
    let denied = witness.map(|w| w.finish(&cwd, &profile)).transpose();
    let clean = (|| -> Result<()> {
        match fs::remove_dir(&scratch) {
            Ok(()) => return Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) if err.kind() == io::ErrorKind::DirectoryNotEmpty => (),
            Err(err) => return Err(refused(err)),
        }
        let mut child = launch(
            &cwd,
            &profile,
            Path::new("/bin/rm"),
            &[OsStr::new("-rf"), OsStr::new("--"), scratch.as_os_str()],
            None,
        )?;
        let result = capture(
            &mut child,
            &[],
            Duration::from_secs(5),
            &NEVER_CANCEL,
            &mut |_, _| {},
        )?;
        if result.status == Some(0) {
            Ok(())
        } else {
            Err(Refusal::new(
                "scratch-cleanup",
                "Could not clean private scratch",
                COMMAND_NEXT,
            ))
        }
    })();
    let mut turn = turn?;
    if let Err(err) = clean {
        turn.status = None;
        turn.refusal = Some(err);
    } else if denied? == Some(true) {
        // Seatbelt itself logged a denial for this run: a write under the project or a network connection, by the
        // command or any process it started, even one whose failure the command went on past.
        turn.status = None;
        turn.refusal = Some(sandbox_denied());
    }
    Ok(turn)
}

fn sandbox_denied() -> Refusal {
    Refusal::new(
        "sandbox-denied",
        "The sandbox stopped the command at a write to the project or a network connection",
        "Run a command that only reads the project, writes to scratch and opens no connection.",
    )
}

/// Chiperus's confined shell: as a check's, and Seatbelt also denies a write under the project or a network
/// connection. Seatbelt's own log of such a denial stops the command and answers as a sandbox-denied refusal rather
/// than the command's own failure.
pub fn run_confined_shell(
    cwd: &Path,
    command: &str,
    cancel: &AtomicBool,
) -> crate::Result<CommandOutput> {
    run(
        cwd,
        &[
            "/bin/bash".into(),
            "--noprofile".into(),
            "--norc".into(),
            "-c".into(),
            command.into(),
        ],
        None,
        cancel,
        &mut |_, _| {},
        CommandMode::ConfinedShell,
    )
}

pub fn run_check(cwd: &Path, command: &str, cancel: &AtomicBool) -> crate::Result<CommandOutput> {
    run_check_stream(cwd, command, cancel, &mut |_, _| {})
}

pub fn run_check_stream(
    cwd: &Path,
    command: &str,
    cancel: &AtomicBool,
    on_output: &mut dyn FnMut(OutputStream, &[u8]),
) -> crate::Result<CommandOutput> {
    run(
        cwd,
        &[
            "/bin/bash".into(),
            "--noprofile".into(),
            "--norc".into(),
            "-c".into(),
            command.into(),
        ],
        None,
        cancel,
        on_output,
        CommandMode::Check,
    )
}

pub fn run_argv(
    cwd: &Path,
    argv: &[String],
    cargo: Option<&CargoToolchain>,
    cancel: &AtomicBool,
) -> crate::Result<CommandOutput> {
    run(
        cwd,
        argv,
        cargo,
        cancel,
        &mut |_, _| {},
        CommandMode::ManagedCheck,
    )
}

/// The Seatbelt rules shared by the cook's managed check and jstack's probe, baseline and protected runner.
/// jstack's profile command supplies their own root and writable scratch folder. Like a disposable runner
/// machine, a check may also run the system's Git and developer tools and the pinned Go and Rust toolchains,
/// read-only, read the offline Bun cache and Cargo vendor installed beside Bun, write /dev/null, signal its own
/// processes, and do anything in its own scratch: make Git repositories there and run what it builds there, still in
/// this sandbox. A toolchain that is not installed is left out, and a check that needs it fails.
pub fn check_profile(root: &Path, scratch: &Path) -> crate::Result<String> {
    let root = canonical_root(root)?;
    let bun = installed_bun(&root);
    let cargo = CargoToolchain::find(&root).ok();
    let go = pinned_go(&root).ok();
    Ok(check_profile_with_tools(
        &root,
        scratch,
        bun.as_deref(),
        cargo.as_ref(),
        go.as_deref(),
    )?)
}

fn check_profile_with_tools(
    root: &Path,
    scratch: &Path,
    bun: Option<&Path>,
    cargo: Option<&CargoToolchain>,
    go: Option<&Path>,
) -> Result<String> {
    let developer = developer_tools(root).ok();
    let tools: Vec<&Path> = [developer.as_deref(), go].into_iter().flatten().collect();
    let mut profile = command_profile(root, scratch, bun, cargo, &tools, None)?;
    // Git refuses a system config it may not read, even one that does not exist; /etc is the link to it. Without
    // DEVELOPER_DIR, the /usr/bin shims read the xcode-select link under /var, and fall back to the Command Line Tools.
    profile.push_str(concat!(
        "(allow file-read* (literal \"/etc\") (literal \"/private/etc/gitconfig\")\n",
        "  (literal \"/var\") (literal \"/private/var/select/developer_dir\") (literal \"/private/var/select/sh\"))\n",
        "(allow file-write* (literal \"/dev/null\"))\n",
        "(allow signal (target same-sandbox))\n",
    ));
    // Last, so the check's own .git folders are not refused as the protected ones elsewhere are, and Cargo and Bun may
    // read the offline packages installed beside Bun even where a file looks like a key.
    profile.push_str(&format!("(allow file-read* file-write* process-exec {})\n", filter("subpath", scratch)?));
    let libexec = bun.and_then(Path::parent);
    let bun_cache = libexec.and_then(|dir| directory(&dir.join("bun-cache"), dir, root, false).ok());
    let vendor = cargo.and_then(|cargo| cargo.vendor.clone());
    for packages in [bun_cache, vendor].into_iter().flatten() {
        profile.push_str(&format!("(allow file-read* {})\n", filter("subpath", &packages)?));
    }
    Ok(profile)
}

/// The Command Line Tools, which /usr/bin/git and the other developer shims run when DEVELOPER_DIR names them.
fn developer_tools(root: &Path) -> io::Result<PathBuf> {
    let clt = Path::new("/Library/Developer/CommandLineTools");
    directory(clt, clt, root, false)
}

/// The pinned Go, where golang.org/dl's `go1.27.4 download` puts it in the owner's home.
fn pinned_go(root: &Path) -> io::Result<PathBuf> {
    let home = home()?;
    let go = directory(&home.join("sdk/go1.27.4"), &home, root, false)?;
    let bin = directory(&go.join("bin"), &go, root, false)?;
    executable(&bin.join("go"), &bin, root)?;
    Ok(go)
}

/// What a check may and may not do under check_profile, run as jstack's protected runner runs it: in a station it
/// cannot write, with its own scratch as HOME and TMPDIR, and the pinned toolchains on PATH.
#[cfg(test)]
#[test]
fn a_check_runs_git_go_cargo_and_dev_null_but_cannot_write_the_station_read_secrets_or_connect()
-> crate::Result<()> {
    let base = fs::canonicalize(std::env::temp_dir())?
        .join(format!("chipolata-check-{}", std::process::id()));
    let (root, scratch) = (base.join("station"), base.join("scratch"));
    fs::create_dir_all(&root)?;
    fs::create_dir_all(&scratch)?;
    let home = home()?.display().to_string();
    let path = format!(
        "{home}/sdk/go1.27.4/bin:{home}/.rustup/toolchains/1.99.1-aarch64-apple-darwin/bin:/usr/bin:/bin"
    );
    let profile = check_profile(&root, &scratch);
    let mut results = Vec::new();
    if let Ok(profile) = &profile {
        for (script, allowed) in [
            ("/usr/bin/git --version".to_string(), true),
            ("/usr/bin/env -u DEVELOPER_DIR /usr/bin/git --version".into(), true),
            ("go version".into(), true),
            ("cargo --version".into(), true),
            ("echo > /dev/null".into(), true),
            ("/bin/sleep 5 & kill $!".into(), true),
            ("git init -q \"$HOME/repo\" && printf '#!/bin/sh\\n' > \"$HOME/built\" && chmod +x \"$HOME/built\" && \"$HOME/built\"".into(), true),
            ("echo > written".into(), false),
            (format!("/bin/ls '{home}/.ssh'"), false),
            ("/usr/bin/curl -sSv --max-time 5 http://1.1.1.1".into(), false),
        ] {
            let out = Command::new(SANDBOX)
                .args(["-p", profile, "/bin/sh", "-c", &script])
                .current_dir(&root)
                .env_clear()
                .env("PATH", &path)
                .env("HOME", &scratch)
                .env("TMPDIR", &scratch)
                .env("DEVELOPER_DIR", "/Library/Developer/CommandLineTools")
                .output();
            results.push((script, allowed, out));
        }
    }
    let written = root.join("written").exists();
    let managed = run_argv(
        &root,
        &["/bin/sh", "-c", "git --version && go version"].map(String::from),
        None,
        &NEVER_CANCEL,
    );
    fs::remove_dir_all(&base)?;
    let managed = managed?;
    assert_eq!(
        managed.status,
        Some(0),
        "managed check: {}",
        String::from_utf8_lossy(&managed.stderr)
    );
    let stdout = String::from_utf8(managed.stdout)?;
    assert!(stdout.contains("git version "), "{stdout}");
    assert!(stdout.contains("go version go1.27.4 "), "{stdout}");
    profile?;
    for (script, allowed, out) in results {
        let out = out?;
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.success(), allowed, "{script}: {stderr}");
        // Refused by the sandbox, not by a missing file or an offline machine.
        assert!(allowed || stderr.contains("Operation not permitted"), "{script}: {stderr}");
    }
    assert!(!written);
    Ok(())
}

#[cfg(test)]
#[test]
fn an_exited_leader_does_not_wait_for_inherited_pipes() -> crate::Result<()> {
    let mut child = preparation(Path::new("/private/tmp"), Path::new("/bin/sh"))
        .args(["-c", "/bin/sleep 5 & printf 'last output'"])
        .spawn()?;
    let result = capture(
        &mut child,
        &[],
        Duration::from_millis(800),
        &NEVER_CANCEL,
        &mut |_, _| {},
    )?;
    assert_eq!(result.status, Some(0));
    assert_eq!(result.stdout, b"last output");
    Ok(())
}

/// A leader another process kills, with no denial, is the command's own end: stopped by a signal, never a sandbox
/// denial. The command says its PID on the stdout pipe the host reads, then blocks in sleep until this test sends
/// SIGKILL to that PID, so the kill lands on the leader at a known point and on no other process.
#[cfg(test)]
#[test]
fn a_leader_killed_by_another_process_is_stopped_by_its_signal_not_denied() -> crate::Result<()> {
    let root = std::env::temp_dir().join(format!("chipolata-killed-{}", std::process::id()));
    fs::create_dir(&root)?;
    let mut said = Vec::new();
    let mut killed = None;
    let argv = [
        "/bin/bash",
        "--noprofile",
        "--norc",
        "-c",
        "echo $$; exec /bin/sleep 600",
    ]
    .map(String::from);
    let result = run(
        &root,
        &argv,
        None,
        &NEVER_CANCEL,
        &mut |stream, bytes| {
            if killed.is_some() || !matches!(stream, OutputStream::Stdout) {
                return;
            }
            said.extend_from_slice(bytes);
            if let Some(end) = said.iter().position(|&b| b == b'\n') {
                let pid: libc::pid_t = std::str::from_utf8(&said[..end]).unwrap().parse().unwrap();
                assert_eq!(unsafe { libc::kill(pid, libc::SIGKILL) }, 0);
                killed = Some(pid);
            }
        },
        CommandMode::ConfinedShell,
    );
    fs::remove_dir_all(&root)?;
    let result = result?;
    assert!(
        killed.is_some(),
        "the command never said its PID: {result:?}"
    );
    assert_eq!(
        result.refusal.as_ref().map(|r| r.code),
        Some("command-stopped"),
        "{result:?}"
    );
    assert!(
        result
            .refusal
            .unwrap()
            .reason
            .ends_with(&format!("signal {}", libc::SIGKILL))
    );
    Ok(())
}
