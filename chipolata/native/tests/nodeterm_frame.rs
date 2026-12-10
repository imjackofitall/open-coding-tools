use std::{
    fmt::Debug,
    fs::{self, File},
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{fs::OpenOptionsExt, process::CommandExt},
    },
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
    thread,
    time::{Duration, Instant},
};

const WAIT: Duration = Duration::from_secs(10);
const QUIT: &str = "\x1echipolata-exit=";

const VIEW: &str = r#"{
    "config":{"path":"Proof pane","access":"Scoped","saved_sign_in":false,"card":"Cook","kitchen":null},
    "state":{"activity":"Working","model":null,"sign_in":"not signed in","notice":null,"meter":null,"todos":[],"progress":null,"queue":null},
    "blocks":[],"dimensions":[0,0]
}"#;

#[test]
fn nodeterm_frame_reserves_an_empty_mascot_slot() -> io::Result<()> {
    let tmux = Tmux::new()?;
    tmux.new_session("other")?;
    let _other_ghostty = tmux.attach("other", "xterm-ghostty")?;
    let _canvas = tmux.attach("proof", "xterm-256color")?;
    tmux.start("proof:", "TERM_PROGRAM=ghostty ")?;
    let frame = tmux.pane_output(first_paint)?;
    assert!(frame.contains("Working") && frame.contains('│'));
    assert!(!frame.contains("\x1b_G"), "Nodeterm emitted a Kitty image");
    assert!(
        !frame.chars().any(|glyph| matches!(glyph,
            '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..='\u{ffffd}' | '\u{100000}'..='\u{10fffd}'
        )),
        "Nodeterm emitted a private-use glyph"
    );
    assert_eq!(
        tmux.run(&["show-options", "-pAv", "-t", "proof:", "allow-passthrough"])?
            .trim(),
        "off"
    );
    Ok(())
}

#[test]
fn attached_ghostty_gets_tmux_wrapped_chip_frames() -> io::Result<()> {
    let tmux = Tmux::new()?;
    let _canvas = tmux.attach("proof", "xterm-256color")?;
    tmux.start("proof:", "")?;
    tmux.pane_output(first_paint)?;
    let ghostty = tmux.attach("proof", "xterm-ghostty")?;
    let upload = "\x1b\x1b_Ga=T,f=32,o=z,s=256,v=144,i=";
    let frame = tmux.pane_output(|bytes| {
        bytes.matches(upload).count() >= 2 && bytes.matches("\x1b\x1b\\\x1b\\").count() >= 2
    })?;
    assert!(
        frame.contains("\x1bPtmux;\x1b\x1b[19;65H"),
        "Chip missed the status slot"
    );
    assert_eq!(
        tmux.run(&["show-options", "-pv", "-t", "proof:", "allow-passthrough"])?
            .trim(),
        "on"
    );
    assert_eq!(
        tmux.run(&["show-options", "-gv", "allow-passthrough"])?
            .trim(),
        "off"
    );
    drop(ghostty);
    tmux.run(&["resize-window", "-t", "proof", "-x", "81", "-y", "20"])?;
    let resized = tmux.pane_output(|bytes| {
        bytes.get(frame.len()..).is_some_and(|tail| {
            tail.split_once("\x1b[r")
                .is_some_and(|(_, reset)| reset.contains("\x1b[?25l"))
        })
    })?;
    let (_, reset) = resized[frame.len()..].split_once("\x1b[r").unwrap();
    assert!(!reset.contains("\x1b_G"), "Chip kept drawing after detach");
    assert_eq!(
        tmux.run(&["show-options", "-pqv", "-t", "proof:", "allow-passthrough"])?
            .trim(),
        "",
        "the pane still owns a passthrough override after detach"
    );
    Ok(())
}

/// jstack starts a cook with a PATH that has no tmux (`initChipolataEnv`). Chip still reaches the pane, through the
/// tmux that serves it.
#[test]
fn a_cook_without_tmux_on_its_path_still_draws_chip() -> io::Result<()> {
    let tmux = Tmux::new()?;
    let _ghostty = tmux.attach("proof", "xterm-ghostty")?;
    tmux.start("proof:", "PATH=/usr/bin:/bin ")?;
    tmux.pane_output(|bytes| bytes.contains("\x1b\x1b_Ga=T,"))?;
    Ok(())
}

#[test]
fn cropped_ghostty_clears_chip_without_drawing_in_the_wrong_slot() -> io::Result<()> {
    let tmux = Tmux::new()?;
    let _ghostty = tmux.attach_ghostty_pty()?;
    tmux.run(&["resize-window", "-t", "proof", "-x", "80", "-y", "19"])?;
    tmux.wait_for_crop("0")?;
    tmux.start("proof:", "")?;
    let before = tmux.pane_output(first_paint)?;
    assert!(before.contains("\x1b\x1b_Ga=T,"));
    tmux.run(&["resize-window", "-t", "proof", "-x", "100", "-y", "30"])?;
    tmux.wait_for_crop("1")?;
    let after = tmux.pane_output(|bytes| {
        bytes
            .get(before.len()..)
            .unwrap_or_default()
            .split_once("\x1b[r")
            .is_some_and(|(_, reset)| reset.contains("\x1b[?25l"))
    })?;
    let (cleanup, reset) = after[before.len()..].split_once("\x1b[r").unwrap();
    assert!(
        !reset.contains("\x1b_G"),
        "cropped client received a Chip placement"
    );
    assert!(
        cleanup.contains("\x1bPtmux;\x1b\x1b_Ga=d,d=I,"),
        "old placement was not deleted through tmux"
    );
    Ok(())
}

#[test]
fn ghostty_places_chip_in_a_split_below_the_top_status_line() -> io::Result<()> {
    let tmux = Tmux::new()?;
    let _ghostty = tmux.attach("proof", "xterm-ghostty")?;
    tmux.run(&["set-option", "-t", "proof", "status-position", "top"])?;
    let right = tmux.run(&[
        "split-window",
        "-h",
        "-l",
        "36",
        "-P",
        "-F",
        "#{pane_id}",
        "-t",
        "proof:",
        "/bin/sh",
    ])?;
    let right = right.trim();
    tmux.run(&[
        "split-window",
        "-v",
        "-b",
        "-d",
        "-l",
        "4",
        "-t",
        right,
        "/bin/sh",
    ])?;
    tmux.wait_for_pane_size(right, (36, 15))?;
    tmux.start(right, "")?;
    let frame = tmux.pane_output(first_paint)?;
    // The slot is row 14, column 21 in the 36x15 pane at (5, 44), plus the top status row.
    let position = frame
        .split_once("\x1bPtmux;")
        .and_then(|(_, command)| command.split_once("H\x1b\x1b_Ga=T,"));
    assert_eq!(position.map(|(cursor, _)| cursor), Some("\x1b\x1b[20;65"));
    Ok(())
}

#[test]
fn quitting_restores_only_passthrough_this_process_changed() -> io::Result<()> {
    for (before, active) in [("", "on"), ("off", "on"), ("all", "all")] {
        let tmux = Tmux::new()?;
        let _ghostty = tmux.attach("proof", "xterm-ghostty")?;
        if !before.is_empty() {
            tmux.run(&[
                "set-option",
                "-p",
                "-t",
                "proof:",
                "allow-passthrough",
                before,
            ])?;
        }
        tmux.start("proof:", "")?;
        let frame = tmux.pane_output(first_paint)?;
        assert!(frame.contains("\x1b\x1b_Ga=T,"));
        let option = ["show-options", "-pqv", "-t", "proof:", "allow-passthrough"];
        assert_eq!(tmux.run(&option)?.trim(), active);
        tmux.run(&["send-keys", "-t", "proof:", "C-c"])?;
        let finished = tmux.pane_output(|bytes| {
            bytes
                .split_once(QUIT)
                .is_some_and(|(_, status)| status.contains('\x1f'))
        })?;
        assert_eq!(
            finished.split_once(QUIT).unwrap().1.split('\x1f').next(),
            Some("0")
        );
        assert_eq!(
            tmux.run(&option)?.trim(),
            before,
            "quit changed the original pane option"
        );
    }
    Ok(())
}

#[test]
fn plain_ghostty_draws_chip() -> io::Result<()> {
    let frame = idle_frame(&[
        ("TERM", "xterm-ghostty"),
        ("TERM_PROGRAM", "ghostty"),
        ("NODETERM_NODE_ID", "chiperus-node"),
    ])?;
    assert!(frame.contains("\x1b_G"), "Ghostty drew no Chip");
    Ok(())
}

fn first_paint(frame: &str) -> bool {
    frame.matches("\x1b[?25l").nth(1).is_some()
}

fn wait_for<T: Debug>(
    description: &str,
    mut sample: impl FnMut() -> io::Result<T>,
    ready: impl Fn(&T) -> bool,
) -> io::Result<T> {
    let deadline = Instant::now() + WAIT;
    loop {
        let state = sample()?;
        if ready(&state) {
            return Ok(state);
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("waiting for {description}; last state: {state:?}"),
            ));
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn open_pty() -> io::Result<(File, OwnedFd)> {
    let (mut master, mut slave) = (-1, -1);
    let mut size = libc::winsize {
        ws_row: 20,
        ws_col: 80,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    if unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    let terminal = unsafe { File::from_raw_fd(master) };
    let slave = unsafe { OwnedFd::from_raw_fd(slave) };
    if unsafe { libc::fcntl(master, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((terminal, slave))
}

/// The first frame a managed-idle pane draws in a pty, with only `env` set.
fn idle_frame(env: &[(&str, &str)]) -> io::Result<String> {
    let (mut terminal, slave) = open_pty()?;
    let mut command = Command::new(env!("CARGO_BIN_EXE_chipolata"));
    command
        .arg("--managed-idle")
        .env_clear()
        .envs(env.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::from(slave));
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 || libc::ioctl(1, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    drop(command);
    child.stdin.take().unwrap().write_all(VIEW.as_bytes())?;
    let frame = first_frame(&mut terminal);
    // This is the idle process's normal shutdown signal.
    if unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) } < 0 {
        return Err(io::Error::last_os_error());
    }
    drop(terminal);
    child.wait()?;
    let frame = String::from_utf8(frame?).map_err(io::Error::other)?;
    assert!(
        frame.contains("Working") && frame.contains('│'),
        "footer was not rendered"
    );
    Ok(frame)
}

fn first_frame(terminal: &mut File) -> io::Result<Vec<u8>> {
    let mut frame = Vec::new();
    let mut bytes = [0; 4096];
    let mut fd = libc::pollfd {
        fd: terminal.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // Managed mode hides the cursor on entry, then again after painting the footer.
    let cursor_hidden = b"\x1b[?25l";
    loop {
        match unsafe { libc::poll(&mut fd, 1, WAIT.as_millis() as _) } {
            -1 => return Err(io::Error::last_os_error()),
            0 => return Err(io::Error::new(io::ErrorKind::TimedOut, "Nodeterm frame")),
            _ => {}
        }
        let n = terminal.read(&mut bytes)?;
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Nodeterm frame",
            ));
        }
        frame.extend_from_slice(&bytes[..n]);
        if frame
            .windows(cursor_hidden.len())
            .filter(|window| *window == cursor_hidden)
            .nth(1)
            .is_some()
        {
            return Ok(frame);
        }
    }
}

struct Tmux(PathBuf);

impl Tmux {
    fn new() -> io::Result<Self> {
        static N: AtomicUsize = AtomicUsize::new(0);
        // Unix sockets have a short path limit, including on Macs with a long TMPDIR.
        let dir = PathBuf::from(format!(
            "/tmp/chip-frame-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir)?;
        let tmux = Self(dir.canonicalize()?);
        tmux.new_session("proof")?;
        tmux.run(&[
            "set-option",
            "-gw",
            "window-size",
            "manual",
            ";",
            "set-option",
            "-gw",
            "aggressive-resize",
            "off",
            ";",
            "set-option",
            "-gw",
            "allow-passthrough",
            "off",
            ";",
            "set-option",
            "-g",
            "status",
            "on",
            ";",
            "set-option",
            "-g",
            "status-position",
            "bottom",
        ])?;
        Ok(tmux)
    }

    fn new_session(&self, name: &str) -> io::Result<()> {
        self.run(&[
            "new-session",
            "-d",
            "-x",
            "80",
            "-y",
            "20",
            "-s",
            name,
            "/bin/sh",
        ])?;
        Ok(())
    }

    fn tool(&self, name: &str) -> Command {
        let mut cmd = Command::new(name);
        cmd.env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", &self.0)
            .env("TERM", "xterm-256color")
            .env("LC_ALL", "C")
            .current_dir(&self.0);
        cmd
    }

    fn command(&self) -> Command {
        let mut cmd = self.tool("tmux");
        cmd.args(["-u", "-f", "/dev/null", "-S"])
            .arg(self.0.join("s"));
        cmd
    }

    fn run(&self, args: &[&str]) -> io::Result<String> {
        let out = self.command().args(args).output()?;
        if !out.status.success() {
            return Err(io::Error::other(
                String::from_utf8_lossy(&out.stderr).into_owned(),
            ));
        }
        String::from_utf8(out.stdout).map_err(io::Error::other)
    }

    fn attach(&self, session: &str, term: &str) -> io::Result<Client> {
        let child = self
            .command()
            .args(["-C", "attach", "-f", "ignore-size", "-t", session])
            .env("TERM", term)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()?;
        self.await_client(session, Client(child, None))
    }

    fn attach_ghostty_pty(&self) -> io::Result<Client> {
        // A control client never pans. Give a real tty client the Ghostty name without depending on its app bundle.
        fs::write(
            self.0.join("ghostty.ti"),
            "xterm-ghostty|Ghostty proof terminal,\n\tuse=xterm-256color,\n",
        )?;
        let status = self
            .tool("tic")
            .args(["-o", "terminfo", "ghostty.ti"])
            .status()?;
        if !status.success() {
            return Err(io::Error::other(
                "could not compile the proof terminfo entry",
            ));
        }
        let (master, slave) = open_pty()?;
        let mut command = self.command();
        command
            .args(["attach", "-t", "proof"])
            .env("TERM", "xterm-ghostty")
            .env("TERMINFO", self.0.join("terminfo"))
            .stdin(Stdio::from(slave.try_clone()?))
            .stdout(Stdio::from(slave));
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 || libc::ioctl(1, libc::TIOCSCTTY as _, 0) < 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        self.await_client("proof", Client(command.spawn()?, Some(master)))
    }

    fn await_client(&self, session: &str, mut client: Client) -> io::Result<Client> {
        let pid = client.0.id().to_string();
        wait_for(
            "tmux client attachment",
            || {
                if let Some(status) = client.0.try_wait()? {
                    return Err(io::Error::other(format!("tmux client exited: {status}")));
                }
                self.run(&["list-clients", "-t", session, "-F", "#{client_pid}"])
            },
            |clients| clients.lines().any(|line| line == pid),
        )?;
        Ok(client)
    }

    fn wait_for_crop(&self, expected: &str) -> io::Result<()> {
        wait_for(
            "Ghostty crop state",
            || self.run(&["list-clients", "-t", "proof", "-F", "#{window_bigger}"]),
            |state| state.trim() == expected,
        )?;
        Ok(())
    }

    fn wait_for_pane_size(&self, target: &str, expected: (u16, u16)) -> io::Result<()> {
        // tmux updates the layout before applying the new size to the pane's PTY.
        let tty = self.run(&["display-message", "-p", "-t", target, "#{pane_tty}"])?;
        let tty = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK)
            .open(tty.trim())?;
        wait_for(
            "tmux pane PTY size",
            || {
                let mut size = std::mem::MaybeUninit::<libc::winsize>::uninit();
                if unsafe { libc::ioctl(tty.as_raw_fd(), libc::TIOCGWINSZ, size.as_mut_ptr()) } < 0
                {
                    return Err(io::Error::last_os_error());
                }
                let size = unsafe { size.assume_init() };
                Ok((size.ws_col, size.ws_row))
            },
            |size| *size == expected,
        )?;
        Ok(())
    }

    /// Starts Chipolata in `target`, with `env` (shell assignments, each followed by a space) before it.
    fn start(&self, target: &str, env: &str) -> io::Result<()> {
        fs::write(self.0.join("view"), VIEW)?;
        let bin = env!("CARGO_BIN_EXE_chipolata");
        fs::write(self.0.join("pane"), [])?;
        self.run(&["pipe-pane", "-O", "-t", target, "cat >> pane"])?;
        let line = format!(
            "{env}NODETERM_NODE_ID=proof '{}' --managed-idle < view; printf '\\036chipolata-exit=%s\\037' \"$?\"",
            bin.replace('\'', "'\\''")
        );
        self.run(&["send-keys", "-t", target, "-l", &line])?;
        self.run(&["send-keys", "-t", target, "Enter"])?;
        Ok(())
    }

    fn pane_output(&self, until: impl Fn(&str) -> bool) -> io::Result<String> {
        let frame = wait_for(
            "pane output",
            || fs::read(self.0.join("pane")),
            |bytes| until(&String::from_utf8_lossy(bytes)),
        )?;
        Ok(String::from_utf8_lossy(&frame).into_owned())
    }
}

impl Drop for Tmux {
    fn drop(&mut self) {
        let _ = self.run(&["kill-server"]);
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Client(Child, Option<File>);

impl Drop for Client {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        drop(self.1.take());
        let _ = self.0.wait();
    }
}
