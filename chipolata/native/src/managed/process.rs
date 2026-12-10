use super::{Result, active, evidence::uuid};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsString,
    fs,
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{fs::DirBuilderExt, process::CommandExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

pub(crate) type Env = BTreeMap<OsString, OsString>;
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
const LIMIT: u64 = 64 << 20;
const PACK_LIMIT: usize = 512 << 20;

pub(super) struct Temp(pub PathBuf);
impl Temp {
    pub fn new(parent: &Path, prefix: &str) -> Result<Self> {
        let path = parent.join(format!("{prefix}{}", uuid()?));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn env(git: &Path, home: &Path, scratch: &Path, bun: Option<&Path>) -> Result<Env> {
    let mut path = vec![git.parent().ok_or("Git has no installation directory")?];
    if let Some(bun) = bun {
        path.push(bun.parent().ok_or("Bun has no installation directory")?);
    }
    path.extend([Path::new("/usr/bin"), Path::new("/bin")]);
    let mut env = Env::from([
        ("PATH".into(), std::env::join_paths(path)?),
        ("HOME".into(), home.as_os_str().into()),
        ("TMPDIR".into(), scratch.as_os_str().into()),
    ]);
    for (k, v) in [
        ("LC_ALL", "C"),
        ("NODE_ENV", "development"),
        ("GIT_CONFIG_NOSYSTEM", "1"),
        ("GIT_CONFIG_GLOBAL", "/dev/null"),
        ("GIT_ATTR_NOSYSTEM", "1"),
        ("GIT_NO_REPLACE_OBJECTS", "1"),
        ("GIT_NO_LAZY_FETCH", "1"),
        ("GIT_ALLOW_PROTOCOL", ""),
        ("GIT_TERMINAL_PROMPT", "0"),
    ] {
        env.insert(k.into(), v.into());
    }
    Ok(env)
}

pub(super) fn literal(path: &Path) -> Result<String> {
    filter("literal", path)
}
pub(super) fn subtree(path: &Path) -> Result<String> {
    filter("subpath", path)
}
fn filter(kind: &str, path: &Path) -> Result<String> {
    Ok(format!(
        "({kind} {})",
        serde_json::to_string(path.to_str().ok_or("Sandbox path is not UTF-8")?)?
    ))
}

pub(super) fn profile(reads: &[&Path], writes: &[&Path], executables: &[String]) -> Result<String> {
    let mut readable = SYSTEM.iter().map(Path::new).collect::<Vec<_>>();
    readable.extend_from_slice(reads);
    let mut parents = BTreeSet::new();
    for path in &readable {
        parents.extend(path.ancestors().skip(1));
    }
    let mut rf = readable
        .into_iter()
        .map(subtree)
        .collect::<Result<Vec<_>>>()?;
    for path in parents.into_iter().chain([
        Path::new("/dev/null"),
        Path::new("/dev/urandom"),
        Path::new("/private/var/select/sh"),
    ]) {
        rf.push(literal(path)?);
    }
    let mut wf = writes
        .iter()
        .map(|p| subtree(p))
        .collect::<Result<Vec<_>>>()?;
    wf.push(literal(Path::new("/dev/null"))?);
    Ok(format!(
        "(version 1)\n(deny default)\n(allow sysctl-read process-fork)\n(allow process-exec {})\n(allow file-read* {})\n(allow file-write* {})",
        executables.join(" "),
        rf.join(" "),
        wf.join(" ")
    ))
}

#[derive(Clone, Copy)]
pub(crate) struct Runner<'a> {
    pub sandbox: Option<&'a str>,
    pub env: &'a Env,
    pub cancelled: &'a AtomicBool,
}

impl Runner<'_> {
    pub fn run(
        &self,
        cwd: &Path,
        executable: &Path,
        args: &[&str],
        input: Option<&[u8]>,
        acceptable: &[i32],
    ) -> Result<Vec<u8>> {
        let cmd = self.command(cwd, executable, args);
        capture_command(
            cmd,
            input,
            acceptable,
            LIMIT as usize,
            Duration::from_secs(15),
            self.cancelled,
        )
    }

    fn command(&self, cwd: &Path, executable: &Path, args: &[&str]) -> Command {
        let mut cmd = if let Some(profile) = self.sandbox {
            let mut cmd = Command::new("/usr/bin/sandbox-exec");
            cmd.args(["-p", profile]).arg(executable);
            cmd
        } else {
            Command::new(executable)
        };
        cmd.args(args).current_dir(cwd).env_clear().envs(self.env);
        cmd
    }

    pub fn git(
        &self,
        cwd: &Path,
        git: &Path,
        args: &[&str],
        input: Option<&[u8]>,
    ) -> Result<Vec<u8>> {
        capture_command(
            self.git_command(cwd, git, args),
            input,
            &[0],
            LIMIT as usize,
            Duration::from_secs(15),
            self.cancelled,
        )
    }

    pub(super) fn git_pack(
        &self,
        cwd: &Path,
        git: &Path,
        args: &[&str],
        input: &[u8],
        scratch: &Path,
    ) -> Result<fs::File> {
        let temp = Temp::new(scratch, "pack-")?;
        let path = temp.0.join("objects.pack");
        let mut file = fs::File::create(&path)?;
        capture_to(
            self.git_command(cwd, git, args),
            Some(input),
            &[0],
            LIMIT as usize,
            Duration::from_secs(15),
            self.cancelled,
            Output::Pack(&mut file, 0, PACK_LIMIT),
        )?;
        drop(file);
        let pack = fs::File::open(&path)?;
        fs::remove_file(path)?;
        Ok(pack)
    }

    pub(super) fn git_from_pack(
        &self,
        cwd: &Path,
        git: &Path,
        args: &[&str],
        file: fs::File,
    ) -> Result<Vec<u8>> {
        let mut cmd = self.git_command(cwd, git, args);
        cmd.stdin(Stdio::from(file));
        capture_to(
            cmd,
            None,
            &[0],
            LIMIT as usize,
            Duration::from_secs(15),
            self.cancelled,
            Output::Text(Vec::new()),
        )
    }

    fn git_command(&self, cwd: &Path, git: &Path, args: &[&str]) -> Command {
        let mut safe = vec![
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
            "-c",
            "submodule.recurse=false",
        ];
        safe.extend_from_slice(args);
        self.command(cwd, git, &safe)
    }
}

pub(crate) fn capture_command(
    mut cmd: Command,
    input: Option<&[u8]>,
    acceptable: &[i32],
    limit: usize,
    timeout: Duration,
    cancelled: &AtomicBool,
) -> Result<Vec<u8>> {
    cmd.stdin(Stdio::null());
    capture_to(
        cmd,
        input,
        acceptable,
        limit,
        timeout,
        cancelled,
        Output::Text(Vec::new()),
    )
}

enum Output<'a> {
    Text(Vec<u8>),
    Pack(&'a mut fs::File, usize, usize),
}

impl Output<'_> {
    fn len(&self) -> usize {
        match self {
            Self::Text(data) => data.len(),
            Self::Pack(_, len, _) => *len,
        }
    }

    fn append(&mut self, chunk: &[u8]) -> io::Result<()> {
        match self {
            Self::Text(data) => data.extend_from_slice(chunk),
            Self::Pack(file, len, _) => {
                file.write_all(chunk)?;
                *len += chunk.len();
            }
        }
        Ok(())
    }

    fn take_text(self) -> Vec<u8> {
        match self {
            Self::Text(data) => data,
            Self::Pack(..) => Vec::new(),
        }
    }
}

fn capture_to(
    mut cmd: Command,
    input: Option<&[u8]>,
    acceptable: &[i32],
    limit: usize,
    timeout: Duration,
    cancelled: &AtomicBool,
    mut out: Output<'_>,
) -> Result<Vec<u8>> {
    active(cancelled)?;
    let executable = PathBuf::from(cmd.get_program());
    if input.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd
        .process_group(0)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let group = -(child.id() as i32);
    let (mut stdout, mut stderr, mut stdin) =
        (child.stdout.take(), child.stderr.take(), child.stdin.take());
    let mut reaped = false;
    let result = (|| -> Result<Vec<u8>> {
        let exit = crate::poll::child_exit_event(child.id())?;
        let mut pending = input.unwrap_or_default();
        let pack_limit = match &out {
            Output::Pack(_, _, limit) => Some(*limit),
            Output::Text(_) => None,
        };
        let mut err = Output::Text(Vec::new());
        for fd in [fd(&stdout), fd(&stderr), fd(&stdin)]
            .into_iter()
            .filter(|fd| *fd >= 0)
        {
            let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
            {
                return Err(io::Error::last_os_error().into());
            }
        }
        let end = Instant::now() + timeout;
        loop {
            active(cancelled)?;
            if let Some(status) = child.try_wait()? {
                // Do not let a hook keep inherited pipes open after its leader exits.
                unsafe {
                    libc::kill(group, libc::SIGKILL);
                }
                reaped = true;
                while capture(
                    &mut stdout,
                    &mut out,
                    pack_limit.unwrap_or(limit - err.len()),
                )? {
                    active(cancelled)?;
                }
                while capture(
                    &mut stderr,
                    &mut err,
                    if pack_limit.is_some() {
                        limit
                    } else {
                        limit - out.len()
                    },
                )? {
                    active(cancelled)?;
                }
                if status.code().is_none_or(|code| !acceptable.contains(&code)) {
                    let err = err.take_text();
                    let detail = String::from_utf8_lossy(&err[err.len().saturating_sub(1500)..]);
                    return Err(
                        format!("{} {status}: {}", executable.display(), detail.trim()).into(),
                    );
                }
                if !pending.is_empty() {
                    return Err("Trusted command did not read all its input".into());
                }
                return Ok(out.take_text());
            }
            if Instant::now() >= end {
                return Err(format!("{} timed out", executable.display()).into());
            }
            if pending.is_empty() {
                stdin.take();
            }
            let mut events = [
                libc::pollfd {
                    fd: fd(&stdout),
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: fd(&stderr),
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: fd(&stdin),
                    events: libc::POLLOUT,
                    revents: 0,
                },
                crate::poll::fd(fd(&exit), libc::POLLIN),
            ];
            if unsafe { libc::poll(events.as_mut_ptr(), events.len() as libc::nfds_t, 10) } < 0 {
                let error = io::Error::last_os_error();
                if error.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(error.into());
            }
            if events[0].revents != 0 {
                capture(
                    &mut stdout,
                    &mut out,
                    pack_limit.unwrap_or(limit - err.len()),
                )?;
            }
            if events[1].revents != 0 {
                capture(
                    &mut stderr,
                    &mut err,
                    if pack_limit.is_some() {
                        limit
                    } else {
                        limit - out.len()
                    },
                )?;
            }
            if events[2].revents != 0
                && let Some(writer) = stdin.as_mut()
            {
                match writer.write(pending) {
                    Ok(written) => pending = &pending[written..],
                    Err(e)
                        if matches!(
                            e.kind(),
                            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                        ) =>
                    {
                        ()
                    }
                    Err(e) if e.kind() == io::ErrorKind::BrokenPipe => {
                        stdin.take();
                    }
                    Err(e) => return Err(e.into()),
                }
            }
        }
    })();
    if !reaped {
        unsafe {
            libc::kill(group, libc::SIGKILL);
        }
        let _ = child.wait();
    }
    active(cancelled)?;
    result
}

fn fd(pipe: &Option<impl AsRawFd>) -> i32 {
    pipe.as_ref().map_or(-1, AsRawFd::as_raw_fd)
}

fn capture(pipe: &mut Option<impl Read>, bytes: &mut Output<'_>, limit: usize) -> Result<bool> {
    let Some(stream) = pipe.as_mut() else {
        return Ok(false);
    };
    let mut chunk = [0; 16 << 10];
    match stream.read(&mut chunk) {
        Ok(0) => {
            pipe.take();
            Ok(false)
        }
        Ok(count) if bytes.len() + count <= limit => {
            bytes.append(&chunk[..count])?;
            Ok(true)
        }
        Ok(_) if matches!(bytes, Output::Pack(..)) => {
            Err("Trusted Git pack exceeded its limit".into())
        }
        Ok(_) => Err("Trusted command output exceeded its limit".into()),
        Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(false),
        Err(e) if e.kind() == io::ErrorKind::Interrupted => Ok(true),
        Err(e) => Err(e.into()),
    }
}

#[test]
fn full_tree_pack_streams_past_text_capture_limit() -> Result<()> {
    let temp = Temp::new(Path::new("/private/tmp"), "chipolata-pack-test-")?;
    let path = temp.0.join("output");
    let mut file = fs::File::create(&path)?;
    let cancelled = AtomicBool::new(false);
    let mut cmd = Command::new("/usr/bin/printf");
    cmd.arg("PACK payload");
    capture_to(
        cmd,
        None,
        &[0],
        4,
        Duration::from_secs(2),
        &cancelled,
        Output::Pack(&mut file, 0, 64),
    )?;
    assert_eq!(fs::read(path)?, b"PACK payload");
    let mut cmd = Command::new("/usr/bin/printf");
    cmd.arg("PACK payload");
    let err = capture_command(cmd, None, &[0], 4, Duration::from_secs(2), &cancelled).unwrap_err();
    assert_eq!(err.to_string(), "Trusted command output exceeded its limit");
    let mut cmd = Command::new("/usr/bin/printf");
    cmd.arg("PACK payload");
    let err = capture_to(
        cmd,
        None,
        &[0],
        4,
        Duration::from_secs(2),
        &cancelled,
        Output::Pack(&mut file, 0, 4),
    )
    .unwrap_err();
    assert_eq!(err.to_string(), "Trusted Git pack exceeded its limit");
    Ok(())
}

#[test]
fn private_pack_feeds_strict_git_indexing_and_cleans_up_on_failure() -> Result<()> {
    let temp = Temp::new(Path::new("/private/tmp"), "chipolata-pack-git-test-")?;
    let source = temp.0.join("source");
    let target = temp.0.join("target");
    fs::create_dir(&source)?;
    fs::create_dir(&target)?;
    let located = Command::new("/usr/bin/xcrun")
        .args(["--find", "git"])
        .output()?;
    assert!(
        located.status.success(),
        "{}",
        String::from_utf8_lossy(&located.stderr)
    );
    let git = Path::new(std::str::from_utf8(&located.stdout)?.trim());
    let developer = git
        .parent()
        .and_then(Path::parent)
        .ok_or("Git developer directory")?;
    let executable = [literal(git)?];
    let source_profile = profile(&[developer, &source], &[], &executable)?;
    let target_profile = profile(&[developer, &target], &[&target], &executable)?;
    let cancelled = AtomicBool::new(false);
    let vars = env(git, &temp.0, &temp.0, None)?;
    let runner = Runner {
        sandbox: None,
        env: &vars,
        cancelled: &cancelled,
    };
    for repo in [&source, &target] {
        runner.git(
            repo,
            git,
            &["init", "--quiet", "--bare", "--template="],
            None,
        )?;
    }
    let id = runner.git(
        &source,
        git,
        &["hash-object", "-w", "--stdin"],
        Some(b"binary\0object"),
    )?;
    let args = ["pack-objects", "--stdout", "--revs"];
    let producer = Runner {
        sandbox: Some(&source_profile),
        ..runner
    };
    let consumer = Runner {
        sandbox: Some(&target_profile),
        ..runner
    };
    let pack = producer.git_pack(&source, git, &args, &id, &temp.0)?;
    consumer.git_from_pack(&target, git, &["index-pack", "--stdin", "--strict"], pack)?;
    let id = std::str::from_utf8(&id)?.trim();
    assert_eq!(
        runner.git(&target, git, &["cat-file", "blob", id], None)?,
        b"binary\0object"
    );
    assert!(
        producer
            .git_pack(&source, git, &args, b"not-an-object\n", &temp.0)
            .is_err()
    );
    cancelled.store(true, std::sync::atomic::Ordering::Release);
    assert!(
        producer
            .git_pack(&source, git, &args, format!("{id}\n").as_bytes(), &temp.0)
            .is_err()
    );
    assert_eq!(fs::read_dir(&temp.0)?.count(), 2);
    Ok(())
}

pub(super) fn overlay(env: &Env, settings: &[(String, String)]) -> Env {
    let mut env = env.clone();
    env.insert("GIT_CONFIG_COUNT".into(), settings.len().to_string().into());
    for (i, (name, value)) in settings.iter().enumerate() {
        env.insert(format!("GIT_CONFIG_KEY_{i}").into(), name.into());
        env.insert(format!("GIT_CONFIG_VALUE_{i}").into(), value.into());
    }
    env
}

pub(super) fn z_fields(bytes: &[u8]) -> Result<impl Iterator<Item = &str>> {
    if !bytes.is_empty() && !bytes.ends_with(b"\0") {
        return Err("Unterminated Git output".into());
    }
    Ok(std::str::from_utf8(bytes)?.split_terminator('\0'))
}

pub(super) fn git_path(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| "Git path is not UTF-8".into())
}
pub(super) fn format(id: &str) -> &'static str {
    if id.len() == 40 { "sha1" } else { "sha256" }
}
