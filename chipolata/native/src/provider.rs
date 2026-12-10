mod process;
mod session;
#[cfg(test)]
mod tests;
mod usage;

use process::{Config, PROFILE, io_failure};
use serde_json::Value;
use std::fmt;
use std::io::{Read, Write};
use std::net::Shutdown;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::net::UnixStream;
use std::panic::Location;
use std::path::Path;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, SyncSender},
};
use std::thread::{self, JoinHandle};
use std::time::Duration;
pub use usage::Meter;

const LINE: usize = 1024 * 1024;
const PAYLOAD: usize = 24_000;
const RECONNECT: &str = "Use /auth to start a new ChatGPT connection.";
type WireResult<T> = std::result::Result<T, Failure>;

#[derive(Clone, Debug)]
pub struct Failure {
    pub code: &'static str,
    pub reason: String,
    pub next: &'static str,
    /// The check that refused a Codex message, for the log line a protocol failure writes.
    at: Option<&'static Location<'static>>,
}
impl Failure {
    fn new(code: &'static str, reason: impl Into<String>, next: &'static str) -> Self {
        Self {
            code,
            reason: reason.into(),
            next,
            at: None,
        }
    }
    #[track_caller]
    fn protocol() -> Self {
        Self {
            at: Some(Location::caller()),
            ..Self::new(
                "codex-protocol",
                "Codex returned an invalid app-server message",
                RECONNECT,
            )
        }
    }
}
impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}. {}", self.reason, self.next)
    }
}
impl std::error::Error for Failure {}

pub struct TurnRequest {
    pub prompt: String,
    pub instructions: String,
    pub history: Option<String>,
    pub project_rules: Vec<Value>,
    pub tools: Vec<Value>,
}

pub enum Event {
    AuthUrl(String),
    SignedIn,
    Admitted,
    Settings {
        model: String,
    },
    Text {
        delta: String,
        item_id: String,
    },
    Usage(Meter),
    Tool {
        call: u64,
        name: String,
        arguments: Value,
    },
    Steered,
    SteerFailed(Failure),
    Completed,
    Failed(Failure),
}

enum Action {
    Login(bool),
    Admit,
    Turn(TurnRequest),
    Steer(String),
    Reply {
        call: u64,
        text: String,
        success: bool,
    },
    Interrupt,
}

#[derive(Default)]
struct Shared {
    signed_in: AtomicBool,
    events: Mutex<Events>,
}
#[derive(Default)]
struct Events {
    queue: Vec<Event>,
    bytes: usize,
}

pub struct Provider {
    shared: Arc<Shared>,
    actions: SyncSender<Action>,
    wake: UnixStream,
    worker: Option<JoinHandle<()>>,
}

pub fn has_saved_subscription(home: &Path) -> bool {
    home.join(PROFILE).join("auth.json").is_file()
}

impl Provider {
    pub fn open(
        workspace: &Path,
        libexec: &Path,
        home: &Path,
        model: Option<&str>,
    ) -> crate::Result<Self> {
        Self::start(Config {
            workspace: workspace.into(),
            libexec: libexec.into(),
            home: home.into(),
            model: model.map(|m| m.strip_prefix("openai-codex/").unwrap_or(m).to_owned()),
            turn_budget: Duration::from_secs(if model.is_some() { 240 } else { 120 }),
            log: protocol_log(home),
        })
    }

    fn start(config: Config) -> crate::Result<Self> {
        let (wake, worker_wake) =
            UnixStream::pair().map_err(|e| io_failure("Creating the Codex wake socket", e))?;
        for fd in [&wake, &worker_wake] {
            fd.set_nonblocking(true)
                .map_err(|e| io_failure("Configuring the Codex wake socket", e))?;
        }
        let (actions, receiver) = mpsc::sync_channel(16);
        let shared = Arc::new(Shared::default());
        let state = Arc::clone(&shared);
        let worker = thread::Builder::new()
            .name("chipolata-codex".into())
            .spawn(move || session::run(config, worker_wake, receiver, state))
            .map_err(|e| io_failure("Starting the Codex I/O worker", e))?;
        Ok(Self {
            shared,
            actions,
            wake,
            worker: Some(worker),
        })
    }

    pub fn signed_in(&self) -> bool {
        self.shared.signed_in.load(Ordering::Acquire)
    }
    pub fn wake_fd(&self) -> RawFd {
        self.wake.as_raw_fd()
    }

    pub fn take_events(&mut self) -> Vec<Event> {
        drain(&self.wake);
        std::mem::take(&mut *self.shared.events.lock().expect("provider events")).queue
    }

    fn send(&self, action: Action) -> crate::Result<()> {
        self.actions.try_send(action).map_err(|error| match error {
            mpsc::TrySendError::Full(_) => Failure::new(
                "codex-busy",
                "The Codex request queue is full",
                "Wait for the active request or cancel it.",
            ),
            mpsc::TrySendError::Disconnected(_) => {
                Failure::new("codex-closed", "The Codex connection closed", RECONNECT)
            }
        })?;
        notify(&self.wake);
        Ok(())
    }

    pub fn login(&mut self, interactive: bool) -> crate::Result<()> {
        self.send(Action::Login(interactive))
    }
    pub fn admit_cook(&mut self) -> crate::Result<()> {
        self.send(Action::Admit)
    }
    pub fn turn(&mut self, request: TurnRequest) -> crate::Result<()> {
        if request.prompt.len() + request.instructions.len() > LINE
            || serde_json::to_vec(&request.tools)?.len()
                + serde_json::to_vec(&request.project_rules)?.len()
                > LINE
            || request.history.as_ref().is_some_and(|s| s.len() > 65536)
        {
            return Err(Failure::new(
                "codex-context",
                "The Codex request exceeded the context size limit",
                "Start a new conversation with a shorter request.",
            )
            .into());
        }
        self.send(Action::Turn(request))
    }
    pub fn steer(&mut self, text: &str) -> crate::Result<()> {
        if text.len() > LINE / 8 {
            return Err(Failure::new(
                "steer-too-large",
                "The steering message is too large",
                "Shorten your draft and retry.",
            )
            .into());
        }
        self.send(Action::Steer(text.into()))
    }
    pub fn reply(&mut self, call: u64, text: &str, success: bool) -> crate::Result<()> {
        if text.len() > PAYLOAD {
            return Err(Failure::new(
                "tool-output-too-large",
                "The tool result exceeds the payload limit",
                "Use a narrower operation.",
            )
            .into());
        }
        self.send(Action::Reply {
            call,
            text: text.into(),
            success,
        })
    }
    pub fn interrupt(&mut self) -> crate::Result<()> {
        self.send(Action::Interrupt)
    }

    pub fn close(&mut self) {
        if let Some(worker) = self.worker.take() {
            let _ = self.wake.shutdown(Shutdown::Both);
            let _ = worker.join();
        }
    }
}
impl Drop for Provider {
    fn drop(&mut self) {
        self.close();
    }
}

fn notify(mut wake: &UnixStream) {
    loop {
        match wake.write(&[1]) {
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            _ => break,
        }
    }
}
fn drain(mut wake: &UnixStream) -> bool {
    let mut bytes = [0; 256];
    loop {
        match wake.read(&mut bytes) {
            Ok(0) => return false,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return true,
            Err(e) if e.kind() != std::io::ErrorKind::Interrupted => return false,
            _ => (),
        }
    }
}
fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty() && s.len() <= 128)
}

/// Where a protocol failure is recorded: a file, because a full-screen pane draws over stderr. Appends, so every
/// pane on the Mac shares one log the chef can read after the pane is gone.
fn protocol_log(home: &Path) -> Box<dyn std::io::Write + Send> {
    let dir = home.join("Library/Logs/Chipolata");
    let file = std::fs::create_dir_all(&dir).and_then(|()| {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("codex-protocol.log"))
    });
    match file {
        Ok(file) => Box::new(file),
        Err(_) => Box::new(std::io::sink()),
    }
}
