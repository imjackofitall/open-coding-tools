use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    os::fd::{AsRawFd, RawFd},
    os::unix::fs::OpenOptionsExt,
    time::{Duration, Instant},
};
use unicode_segmentation::UnicodeSegmentation;

pub(super) struct Terminal {
    tty: File,
    saved: Option<libc::termios>,
}

impl Terminal {
    pub(super) fn open(managed: bool) -> io::Result<Self> {
        if unsafe { libc::isatty(libc::STDOUT_FILENO) } == 0
            || (!managed && unsafe { libc::isatty(libc::STDIN_FILENO) } == 0)
        {
            return Err(io::Error::other(
                "Chipolata needs an interactive colour terminal. Open Chipolata in Ghostty or Nodeterm.",
            ));
        }
        let tty = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open("/dev/tty")?;
        let fd = tty.as_raw_fd();
        let mut saved = std::mem::MaybeUninit::uninit();
        if unsafe { libc::tcgetattr(fd, saved.as_mut_ptr()) } == -1 {
            return Err(io::Error::last_os_error());
        }
        let saved = unsafe { saved.assume_init() };
        let mut raw = saved;
        unsafe { libc::cfmakeraw(&mut raw) };
        if managed {
            raw.c_lflag |= libc::ISIG;
        }
        if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &raw) } == -1 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            tty,
            saved: Some(saved),
        })
    }

    pub(super) fn fd(&self) -> RawFd {
        self.tty.as_raw_fd()
    }

    pub(super) fn size(&self) -> io::Result<(usize, usize)> {
        let mut size = std::mem::MaybeUninit::<libc::winsize>::zeroed();
        if unsafe { libc::ioctl(self.fd(), libc::TIOCGWINSZ, size.as_mut_ptr()) } == -1 {
            return Err(io::Error::last_os_error());
        }
        let size = unsafe { size.assume_init() };
        Ok((size.ws_col.into(), size.ws_row.into()))
    }

    pub(super) fn read(&mut self, decoder: &mut Decoder) -> io::Result<()> {
        let mut bytes = [0; 8192];
        match self.tty.read(&mut bytes) {
            Ok(0) => decoder.eof = true,
            Ok(n) => decoder.bytes.extend_from_slice(&bytes[..n]),
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                ) => {}
            Err(err) => return Err(err),
        }
        Ok(())
    }

    pub(super) fn write(&mut self, text: &[u8], sent: &mut usize) -> io::Result<()> {
        while *sent < text.len() {
            match self.tty.write(&text[*sent..]) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(n) => *sent += n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => return Ok(()),
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }

    pub(super) fn finish(&mut self, text: &[u8], sent: &mut usize) -> io::Result<()> {
        let deadline = Instant::now() + Duration::from_millis(200);
        while *sent < text.len() {
            self.write(text, sent)?;
            if *sent == text.len() {
                break;
            }
            let left = deadline
                .saturating_duration_since(Instant::now())
                .as_millis();
            if left == 0 {
                return Err(io::ErrorKind::TimedOut.into());
            }
            let mut fd = libc::pollfd {
                fd: self.fd(),
                events: libc::POLLOUT,
                revents: 0,
            };
            let result = unsafe { libc::poll(&mut fd, 1, left as _) };
            if result == -1 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    }

    pub(super) fn restore(&mut self) -> io::Result<()> {
        if let Some(saved) = &self.saved {
            if unsafe { libc::tcsetattr(self.fd(), libc::TCSANOW, saved) } == -1 {
                return Err(io::Error::last_os_error());
            }
            self.saved = None;
        }
        Ok(())
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.restore();
    }
}

const LIMIT: usize = 12_000;
const PASTE_END: &[u8] = b"\x1b[201~";

#[derive(Default)]
pub(super) struct Decoder {
    bytes: Vec<u8>,
    consumed: usize,
    paste: Option<Vec<u8>>,
    eof: bool,
    escape: Option<Instant>,
}

pub(super) enum Key {
    Enter,
    Steer,
    Newline,
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    Backspace,
    Delete,
    Tab,
    KillStart,
    KillEnd,
    Cancel,
    Eof,
    Closed,
    Scroll(i32, bool),
    Select(Mouse, usize, usize),
    Text(String),
    Ignore,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mouse {
    Down,
    Drag,
    Up,
}

impl Decoder {
    pub(super) fn deadline(&self) -> Option<Instant> {
        self.escape
    }

    pub(super) fn take(&mut self, now: Instant) -> Option<Key> {
        if self.consumed == self.bytes.len() {
            self.bytes.clear();
            self.consumed = 0;
            self.escape = None;
            return std::mem::take(&mut self.eof).then_some(Key::Closed);
        }
        let input = &self.bytes[self.consumed..];
        if let Some(paste) = &mut self.paste {
            if let Some(end) = input
                .windows(PASTE_END.len())
                .position(|part| part == PASTE_END)
            {
                let mut text = self.paste.take().unwrap();
                let room = (LIMIT + 1).saturating_sub(text.len());
                text.extend_from_slice(&input[..end.min(room)]);
                self.consumed += end + PASTE_END.len();
                if text.len() > LIMIT {
                    return Some(Key::Ignore);
                }
                let text = String::from_utf8_lossy(&text);
                let text = text.replace("\r\n", "\n").replace('\r', "\n");
                return Some(Key::Text(super::style::printable(&text).into_owned()));
            }
            let keep = (1..PASTE_END.len())
                .rev()
                .find(|&n| input.ends_with(&PASTE_END[..n]))
                .unwrap_or(0);
            let consumed = input.len() - keep;
            let room = (LIMIT + 1).saturating_sub(paste.len());
            paste.extend_from_slice(&input[..consumed.min(room)]);
            self.bytes.drain(..self.consumed + consumed);
            self.consumed = 0;
            return std::mem::take(&mut self.eof).then_some(Key::Closed);
        }
        let event = if input[0] != 0x1b {
            self.escape = None;
            plain(input, self.eof)
        } else if let Some(event) = escape(input) {
            self.escape = None;
            Some(event)
        } else {
            let deadline = *self.escape.get_or_insert(now + Duration::from_millis(40));
            if now < deadline && !self.eof {
                None
            } else {
                self.escape = None;
                Some((input.len(), Key::Ignore))
            }
        };
        let Some((len, event)) = event else {
            if self.consumed != 0 {
                self.bytes.drain(..self.consumed);
                self.consumed = 0;
            }
            return None;
        };
        if &input[..len] == b"\x1b[200~" {
            self.paste = Some(Vec::new());
        }
        self.consumed += len;
        Some(event)
    }
}

fn plain(input: &[u8], eof: bool) -> Option<(usize, Key)> {
    use Key::*;
    let key = match input[0] {
        b'\r' | b'\n' => Enter,
        b'\t' => Tab,
        1 => Home,
        3 => Cancel,
        4 => Eof,
        5 => End,
        8 | 127 => Backspace,
        11 => KillEnd,
        21 => KillStart,
        0..=31 => Ignore,
        first => {
            let n = match first {
                0..=127 => 1,
                194..=223 => 2,
                224..=239 => 3,
                240..=244 => 4,
                _ => return Some((1, Ignore)),
            };
            if input.len() < n {
                return eof.then_some((input.len(), Ignore));
            }
            let Ok(text) = std::str::from_utf8(&input[..n]) else {
                return Some((1, Ignore));
            };
            return Some((
                n,
                if text.starts_with(char::is_control) {
                    Ignore
                } else {
                    Text(text.into())
                },
            ));
        }
    };
    Some((1, key))
}

fn escape(input: &[u8]) -> Option<(usize, Key)> {
    use Key::*;
    match *input.get(1)? {
        b'\r' | b'\n' => return Some((2, Newline)),
        b'[' | b'O' => {}
        b']' | b'_' | b'P' => {
            let end = input[2..].iter().position(|&b| b == 7).map(|i| i + 3);
            let st = input
                .windows(2)
                .skip(1)
                .position(|b| b == b"\x1b\\")
                .map(|i| i + 3);
            return end
                .or(st)
                .or((input.len() > 256).then_some(input.len()))
                .map(|n| (n, Ignore));
        }
        _ => return plain(&input[1..], false).map(|(n, _)| (1 + n, Ignore)),
    }
    let Some(last) = input[2..]
        .iter()
        .position(|b| (0x40..=0x7e).contains(b))
        .map(|i| i + 2)
    else {
        return (input.len() > 64).then_some((input.len(), Ignore));
    };
    let params = std::str::from_utf8(&input[2..last]).unwrap_or("");
    let key = match input[last] {
        b'A' => Up,
        b'B' => Down,
        b'C' => Right,
        b'D' => Left,
        b'H' => Home,
        b'F' => End,
        b'~' => match params.split(';').next().unwrap_or("") {
            "1" | "7" => Home,
            "3" => Delete,
            "4" | "8" => End,
            "5" => Scroll(-1, true),
            "6" => Scroll(1, true),
            _ => Ignore,
        },
        b'u' => {
            let mut fields = params.split(';');
            let code = fields
                .next()
                .and_then(|part| part.split(':').next())
                .and_then(|part| part.parse::<u32>().ok());
            let modifier = fields.next().unwrap_or("1");
            let mut mods = modifier.split(':');
            let bits = mods
                .next()
                .and_then(|n| n.parse::<u32>().ok())
                .unwrap_or(1)
                .saturating_sub(1);
            if mods.next() == Some("3") {
                Ignore
            } else {
                match (code, bits) {
                    (Some(13 | 10), bits) if bits & 8 != 0 => Steer,
                    (Some(13 | 10), bits) if bits & 3 != 0 => Newline,
                    (Some(13 | 10), 0) => Enter,
                    (Some(9), 0 | 1) => Tab,
                    (Some(127 | 8), 0) => Backspace,
                    (Some(99 | 67), 4 | 5) => Cancel,
                    (Some(100 | 68), 4 | 5) => Eof,
                    (Some(97 | 65), 4 | 5) => Home,
                    (Some(101 | 69), 4 | 5) => End,
                    (Some(117 | 85), 4 | 5) => KillStart,
                    (Some(107 | 75), 4 | 5) => KillEnd,
                    (Some(code), 0 | 1) => char::from_u32(code)
                        .filter(|c| !c.is_control() && !(0xe000..=0xf8ff).contains(&code))
                        .map(|c| Text(c.to_string()))
                        .unwrap_or(Ignore),
                    _ => Ignore,
                }
            }
        }
        fin @ (b'M' | b'm') if params.starts_with('<') => {
            let mut fields = params[1..].split(';').map(str::parse::<usize>);
            match (fields.next(), fields.next(), fields.next(), fields.next()) {
                (Some(Ok(button)), Some(Ok(column)), Some(Ok(row)), None) => {
                    match (button & !28, fin) {
                        (0 | 32, b'm') => Select(Mouse::Up, column, row),
                        (0, b'M') => Select(Mouse::Down, column, row),
                        (32, b'M') => Select(Mouse::Drag, column, row),
                        (64, b'M') => Scroll(-1, false),
                        (65, b'M') => Scroll(1, false),
                        _ => Ignore,
                    }
                }
                _ => Ignore,
            }
        }
        _ => Ignore,
    };
    Some((last + 1, key))
}

#[derive(Default)]
pub(super) struct Composer {
    pub(super) text: String,
    pub(super) cursor: usize,
    history: Vec<String>,
    recalled: usize,
    unsent: String,
    goal: Option<usize>,
}

impl Composer {
    pub(super) fn clear(&mut self) {
        self.text.clear();
        self.cursor = 0;
        self.recalled = self.history.len();
        self.unsent.clear();
        self.goal = None;
    }

    pub(super) fn submit(&mut self) -> String {
        let text = std::mem::take(&mut self.text);
        if !text.trim().is_empty() && self.history.last() != Some(&text) {
            if self.history.len() == 64 {
                self.history.remove(0);
            }
            self.history.push(text.clone());
        }
        self.clear();
        text
    }

    fn replace(&mut self, first: usize, last: usize, text: &str) {
        if self.text.len() + text.len() - (last - first) > LIMIT {
            return;
        }
        self.text.replace_range(first..last, text);
        self.cursor = first + text.len();
        if self.cursor < self.text.len() {
            if let Some((at, g)) = self
                .text
                .grapheme_indices(true)
                .find(|(at, g)| *at < self.cursor && *at + g.len() > self.cursor)
            {
                self.cursor = at + g.len();
            }
        }
        self.recalled = self.history.len();
    }

    pub(super) fn edit(&mut self, key: Key) {
        use Key::*;
        let cursor = self.cursor;
        let start = self.text[..cursor].rfind('\n').map_or(0, |n| n + 1);
        let end = self.text[cursor..]
            .find('\n')
            .map_or(self.text.len(), |n| cursor + n);
        if !matches!(key, Up | Down) {
            self.goal = None;
        }
        match key {
            Text(text) => self.replace(cursor, cursor, &text),
            Newline => self.replace(cursor, cursor, "\n"),
            Left | Backspace => {
                let first = self.text[..cursor]
                    .grapheme_indices(true)
                    .next_back()
                    .map_or(cursor, |(at, _)| at);
                if matches!(key, Left) {
                    self.cursor = first;
                } else {
                    self.replace(first, cursor, "");
                }
            }
            Right | Delete => {
                let last = self.text[cursor..]
                    .graphemes(true)
                    .next()
                    .map_or(cursor, |g| cursor + g.len());
                if matches!(key, Right) {
                    self.cursor = last;
                } else {
                    self.replace(cursor, last, "");
                }
            }
            Home => self.cursor = start,
            End => self.cursor = end,
            KillStart => self.replace(start, cursor, ""),
            KillEnd => self.replace(cursor, end, ""),
            Up | Down if !self.text.contains('\n') || self.recalled < self.history.len() => {
                if self.history.is_empty() {
                    return;
                }
                if self.recalled == self.history.len() {
                    self.unsent.clone_from(&self.text);
                }
                self.recalled = if matches!(key, Up) {
                    self.recalled.saturating_sub(1)
                } else {
                    (self.recalled + 1).min(self.history.len())
                };
                self.text
                    .clone_from(self.history.get(self.recalled).unwrap_or(&self.unsent));
                self.cursor = self.text.len();
            }
            Up | Down => {
                let goal = *self
                    .goal
                    .get_or_insert_with(|| self.text[start..cursor].graphemes(true).count());
                let range = if matches!(key, Up) && start > 0 {
                    self.text[..start - 1].rfind('\n').map_or(0, |n| n + 1)..start - 1
                } else if matches!(key, Down) && end < self.text.len() {
                    end + 1
                        ..self.text[end + 1..]
                            .find('\n')
                            .map_or(self.text.len(), |n| end + 1 + n)
                } else {
                    return;
                };
                self.cursor = self.text[range.clone()]
                    .grapheme_indices(true)
                    .nth(goal)
                    .map_or(range.end, |(n, _)| range.start + n);
            }
            _ => {}
        }
    }

    pub(super) fn complete(&mut self, name: &str) {
        self.replace(0, self.text.len(), &format!("{name} "));
    }
}
