use std::{
    env,
    ffi::OsString,
    os::unix::ffi::{OsStrExt, OsStringExt},
    path::PathBuf,
    process::Command,
    time::{Duration, Instant},
};

const CHECK: Duration = Duration::from_secs(3);

pub(super) struct Tmux {
    program: PathBuf,
    socket: OsString,
    pane: String,
    session: String,
    clients: Vec<u8>,
    origin: Option<(usize, usize)>,
    restore: Option<Restore>,
    pub(super) check: Option<Instant>,
}

enum Restore {
    Inherited,
    Off,
}

impl Tmux {
    pub(super) fn detect() -> Option<Self> {
        let tmux = env::var_os("TMUX")?;
        let mut fields = tmux.as_bytes().rsplitn(3, |byte| *byte == b',').skip(1);
        let server = std::str::from_utf8(fields.next()?).ok()?.parse().ok()?;
        let socket = fields.next()?;
        let pane = env::var("TMUX_PANE").ok()?;
        let id = pane.strip_prefix('%')?;
        if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let mut tmux = Self {
            program: program(server)?,
            socket: OsString::from_vec(socket.to_vec()),
            pane,
            session: String::new(),
            clients: Vec::new(),
            origin: None,
            restore: None,
            check: None,
        };
        let output = tmux
            .command()
            .args(["display-message", "-p", "-t", &tmux.pane, "#{session_id}"])
            .output()
            .ok()?;
        let session = std::str::from_utf8(&output.stdout).ok()?.trim();
        if !output.status.success() || !session.starts_with('$') {
            return None;
        }
        tmux.session = session.to_owned();
        Some(tmux)
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command.arg("-S").arg(&self.socket);
        command
    }

    pub(super) fn origin(&self) -> Option<(usize, usize)> {
        self.origin
    }

    pub(super) fn refresh(&mut self, now: Instant) -> bool {
        if self.check.is_some_and(|check| now < check) {
            return false;
        }
        self.check = Some(now + CHECK);
        if let Some((origin, clients)) = self.snapshot() {
            if clients.is_empty() {
                self.release();
            } else if clients
                .split_inclusive(|&byte| byte == b'\n')
                .all(|client| client.starts_with(b"0:"))
                && (self.origin.is_some() || self.enable())
            {
                // tmux broadcasts passthrough to every view. Do not place an image if any Ghostty view is cropped.
                let changed = self.origin != Some(origin) || self.clients != clients;
                self.origin = Some(origin);
                self.clients = clients;
                return changed;
            }
        }
        self.clients.clear();
        self.origin.take().is_some()
    }

    fn snapshot(&self) -> Option<((usize, usize), Vec<u8>)> {
        let output = self
            .command()
            .args([
                "display-message",
                "-p",
                "-t",
                &self.pane,
                "#{pane_top} #{pane_left} #{?#{==:#{status-position},top},#{status},off}",
                ";",
                "list-clients",
                "-t",
                &self.session,
                "-f",
                "#{==:#{client_termname},xterm-ghostty}",
                "-O",
                "name",
                "-F",
                "#{window_bigger}:#{client_pid}",
            ])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let mut bytes = output.stdout;
        let line = bytes.iter().position(|byte| *byte == b'\n')?;
        let mut fields = std::str::from_utf8(&bytes[..line]).ok()?.split_whitespace();
        let top: usize = fields.next()?.parse().ok()?;
        let left = fields.next()?.parse().ok()?;
        let status = match fields.next()? {
            "off" => 0,
            "on" => 1,
            lines => lines.parse().ok()?,
        };
        bytes.drain(..=line);
        Some(((top + status, left), bytes))
    }

    fn enable(&mut self) -> bool {
        if self.restore.is_some() {
            return true;
        }
        let option = "allow-passthrough";
        let Ok(current) = self
            .command()
            .args([
                "show-options",
                "-pAv",
                "-t",
                &self.pane,
                option,
                ";",
                "show-options",
                "-pqv",
                "-t",
                &self.pane,
                option,
            ])
            .output()
        else {
            return false;
        };
        if !current.status.success() {
            return false;
        }
        let restore = match current.stdout.as_slice() {
            b"off\n" => Restore::Inherited,
            b"off\noff\n" => Restore::Off,
            output => return output.starts_with(b"on\n") || output.starts_with(b"all\n"),
        };
        if !self
            .command()
            .args(["set-option", "-p", "-t", &self.pane, option, "on"])
            .output()
            .is_ok_and(|output| output.status.success())
        {
            return false;
        }
        self.restore = Some(restore);
        true
    }

    fn release(&mut self) {
        let Some(restore) = self.restore.take() else {
            return;
        };
        let mut command = self.command();
        let option = "allow-passthrough";
        match restore {
            Restore::Inherited => command.args(["set-option", "-pu", "-t", &self.pane, option]),
            Restore::Off => command.args(["set-option", "-p", "-t", &self.pane, option, "off"]),
        };
        let _ = command.output();
    }
}

/// The tmux the pane's server runs, found from the server's process ID in TMUX. A cook's PATH has no tmux, and one on
/// PATH could be another version that cannot talk to this server.
fn program(server: libc::pid_t) -> Option<PathBuf> {
    let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let length = unsafe { libc::proc_pidpath(server, path.as_mut_ptr().cast(), path.len() as u32) };
    path.truncate(usize::try_from(length).ok().filter(|&length| length > 0)?);
    Some(OsString::from_vec(path).into())
}

impl Drop for Tmux {
    fn drop(&mut self) {
        self.release();
    }
}
