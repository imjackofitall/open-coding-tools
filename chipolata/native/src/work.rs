use std::{
    collections::{BTreeMap, HashSet},
    io::{ErrorKind, Write},
    os::{
        fd::{AsRawFd, RawFd},
        unix::net::UnixStream,
    },
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TrySendError},
    },
    thread::{self, JoinHandle},
    time::Instant,
};

use serde_json::{Value, json};

use crate::{
    Result, args, chef,
    host::{self, Host},
    managed::{Finished, Lease, Managed, evidence::ChefNotice},
    poll,
    proposal::{Candidate, CheckOutput, Receipt, Review, ReviewStore},
    tools::{self, Grant, Reply, TurnTools},
    ui::{FileCall, Message},
};

pub enum Open {
    Workspace {
        root: PathBuf,
        scope: Vec<String>,
        checks: BTreeMap<String, String>,
        home: PathBuf,
    },
    Resume {
        home: PathBuf,
        id: String,
    },
    Managed(Managed),
    /// A reviewing cook, from level 3: read-only at the candidate, with one signed verdict.
    Review(Box<crate::managed::review::Review>),
    /// Chiperus: its session, opened and caught up before the pane.
    Chef(Box<chef::Session>),
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TurnStart {
    Fresh,
    Reminder,
}
pub enum Job {
    Command(String, String),
    Start {
        prompt: String,
        kind: TurnStart,
    },
    Tool {
        call: u64,
        name: String,
        arguments: Value,
        /// A managed cook's usage so far, recorded in its journal before the tool runs.
        meter: Option<Value>,
    },
    Complete {
        text: String,
        meter: Option<Value>,
    },
    Publish {
        id: String,
        digest: Option<String>,
    },
    Stop {
        code: &'static str,
    },
    /// Chiperus reads the kitchen and handles new events while its pane is open.
    Tick,
    NoticesShown(Vec<String>),
}
pub enum Output {
    Ready(Option<Review>),
    /// The turn's project rules, and for an executive chef the kitchen as jstack reported it for this turn.
    Rules(Vec<Value>, Vec<FileCall>, Option<chef::Status>),
    /// The kitchen as jstack reported it on a tick, or why it could not.
    Status(std::result::Result<chef::Status, String>),
    Tool(u64, Reply, bool),
    Text(Message, String),
    Chunk(Message, String),
    ChefNotices(Vec<ChefNotice>),
    NoticesShown,
    Review(Review),
    Receipt(Receipt),
    Finished(Finished),
    /// A version 2 cook parked at jstack's request: the commit it named.
    Parked(String),
    Done,
    Stopped,
}

pub struct Worker {
    send: Option<SyncSender<Job>>,
    output: Receiver<Result<Output>>,
    awake: UnixStream,
    thread: Option<JoinHandle<()>>,
    pub cancellation: Arc<AtomicBool>,
}
impl Worker {
    pub fn open(open: Open) -> Result<Self> {
        let (send, requests) = mpsc::sync_channel(4);
        let (results, output) = mpsc::sync_channel(8);
        let (awake, mut wake) = UnixStream::pair()?;
        awake.set_nonblocking(true)?;
        wake.set_nonblocking(true)?;
        let cancellation = Arc::new(AtomicBool::new(false));
        let cancelled = cancellation.clone();
        let thread = thread::Builder::new()
            .name("chipolata-confined-work".into())
            .spawn(move || {
                let mut emit = |result| {
                    if results.send(result).is_err() {
                        return false;
                    }
                    match wake.write(&[1]) {
                        Ok(_) => true,
                        Err(e) if e.kind() == ErrorKind::WouldBlock => true,
                        Err(_) => false,
                    }
                };
                match Workspace::open(open, &cancelled) {
                    Ok((mut state, review)) => {
                        let notices = |state: &mut Workspace,
                                       emit: &mut dyn FnMut(Result<Output>) -> bool| {
                            let notices = state.chef.as_mut().map(chef::Session::take_notices).unwrap_or_default();
                            notices.is_empty() || emit(Ok(Output::ChefNotices(notices)))
                        };
                        if !emit(Ok(Output::Ready(review))) || !notices(&mut state, &mut emit) {
                            return;
                        }
                        while let Ok(job) = requests.recv() {
                            let result = state.run(job, &cancelled, &mut |kind, text| {
                                emit(Ok(Output::Chunk(kind, text)));
                            });
                            if !notices(&mut state, &mut emit) || !emit(result) {
                                break;
                            }
                        }
                    }
                    Err(error) => {
                        emit(Err(error));
                    }
                }
            })?;
        Ok(Self {
            send: Some(send),
            output,
            awake,
            thread: Some(thread),
            cancellation,
        })
    }
    pub fn submit(&self, job: Job) -> Result<()> {
        self.send
            .as_ref()
            .ok_or("Workspace is closed")?
            .try_send(job)
            .map_err(|_| "Workspace is still handling another operation".into())
    }
    pub fn notices_shown(&self, keys: &mut Vec<String>) -> Result<()> {
        let send = self.send.as_ref().ok_or("Workspace is closed")?;
        match send.try_send(Job::NoticesShown(std::mem::take(keys))) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(Job::NoticesShown(unsent))) => {
                *keys = unsent;
                Ok(())
            }
            Err(_) => Err("Workspace is closed".into()),
        }
    }
    pub fn fd(&self) -> RawFd {
        self.awake.as_raw_fd()
    }
    pub fn drain(&mut self) -> Vec<Result<Output>> {
        poll::drain(&mut self.awake);
        self.output.try_iter().collect()
    }
    pub fn cancel(&self) {
        self.cancellation.store(true, Ordering::Release);
    }
    pub fn reset(&self) {
        self.cancellation.store(false, Ordering::Release);
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel();
        self.send.take();
        let (_, discard) = mpsc::sync_channel(0);
        drop(std::mem::replace(&mut self.output, discard));
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Workspace {
    host: Option<Host>,
    candidate: Option<Candidate>,
    store: Option<ReviewStore>,
    workspace: Option<PathBuf>,
    checks: BTreeMap<String, String>,
    grant: Grant,
    managed: Option<Managed>,
    reviewing: Option<Box<crate::managed::review::Review>>,
    chef: Option<chef::Session>,
    tools: TurnTools,
    verified: Option<String>,
}
impl Workspace {
    fn open(which: Open, cancelled: &AtomicBool) -> Result<(Self, Option<Review>)> {
        let mut state = Self {
            host: None,
            candidate: None,
            store: None,
            workspace: None,
            checks: BTreeMap::new(),
            grant: Grant::Read,
            managed: None,
            reviewing: None,
            chef: None,
            tools: TurnTools::default(),
            verified: None,
        };
        let mut review = None;
        match which {
            Open::Workspace {
                root,
                scope,
                checks,
                home,
            } => {
                if scope.is_empty() {
                    state.host = Some(Host::read_only(&root)?);
                } else {
                    let store = ReviewStore::open(&home)?;
                    let candidate = Candidate::open(&root, &scope, cancelled)?;
                    candidate.check_store(&store)?;
                    state.host = Some(Host::proposal(candidate.root(), &scope)?);
                    state.candidate = Some(candidate);
                    state.store = Some(store);
                    state.grant = Grant::Proposal;
                }
                state.workspace = Some(root);
                state.checks = checks;
            }
            Open::Resume { home, id } => {
                let store = ReviewStore::open(&home)?;
                review = Some(store.inspect(&id)?);
                state.store = Some(store);
            }
            Open::Managed(managed) => {
                state.host = Some(Host::managed(
                    &managed.workspace,
                    &managed.scope,
                    managed.authorise(),
                )?);
                state.workspace = Some(managed.workspace.clone());
                state.managed = Some(managed);
                state.grant = Grant::Managed;
            }
            Open::Review(review) => {
                state.host = Some(Host::read_only(&review.workspace)?);
                state.workspace = Some(review.workspace.clone());
                state.reviewing = Some(review);
                state.grant = Grant::Review;
            }
            Open::Chef(session) => {
                state.host = Some(Host::read_only(session.root())?);
                state.workspace = Some(session.root().to_owned());
                state.chef = Some(*session);
                state.grant = Grant::Chef;
            }
        }
        Ok((state, review))
    }
    fn run(
        &mut self,
        job: Job,
        cancelled: &AtomicBool,
        chunk: &mut dyn FnMut(Message, String),
    ) -> Result<Output> {
        match job {
            Job::Command(command, arg) => self.command(&command, &arg, cancelled, chunk),
            Job::Start { prompt, kind } => {
                let mut status = None;
                if kind == TurnStart::Fresh {
                    self.tools = TurnTools::default();
                    self.verified = None;
                    if let Some(managed) = &mut self.managed {
                        managed.record(json!({"type":"prompt","text":prompt}))?;
                    }
                    if let Some(chef) = &mut self.chef {
                        status = Some(chef.start(&prompt)?);
                    }
                }
                let (rules, calls) = self.tools.rules(
                    self.host
                        .as_ref()
                        .ok_or("Reopen a workspace to start a task")?,
                    None,
                )?;
                Ok(Output::Rules(rules, calls, status))
            }
            Job::Tool {
                call,
                name,
                arguments,
                meter,
            } => {
                // A version 2 cook asks jstack before every write: a lost lease ends the cook unwritten, and a park
                // stops it here, at a safe point between writes.
                if let Some(managed) = &mut self.managed {
                    // The model's usage so far, so jstack's line check reads context and spend from the journal.
                    if let Some(meter) = meter {
                        managed.record(meter)?;
                    }
                    if matches!(name.as_str(), "edit_file" | "edit_ranges" | "create_file") {
                        match managed.lease(cancelled)? {
                            Lease::Held => (),
                            Lease::Lost => {
                                return Err("jstack no longer holds this station's lease; the write was refused and the cook stops".into());
                            }
                            Lease::Park => return Ok(Output::Parked(managed.park(cancelled)?)),
                        }
                    }
                }
                let write_id = match (
                    &mut self.managed,
                    arguments.get("path").and_then(Value::as_str),
                ) {
                    (Some(managed), Some(path))
                        if matches!(name.as_str(), "edit_file" | "edit_ranges" | "create_file") =>
                    {
                        Some(managed.start_write(&name, path)?)
                    }
                    _ => None,
                };
                let (reply, resolved) = match self.tool_call(&name, arguments, cancelled, chunk) {
                    Ok(reply) => (reply, true),
                    Err(error) => {
                        let reply = tools::error_reply(error.as_ref());
                        let mut known_pre_write = false;
                        if let Some(refusal) = error.downcast_ref::<host::Refusal>() {
                            known_pre_write = matches!(
                                refusal.code,
                                "stale-snapshot"
                                    | "anchors-unseen"
                                    | "range-invalid"
                                    | "write-out-of-scope"
                            );
                            if reply
                                .refusal
                                .as_ref()
                                .and_then(|value| value.get("evidence"))
                                .is_some()
                            {
                                if let (Some(host), Some(evidence)) =
                                    (&mut self.host, &refusal.evidence)
                                {
                                    host.expose(evidence);
                                }
                            }
                        }
                        (reply, known_pre_write)
                    }
                };
                if let Some(managed) = &mut self.managed {
                    if let Some(id) = write_id {
                        if resolved {
                            managed.end_write(
                                &id,
                                if reply.success {
                                    "completed"
                                } else {
                                    "refused"
                                },
                            )?;
                        }
                    }
                    if name != "run_check"
                        || !reply.success
                            && !reply
                                .refusal
                                .as_ref()
                                .is_some_and(|data| data.get("log").is_some())
                    {
                        let mut event = json!({"type":"tool","name":name,"success":reply.success});
                        if let Some(file) = reply.calls.last() {
                            event["path"] = json!(file.path);
                        }
                        if let Some(data) = &reply.refusal {
                            for field in ["code", "reason", "next"] {
                                if let Some(item) = data.get(field) {
                                    event[field] = item.clone();
                                }
                            }
                        }
                        managed.record(event)?;
                    }
                }
                if let Some(chef) = &mut self.chef {
                    chef.record_tool(&name, &reply)?;
                }
                Ok(Output::Tool(call, reply, self.verified.is_some()))
            }
            Job::Complete { text, meter } => {
                if cancelled.load(Ordering::Acquire) {
                    self.tools.abort_turn();
                    return Err("Turn cancelled".into());
                }
                if self.reviewing.is_some() {
                    return Ok(Output::Stopped);
                }
                if let Some(chef) = &mut self.chef {
                    chef.finish(&text, meter)?;
                    return Ok(Output::Done);
                }
                if let Some(mut managed) = self.managed.take() {
                    if !text.is_empty() {
                        managed.record(json!({"type":"text","text":text}))?;
                    }
                    if let Some(meter) = meter {
                        managed.record(meter)?;
                    }
                    let Some(snapshot) = self.verified.take() else {
                        managed.record(json!({"type":"outcome","status":"refused","verification":"not run","code":"station-unverified"}))?;
                        return Err(
                            "The station needs its assigned check to pass after the final edit"
                                .into(),
                        );
                    };
                    managed.record(
                        json!({"type":"outcome","status":"completed","verification":"passed"}),
                    )?;
                    return Ok(Output::Finished(managed.finish(
                        self.host.as_ref().ok_or("Managed workspace unavailable")?,
                        &snapshot,
                        cancelled,
                    )?));
                }
                if self.tools.prepared.is_empty() {
                    return Ok(Output::Done);
                }
                let edits = std::mem::take(&mut self.tools.prepared);
                let candidate = self
                    .candidate
                    .as_ref()
                    .ok_or("No standalone proposal is active")?;
                let store = self.store.as_ref().ok_or("Review store unavailable")?;
                let mut first_check = true;
                let review =
                    candidate.seal(store, &edits, &self.checks, cancelled, |cwd, command| {
                        if std::mem::take(&mut first_check) {
                            chunk(Message::Check, "Checking the proposed commit.\n".into());
                        }
                        let r = host::run_check(cwd, command, cancelled)?;
                        Ok(CheckOutput {
                            status: r.status,
                            failure: r.refusal.map(|refusal| refusal.reason),
                            stdout: r.stdout,
                            stderr: r.stderr,
                        })
                    })?;
                Ok(Output::Review(review))
            }
            Job::Publish { id, digest } => {
                if cancelled.load(Ordering::Acquire) {
                    return Err("Publication cancelled before starting".into());
                }
                Ok(Output::Receipt(
                    self.store
                        .as_ref()
                        .ok_or("No saved review")?
                        .publish(&id, digest.as_deref())?,
                ))
            }
            Job::Stop { code } => {
                if let Some(managed) = &mut self.managed {
                    managed.record(json!({"type":"termination","status":if code=="turn-cancelled"{"cancelled"}else{"blocked"},"code":code}))?;
                }
                Ok(Output::Stopped)
            }
            // Each tick is a wake: Chiperus reads the kitchen, handles new events and checks the line.
            Job::Tick => Ok(Output::Status(
                self.chef
                    .as_mut()
                    .ok_or("Only an executive chef ticks")?
                    .wake()
                    .map_err(|e| e.to_string()),
            )),
            Job::NoticesShown(keys) => {
                self.chef
                    .as_mut()
                    .ok_or("Only an executive chef shows host notices")?
                    .notices_shown(&keys)?;
                Ok(Output::NoticesShown)
            }
        }
    }
    fn tool_call(
        &mut self,
        name: &str,
        arguments: Value,
        cancelled: &AtomicBool,
        chunk: &mut dyn FnMut(Message, String),
    ) -> Result<Reply> {
        if cancelled.load(Ordering::Acquire) {
            return Err("Turn cancelled; completed edits were not undone".into());
        }
        let host = self.host.as_mut().ok_or("Workspace unavailable")?;
        if let Some(chef) = &mut self.chef
            && let Some(reply) = chef.call(name, &arguments, cancelled)?
        {
            return Ok(reply);
        }
        if let Some(review) = &mut self.reviewing {
            if name == "verdict" {
                let args: crate::managed::review::VerdictArgs = tools::decode(arguments)?;
                let answer = review.verdict(&args, cancelled)?;
                let done = answer["status"] != "refused";
                return Reply::value(answer, done);
            }
        }
        if let Some(managed) = &mut self.managed {
            if name == "read_check_log" {
                let log: tools::LogArgs = tools::decode(arguments)?;
                return Reply::value(
                    managed.read_log(&log.id, &log.stream, log.first, log.last)?,
                    true,
                );
            }
            if name == "suggest" {
                let args: tools::SuggestArgs = tools::decode(arguments)?;
                let answer = managed.suggest(&args.text, &args.paths, cancelled)?;
                let done = answer["status"] == "done";
                return Reply::value(answer, done);
            }
            if name == "run_check" {
                let tools::Empty {} = tools::decode(arguments)?;
                self.verified = None;
                let _lease = (managed.authorise())()?;
                let before = host.check_snapshot_locked(&managed.check_inputs)?;
                chunk(Message::Check, "Starting the assigned check.\n".into());
                // jstack's line check reads a command as running until this check's tool record follows.
                managed.record(json!({"type":"command-start","name":"run_check"}))?;
                let began = Instant::now();
                let r = host::run_argv(
                    &managed.workspace,
                    &managed.check,
                    managed.cargo.as_ref(),
                    cancelled,
                )?;
                let log = managed.spill_log(&r.stdout, &r.stderr)?;
                let mut refusal = r.refusal.or_else(|| {
                    log.truncated.then(|| {
                        host::Refusal::new(
                            "check-output-limit",
                            "Check output exceeds the private log limit",
                            "Review the retained prefix and reduce the check output.",
                        )
                    })
                });
                if refusal.is_none() && r.status == Some(0) {
                    match host.check_snapshot_locked(&managed.check_inputs) {
                        Ok(after) if before == after => self.verified = Some(before),
                        changed => {
                            let reason = match changed {
                                Ok(_) => "Checked inputs changed while the check ran".into(),
                                Err(error) => {
                                    format!("Could not verify the checked inputs: {error}")
                                }
                            };
                            refusal = Some(host::Refusal::new(
                                "check-inputs-changed",
                                reason,
                                "Run the assigned check again on the current inputs.",
                            ));
                        }
                    }
                }
                if let Some(refusal) = refusal {
                    managed.record(json!({"type":"tool","name":"run_check","check":"default","success":false,"log":log,
                        "code":refusal.code,"reason":refusal.reason,"next":refusal.next}))?;
                    let mut reply = Reply::value(
                        json!({"kind":"refusal","code":refusal.code,"reason":refusal.reason,"next":refusal.next,"log":log}),
                        false,
                    )?;
                    reply
                        .messages
                        .push((Message::Check, format!("Log: {}\n", log.id)));
                    return Ok(reply);
                }
                let status = r.status.ok_or("The check was interrupted")?;
                managed.record(json!({"type":"tool","name":"run_check","check":"default","status":status,"log":log}))?;
                let mut reply = Reply::value(
                    json!({"status":status,"log":log,"stdoutTail":tail(&r.stdout),"stderrTail":tail(&r.stderr)}),
                    true,
                )?;
                let note = if status == 0 {
                    "passed.".into()
                } else {
                    format!("exited {status}.")
                };
                reply.messages.push((
                    Message::Check,
                    format!("Check {note} · {} ms\n", began.elapsed().as_millis()),
                ));
                return Ok(reply);
            }
            // Invalidate proof before requesting any write: even a failed post-write diagnostic cannot keep it alive.
            if matches!(name, "edit_file" | "edit_ranges" | "create_file") {
                self.verified = None;
            }
        }
        self.tools.call(host, self.grant, name, arguments)
    }
    fn command(
        &mut self,
        command: &str,
        arg: &str,
        cancelled: &AtomicBool,
        chunk: &mut dyn FnMut(Message, String),
    ) -> Result<Output> {
        let host=self.host.as_mut().ok_or("This pane is reopening a saved review. Use /apply or /log, or open a workspace in a new pane")?;
        Ok(match command {
            "/read" => {
                let (path, first, last) = args::read_arg(arg);
                let page = host.read(path, first, last)?;
                let text = excerpt(&page);
                host.expose(&page);
                Output::Text(Message::Tool, text)
            }
            "/search" => {
                let matches = host.search(".", arg)?;
                let mut text = String::new();
                for page in &matches.matches {
                    text.push_str(&excerpt(page));
                    host.expose(page);
                }
                if text.is_empty() {
                    text.push_str("No matching lines.\n");
                }
                if matches.truncated {
                    text.push_str("Search shortened. Use more specific text.\n");
                }
                Output::Text(Message::Tool, text)
            }
            "/ls" => {
                let found = host.list(if arg.is_empty() { "." } else { arg })?;
                let mut result = String::new();
                for entry in found.entries {
                    result.push_str(&entry.path);
                    if entry.kind == "directory" {
                        result.push('/');
                    }
                    result.push('\n');
                }
                if result.is_empty() {
                    result.push_str("No visible files here.\n");
                }
                if found.truncated {
                    result.push_str("Listing shortened. Open a subdirectory to see more.\n");
                }
                Output::Text(Message::Tool, result)
            }
            "/rules" => {
                let rules = host.rules_for((!arg.is_empty()).then_some(arg), &HashSet::new())?;
                let mut text = String::from("dev-guidance\n");
                if rules.is_empty() {
                    text.push_str("No project rules for this scope.\n");
                }
                for rule in rules {
                    let workspace = rule.scope == ".";
                    text.push_str(&format!(
                        "{} · {} scope\n  Applies because {}.\n",
                        rule.source,
                        if workspace { "workspace" } else { &rule.scope },
                        if workspace {
                            "it is the workspace root rule"
                        } else {
                            "the target is below this directory"
                        }
                    ));
                }
                Output::Text(Message::Tool, text)
            }
            "/skills" => {
                if arg.is_empty() {
                    let skills = host.list_skills()?;
                    let mut text = String::new();
                    for skill in skills {
                        text.push_str(&format!("{} · {}\n", skill.name, skill.description));
                    }
                    if text.is_empty() {
                        text.push_str("No project skills in .agents/skills/.\n");
                    }
                    Output::Text(Message::Tool, text)
                } else {
                    Output::Text(Message::Output, host.load_skill(arg)?)
                }
            }
            "/run" => {
                if arg.is_empty() {
                    return Err("Use /run COMMAND".into());
                }
                let cwd = self.workspace.as_deref().ok_or("Workspace unavailable")?;
                let r = host::run_check_stream(cwd, arg, cancelled, &mut |_, data| {
                    chunk(Message::Output, String::from_utf8_lossy(data).into_owned())
                })?;
                if let Some(refusal) = r.refusal {
                    return Err(refusal.into());
                }
                Output::Text(
                    Message::Output,
                    format!(
                        "\nCommand exited {}.\n",
                        r.status.ok_or("Command cancelled")?
                    ),
                )
            }
            _ => return Err("Unknown workspace command".into()),
        })
    }
}
fn excerpt(page: &host::Excerpt) -> String {
    let mut text = format!("{} · snapshot #{}\n", page.path, page.tag);
    for line in &page.lines {
        text.push_str(&format!("{}:{} {}\n", line.line, line.anchor, line.text));
    }
    text
}
fn tail(bytes: &[u8]) -> String {
    String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(1600)..]).into_owned()
}
