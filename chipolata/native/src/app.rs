use std::{
    collections::{BTreeMap, VecDeque},
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use crate::{
    Result, args,
    poll::{self, Signals},
    proposal::Review,
    provider::{self, Provider, TurnRequest},
    tools::{self, Grant},
    ui::{Activity, Config, Input, Link, Message, Meter, Notice, Screen, Tone},
    work::{Job, Open, Output, TurnStart, Worker},
};

pub struct Start {
    pub open: Open,
    /// Chiperus's wake notice, watched here in the host process, which its model's tools never reach.
    pub notice: Option<crate::chef::Notice>,
    pub screen: Config,
    pub grant: Grant,
    pub workspace: Option<PathBuf>,
    pub home: PathBuf,
    pub libexec: PathBuf,
    pub task: Option<String>,
    pub model: Option<String>,
    pub scope: Vec<String>,
    pub checks: BTreeMap<String, String>,
    pub timeout: Option<Duration>,
}

/// How often Chiperus's pane sends waiting pushes and counts the cooks again while it is open.
const TICK: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    Opening,
    Ready,
    SigningIn,
    Admitting,
    Starting,
    Turning,
    Local,
    Finalising,
    Stopping,
}

struct Task {
    prompt: String,
    reminded: bool,
    response: String,
    steering: Option<String>,
    pending_steer: Option<String>,
    verification_current: bool,
    claims: crate::claims::Claims,
    item: Option<String>,
}
impl Task {
    fn remember(&mut self, text: &str) {
        if self.response.len() + text.len() <= 12 * 1024 {
            self.response.push_str(text);
        }
    }
}

struct App {
    screen: Screen,
    worker: Worker,
    provider: Option<Provider>,
    workspace: Option<PathBuf>,
    libexec: PathBuf,
    home: PathBuf,
    model: Option<String>,
    scope: Vec<String>,
    checks: BTreeMap<String, String>,
    grant: Grant,
    /// A version 2 cook: jstack's card channel carries its suggestions.
    card_channel: bool,
    instructions: String,
    initial: Option<String>,
    review: Option<Review>,
    phase: Phase,
    task: Option<Task>,
    history: VecDeque<String>,
    history_bytes: usize,
    timeout: Option<Instant>,
    closing: bool,
    completion: Option<crate::managed::Finished>,
    refused: bool,
    in_tool: bool,
    // A question card on screen: its call, answered with the chef's next words, and its options in order.
    asking: Option<(u64, Vec<String>)>,
    // Chiperus: when the kitchen's status is next read and waiting pushes sent, and the last reason it could not be.
    tick: Option<Instant>,
    tick_problem: Option<String>,
    // Chiperus: its wake notice, whether it changed since the log was last read, and whether a read is running.
    notice: Option<crate::chef::Notice>,
    wake: bool,
    waking: bool,
}

pub fn run(start: Start) -> Result<i32> {
    let selected;
    let guidelines = match &start.open {
        Open::Managed(cook) => &cook.language_styles,
        _ => {
            selected = crate::language_styles::for_paths(start.scope.iter().map(String::as_str));
            &selected
        }
    };
    let instructions = tools::instructions(start.grant, !start.checks.is_empty(), guidelines);
    let card_channel = matches!(&start.open, Open::Managed(cook) if cook.card_channel());
    let mut signals = Signals::new()?;
    let mut screen = Screen::open(start.screen)?;
    screen.state.activity = Activity::Running;
    screen.render(Instant::now())?;
    let mut app = App {
        screen,
        worker: Worker::open(start.open)?,
        provider: None,
        workspace: start.workspace,
        home: start.home,
        libexec: start.libexec,
        model: start.model,
        grant: start.grant,
        card_channel,
        instructions,
        scope: start.scope,
        checks: start.checks,
        initial: start.task,
        review: None,
        phase: Phase::Opening,
        task: None,
        history: VecDeque::new(),
        history_bytes: 0,
        timeout: start.timeout.map(|t| Instant::now() + t),
        closing: false,
        completion: None,
        refused: false,
        in_tool: false,
        asking: None,
        tick: (start.grant == Grant::Chef).then(|| Instant::now() + TICK),
        tick_problem: None,
        notice: start.notice,
        wake: false,
        waking: false,
    };
    while !app.closing {
        let now = Instant::now();
        if app.timeout.is_some_and(|d| now >= d) {
            app.cancel()?;
            app.failure_code(
                "cook-timeout",
                "Cook timed out",
                "Review the station before retrying.",
            );
        }
        let deadline = app
            .screen
            .deadline()
            .into_iter()
            .chain(app.timeout)
            .chain(app.tick)
            .min();
        let file = app.provider.as_ref().map_or(-1, Provider::wake_fd);
        let notice = app.notice.as_ref().map_or(-1, crate::chef::Notice::fd);
        let mut fds = [
            poll::fd(signals.fd(), libc::POLLIN),
            poll::fd(app.screen.input_fd(), libc::POLLIN),
            poll::fd(
                if app.screen.wants_write() {
                    app.screen.output_fd()
                } else {
                    -1
                },
                libc::POLLOUT,
            ),
            poll::fd(app.worker.fd(), libc::POLLIN),
            poll::fd(file, libc::POLLIN),
            poll::fd(notice, libc::POLLIN),
        ];
        poll::wait(&mut fds, deadline)?;
        let flags = signals.take();
        if flags & poll::RESIZE != 0 {
            app.screen.resize()?;
        }
        if flags & (poll::INTERRUPT | poll::TERMINATE) != 0 {
            app.cancel()?;
            if app.cook() {
                app.failure_code(
                    "turn-cancelled",
                    "Cook cancelled",
                    "Review completed edits before retrying.",
                );
            } else if flags & poll::TERMINATE != 0 {
                app.closing = true;
            }
        }
        // Provider failures and reported cost stops are processed before returning tool results.
        if fds[4].revents != 0 {
            let events = app
                .provider
                .as_mut()
                .map(Provider::take_events)
                .unwrap_or_default();
            for event in events {
                if let Err(e) = app.event(event) {
                    app.failure(&e.to_string(), "Review this run before continuing.");
                }
            }
        }
        if fds[5].revents != 0 {
            match app.notice.as_mut().map(crate::chef::Notice::changed) {
                Some(Ok(changed)) => app.wake |= changed,
                Some(Err(e)) => {
                    // Said once: the watch stops, and each prompt still reads the log first.
                    app.notice = None;
                    app.append(
                        Message::Refusal,
                        &format!("The kitchen's wake notice cannot be watched: {e}\nNext: Restart Chiperus; until then it reads the kitchen's events only when you prompt it.\n"),
                    );
                }
                None => (),
            }
        }
        if fds[3].revents != 0 {
            for output in app.worker.drain() {
                match output.and_then(|output| app.output(output)) {
                    Ok(()) => (),
                    Err(e) if app.phase == Phase::Opening && !app.cook() => {
                        return Err(e);
                    }
                    Err(e) => app.failure(&e.to_string(), "Review the refusal before continuing."),
                }
            }
        }
        if app.closing {
            break;
        }
        let now = Instant::now();
        if fds[1].revents != 0 {
            if let Some(input) = app.screen.read_input(now)? {
                app.input(input);
            }
        }
        while let Some(input) = app.screen.take_input(now)? {
            app.input(input);
        }
        app.wake();
        if let Some(err) = app.tick(now).err() {
            app.failure(
                &err.to_string(),
                "Restart Chiperus if the pane stops answering.",
            );
        }
        app.screen.render(now)?;
    }
    app.worker.cancel();
    if let Some(mut connection) = app.provider.take() {
        connection.close();
    }
    if let Some(mut finished) = app.completion.take() {
        // The receipt is authoritative even if the pane stops accepting output.
        let view = app
            .screen
            .render(Instant::now())
            .and_then(|()| {
                let view = app.screen.final_view();
                app.screen.close()?;
                Ok(view)
            })
            .ok();
        let mut data =
            json!({"sessionId":finished.session_id,"commit":finished.commit,"view":view});
        let mut bytes = serde_json::to_vec(&data)?;
        if bytes.len() > 256 * 1024 {
            data["view"] = Value::Null;
            bytes = serde_json::to_vec(&data)?;
        }
        finished.completion.write_all(&bytes)?;
    } else {
        app.screen.close()?;
    }
    Ok(if app.cook() && app.refused {
        3
    } else {
        0
    })
}

pub fn idle(view: crate::ui::FinalView) -> Result<i32> {
    let mut signals = Signals::new()?;
    let mut screen = Screen::open_idle(view)?;
    loop {
        screen.render(Instant::now())?;
        let mut fds = [
            poll::fd(signals.fd(), libc::POLLIN),
            poll::fd(screen.input_fd(), libc::POLLIN),
            poll::fd(
                if screen.wants_write() {
                    screen.output_fd()
                } else {
                    -1
                },
                libc::POLLOUT,
            ),
        ];
        poll::wait(&mut fds, screen.deadline())?;
        let flags = signals.take();
        if flags & (poll::INTERRUPT | poll::TERMINATE) != 0 {
            return Ok(0);
        }
        if flags & poll::RESIZE != 0 {
            screen.resize()?;
        }
        if fds[1].revents != 0
            && matches!(
                screen.read_input(Instant::now())?,
                Some(Input::Close | Input::Cancel)
            )
        {
            return Ok(0);
        }
    }
}

impl App {
    /// A cook jstack launched, writing or reviewing: no person at its prompt, and admitted before its turn.
    fn cook(&self) -> bool {
        matches!(self.grant, Grant::Managed | Grant::Review)
    }
    fn activity(&mut self, phase: Phase, activity: Activity) {
        self.phase = phase;
        self.screen.state.activity = activity;
    }
    fn ready(&mut self) {
        self.activity(Phase::Ready, Activity::Ready);
    }
    fn current(&mut self) -> Result<&mut Provider> {
        self.provider
            .as_mut()
            .ok_or_else(|| "No model connected. Type /auth to connect Codex.".into())
    }
    fn append(&mut self, kind: Message, text: &str) {
        self.screen.append(kind, &printable(text));
    }
    fn notice(&mut self, title: &str, detail: String, note: &str, tone: Tone, link: Option<Link>) {
        self.screen.state.notice = Some(Notice {
            title: title.into(),
            detail: printable(&detail),
            note: (!note.is_empty()).then(|| note.into()),
            tone,
            link,
        });
    }
    fn failure(&mut self, reason: &str, next: &str) {
        self.failure_code("cook-refused", reason, next);
    }
    fn failure_code(&mut self, code: &'static str, reason: &str, next: &str) {
        self.worker.cancel();
        self.task = None;
        self.asking = None;
        if !self.provider.as_ref().is_some_and(Provider::signed_in) {
            self.screen.state.sign_in = if provider::has_saved_subscription(&self.home) {
                "sign-in saved"
            } else {
                "not signed in"
            }
            .into();
        }
        if self.cook() {
            if self.phase == Phase::Stopping {
                self.closing = true;
                return;
            }
            self.refused = true;
            self.notice(
                "Cook blocked",
                reason.into(),
                &format!("Next: {next}"),
                Tone::Danger,
                None,
            );
            self.timeout = None;
            self.closing = self.worker.submit(Job::Stop { code }).is_err();
            self.activity(Phase::Stopping, Activity::Done);
        } else {
            self.screen.state.notice = None;
            self.ready();
            self.append(Message::Refusal, &format!("{reason}\nNext: {next}\n"));
            self.screen.reveal_latest();
        }
    }
    fn cancel(&mut self) -> Result<()> {
        if self.phase == Phase::Ready {
            return Ok(());
        }
        self.worker.cancel();
        if let Some(provider) = &mut self.provider {
            if let Some((call, _)) = self.asking.take() {
                provider.reply(call, r#"{"kind":"refusal","code":"question-cancelled","reason":"The chef cancelled the question","next":"Ask again only if it is still the chef's to decide."}"#, false)?;
            }
            provider.interrupt()?;
        }
        Ok(())
    }
    /// The chef's answer to the question card: an option's number or their own words, sent as the tool's result.
    fn answer(&mut self, text: &str) -> Result<()> {
        if text.trim().is_empty() {
            return Ok(());
        }
        let (call, options) = self.asking.take().ok_or("No question is waiting")?;
        self.append(Message::Prompt, &format!("{}\n", text.trim()));
        if text == self.screen.draft() {
            self.screen.clear_draft();
        }
        self.current()?
            .reply(call, &crate::chef::answer(&options, text).to_string(), true)?;
        self.in_tool = false;
        self.screen.state.activity = Activity::Working;
        Ok(())
    }
    fn reply_kind(&self) -> Message {
        if self.grant == Grant::Chef {
            Message::Chef
        } else {
            Message::Reply
        }
    }
    /// A slash command typed while a question waits: it runs, or is held back with the reason, and the question
    /// still waits either way.
    fn waiting_command(&mut self, text: String) {
        if text == self.screen.draft() {
            self.screen.clear_draft();
        }
        let result = match waiting(&text) {
            Waiting::Held(command) => {
                Err(format!("{command} waits until the question is answered").into())
            }
            _ => self.submit(&text),
        };
        if let Err(e) = result {
            self.append(
                Message::Refusal,
                &format!("{e}\nNext: Answer the question first, or press Ctrl+C to cancel it.\n"),
            );
        }
    }
    /// Chiperus, while its pane is open, turn or not: counts the cooks again. The worker runs the read after any tool
    /// call it is running. The next tick is set when this one's answer arrives, so ticks never queue up.
    fn tick(&mut self, now: Instant) -> Result<()> {
        if self.tick.is_none_or(|at| now < at)
            || matches!(self.phase, Phase::Opening | Phase::Stopping)
        {
            return Ok(());
        }
        self.tick = None;
        self.worker.submit(Job::Tick)
    }
    /// Chiperus, once its wake notice changed: the worker reads the log from the saved place and handles each event,
    /// turn or not, without waking the model. One read runs at a time; a change while it runs asks for one more. A
    /// worker too busy to take it now is asked again when its next answer wakes this loop.
    fn wake(&mut self) {
        if !self.wake || self.waking || matches!(self.phase, Phase::Opening | Phase::Stopping) {
            return;
        }
        if self.worker.submit(Job::Wake).is_ok() {
            self.wake = false;
            self.waking = true;
        }
    }
    fn connect(&mut self, interactive: bool) -> Result<()> {
        if self.workspace.is_none() {
            return Err("This pane is reopening a saved review".into());
        }
        if self.provider.is_none() {
            let workspace = self.workspace.as_ref().ok_or("Workspace unavailable")?;
            self.provider = Some(Provider::open(
                workspace,
                &self.libexec,
                &self.home,
                self.model.as_deref(),
            )?);
        }
        self.activity(Phase::SigningIn, Activity::SigningIn);
        self.current()?.login(interactive)
    }
    fn input(&mut self, input: Input) {
        if let (Input::Submit(text) | Input::Steer(text), Some(_)) = (&input, &self.asking) {
            if waiting(text) == Waiting::Answer {
                if let Err(e) = self.answer(text) {
                    self.failure(
                        &e.to_string(),
                        "Answer the question again, or press Ctrl+C to cancel it.",
                    );
                }
            } else {
                self.waiting_command(text.clone());
            }
            return;
        }
        let result = match input {
            Input::Close => {
                self.closing = true;
                self.cancel()
            }
            Input::Cancel => self.cancel(),
            Input::Steer(text) => {
                if self.phase != Phase::Turning || text.trim().is_empty() {
                    return;
                }
                if self
                    .task
                    .as_ref()
                    .is_some_and(|t| t.pending_steer.is_some())
                {
                    return;
                }
                let result = self.current().and_then(|p| p.steer(&text));
                if result.is_ok() {
                    if let Some(task) = &mut self.task {
                        task.pending_steer = Some(text);
                    }
                }
                result
            }
            Input::Submit(text) => {
                if self.phase != Phase::Ready {
                    return;
                }
                self.submit(&text)
            }
        };
        if let Err(e) = result {
            self.failure(&e.to_string(), "Use /help to see the available commands.");
        }
    }
    fn submit(&mut self, line: &str) -> Result<()> {
        let line = line.trim();
        if line.is_empty() {
            return Ok(());
        }
        let (command, arg) = line
            .split_once(char::is_whitespace)
            .map_or((line, ""), |(c, a)| (c, a.trim()));
        self.screen.state.notice = None;
        if command != "/auth" {
            self.append(Message::Prompt, &format!("{line}\n"));
        }
        self.worker.reset();
        match command {
            "/quit" => self.closing = true,
            "/help" => self.append(Message::Output, &args::command_help()),
            "/auth" if arg.is_empty() => self.connect(true)?,
            "/auth" => return Err("/auth takes no arguments".into()),
            "/job" => self.begin(arg.into())?,
            "/todo" if arg.is_empty() => {
                let todos = &self.screen.state.todos;
                let text = if todos.is_empty() {
                    "No checklist for the latest task.\n".into()
                } else {
                    let mut summary = format!(
                        "Todo · {}/{} done\n",
                        todos.iter().filter(|t| t.done).count(),
                        todos.len()
                    );
                    for t in todos {
                        summary.push_str(&format!(
                            "  {} {}\n",
                            if t.done { "✓" } else { "○" },
                            t.task
                        ));
                    }
                    summary
                };
                self.append(Message::Tool, &text);
            }
            "/todo" => return Err("/todo takes no arguments".into()),
            "/grant" if arg.is_empty() => self.show_grant(),
            "/grant" => {
                return Err(
                    "This session has a fixed grant. Start a pane with the scope you need.".into(),
                );
            }
            "/status" => self.status(),
            "/apply" => {
                let review = self.review.as_ref().ok_or("No saved review is displayed")?;
                if arg.is_empty() {
                    self.show_review();
                } else {
                    if arg != review.id {
                        return Err(
                            "Only the exact review displayed in this pane can be approved".into(),
                        );
                    }
                    if review.incomplete.is_some()
                        || review.checks.iter().any(|c| c.status != Some(0))
                    {
                        return Err(
                            "Required checks did not pass or the evidence is incomplete".into()
                        );
                    }
                    let digest = review
                        .record_hash
                        .as_deref()
                        .ok_or("The review has no sealed record")?;
                    if !self.screen.review_seen(digest) {
                        return Err("Show the complete patch before approving. Use /apply and page through it.".into());
                    }
                    let job = Job::Publish {
                        id: review.id.clone(),
                        digest: Some(digest.into()),
                    };
                    self.worker.submit(job)?;
                    self.activity(Phase::Local, Activity::Running);
                }
            }
            "/log" => self.log(arg)?,
            "/read" | "/ls" | "/search" | "/run" | "/rules" | "/skills" => {
                self.worker
                    .submit(Job::Command(command.into(), arg.into()))?;
                self.activity(Phase::Local, Activity::Running);
            }
            _ if command.starts_with('/') => {
                return Err(format!("Unknown command {command}").into());
            }
            _ => self.begin(line.into())?,
        }
        Ok(())
    }
    fn begin(&mut self, prompt: String) -> Result<()> {
        if prompt.trim().is_empty() || prompt.len() > 12 * 1024 {
            return Err("A task must be non-empty and at most 12 KiB".into());
        }
        if self.workspace.is_none() {
            return Err("Open a workspace in a new pane to start a task".into());
        }
        if self.provider.is_none() && !provider::has_saved_subscription(&self.home) {
            return Err("No model connected. Type /auth to connect Codex.".into());
        }
        self.worker.reset();
        self.screen.state.todos.clear();
        self.task = Some(Task {
            prompt,
            reminded: false,
            response: String::new(),
            steering: None,
            pending_steer: None,
            verification_current: false,
            claims: Default::default(),
            item: None,
        });
        if self.provider.as_ref().is_some_and(Provider::signed_in) {
            self.prepare_turn(TurnStart::Fresh)
        } else {
            self.connect(false)
        }
    }
    fn prepare_turn(&mut self, kind: TurnStart) -> Result<()> {
        let task = self.task.as_ref().ok_or("No active task")?;
        self.worker.submit(Job::Start {
            prompt: task.prompt.clone(),
            kind,
        })?;
        self.activity(Phase::Starting, Activity::Working);
        Ok(())
    }
    fn output(&mut self, output: Output) -> Result<()> {
        match output {
            Output::Ready(review) => {
                self.ready();
                self.review = review;
                if self.review.is_some() {
                    self.show_review();
                    if let Some(review) = &self.review {
                        if review.approved
                            && review.incomplete.is_none()
                            && review.checks.iter().all(|check| check.status == Some(0))
                        {
                            self.worker.submit(Job::Publish {
                                id: review.id.clone(),
                                digest: None,
                            })?;
                            self.activity(Phase::Local, Activity::Running);
                            return Ok(());
                        }
                    }
                }
                if let Some(task) = self.initial.take() {
                    if !self.cook() {
                        self.append(Message::Prompt, &format!("{task}\n"));
                    }
                    self.begin(task)?;
                }
            }
            Output::Rules(project_rules, calls, status) => {
                if let Some(status) = status {
                    self.screen.kitchen(&status);
                }
                if self.task.is_none() {
                    return Ok(());
                }
                for call in calls {
                    self.screen.file(call);
                }
                let task = self.task.as_ref().ok_or("No active task")?;
                let mut prompt = task.prompt.clone();
                if task.reminded {
                    prompt.push_str("\n\nContinue the original task without repeating confirmed writes. Review any open checklist items; if blocked, say what still needs to happen.");
                    if let Some(steering) = &task.steering {
                        prompt.push_str("\n\nLatest accepted instruction from the operator (takes precedence over earlier task text):\n");
                        prompt.push_str(steering);
                    }
                    if !self.screen.state.todos.is_empty() {
                        prompt.push_str(&format!(
                            "\nCurrent checklist: {}",
                            serde_json::to_string(&self.screen.state.todos)?
                        ));
                    }
                }
                let history = (!self.history.is_empty()).then(|| {
                    format!(
                        "[{}]",
                        self.history
                            .iter()
                            .map(String::as_str)
                            .collect::<Vec<_>>()
                            .join(",")
                    )
                });
                let mut tools = tools::declarations(self.grant);
                if self.card_channel {
                    tools.push(tools::suggest());
                }
                let request = TurnRequest {
                    prompt,
                    instructions: self.instructions.clone(),
                    history,
                    project_rules,
                    tools,
                };
                self.current()?.turn(request)?;
                self.activity(Phase::Turning, Activity::Working);
            }
            Output::Tool(call, reply, verified) => {
                self.in_tool = false;
                if self.phase != Phase::Turning {
                    return Ok(());
                }
                let task = self.task.as_mut().ok_or("No active task")?;
                task.verification_current = verified;
                if let Some(question) = reply.ask {
                    // The call stays open until the chef answers; the turn's clock waits with it.
                    self.in_tool = true;
                    self.append(Message::Question, &question.card);
                    self.screen.reveal_latest();
                    self.asking = Some((call, question.options));
                    self.screen.state.activity = Activity::NeedsYou;
                    return Ok(());
                }
                self.current()?.reply(call, &reply.text, reply.success)?;
                for call in reply.calls {
                    self.screen.file(call);
                }
                if let Some(todos) = reply.todos {
                    self.screen.state.todos = todos;
                }
                for (kind, text) in reply.messages {
                    self.append(kind, &text);
                }
                if let Some(value) = reply.refusal {
                    if let Some(reason) = value.get("reason").and_then(Value::as_str) {
                        let next = value.get("next").and_then(Value::as_str).unwrap_or("");
                        self.append(Message::Refusal, &format!("{reason}\n{next}\n"));
                    }
                }
            }
            Output::Status(status) => {
                self.tick = Some(Instant::now() + TICK);
                match status {
                    Ok(status) => {
                        self.screen.kitchen(&status);
                        self.tick_problem = None;
                    }
                    // Said once, not every tick, until it changes or clears.
                    Err(reason) if self.tick_problem.as_ref() != Some(&reason) => {
                        self.append(
                            Message::Refusal,
                            &format!("The kitchen's status could not be read: {reason}\n"),
                        );
                        self.tick_problem = Some(reason);
                    }
                    Err(_) => (),
                }
            }
            Output::Woke(read) => {
                self.waking = false;
                if let Err(reason) = read {
                    self.append(
                        Message::Refusal,
                        &format!("The kitchen's events could not be handled: {reason}\n"),
                    );
                }
            }
            Output::Text(kind, text) => {
                self.append(kind, &text);
                self.ready();
                self.screen.reveal_latest();
            }
            Output::Chunk(kind, text) => self.append(kind, &text),
            Output::Review(review) => {
                self.review = Some(review);
                self.ready();
                self.show_review();
            }
            Output::Receipt(receipt) => {
                if let Some(review) = &mut self.review {
                    review.approved = true;
                }
                let mut text = format!(
                    "Published\nBundle {}\nCommit {}\n",
                    receipt.path.display(),
                    receipt.commit
                );
                if receipt.checks.is_empty() {
                    text.push_str("Checks not run\n");
                }
                for c in receipt.checks {
                    text.push_str(&format!("{}: {}\n", c.name, check_status(c.status, None)));
                }
                if let Some(logs) = self
                    .review
                    .as_ref()
                    .filter(|r| !r.checks.is_empty())
                    .and_then(|r| r.log_directory.as_ref())
                {
                    text.push_str(&format!(
                        "Logs {} (/log CHECK for preview)\n",
                        logs.display()
                    ));
                }
                self.append(Message::Tool, &text);
                self.ready();
                self.screen.reveal_latest();
            }
            Output::Finished(finished) => {
                self.refused = false;
                self.notice(
                    "Final check passed",
                    format!("Commit: {}", finished.commit),
                    "jstack checks the receipt before releasing the station.",
                    Tone::Success,
                    None,
                );
                self.screen.state.activity = Activity::Done;
                self.completion = Some(finished);
                self.closing = true;
            }
            Output::Parked(commit) => {
                self.refused = false;
                self.notice(
                    "Cook parked",
                    format!("Commit: {commit}"),
                    "jstack resumes the slice from this commit.",
                    Tone::Success,
                    None,
                );
                self.screen.state.activity = Activity::Done;
                self.closing = true;
            }
            Output::Done => self.ready(),
            Output::Stopped => self.closing = true,
        }
        Ok(())
    }
    fn event(&mut self, event: provider::Event) -> Result<()> {
        if self.phase == Phase::Stopping && !matches!(event, provider::Event::Usage(_)) {
            return Ok(());
        }
        use provider::Event;
        match event {
            Event::AuthUrl(url) => {
                let child = Command::new("/usr/bin/open")
                    .args(["--", &url])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
                if let Ok(mut child) = child {
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                }
                self.screen.state.activity = Activity::NeedsYou;
                self.notice(
                    "Connect ChatGPT",
                    "Finish in your browser or open the sign-in link.".into(),
                    "",
                    Tone::Action,
                    Some(Link {
                        url,
                        label: Some("Open ChatGPT sign-in".into()),
                    }),
                );
            }
            Event::SignedIn => {
                self.screen.state.sign_in = "signed in".into();
                self.screen.state.notice = None;
                if self.cook() {
                    self.phase = Phase::Admitting;
                    self.current()?.admit_cook()?;
                } else if self.task.is_some() {
                    self.prepare_turn(TurnStart::Fresh)?;
                } else {
                    self.ready();
                }
            }
            Event::Admitted => self.prepare_turn(TurnStart::Fresh)?,
            Event::Settings { model, .. } => self.screen.state.model = Some(printable(&model)),
            Event::Text { delta, item_id } => {
                if self.phase == Phase::Turning {
                    if let Some(task) = &mut self.task {
                        let mut shown = String::new();
                        if task.item.as_deref() != Some(&item_id) {
                            shown = task.claims.finish(task.verification_current);
                            task.item = Some(item_id);
                        }
                        shown.push_str(&task.claims.delta(&delta, task.verification_current));
                        task.remember(&shown);
                        if !shown.is_empty() {
                            self.append(self.reply_kind(), &shown);
                        }
                    }
                }
            }
            Event::Usage(meter) => {
                self.screen.state.meter = Some(Meter {
                    total_tokens: meter.total_tokens,
                    context_tokens: meter.context_tokens,
                    model_context_window: meter.model_context_window,
                    api_price_microusd: meter.api_price_microusd,
                })
            }
            Event::Tool {
                call,
                name,
                arguments,
            } => {
                if self.phase != Phase::Turning {
                    return Ok(());
                }
                let task = self.task.as_mut().ok_or("Tool without an active task")?;
                if matches!(
                    name.as_str(),
                    "run_check" | "create_file" | "edit_file" | "edit_ranges"
                ) {
                    task.verification_current = false;
                }
                let meter = (self.grant == Grant::Managed)
                    .then(|| self.screen.state.meter.as_ref().map(usage_record))
                    .flatten();
                self.worker.submit(Job::Tool {
                    call,
                    name,
                    arguments,
                    meter,
                })?;
                self.in_tool = true;
            }
            Event::Steered => {
                if let Some(task) = &mut self.task {
                    if let Some(text) = task.pending_steer.take() {
                        if text == self.screen.draft() {
                            self.screen.clear_draft();
                        }
                        task.steering = Some(text);
                    }
                }
            }
            Event::SteerFailed(failure) => {
                if let Some(task) = &mut self.task {
                    task.pending_steer = None;
                }
                self.append(
                    Message::Refusal,
                    &format!("{}\n{}\n", failure.reason, failure.next),
                );
            }
            Event::Completed => self.complete()?,
            Event::Failed(failure) => self.failure_code(failure.code, &failure.reason, failure.next),
        }
        Ok(())
    }
    fn complete(&mut self) -> Result<()> {
        if self.phase != Phase::Turning {
            return Ok(());
        }
        if self.in_tool {
            return Err("The provider completed with an outstanding tool".into());
        }
        let task = self.task.as_mut().ok_or("No active task")?;
        if task.pending_steer.is_some() {
            return Err(
                "The turn ended before Codex acknowledged your steering. The draft is still in the composer."
                    .into(),
            );
        }
        let final_text = task.claims.finish(task.verification_current);
        task.remember(&final_text);
        if !final_text.is_empty() {
            self.append(self.reply_kind(), &final_text);
        }
        let task = self.task.as_mut().ok_or("No active task")?;
        let open = self
            .screen
            .state
            .todos
            .iter()
            .filter(|item| !item.done)
            .count();
        if open > 0 && !task.reminded {
            task.reminded = true;
            self.append(
                Message::Tool,
                "Todo reminder: review the open items before finishing.\n",
            );
            return self.prepare_turn(TurnStart::Reminder);
        }
        if open > 0 {
            return Err(format!("{open} checklist items are still open. Review the remaining work.").into());
        }
        let task = self.task.take().ok_or("No active task")?;
        if !self.cook() {
            let record =
                json!({"prompt":task.prompt,"steering":task.steering,"reply":task.response})
                    .to_string();
            if record.len() < 16_000 {
                while self.history_bytes + record.len() + 1 > 16_000 {
                    if let Some(old) = self.history.pop_front() {
                        self.history_bytes -= old.len() + 1;
                    } else {
                        break;
                    }
                }
                self.history_bytes += record.len() + 1;
                self.history.push_back(record);
            }
        }
        let meter = self.screen.state.meter.as_ref().map(usage_record);
        self.worker.submit(Job::Complete {
            text: task.response,
            meter,
        })?;
        self.activity(Phase::Finalising, Activity::Running);
        Ok(())
    }
    fn show_grant(&mut self) {
        let mut text = format!(
            "Workspace access · {}\n",
            match self.grant {
                Grant::Read =>
                    if self.workspace.is_some() {
                        "Read-only"
                    } else {
                        "Review"
                    },
                Grant::Proposal => "Proposal scope",
                Grant::Managed => "Scoped",
                Grant::Review => "Review station",
                Grant::Chef => "Executive chef",
            }
        );
        if let Some(workspace) = &self.workspace {
            text.push_str(&format!("Workspace · {}\n", workspace.display()));
        }
        let saved = if self.workspace.is_none() {
            self.review.as_ref()
        } else {
            None
        };
        if self.grant == Grant::Proposal {
            text.push_str("Reads · pinned to the committed base; /run uses the live checkout\n");
        }
        let paths = saved.map_or(self.scope.as_slice(), |review| review.scope.as_slice());
        let label = if saved.is_some() || self.grant == Grant::Proposal {
            "Allowed proposal path"
        } else {
            "Write scope"
        };
        for path in paths {
            let kind = if path.ends_with('/') {
                "subtree"
            } else {
                "file"
            };
            text.push_str(&format!("{label} · {path} ({kind})\n"));
        }
        let (label, checks): (_, Vec<&str>) = if let Some(review) = saved {
            (
                "Recorded checks (won’t run again)",
                review
                    .checks
                    .iter()
                    .map(|check| check.name.as_str())
                    .collect(),
            )
        } else {
            (
                "Authorised checks",
                self.checks.keys().map(String::as_str).collect(),
            )
        };
        let checks = if checks.is_empty() {
            "none".into()
        } else {
            checks.join(", ")
        };
        text.push_str(&format!("{label} · {checks}\n"));
        self.append(Message::Grant, &text);
    }
    fn status(&mut self) {
        let mut text = format!(
            "Model: {}\n",
            self.screen.state.model.as_deref().unwrap_or("no model")
        );
        if let Some(meter) = &self.screen.state.meter {
            text.push_str(&format!("∑ Tokens: {}\n", meter.total_tokens));
            if let Some(price) = meter.api_price_microusd {
                if price > 0 && price < 10_000 {
                    text.push_str("API estimate: <US$0.01\n");
                } else {
                    text.push_str(&format!(
                        "API estimate: US${:.2}\n",
                        price as f64 / 1_000_000.0
                    ));
                }
            }
        }
        if let Some(review) = &self.review {
            text.push_str(&format!("Review {}\n", review.id));
            if let Some(commit) = &review.commit {
                text.push_str(&format!("Candidate {commit}\n"));
            }
            if let Some(base) = &review.base {
                text.push_str(&format!("Base {base}\n"));
            }
            if !review.scope.is_empty() {
                text.push_str(&format!("Scope: {}\n", review.scope.join(", ")));
            }
            if let Some(directory) = &review.log_directory {
                text.push_str(&format!(
                    "Patch {}\n",
                    directory.join("review.patch").display()
                ));
            }
        }
        self.append(Message::Tool, &text);
    }
    fn show_review(&mut self) {
        let Some(review) = self.review.as_ref() else {
            return;
        };
        let mut summary = String::new();
        if review.checks.is_empty() && review.incomplete.is_none() {
            summary.push_str("Checks not run\n");
        }
        for check in &review.checks {
            summary.push_str(&format!(
                "{}: {}\n",
                check.name,
                check_status(check.status, check.failure.as_deref())
            ));
        }
        let mut patch = review
            .patch
            .as_deref()
            .and_then(crate::ui::review_lines)
            .unwrap_or_default();
        let shown = if !patch.is_empty() {
            patch.push_str(&summary);
            review
                .record_hash
                .as_deref()
                .is_some_and(|digest| self.screen.show_review(digest, &patch))
        } else {
            false
        };
        let (kind, text) = if let Some(problem) = &review.incomplete {
            (Message::Refusal, format!("Review incomplete: {problem}\n"))
        } else if review.checks.iter().any(|check| check.status != Some(0)) {
            (
                Message::Refusal,
                "Cannot publish: required checks did not pass.\n".into(),
            )
        } else if review.approved {
            (Message::Tool, "Consent recorded.\n".into())
        } else if shown {
            (
                Message::Tool,
                format!(
                    "To publish this bundle: /apply {} (after paging through the patch)\n",
                    review.id
                ),
            )
        } else {
            (
                Message::Tool,
                "Clear the selection or enlarge the pane, then type /apply to see the patch.\n"
                    .into(),
            )
        };
        if !shown && !summary.is_empty() {
            self.append(Message::Tool, &summary);
        }
        self.append(kind, &text);
    }
    fn log(&mut self, arg: &str) -> Result<()> {
        let fields: Vec<&str> = arg.split_whitespace().collect();
        let (check, stream, first, last) = match fields.as_slice() {
            [name] => (*name, "stdout", 1, 20),
            [name, stream] => (*name, *stream, 1, 20),
            [name, stream, range] => {
                let (first, last) =
                    args::line_range(range).ok_or("Use a positive inclusive log line range")?;
                (*name, *stream, first, last)
            }
            _ => return Err("Use /log CHECK [stdout|stderr [FIRST-LAST]]".into()),
        };
        let review = self.review.as_ref().ok_or("No saved review is displayed")?;
        let log = review.log(check, stream, first, last)?;
        let bounds = if log.lines.is_empty() {
            "No lines in this range".into()
        } else {
            format!(
                "lines {}-{} of {}",
                log.first,
                log.first + log.lines.len() - 1,
                log.total
            )
        };
        let mut text = format!("{check} · {stream} preview · {bounds}\n");
        for (i, line) in log.lines.iter().enumerate() {
            text.push_str(&format!("{}: {line}\n", i + log.first));
        }
        text.push_str(&format!("Raw log {}\n", log.path.display()));
        self.append(Message::Tool, &text);
        Ok(())
    }
}

/// A journal usage record from the meter: context used, its window and spend so far, which jstack's line check reads.
fn usage_record(m: &Meter) -> Value {
    let mut value =
        json!({"type":"usage","contextTokens":m.context_tokens,"totalTokens":m.total_tokens});
    if let Some(window) = m.model_context_window {
        value["contextWindow"] = json!(window);
    }
    if let Some(price) = m.api_price_microusd {
        value["apiPriceMicrousd"] = json!(price);
    }
    value
}

fn check_status(status: Option<i32>, why: Option<&str>) -> String {
    match status {
        Some(0) => "passed".into(),
        Some(code) => format!("failed (exit {code})"),
        None => why.unwrap_or("not run").into(),
    }
}
fn printable(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect()
}

/// What a line typed while a question waits does: it answers, or it is a slash command that runs, or one held back
/// because it would start other work.
#[derive(Debug, PartialEq, Eq)]
enum Waiting<'a> {
    Answer,
    Command,
    Held(&'a str),
}
fn waiting(text: &str) -> Waiting<'_> {
    match text.split_whitespace().next() {
        Some("/quit" | "/help" | "/status" | "/grant" | "/todo") => Waiting::Command,
        Some(command) if command.starts_with('/') => Waiting::Held(command),
        _ => Waiting::Answer,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn while_a_question_waits_slash_commands_still_work_and_everything_else_answers_it() {
        for command in ["/status", " /quit", "/help", "/grant", "/todo"] {
            assert_eq!(waiting(command), Waiting::Command, "{command}");
        }
        assert_eq!(waiting("/job plan PIL-2"), Waiting::Held("/job"));
        assert_eq!(waiting("/auth"), Waiting::Held("/auth"));
        for answer in ["2", "split it, but after PIL-2", "", "a/b"] {
            assert_eq!(waiting(answer), Waiting::Answer, "{answer}");
        }
    }
}
