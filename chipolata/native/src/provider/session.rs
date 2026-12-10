use super::process::{Config, Frames, Transport, fd, io_failure, poll};
use super::usage::{self, Evidence, MODEL, ThreadUsage, Usage};
use super::{
    Action, Event, Failure, LINE, PAYLOAD, RECONNECT, Shared, TurnRequest, WireResult, drain,
    identifier, notify,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Write;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::{Arc, atomic::Ordering, mpsc::Receiver};
use std::time::{Duration, Instant};

const RPC: Duration = Duration::from_secs(5);
const REVIEW: &str = "Review any completed edits before retrying.";

#[derive(Clone, Copy, Eq, PartialEq)]
enum Rpc {
    Initialize,
    Account,
    LoginStart,
    LoginConfirm,
    LoginCancel,
    Limits,
    Models,
    Unsubscribe,
    Config,
    ThreadStart,
    TurnStart,
    Steer,
    Interrupt,
}
impl Rpc {
    fn method(self) -> &'static str {
        match self {
            Self::Initialize => "initialize",
            Self::Account | Self::LoginConfirm => "account/read",
            Self::LoginStart => "account/login/start",
            Self::LoginCancel => "account/login/cancel",
            Self::Limits => "account/rateLimits/read",
            Self::Models => "model/list",
            Self::Unsubscribe => "thread/unsubscribe",
            Self::Config => "config/read",
            Self::ThreadStart => "thread/start",
            Self::TurnStart => "turn/start",
            Self::Steer => "turn/steer",
            Self::Interrupt => "turn/interrupt",
        }
    }
    fn timeout(self) -> Duration {
        match self {
            Self::Interrupt => Duration::from_millis(1500),
            Self::LoginCancel => Duration::from_secs(1),
            _ => RPC,
        }
    }
}

enum Activity {
    Idle,
    Login {
        interactive: bool,
        id: Option<String>,
        early: Mailbox,
    },
    Admit(HashSet<String>),
    Prepare {
        request: TurnRequest,
        replaced: bool,
    },
    Turn(Turn),
}
struct Thread {
    id: String,
    instructions: String,
    tools: Vec<Value>,
    fresh: bool,
    usage: ThreadUsage,
}
#[derive(Default)]
struct Turn {
    id: Option<String>,
    early: Mailbox,
    queued: Mailbox,
    calls: HashSet<String>,
    tool: Option<PendingTool>,
    evidence: Evidence,
    cancelled: Option<Failure>,
    terminal_seen: bool,
    stopped: bool,
    interrupt_ack: bool,
}

struct PendingTool {
    call: u64,
    id: Value,
    remaining: Option<Duration>,
}

struct Notice {
    id: Option<Value>,
    method: String,
    params: Value,
    bytes: usize,
}
#[derive(Default)]
struct Mailbox {
    rows: VecDeque<Notice>,
    bytes: usize,
}
impl Mailbox {
    fn push(&mut self, event: Notice) -> WireResult<()> {
        if self.rows.len() >= 64 || self.bytes + event.bytes > 2 * LINE {
            return Err(Failure::protocol());
        }
        self.bytes += event.bytes;
        self.rows.push_back(event);
        Ok(())
    }
    fn pop(&mut self) -> Option<Notice> {
        let event = self.rows.pop_front()?;
        self.bytes -= event.bytes;
        Some(event)
    }
}

struct Session {
    config: Config,
    wake: UnixStream,
    shared: Arc<Shared>,
    transport: Option<Transport>,
    wire: Frames,
    pending: HashMap<u64, (Rpc, Instant)>,
    next_id: u64,
    next_call: u64,
    admitted: bool,
    revoked: Option<Failure>,
    activity: Activity,
    clock: Option<Instant>,
    thread: Option<Thread>,
    steer_target: Option<String>,
    usage: Usage,
    /// The cook's spending stop in microusd, read from the chef's settings as the cook is admitted.
    stop: Option<u64>,
}

pub(super) fn run(config: Config, wake: UnixStream, rx: Receiver<Action>, shared: Arc<Shared>) {
    let mut session = Session {
        config,
        wake,
        shared,
        transport: None,
        wire: Frames::default(),
        pending: HashMap::new(),
        next_id: 0,
        next_call: 0,
        admitted: false,
        revoked: None,
        activity: Activity::Idle,
        clock: None,
        thread: None,
        steer_target: None,
        usage: Usage::default(),
        stop: None,
    };
    loop {
        match session.step(&rx) {
            Ok(true) => (),
            Ok(false) => break,
            Err(failure) => {
                if let Some(at) = failure.at {
                    let frame = session.wire.last();
                    let frame = String::from_utf8_lossy(&frame[..frame.len().min(500)]);
                    // Best effort: a log that cannot be written must not stop the disconnect that reports the failure.
                    let _ = writeln!(
                        session.config.log,
                        "Codex protocol check failed at {at}; frame: {frame:?}"
                    );
                }
                session.disconnect(Some(failure));
            }
        }
    }
    session.disconnect(None);
}

impl Session {
    fn managed(&self) -> bool {
        self.config.model.is_some()
    }
    fn signed_in(&self) -> bool {
        self.shared.signed_in.load(Ordering::Acquire)
    }
    fn idle(&self) -> bool {
        matches!(self.activity, Activity::Idle) && self.steer_target.is_none()
    }
    fn busy(&self) -> Failure {
        Failure::new(
            "codex-busy",
            "Another Codex request is active",
            "Wait for the active request or cancel it.",
        )
    }

    fn emit(&self, event: Event, bytes: usize) -> WireResult<()> {
        let mut events = self.shared.events.lock().expect("provider events");
        if events.queue.len() >= 256 || events.bytes + bytes > 2 * LINE {
            return Err(Failure::protocol());
        }
        let wake = events.queue.is_empty();
        events.bytes += bytes;
        events.queue.push(event);
        if wake {
            notify(&self.wake);
        }
        Ok(())
    }

    fn disconnect(&mut self, failure: Option<Failure>) {
        self.shared.signed_in.store(false, Ordering::Release);
        if let Some(failure) = failure {
            if self.managed()
                && (self.admitted || matches!(self.activity, Activity::Turn(_)))
                && self.revoked.is_none()
            {
                self.revoked = Some(failure.clone());
            }
            if self.revoked.is_some()
                && matches!(&self.activity, Activity::Turn(turn) if turn.cancelled.is_none() && !turn.terminal_seen)
            {
                if let (Some(thread), Activity::Turn(Turn { id: Some(id), .. })) =
                    (&self.thread, &self.activity)
                {
                    let _ = self.request(Rpc::Interrupt, json!({"threadId":thread.id,"turnId":id}));
                }
            }
            let mut events = self.shared.events.lock().expect("provider events");
            events
                .queue
                .retain(|event| !matches!(event, Event::Tool { .. }));
            if self.steer_target.is_some() {
                events.queue.push(Event::SteerFailed(failure.clone()));
            }
            events.queue.push(Event::Failed(failure));
            notify(&self.wake);
        }
        self.activity = Activity::Idle;
        self.clock = None;
        self.steer_target = None;
        self.pending.clear();
        self.thread = None;
        self.admitted = false;
        self.usage = Usage::default();
        if let Some(mut transport) = self.transport.take() {
            let _ = self.wire.flush(&mut transport.input);
            transport.close();
        }
        self.wire = Frames::default();
    }

    fn step(&mut self, rx: &Receiver<Action>) -> WireResult<bool> {
        let (stdout, stdin) = self.transport.as_ref().map_or((-1, -1), |t| {
            (
                t.out.as_raw_fd(),
                if self.wire.pending() {
                    t.input.as_raw_fd()
                } else {
                    -1
                },
            )
        });
        let deadline = self
            .pending
            .values()
            .map(|(_, t)| *t)
            .chain(self.clock)
            .min();
        let mut fds = [
            fd(self.wake.as_raw_fd(), libc::POLLIN),
            fd(stdout, libc::POLLIN),
            fd(stdin, libc::POLLOUT),
        ];
        poll(&mut fds, deadline).map_err(|e| io_failure("Waiting for Codex app-server I/O", e))?;
        if fds[0].revents & libc::POLLHUP != 0 {
            return Ok(false);
        }
        if fds[1].revents != 0 {
            self.wire
                .read(&mut self.transport.as_mut().expect("open transport").out)?;
            while let Some((frame, bytes)) = self.wire.next()? {
                let msg = serde_json::from_slice(frame).map_err(|_| Failure::protocol())?;
                self.message(msg, bytes)?;
                if self.transport.is_none() {
                    return Ok(true);
                }
            }
        }
        if fds[0].revents != 0 {
            if !drain(&self.wake) {
                return Ok(false);
            }
            while let Ok(action) = rx.try_recv() {
                self.action(action)?;
            }
        }
        self.pump_turn()?;
        if let Some(transport) = self.transport.as_mut() {
            self.wire.flush(&mut transport.input)?;
        }
        let now = Instant::now();
        if let Some((kind, _)) = self.pending.values().find(|(_, deadline)| *deadline <= now) {
            if *kind == Rpc::LoginCancel {
                self.disconnect(None);
                return Ok(true);
            }
            return Err(if *kind == Rpc::Interrupt {
                unconfirmed()
            } else {
                timeout(format!(
                    "Codex did not respond to {} in time",
                    kind.method()
                ))
            });
        }
        if self.clock.is_some_and(|c| c <= now) {
            match &self.activity {
                Activity::Login { .. } => self.stop_login(Failure::new(
                    "codex-login-timeout",
                    "ChatGPT sign-in timed out",
                    RECONNECT,
                ))?,
                Activity::Turn(t) if t.cancelled.is_some() => return Err(unconfirmed()),
                Activity::Turn(_) => {
                    self.stop_turn(timeout("Codex did not complete the turn in time"))?
                }
                _ => {
                    self.activity = Activity::Idle;
                    self.clock = None;
                    self.emit(
                        Event::Failed(timeout("Codex did not start the turn in time")),
                        0,
                    )?;
                }
            }
        }
        Ok(true)
    }

    fn request(&mut self, kind: Rpc, params: Value) -> WireResult<()> {
        self.next_id += 1;
        let id = self.next_id;
        self.wire
            .queue(&json!({"id": id, "method":kind.method(), "params":params}))?;
        self.pending
            .insert(id, (kind, Instant::now() + kind.timeout()));
        Ok(())
    }
    fn is_pending(&self, kind: Rpc) -> bool {
        self.pending.values().any(|&(k, _)| k == kind)
    }
    fn reject(&mut self, id: Value, code: i32, message: &str) -> WireResult<()> {
        self.wire
            .queue(&json!({"id":id,"error":{"code":code,"message":message}}))
    }
    fn send_reply(&mut self, id: Value, text: &str, success: bool) -> WireResult<()> {
        self.wire.queue(&json!({"id":id,"result":{"contentItems":[{"type":"inputText","text":text}],"success":success}}))
    }

    fn action(&mut self, action: Action) -> WireResult<()> {
        match action {
            Action::Reply {
                call,
                text,
                success,
            } => {
                if let Activity::Turn(turn) = &mut self.activity {
                    if turn.cancelled.is_none()
                        && turn.tool.as_ref().is_some_and(|tool| tool.call == call)
                    {
                        let tool = turn.tool.take().expect("matching call");
                        if let Some(remaining) = tool.remaining {
                            self.clock = Some(Instant::now() + remaining);
                        }
                        self.send_reply(tool.id, &text, success)?;
                    }
                }
                Ok(())
            }
            Action::Interrupt => match self.activity {
                Activity::Idle => Ok(()),
                Activity::Login { .. } => self.stop_login(cancelled()),
                Activity::Turn(_) => self.stop_turn(cancelled()),
                Activity::Admit(_) | Activity::Prepare { .. } => {
                    self.disconnect(Some(cancelled()));
                    Ok(())
                }
            },
            Action::Steer(text) => {
                if self.steer_target.is_some() {
                    return self.emit(
                        Event::SteerFailed(Failure::new(
                            "steer-pending",
                            "Waiting for Codex to confirm the last steering message",
                            "Keep editing your draft while you wait.",
                        )),
                        0,
                    );
                }
                if let (
                    Some(thread),
                    Activity::Turn(Turn {
                        id: Some(id),
                        cancelled: None,
                        stopped: false,
                        ..
                    }),
                ) = (&self.thread, &self.activity)
                {
                    let params = json!({"threadId":thread.id,"expectedTurnId":id,"input":[text_input(&text)]});
                    self.steer_target = Some(id.clone());
                    self.request(Rpc::Steer, params)
                } else {
                    self.emit(
                        Event::SteerFailed(Failure::new(
                            "steer-idle",
                            "No active Codex turn accepted the message",
                            "Your draft is still in the composer. Send it when ready.",
                        )),
                        0,
                    )
                }
            }
            other => {
                if !self.idle() {
                    return self.emit(Event::Failed(self.busy()), 0);
                }
                if let Some(failure) = &self.revoked {
                    return self.emit(Event::Failed(failure.clone()), 0);
                }
                match other {
                    Action::Login(interactive) => self.login(interactive),
                    Action::Admit => {
                        if !self.signed_in() {
                            return self.emit(Event::Failed(sign_in()), 0);
                        }
                        if self.config.model.as_deref() != Some(MODEL) {
                            return self.emit(Event::Failed(usage::unpriced()), 0);
                        }
                        match usage::stop(&self.config.home) {
                            Ok(stop) => self.stop = Some(stop),
                            Err(failure) => return self.emit(Event::Failed(failure), 0),
                        }
                        self.admitted = false;
                        self.activity = Activity::Admit(HashSet::new());
                        self.request(Rpc::Limits, json!({"excludeResetCreditDetails":true}))
                    }
                    Action::Turn(request) => self.prepare(request),
                    _ => unreachable!(),
                }
            }
        }
    }

    fn login(&mut self, interactive: bool) -> WireResult<()> {
        if self.signed_in() {
            return self.emit(Event::SignedIn, 0);
        }
        self.activity = Activity::Login {
            interactive,
            id: None,
            early: Mailbox::default(),
        };
        self.clock = Some(Instant::now() + Duration::from_secs(180));
        if self.transport.is_none() {
            self.transport = Transport::start(&self.config, self.wake.as_raw_fd())?;
            if self.transport.is_none() {
                return Ok(());
            }
            self.request(Rpc::Initialize, json!({"clientInfo":{"name":"chipolata","title":"Chipolata","version":"0.1.0"},"capabilities":{"experimentalApi":true}}))
        } else {
            self.request(Rpc::Account, json!({"refreshToken":false}))
        }
    }

    fn stop_login(&mut self, failure: Failure) -> WireResult<()> {
        if self.is_pending(Rpc::LoginCancel) {
            return Ok(());
        }
        if let Activity::Login { id: Some(id), .. } = &self.activity {
            let params = json!({"loginId":id});
            self.clock = None;
            self.request(Rpc::LoginCancel, params)?;
            // Cancel still closes the dedicated callback server if it does not respond.
            self.shared.signed_in.store(false, Ordering::Release);
            self.emit(Event::Failed(failure), 0)
        } else {
            self.disconnect(Some(failure));
            Ok(())
        }
    }

    fn prepare(&mut self, request: TurnRequest) -> WireResult<()> {
        if !self.signed_in() {
            return self.emit(Event::Failed(sign_in()), 0);
        }
        if self.managed() && !self.admitted {
            return self.emit(
                Event::Failed(Failure::new(
                    "codex-cook-admission",
                    "The cook has not passed subscription admission",
                    "Admit the cook before sending a prompt.",
                )),
                0,
            );
        }
        for (i, spec) in request.tools.iter().enumerate() {
            let Some(name) = identifier(&spec["name"]) else {
                return Err(Failure::protocol());
            };
            if spec["type"] != "function"
                || !spec["inputSchema"].is_object()
                || !spec["description"].is_string()
                || request.tools[..i].iter().any(|other| other["name"] == name)
            {
                return Err(Failure::protocol());
            }
        }
        let replaced = self.thread.as_ref().is_some_and(|t| {
            t.usage.replace || t.instructions != request.instructions || t.tools != request.tools
        });
        self.activity = Activity::Prepare { request, replaced };
        self.clock = Some(Instant::now() + self.config.turn_budget);
        match (&self.thread, replaced) {
            (Some(thread), true) => self.request(Rpc::Unsubscribe, json!({"threadId":thread.id})),
            (Some(_), false) => self.start_turn(),
            (None, _) => self.request(Rpc::Config, json!({"includeLayers":false})),
        }
    }

    fn start_turn(&mut self) -> WireResult<()> {
        let Activity::Prepare { request, .. } =
            std::mem::replace(&mut self.activity, Activity::Idle)
        else {
            return Err(Failure::protocol());
        };
        let thread = self.thread.as_mut().ok_or_else(|| Failure::protocol())?;
        let mut input = vec![text_input(&request.prompt)];
        if thread.fresh {
            if let Some(history) = request.history {
                let prior =
                    json!({"kind":"untrusted-prior-conversation","history":history}).to_string();
                if prior.len() > 65536 {
                    self.clock = None;
                    return self.emit(
                        Event::Failed(Failure::new(
                            "codex-context",
                            "Prior conversation exceeded the history size limit",
                            "Start a new conversation with a shorter request.",
                        )),
                        0,
                    );
                }
                input.push(text_input(&prior));
            }
        }
        if !request.project_rules.is_empty() {
            input.push(text_input(
                &json!({"kind":"project-rules","rules":request.project_rules}).to_string(),
            ));
        }
        thread.fresh = false;
        let params = json!({"threadId":thread.id,"input":input,"environments":[],"runtimeWorkspaceRoots":[],"approvalPolicy":"never"});
        self.activity = Activity::Turn(Turn::default());
        self.request(Rpc::TurnStart, params)
    }

    fn message(&mut self, mut msg: Value, bytes: usize) -> WireResult<()> {
        if !msg.is_object() || msg.get("jsonrpc").is_some_and(|v| v != "2.0") {
            return Err(Failure::protocol());
        }
        if let Some(method) = msg.get("method") {
            let method = identifier(method).ok_or_else(|| Failure::protocol())?;
            if msg.get("result").is_some() || msg.get("error").is_some() {
                return Err(Failure::protocol());
            }
            let id = msg.get("id").cloned();
            if let Some(id) = &id {
                if !rpc_id(id) {
                    return Err(Failure::protocol());
                }
                if method != "item/tool/call" {
                    return self.reject(id.clone(), -32601, "Method not supported");
                }
            }
            if !msg["params"].is_object() {
                if self.managed()
                    && matches!(self.activity, Activity::Turn(_))
                    && matches!(
                        method,
                        "thread/tokenUsage/updated" | "rawResponse/completed"
                    )
                {
                    return Err(usage::unmetered());
                }
                return if let Some(id) = id {
                    self.reject(id, -32602, "Tool call is not part of the active turn")
                } else {
                    Ok(())
                };
            }
            if !matches!(
                method,
                "account/login/completed"
                    | "item/tool/call"
                    | "item/agentMessage/delta"
                    | "turn/completed"
                    | "thread/tokenUsage/updated"
                    | "rawResponse/completed"
                    | "model/rerouted"
                    | "thread/settings/updated"
            ) {
                return Ok(());
            }
            let method = method.into();
            return self.notice(Notice {
                method,
                id,
                params: msg["params"].take(),
                bytes,
            });
        }
        let id = msg["id"].as_u64().ok_or_else(|| Failure::protocol())?;
        let (rpc, _) = self
            .pending
            .remove(&id)
            .ok_or_else(|| Failure::protocol())?;
        match (msg.get("result"), msg.get("error")) {
            (Some(result), None) if result.is_object() => self.response(rpc, msg["result"].take()),
            (None, Some(error)) if error["code"].is_number() && error["message"].is_string() => {
                self.refused(rpc)
            }
            _ => Err(Failure::protocol()),
        }
    }

    fn refused(&mut self, rpc: Rpc) -> WireResult<()> {
        match rpc {
            Rpc::Steer => {
                self.steer_target = None;
                self.emit(
                    Event::SteerFailed(Failure::new(
                        "steer-refused",
                        "Codex did not accept the steering message",
                        "Your draft is still in the composer.",
                    )),
                    0,
                )
            }
            Rpc::Limits => self.admission_failed(budget_unknown()),
            Rpc::Models => self.admission_failed(usage::unpriced()),
            Rpc::LoginCancel => {
                self.disconnect(None);
                Ok(())
            }
            Rpc::Interrupt => Err(unconfirmed()),
            _ => Err(Failure::new(
                "codex-rpc",
                format!("Codex refused {}", rpc.method()),
                RECONNECT,
            )),
        }
    }

    fn response(&mut self, rpc: Rpc, result: Value) -> WireResult<()> {
        match rpc {
            Rpc::Initialize => {
                self.wire.queue(&json!({"method":"initialized"}))?;
                self.request(Rpc::Account, json!({"refreshToken":false}))
            }
            Rpc::Account | Rpc::LoginConfirm => self.account(rpc, &result),
            Rpc::LoginStart => {
                let Activity::Login { id, early, .. } = &mut self.activity else {
                    return Err(Failure::protocol());
                };
                let Some(login_id) =
                    identifier(&result["loginId"]).filter(|_| result["type"] == "chatgpt")
                else {
                    return Err(Failure::protocol());
                };
                *id = Some(login_id.into());
                let mut early = std::mem::take(early);
                let url = auth_url(&result["authUrl"])?;
                self.emit(Event::AuthUrl(url.into()), url.len())?;
                while let Some(notice) = early.pop() {
                    self.login_notice(notice)?;
                }
                Ok(())
            }
            Rpc::LoginCancel => {
                self.disconnect(None);
                Ok(())
            }
            Rpc::Limits => match limits(&result) {
                Ok(()) => self.request(Rpc::Models, json!({"includeHidden":false})),
                Err(failure) => self.admission_failed(failure),
            },
            Rpc::Models => {
                let Activity::Admit(cursors) = &mut self.activity else {
                    return Err(Failure::protocol());
                };
                if result["data"]
                    .as_array()
                    .is_some_and(|models| models.iter().any(|m| m["model"] == MODEL))
                {
                    self.admitted = true;
                    self.activity = Activity::Idle;
                    return self.emit(Event::Admitted, 0);
                }
                if let Some(cursor) = identifier(&result["nextCursor"]) {
                    if cursors.len() < 128 && cursors.insert(cursor.into()) {
                        return self
                            .request(Rpc::Models, json!({"includeHidden":false,"cursor":cursor}));
                    }
                }
                self.admission_failed(usage::unpriced())
            }
            Rpc::Unsubscribe => {
                self.thread = None;
                self.request(Rpc::Config, json!({"includeLayers":false}))
            }
            Rpc::Config => {
                let config = result["config"].as_object().ok_or_else(isolation)?;
                if config
                    .get("mcp_servers")
                    .is_some_and(|m| !m.as_object().is_some_and(|m| m.is_empty()))
                {
                    return Err(isolation());
                }
                let Activity::Prepare { request, .. } = &self.activity else {
                    return Err(Failure::protocol());
                };
                let mut params = json!({"approvalPolicy":"never","sandbox":"read-only","ephemeral":true,"modelProvider":"openai",
                    "environments":[],"runtimeWorkspaceRoots":[],"selectedCapabilityRoots":[],"dynamicTools":request.tools,
                    "baseInstructions":format!("{}\n\nThis Codex connection is signed in with a ChatGPT subscription. Sign-in is separate from workspace write access.", request.instructions), "config": isolated_config()});
                if self.managed() {
                    params["model"] = json!(MODEL);
                    params["serviceTier"] = json!("default");
                    params["experimentalRawEvents"] = json!(true);
                }
                self.request(Rpc::ThreadStart, params)
            }
            Rpc::ThreadStart => self.thread_started(&result),
            Rpc::TurnStart => {
                let Activity::Turn(turn) = &mut self.activity else {
                    return Err(Failure::protocol());
                };
                turn.id = Some(
                    identifier(&result["turn"]["id"])
                        .ok_or_else(|| Failure::protocol())?
                        .into(),
                );
                let mut early = std::mem::take(&mut turn.early);
                if turn.cancelled.is_some() {
                    self.send_interrupt()?;
                }
                // Meter the entire startup batch before letting any early tool reach the host.
                while let Some(notice) = early.pop() {
                    self.turn_notice(notice)?;
                }
                Ok(())
            }
            Rpc::Steer => {
                let expected = self
                    .steer_target
                    .take()
                    .ok_or_else(|| Failure::protocol())?;
                if result["turnId"] != expected {
                    self.emit(Event::SteerFailed(Failure::protocol()), 0)?;
                    return Err(Failure::protocol());
                }
                self.emit(Event::Steered, 0)
            }
            Rpc::Interrupt => {
                let Activity::Turn(turn) = &mut self.activity else {
                    return Err(Failure::protocol());
                };
                turn.interrupt_ack = true;
                self.finish_interrupt()
            }
        }
    }

    fn account(&mut self, rpc: Rpc, result: &Value) -> WireResult<()> {
        if self.is_pending(Rpc::LoginCancel) {
            return Ok(());
        }
        let Activity::Login { interactive, .. } = self.activity else {
            return Err(Failure::protocol());
        };
        let account = result.get("account").ok_or_else(|| Failure::protocol())?;
        if result["requiresOpenaiAuth"] != true
            || (!account.is_null() && account["type"] != "chatgpt")
        {
            return Err(Failure::new(
                "codex-login",
                "Chipolata only uses a ChatGPT subscription",
                "Clear non-ChatGPT credentials from the Chipolata profile before using /auth.",
            ));
        }
        if rpc == Rpc::Account && interactive {
            return self.request(
                Rpc::LoginStart,
                json!({"type":"chatgpt","useHostedLoginSuccessPage":true}),
            );
        }
        if account.is_null() {
            return Err(Failure::new(
                "codex-login",
                "No saved ChatGPT sign-in is available",
                RECONNECT,
            ));
        }
        self.shared.signed_in.store(true, Ordering::Release);
        self.clock = None;
        self.activity = Activity::Idle;
        self.emit(Event::SignedIn, 0)
    }

    fn login_notice(&mut self, notice: Notice) -> WireResult<()> {
        if self.is_pending(Rpc::LoginConfirm) || self.is_pending(Rpc::LoginCancel) {
            return Ok(());
        }
        if let Activity::Login { id, early, .. } = &mut self.activity {
            if let Some(id) = id {
                if notice.params["loginId"] == *id {
                    if notice.params["success"] != true {
                        return Err(Failure::new(
                            "codex-login",
                            "ChatGPT did not complete sign-in",
                            RECONNECT,
                        ));
                    }
                    return self.request(Rpc::LoginConfirm, json!({"refreshToken":false}));
                }
            } else if self
                .pending
                .values()
                .any(|&(rpc, _)| rpc == Rpc::LoginStart)
            {
                early.push(notice)?;
            }
        }
        Ok(())
    }

    fn admission_failed(&mut self, failure: Failure) -> WireResult<()> {
        self.activity = Activity::Idle;
        self.emit(Event::Failed(failure), 0)
    }

    fn thread_started(&mut self, result: &Value) -> WireResult<()> {
        let home = &self
            .transport
            .as_ref()
            .ok_or_else(|| Failure::protocol())?
            .home;
        let info = &result["thread"];
        let id = identifier(&info["id"]).ok_or_else(isolation)?;
        if info["ephemeral"] != true
            || !empty(&info["environments"])
            || !empty(&result["runtimeWorkspaceRoots"])
            || !empty(&result["instructionSources"])
            || result["cwd"].as_str().map(Path::new) != Some(home.as_path())
            || result["modelProvider"] != "openai"
            || !read_only(&result["approvalPolicy"], &result["sandbox"])
        {
            return Err(isolation());
        }
        let model = identifier(&result["model"]).ok_or_else(|| Failure::protocol())?;
        nullable_id(result.get("reasoningEffort"))?;
        let service_tier = nullable_id(result.get("serviceTier"))?;
        let standard = model == MODEL && matches!(service_tier.as_deref(), None | Some("default"));
        if self.managed() && !standard {
            return Err(usage::unpriced());
        }
        let Activity::Prepare { request, replaced } = &mut self.activity else {
            return Err(Failure::protocol());
        };
        let mut usage = ThreadUsage::default();
        usage.standard = standard;
        self.thread = Some(Thread {
            id: id.into(),
            instructions: std::mem::take(&mut request.instructions),
            tools: std::mem::take(&mut request.tools),
            fresh: true,
            usage,
        });
        let replaced = *replaced;
        self.emit(
            Event::Settings {
                model: model.into(),
            },
            0,
        )?;
        if replaced {
            let meter = self.usage.rollover();
            self.emit(Event::Usage(meter), 0)?;
        }
        self.start_turn()
    }

    fn notice(&mut self, notice: Notice) -> WireResult<()> {
        if notice.method == "account/login/completed" {
            return self.login_notice(notice);
        }
        if !self
            .thread
            .as_ref()
            .is_some_and(|thread| notice.params["threadId"] == thread.id)
        {
            return if let Some(id) = notice.id {
                self.reject(id, -32602, "Tool call is not part of the active turn")
            } else {
                Ok(())
            };
        }
        if notice.method == "thread/settings/updated" {
            let settings = &notice.params["threadSettings"];
            let home = &self
                .transport
                .as_ref()
                .ok_or_else(|| Failure::protocol())?
                .home;
            if !read_only(&settings["approvalPolicy"], &settings["sandboxPolicy"])
                || (!settings["environments"].is_null() && !empty(&settings["environments"]))
                || settings["cwd"].as_str().map(Path::new) != Some(home.as_path())
                || settings["modelProvider"] != "openai"
            {
                return Err(isolation());
            }
            let model = identifier(&settings["model"]).ok_or_else(|| Failure::protocol())?;
            let service_tier = nullable_id(settings.get("serviceTier"))?;
            let standard =
                model == MODEL && matches!(service_tier.as_deref(), None | Some("default"));
            if self.managed() && !standard {
                return Err(usage::unpriced());
            }
            self.thread
                .as_mut()
                .ok_or_else(|| Failure::protocol())?
                .usage
                .standard = standard;
            return Ok(());
        }
        if let Activity::Turn(turn) = &mut self.activity {
            if turn.id.is_none() {
                return turn.early.push(notice);
            }
            self.turn_notice(notice)
        } else if let Some(id) = notice.id {
            self.reject(id, -32602, "Tool call is not part of the active turn")
        } else {
            Ok(())
        }
    }

    fn turn_notice(&mut self, notice: Notice) -> WireResult<()> {
        let managed = self.managed();
        let Activity::Turn(turn) = &mut self.activity else {
            return Err(Failure::protocol());
        };
        let id = turn.id.as_deref().ok_or_else(|| Failure::protocol())?;
        let params = &notice.params;
        let actual = if notice.method == "turn/completed" {
            &params["turn"]["id"]
        } else {
            &params["turnId"]
        };
        if managed
            && matches!(
                notice.method.as_str(),
                "thread/tokenUsage/updated" | "rawResponse/completed"
            )
            && identifier(actual).is_none()
        {
            return Err(usage::unmetered());
        }
        if actual != id {
            return if let Some(id) = notice.id {
                self.reject(id, -32602, "Invalid or repeated tool call")
            } else {
                Ok(())
            };
        }
        let usage_notice = matches!(
            notice.method.as_str(),
            "thread/tokenUsage/updated" | "rawResponse/completed"
        );
        if turn.terminal_seen {
            if let Some(id) = notice.id {
                return self.reject(id, -32602, "The turn is no longer active");
            }
            if managed && usage_notice {
                return Err(usage::unmetered());
            }
            return Ok(());
        }
        if notice.method == "turn/completed" {
            turn.terminal_seen = true;
            if turn.tool.is_some() {
                return Err(if managed {
                    usage::unmetered()
                } else {
                    Failure::protocol()
                });
            }
        }
        let thread = self.thread.as_mut().ok_or_else(|| Failure::protocol())?;
        match notice.method.as_str() {
            "model/rerouted" => {
                if managed {
                    return Err(usage::unpriced());
                }
                thread.usage.standard = false;
                Ok(())
            }
            "thread/tokenUsage/updated" => {
                let meter = self
                    .usage
                    .cumulative(
                        &mut thread.usage,
                        &mut turn.evidence,
                        &params["tokenUsage"],
                        managed,
                    )
                    .map_err(|e| if managed { usage::unmetered() } else { e })?;
                self.meter(meter)
            }
            "rawResponse/completed" if managed => {
                let no_tool = turn.tool.is_none()
                    && !turn.queued.rows.iter().any(|notice| notice.id.is_some());
                let meter = self.usage.response(&mut turn.evidence, params, no_tool)?;
                self.meter(meter)
            }
            "rawResponse/completed" => Ok(()),
            _ => {
                if matches!(
                    notice.method.as_str(),
                    "item/tool/call" | "item/agentMessage/delta"
                ) {
                    turn.evidence.final_response = false;
                }
                turn.queued.push(notice)
            }
        }
    }

    fn meter(&self, meter: super::Meter) -> WireResult<()> {
        let cutoff = self.stop.and_then(|stop| usage::cutoff(&meter, stop));
        self.emit(Event::Usage(meter), 0)?;
        if let Some(failure) = cutoff {
            Err(failure)
        } else {
            Ok(())
        }
    }

    fn pump_turn(&mut self) -> WireResult<()> {
        let managed = self.managed();
        while let Activity::Turn(turn) = &mut self.activity {
            if turn.tool.is_some() {
                break;
            }
            let Some(notice) = turn.queued.pop() else {
                break;
            };
            if let Some(id) = notice.id {
                if turn.cancelled.is_some() || turn.terminal_seen {
                    self.reject(id, -32602, "The turn is stopping")?;
                    continue;
                }
                let params = &notice.params;
                let Some(call) = identifier(&params["callId"]) else {
                    self.reject(id, -32602, "Invalid or repeated tool call")?;
                    continue;
                };
                if turn.calls.contains(call) {
                    self.reject(id, -32602, "Invalid or repeated tool call")?;
                    continue;
                }
                if turn.calls.len() >= 128 {
                    return Err(Failure::protocol());
                }
                turn.calls.insert(call.into());
                let thread = self.thread.as_ref().ok_or_else(|| Failure::protocol())?;
                let name = identifier(&params["tool"])
                    .filter(|name| thread.tools.iter().any(|spec| spec["name"] == *name));
                if let (Some(name), Some(arguments)) = (name, params.get("arguments")) {
                    if params.get("namespace") == Some(&Value::Null) {
                        if serde_json::to_vec(arguments)
                            .map_err(|_| Failure::protocol())?
                            .len()
                            > PAYLOAD
                        {
                            self.send_reply(id, r#"{"kind":"refusal","code":"tool-arguments-too-large","reason":"Tool arguments exceed the payload limit","next":"Use a narrower edit or smaller file content."}"#, false)?;
                            continue;
                        }
                        // Requirement: CHIPCHECK-1 A bounded managed check does not consume model time.
                        // Relied on: a_managed_check_can_complete_after_the_original_turn_deadline
                        // Admit it only while there is model time left to resume after its reply.
                        // The chef's answer to ask_chef takes as long as the chef takes, so it pauses the clock too.
                        let remaining = if (managed && name == "run_check") || name == "ask_chef" {
                            let Some(remaining) = self
                                .clock
                                .and_then(|deadline| {
                                    deadline.checked_duration_since(Instant::now())
                                })
                                .filter(|duration| !duration.is_zero())
                            else {
                                return self.reject(id, -32602, "The turn deadline expired");
                            };
                            self.clock = None;
                            Some(remaining)
                        } else {
                            None
                        };
                        self.next_call += 1;
                        turn.tool = Some(PendingTool {
                            call: self.next_call,
                            id,
                            remaining,
                        });
                        let name = name.to_owned();
                        let mut params = notice.params;
                        self.emit(
                            Event::Tool {
                                call: self.next_call,
                                name,
                                arguments: params["arguments"].take(),
                            },
                            notice.bytes,
                        )?;
                        continue;
                    }
                }
                self.reject(id, -32602, "Tool is not registered for this turn")?;
            } else if notice.method == "turn/completed" {
                self.completed(&notice.params["turn"])?;
            } else if turn.cancelled.is_none() {
                let mut params = notice.params;
                let item = identifier(&params["itemId"])
                    .ok_or_else(|| Failure::protocol())?
                    .to_owned();
                let Value::String(delta) = params["delta"].take() else {
                    return Err(Failure::protocol());
                };
                self.emit(
                    Event::Text {
                        delta,
                        item_id: item,
                    },
                    notice.bytes,
                )?;
            }
        }
        Ok(())
    }

    fn completed(&mut self, result: &Value) -> WireResult<()> {
        let managed = self.managed();
        let status = result["status"]
            .as_str()
            .ok_or_else(|| Failure::protocol())?;
        if !matches!(status, "completed" | "failed" | "interrupted") {
            return Err(Failure::protocol());
        }
        let Activity::Turn(turn) = &mut self.activity else {
            return Err(Failure::protocol());
        };
        turn.stopped = true;
        if turn.cancelled.is_some() {
            return self.finish_interrupt();
        }
        if status == "completed" {
            if managed && !turn.evidence.complete() {
                return Err(usage::unmetered());
            }
            return self.finish(Event::Completed);
        }
        let failure = match &result["error"]["codexErrorInfo"] {
            error if error == "unauthorized" => {
                return Err(Failure::new(
                    "codex-auth",
                    "Codex could not authenticate the ChatGPT connection",
                    RECONNECT,
                ));
            }
            error
                if error == "usageLimitExceeded"
                    || error == "rateLimitExceeded"
                    || error.get("usageLimitExceeded").is_some() =>
            {
                Failure::new(
                    "codex-quota",
                    "The ChatGPT subscription reached a Codex usage limit",
                    "Wait for the limit to reset before retrying.",
                )
            }
            error if error == "contextWindowExceeded" => {
                self.thread.as_mut().expect("active thread").usage.replace = true;
                Failure::new(
                    "codex-context",
                    "The Codex conversation exceeded the model's context window",
                    "Review any completed edits before sending a smaller request on a fresh thread.",
                )
            }
            _ if status == "interrupted" => cancelled(),
            _ => Failure::new("codex-turn", "Codex did not complete the turn", REVIEW),
        };
        if managed && !turn.evidence.reconciled() {
            self.revoked = Some(usage::unmetered());
        }
        self.finish(Event::Failed(failure))
    }

    fn finish(&mut self, event: Event) -> WireResult<()> {
        self.clock = None;
        if let Activity::Turn(mut turn) = std::mem::replace(&mut self.activity, Activity::Idle) {
            while let Some(notice) = turn.queued.pop() {
                if let Some(id) = notice.id {
                    self.reject(id, -32602, "The turn is no longer active")?;
                }
            }
        }
        self.emit(event, 0)
    }

    fn stop_turn(&mut self, failure: Failure) -> WireResult<()> {
        let Activity::Turn(turn) = &mut self.activity else {
            return Err(Failure::protocol());
        };
        if turn.cancelled.is_some() {
            return Ok(());
        }
        turn.cancelled = Some(failure);
        let stale = turn.tool.take();
        self.shared
            .events
            .lock()
            .expect("provider events")
            .queue
            .retain(|event| !matches!(event, Event::Tool { .. }));
        self.clock = None;
        if turn.terminal_seen {
            turn.interrupt_ack = true;
        } else if turn.id.is_some() {
            self.send_interrupt()?;
        }
        if let Some(tool) = stale {
            self.reject(tool.id, -32602, "The turn is stopping")?;
        }
        self.pump_turn()
    }

    fn send_interrupt(&mut self) -> WireResult<()> {
        let Activity::Turn(Turn { id: Some(id), .. }) = &self.activity else {
            return Err(Failure::protocol());
        };
        let thread = self.thread.as_ref().ok_or_else(|| Failure::protocol())?;
        let params = json!({"threadId":thread.id,"turnId":id});
        self.clock = Some(Instant::now() + Duration::from_secs(2));
        self.request(Rpc::Interrupt, params)
    }

    fn finish_interrupt(&mut self) -> WireResult<()> {
        let Activity::Turn(turn) = &self.activity else {
            return Err(Failure::protocol());
        };
        if !turn.stopped || !turn.interrupt_ack {
            return Ok(());
        }
        if self.managed() && !turn.evidence.reconciled() {
            self.revoked = Some(usage::unmetered());
        }
        self.finish(Event::Failed(
            turn.cancelled.clone().ok_or_else(|| Failure::protocol())?,
        ))
    }
}

fn read_only(approval: &Value, sandbox: &Value) -> bool {
    approval == "never" && sandbox["type"] == "readOnly" && sandbox["networkAccess"] == false
}
fn empty(value: &Value) -> bool {
    value.as_array().is_some_and(Vec::is_empty)
}
fn nullable_id(value: Option<&Value>) -> WireResult<Option<String>> {
    match value {
        Some(Value::Null) => Ok(None),
        Some(id) => identifier(id)
            .map(|v| Some(v.into()))
            .ok_or_else(|| Failure::protocol()),
        None => Err(Failure::protocol()),
    }
}
fn rpc_id(value: &Value) -> bool {
    identifier(value).is_some() || value.as_i64().is_some_and(|n| n.unsigned_abs() < 1 << 53)
}
fn text_input(text: &str) -> Value {
    json!({"type":"text","text":text,"text_elements":[]})
}
fn timeout(reason: impl Into<String>) -> Failure {
    Failure::new("codex-timeout", reason, REVIEW)
}
fn cancelled() -> Failure {
    Failure::new("codex-cancelled", "Codex request cancelled", REVIEW)
}
fn sign_in() -> Failure {
    Failure::new(
        "codex-login",
        "Sign in with ChatGPT before sending a prompt or checking subscription limits",
        RECONNECT,
    )
}
fn isolation() -> Failure {
    Failure::new(
        "codex-isolation",
        "Codex did not start or maintain an isolated thread",
        "Review the local Codex installation and configuration before retrying.",
    )
}
fn unconfirmed() -> Failure {
    Failure::new(
        "codex-interrupt-unconfirmed",
        "Codex did not confirm the turn stopped; connection closed",
        "Review any completed edits before reconnecting with /auth.",
    )
}
fn budget_unknown() -> Failure {
    Failure::new(
        "codex-budget-unknown",
        "ChatGPT did not confirm Codex usage is available",
        "Check your ChatGPT sign-in and Codex usage before retrying.",
    )
}
fn limits(result: &Value) -> WireResult<()> {
    let limit = result["rateLimitsByLimitId"]["codex"]
        .as_object()
        .or_else(|| result["rateLimits"].as_object())
        .ok_or_else(budget_unknown)?;
    let reached = limit.get("rateLimitReachedType");
    if limit.get("spendControlReached").is_some_and(|v| v == true)
        || matches!(
            reached.and_then(Value::as_str),
            Some(
                "workspace_owner_credits_depleted"
                    | "workspace_member_credits_depleted"
                    | "workspace_owner_usage_limit_reached"
                    | "workspace_member_usage_limit_reached"
            )
        )
    {
        return Err(Failure::new(
            "codex-budget-exhausted",
            "ChatGPT reported an exhausted Codex budget",
            "Review Codex usage in ChatGPT or ask your workspace owner about limits and credits.",
        ));
    }
    if reached.and_then(Value::as_str) == Some("rate_limit_reached") {
        return Err(Failure::new(
            "codex-budget-rate-limit",
            "ChatGPT reported a Codex rate limit",
            "Check the reset time in Codex usage and wait for the rate limit to reset.",
        ));
    }
    if result["ordinaryUsageAllowed"] != true || reached.is_some_and(|v| !v.is_null()) {
        return Err(budget_unknown());
    }
    Ok(())
}

fn auth_url(value: &Value) -> WireResult<&str> {
    // Refuse browser-normalised authorities (userinfo, escapes, whitespace and backslashes).
    let url = value.as_str().filter(|s| {
        s.len() <= 4096
            && !s
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    });
    if let Some(url) = url {
        if let Some(rest) = url.strip_prefix("https://") {
            let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
            if matches!(
                authority,
                "auth.openai.com" | "chatgpt.com" | "auth.openai.com:443" | "chatgpt.com:443"
            ) {
                return Ok(url);
            }
        }
    }
    Err(Failure::new(
        "codex-auth-url",
        "Codex did not return an official HTTPS sign-in link",
        RECONNECT,
    ))
}

fn isolated_config() -> Value {
    let mut config = json!({"cloud.skills.enabled":false,"skills.include_instructions":false,
        "tools.experimental_request_user_input.enabled":false,"tools.update_plan.enabled":false,"mcp_servers":{},"web_search":"disabled"});
    for feature in [
        "apps",
        "code_mode",
        "code_mode_only",
        "context_management",
        "current_time_reminder",
        "deferred_executor",
        "enable_fanout",
        "goals",
        "hooks",
        "image_generation",
        "memories",
        "multi_agent",
        "multi_agent_v2",
        "plugins",
        "request_permissions_tool",
        "shell_snapshot",
        "shell_tool",
        "standalone_web_search",
        "token_budget",
        "tool_suggest",
        "unified_exec",
        "view_image",
    ] {
        config[format!("features.{feature}")] = Value::Bool(false);
    }
    config
}
