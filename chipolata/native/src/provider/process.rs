use super::{Failure, LINE, RECONNECT, WireResult};
use crate::trusted_path::{self, FileKind};
use std::ffi::CString;
use std::fs::{self, DirBuilder};
use std::io::{self, Read, Write};
use std::ops::Range;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

pub(super) const PROFILE: &str = ".chipolata-codex";
const INSTALL: &str = "Use the trusted Chipolata installation with Codex CLI 0.172.0 and its adjacent Code Mode host.";
pub(super) struct Config {
    pub workspace: PathBuf,
    pub libexec: PathBuf,
    pub home: PathBuf,
    pub model: Option<String>,
    pub turn_budget: Duration,
    /// Where a protocol failure names its check and the frame it refused: ~/Library/Logs/Chipolata/codex-protocol.log outside tests.
    pub log: Box<dyn Write + Send>,
}

fn context(code: &'static str, operation: &str, next: &'static str, error: io::Error) -> Failure {
    Failure::new(code, format!("{operation}: {error}"), next)
}

pub(super) fn io_failure(operation: &str, error: io::Error) -> Failure {
    context("codex-closed", operation, RECONNECT, error)
}

fn private_profile(workspace: &Path, home: &Path) -> WireResult<PathBuf> {
    let storage = "Use a folder owned by your user at ~/.chipolata-codex (mode 700) and a regular auth.json file (mode 600).";
    let fail = |e| {
        context(
            "codex-storage",
            "Could not prepare the private Chipolata sign-in profile",
            storage,
            e,
        )
    };
    let home = home.canonicalize().map_err(fail)?;
    let profile = home.join(PROFILE);
    if profile.starts_with(workspace) || workspace.starts_with(&profile) {
        return Err(Failure::new(
            "codex-isolation",
            "This workspace overlaps the Chipolata sign-in profile",
            "Open a project folder instead of your home or the sign-in folder.",
        ));
    }
    trusted_path::directory_chain(&home).map_err(fail)?;
    match DirBuilder::new().mode(0o700).create(&profile) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(fail(e)),
    }
    trusted_path::private_directory(&profile).map_err(fail)?;
    match trusted_path::file(&profile.join("auth.json"), FileKind::Private) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(fail(e)),
    }
    Ok(profile)
}

struct Home(PathBuf);
impl Home {
    fn create(workspace: &Path) -> WireResult<Self> {
        let next = "Review the home and temporary directories before retrying.";
        let fail = |e| {
            context(
                "codex-isolation",
                "Could not create a private Codex temporary home",
                next,
                e,
            )
        };
        let root = std::env::temp_dir().canonicalize().map_err(fail)?;
        if root.starts_with(workspace) {
            return Err(Failure::new(
                "codex-isolation",
                "Codex temporary storage is inside the workspace",
                next,
            ));
        }
        trusted_path::directory_chain(&root).map_err(fail)?;
        let mut template = CString::new(root.join("chipolata-codex-XXXXXX").as_os_str().as_bytes())
            .map_err(|_| {
                Failure::new("codex-isolation", "Invalid Codex temporary directory", next)
            })?
            .into_bytes_with_nul();
        if unsafe { libc::mkdtemp(template.as_mut_ptr().cast()) }.is_null() {
            return Err(fail(io::Error::last_os_error()));
        }
        template.pop();
        Ok(Self(PathBuf::from(std::ffi::OsString::from_vec(template))))
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Process(Child, bool);
impl Drop for Process {
    fn drop(&mut self) {
        if self.1 {
            return;
        }
        // The group also owns any Code Mode subprocesses. Reap the leader after signalling it.
        unsafe {
            libc::kill(-(self.0.id() as libc::pid_t), libc::SIGKILL);
        }
        let _ = self.0.wait();
    }
}

pub(super) struct Transport {
    pub out: ChildStdout,
    pub input: ChildStdin,
    pub home: PathBuf,
    process: Process,
    _home: Home,
}

impl Transport {
    pub fn start(config: &Config, wake: RawFd) -> WireResult<Option<Self>> {
        let workspace = config
            .workspace
            .canonicalize()
            .map_err(|e| io_failure("Resolving the Codex workspace", e))?;
        let fail = |e| {
            context(
                "codex-install",
                "Could not prepare the installed Codex CLI 0.172.0",
                INSTALL,
                e,
            )
        };
        let prefix = config
            .libexec
            .parent()
            .ok_or_else(|| {
                Failure::new(
                    "codex-install",
                    "Missing installed Codex directory",
                    INSTALL,
                )
            })?
            .canonicalize()
            .map_err(fail)?;
        let libexec = prefix.join("libexec");
        if libexec.starts_with(&workspace) {
            return Err(Failure::new(
                "codex-install",
                "The installed Codex executables must be outside the workspace",
                INSTALL,
            ));
        }
        trusted_path::directory_chain(&prefix).map_err(fail)?;
        trusted_path::directory(&libexec).map_err(fail)?;
        let codex = libexec.join("codex");
        trusted_path::file(&codex, FileKind::Executable).map_err(fail)?;
        trusted_path::file(&libexec.join("codex-code-mode-host"), FileKind::Executable)
            .map_err(fail)?;
        let profile = private_profile(&workspace, &config.home)?;
        let home = Home::create(&workspace)?;
        let path =
            std::env::join_paths([libexec.as_path(), Path::new("/usr/bin"), Path::new("/bin")])
                .map_err(|_| {
                    Failure::new(
                        "codex-install",
                        "Invalid installed Codex library path",
                        INSTALL,
                    )
                })?;
        let command = || {
            let mut command = Command::new(&codex);
            command
                .current_dir(&home.0)
                .env_clear()
                .env("PATH", &path)
                .env("HOME", &home.0)
                .env("CODEX_HOME", &profile)
                .env("TMPDIR", &home.0)
                .env("NODE_ENV", "production")
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .process_group(0);
            command
        };
        let mut version = Process(
            command()
                .stdin(Stdio::null())
                .arg("--version")
                .spawn()
                .map_err(|e| {
                    context(
                        "codex-install",
                        "Starting the Codex version check",
                        INSTALL,
                        e,
                    )
                })?,
            false,
        );
        let mut stdout = version.0.stdout.take().expect("piped stdout");
        nonblocking(stdout.as_raw_fd()).map_err(fail)?;
        let mut output = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let mut fds = [fd(wake, 0), fd(stdout.as_raw_fd(), libc::POLLIN)];
            poll(&mut fds, Some(deadline)).map_err(fail)?;
            if fds[0].revents & libc::POLLHUP != 0 {
                return Ok(None);
            }
            if fds[1].revents != 0 {
                let mut bytes = [0; 256];
                match stdout.read(&mut bytes) {
                    Ok(0) => break,
                    Ok(n) if output.len() + n <= 2048 => output.extend_from_slice(&bytes[..n]),
                    Err(e) if interrupted(&e) => (),
                    Err(e) => return Err(fail(e)),
                    _ => {
                        return Err(Failure::new(
                            "codex-install",
                            "Codex CLI version output exceeded its limit",
                            INSTALL,
                        ));
                    }
                }
            }
            if Instant::now() >= deadline {
                return Err(Failure::new(
                    "codex-install",
                    "Codex CLI version check timed out",
                    INSTALL,
                ));
            }
        }
        if !std::str::from_utf8(&output).is_ok_and(|s| s.trim() == "codex-cli 0.172.0") {
            return Err(Failure::new(
                "codex-install",
                "Chipolata requires Codex CLI version 0.172.0",
                INSTALL,
            ));
        }
        let status = loop {
            if let Some(status) = version.0.try_wait().map_err(fail)? {
                version.1 = true;
                break status;
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(Failure::new(
                    "codex-install",
                    "Codex CLI did not exit after reporting its version",
                    INSTALL,
                ));
            }
            let mut fds = [fd(wake, 0)];
            poll(
                &mut fds,
                Some(deadline.min(now + Duration::from_millis(20))),
            )
            .map_err(fail)?;
            if fds[0].revents & libc::POLLHUP != 0 {
                return Ok(None);
            }
        };
        if !status.success() {
            return Err(Failure::new(
                "codex-install",
                format!("Codex version check failed ({status})"),
                INSTALL,
            ));
        }
        let mut process = Process(
            command()
                .stdin(Stdio::piped())
                .args([
                    "app-server",
                    "--listen",
                    "stdio://",
                    "-c",
                    "cli_auth_credentials_store=\"file\"",
                    "-c",
                    "forced_login_method=\"chatgpt\"",
                ])
                .spawn()
                .map_err(|e| context("codex-install", "Launching Codex app-server", INSTALL, e))?,
            false,
        );
        let out = process.0.stdout.take().expect("piped stdout");
        let input = process.0.stdin.take().expect("piped stdin");
        nonblocking(out.as_raw_fd()).map_err(fail)?;
        nonblocking(input.as_raw_fd()).map_err(fail)?;
        Ok(Some(Self {
            out,
            input,
            home: home.0.clone(),
            process,
            _home: home,
        }))
    }

    pub fn close(self) {
        let Self {
            process,
            input,
            out,
            _home,
            ..
        } = self;
        drop(input);
        unsafe {
            libc::kill(-(process.0.id() as libc::pid_t), libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_millis(500);
        let _ = poll(&mut [fd(out.as_raw_fd(), 0)], Some(deadline));
        drop(process);
    }
}

pub(super) fn nonblocking(fd: RawFd) -> io::Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn fd(fd: RawFd, events: libc::c_short) -> libc::pollfd {
    libc::pollfd {
        fd,
        events,
        revents: 0,
    }
}

pub(super) fn poll(fds: &mut [libc::pollfd], deadline: Option<Instant>) -> io::Result<()> {
    loop {
        let ms = deadline.map_or(-1, |t| {
            if let Some(d) = t.checked_duration_since(Instant::now()) {
                d.as_millis().min(i32::MAX as u128 - 1) as i32 + 1
            } else {
                0
            }
        });
        if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, ms) } >= 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

pub(super) fn interrupted(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

#[derive(Default)]
pub(super) struct Frames {
    input: Vec<u8>,
    output: Vec<u8>,
    first: usize,
    written: usize,
    end: usize,
    /// The frame read last: the one a protocol failure names.
    last: Range<usize>,
}

impl Frames {
    pub fn read(&mut self, stdout: &mut ChildStdout) -> WireResult<()> {
        self.input.copy_within(self.first.., 0);
        self.end -= self.first;
        self.input.truncate(self.input.len() - self.first);
        self.first = 0;
        self.last = 0..0;
        let mut bytes = [0; 16384];
        match stdout.read(&mut bytes) {
            Ok(0) if !self.input.is_empty() => {
                self.last = 0..self.input.len();
                Err(Failure::protocol())
            }
            Ok(0) => Err(Failure::new(
                "codex-closed",
                "The Codex app-server closed its output",
                RECONNECT,
            )),
            Ok(n) => {
                self.input.extend_from_slice(&bytes[..n]);
                Ok(())
            }
            Err(e) if interrupted(&e) => Ok(()),
            Err(e) => Err(io_failure("Reading Codex app-server output", e)),
        }
    }

    pub fn next(&mut self) -> WireResult<Option<(&[u8], usize)>> {
        if let Some(offset) = self.input[self.end..]
            .iter()
            .position(|&byte| byte == b'\n')
        {
            self.end += offset;
            let start = self.first;
            self.first = self.end + 1;
            self.last = start..self.end;
            if self.end - start > LINE {
                return Err(Failure::protocol());
            }
            let frame = &self.input[start..self.end];
            self.end = self.first;
            Ok(Some((frame, frame.len())))
        } else {
            self.end = self.input.len();
            if self.end - self.first > LINE {
                self.last = self.first..self.end;
                return Err(Failure::protocol());
            }
            Ok(None)
        }
    }

    pub fn last(&self) -> &[u8] {
        &self.input[self.last.clone()]
    }

    pub fn queue(&mut self, value: &serde_json::Value) -> WireResult<()> {
        if self.written != 0 {
            self.output.copy_within(self.written.., 0);
            self.output.truncate(self.output.len() - self.written);
            self.written = 0;
        }
        let before = self.output.len();
        serde_json::to_writer(&mut self.output, value).map_err(|_| Failure::protocol())?;
        if self.output.len() - before > LINE || self.output.len() >= 2 * LINE {
            self.output.truncate(before);
            return Err(Failure::protocol());
        }
        self.output.push(b'\n');
        Ok(())
    }

    pub fn pending(&self) -> bool {
        self.written != self.output.len()
    }

    pub fn flush(&mut self, stdin: &mut ChildStdin) -> WireResult<()> {
        while self.pending() {
            match stdin.write(&self.output[self.written..]) {
                Ok(0) => {
                    return Err(Failure::new(
                        "codex-closed",
                        "Codex stopped accepting requests",
                        RECONNECT,
                    ));
                }
                Ok(n) => self.written += n,
                Err(e) if interrupted(&e) => return Ok(()),
                Err(e) => return Err(io_failure("Writing to Codex app-server", e)),
            }
        }
        self.written = 0;
        self.output.clear();
        Ok(())
    }
}
