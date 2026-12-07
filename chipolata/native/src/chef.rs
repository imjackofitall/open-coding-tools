//! Chiperus: Chipolata's executive chef mode (specifications/chiperus). It looks after one kitchen from the root of
//! the kitchen's main checkout. Its model reads the kitchen, looks around in the confined shell, records each
//! decision in the trail, and asks and tells the chef. Every write goes through jstack's routes
//! (executive-chef/chiperus.ts), which check the kitchen's checkout grant again on current records.

use std::{
    error::Error,
    fmt,
    fs::{self, File, OpenOptions},
    io::Write,
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    Result, host,
    managed::evidence::{Journal, uuid},
    tools::{self, Reply},
    ui::Message,
};

const ROOT_NEXT: &str = "Open a pane at the root of the kitchen's main checkout, the folder holding kitchen.config and its .git folder, and run chipolata --executive-chef there.";
const SOMETHING_ELSE: &str = "Something else";
/// A report's sections, in the order the chef reads them (specifications/chiperus/display.md, "A report").
pub const REPORT: [&str; 4] = ["Pictures", "Landed", "Unverified", "Waits on you"];

/// A refusal in jstack's words: what stopped, and the next step. Nothing changed.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Refused {
    pub code: String,
    pub reason: String,
    pub next: String,
}
impl Refused {
    fn new(code: &str, reason: impl Into<String>, next: &str) -> Self {
        Self {
            code: code.into(),
            reason: reason.into(),
            next: next.into(),
        }
    }
}
impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}\nNext: {}", self.reason, self.next)
    }
}
impl Error for Refused {}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Cooks {
    pub working: usize,
    pub parked: usize,
}

/// What the pane shows of the kitchen: whether it is on, and its cooks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Status {
    pub on: bool,
    pub cooks: Cooks,
}

/// jstack's kitchen route: the kitchen, its grant and settings, and each problem that stops Chiperus starting.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub kitchen: Option<String>,
    pub checkout: PathBuf,
    pub grant: String,
    pub plans: Option<PathBuf>,
    pub trail: Option<PathBuf>,
    pub on: bool,
    pub cook_limit: Option<u32>,
    pub park_minutes: Option<u32>,
    pub cook_model: Option<String>,
    pub problems: Vec<Refused>,
    pub cooks: Cooks,
}

/// The kitchen's copy of jstack's executive chef routes, run by Bun: one JSON request in, one JSON reply out.
struct Jstack {
    root: PathBuf,
    script: PathBuf,
}
impl Jstack {
    fn find(root: &Path) -> std::result::Result<Self, Refused> {
        ["kitchen", "jstack"]
            .iter()
            .map(|dir| root.join(dir).join("executive-chef/chiperus.ts"))
            .find(|script| script.is_file())
            .map(|script| Self {
                root: root.to_owned(),
                script,
            })
            .ok_or_else(|| {
                Refused::new(
                    "no-jstack",
                    "This kitchen has no copy of jstack's executive chef routes",
                    "Run jstack sync in the kitchen so kitchen/executive-chef/chiperus.ts is there.",
                )
            })
    }
    fn call(&self, route: &str, request: Value) -> Result<Value> {
        let mut child = Command::new("bun")
            .args(["--no-install", "--no-env-file"])
            .arg(&self.script)
            .arg(route)
            .current_dir(&self.root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("jstack could not start ({e}). Put Bun 1.4.5 on PATH."))?;
        child
            .stdin
            .take()
            .ok_or("jstack has no input")?
            .write_all(&serde_json::to_vec(&request)?)?;
        let out = child.wait_with_output()?;
        let reply: Value = serde_json::from_slice(&out.stdout).map_err(|_| {
            format!(
                "jstack's {route} route answered no JSON: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )
        })?;
        match out.status.code() {
            Some(0) => Ok(reply),
            Some(3) => Err(Box::new(serde_json::from_value::<Refused>(reply)?)),
            _ => Err(format!(
                "jstack's {route} route could not run: {}",
                reply["reason"].as_str().unwrap_or("no reason given")
            )
            .into()),
        }
    }
    fn report(&self) -> Result<Report> {
        Ok(serde_json::from_value(
            self.call("kitchen", json!({"root": self.root}))?,
        )?)
    }
}

/// The root of a kitchen's main checkout: Chiperus runs nowhere else. A station's `.git` is a file, not a folder.
pub fn root(cwd: &Path) -> std::result::Result<PathBuf, Refused> {
    let refused = || {
        Refused::new(
            "not-a-kitchen",
            format!(
                "{} is not the root of a kitchen's main checkout",
                cwd.display()
            ),
            ROOT_NEXT,
        )
    };
    let root = cwd.canonicalize().map_err(|_| refused())?;
    let git = fs::symlink_metadata(root.join(".git")).map_err(|_| refused())?;
    if !git.is_dir() || !root.join("kitchen.config").is_file() {
        return Err(refused());
    }
    Ok(root)
}

/// The kitchen's one executive chef lock, held for as long as the file lives; the system drops it when the process ends.
pub fn lock(root: &Path) -> std::result::Result<File, Refused> {
    let dir = root.join(".git/jstack");
    let file = fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .and_then(|()| {
            OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(dir.join("chiperus.lock"))
        })
        .map_err(|e| {
            Refused::new(
                "lock-unavailable",
                format!("The kitchen's executive chef lock cannot be opened: {e}"),
                "Check that .git/jstack in the kitchen's main checkout is yours and writable.",
            )
        })?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(Refused::new(
            "kitchen-busy",
            "Another executive chef is already running for this kitchen",
            "Use the pane it runs in, or quit it there before starting another.",
        ));
    }
    Ok(file)
}

/// jstack's report on the kitchen at `root`, read for --validate-config: it takes no lock and starts nothing.
pub fn report(root: &Path) -> Result<Report> {
    Jstack::find(root)?.report()
}

/// `--validate-config`'s lines: the kitchen, its grant, paths, switch, cook limit, park time and cooks' model, then
/// each thing missing with its next step.
pub fn describe(report: &Report) -> String {
    let or = |value: Option<String>, none: &str| value.unwrap_or_else(|| none.into());
    let path = |p: &Option<PathBuf>| p.as_ref().map(|p| p.display().to_string());
    let mut text = format!(
        "Kitchen: {}\nCheckout: {}\nGrant: {}\nPlans: {}\nTrail: {}\nKitchen is {}\nCook limit: {}\nPark time: {}\nCooks' model: {}\n",
        or(report.kitchen.clone(), "none"),
        report.checkout.display(),
        report.grant,
        or(path(&report.plans), "none"),
        or(path(&report.trail), "none"),
        if report.on { "on" } else { "off" },
        or(report.cook_limit.map(|n| n.to_string()), "not set"),
        or(
            report.park_minutes.map(|n| format!("{n} minutes")),
            "not set"
        ),
        or(report.cook_model.clone(), "not set"),
    );
    for p in &report.problems {
        text.push_str(&format!(
            "Missing [{}]: {}\nNext: {}\n",
            p.code, p.reason, p.next
        ));
    }
    text.push_str(if report.problems.is_empty() {
        "Configuration valid. No model connected and no pane opened.\n"
    } else {
        "Chiperus would refuse to start. No model connected and no pane opened.\n"
    });
    text
}

/// A kitchen Chiperus may run in: its checkout grant approved, its settings present, and its lock held.
pub struct Kitchen {
    pub root: PathBuf,
    pub name: String,
    pub status: Status,
    jstack: Jstack,
    _lock: File,
}

/// Opens the kitchen at `root` for this process, before any pane or model connection. The lock comes first, so a
/// second executive chef is refused before it reads anything, and the first is untouched.
pub fn open(root: PathBuf) -> Result<Kitchen> {
    let lock = lock(&root)?;
    let jstack = Jstack::find(&root)?;
    let report = jstack.report()?;
    if let Some(problem) = report.problems.into_iter().next() {
        return Err(Box::new(problem));
    }
    Ok(Kitchen {
        name: report.kitchen.ok_or("jstack named no kitchen")?,
        status: Status {
            on: report.on,
            cooks: report.cooks,
        },
        root,
        jstack,
        _lock: lock,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shell {
    command: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    operation: String,
    trail: String,
    phase: String,
    decision: String,
    why: String,
    evidence: String,
    result: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    question: String,
    options: Vec<Choice>,
    preferred: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    label: String,
    why: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Tell {
    card: String,
    state: String,
    line: String,
}

/// A question card as the pane shows it, and its options in that order, Something else last.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    pub card: String,
    pub options: Vec<String>,
}

fn one_line(text: &str) -> bool {
    !text.trim().is_empty() && !text.contains(['\n', '\r'])
}

/// A card ID such as CHP-9.
fn card_id(text: &str) -> bool {
    let Some((prefix, number)) = text.split_once('-') else {
        return false;
    };
    prefix.starts_with(|c: char| c.is_ascii_uppercase())
        && prefix
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        && number.starts_with(|c: char| ('1'..='9').contains(&c))
        && number.bytes().all(|b| b.is_ascii_digit())
}

/// One question, three to six researched options with the preferred one first but not chosen, and Something else
/// last. The chef answers with an option's number or in their own words.
pub fn question_card(ask: &Ask) -> std::result::Result<Question, Refused> {
    let refused = |reason: &str| {
        Refused::new(
            "question-refused",
            reason,
            "Ask one question on one line, with three to six options, each a label and why, and name your preferred option's exact label.",
        )
    };
    if !one_line(&ask.question) {
        return Err(refused("A question card holds one question, on one line"));
    }
    if !(3..=6).contains(&ask.options.len()) {
        return Err(refused(
            "Offer three to six researched options; the pane adds Something else",
        ));
    }
    for (i, option) in ask.options.iter().enumerate() {
        if !one_line(&option.label)
            || !one_line(&option.why)
            || option.label.trim().eq_ignore_ascii_case(SOMETHING_ELSE)
            || ask.options[..i]
                .iter()
                .any(|o| o.label.trim().eq_ignore_ascii_case(option.label.trim()))
        {
            return Err(refused(
                "Each option needs its own one-line label and why, and none may be Something else",
            ));
        }
    }
    let preferred = ask
        .options
        .iter()
        .position(|o| o.label == ask.preferred)
        .ok_or_else(|| {
            refused("The preferred option must be one of the options, by its exact label")
        })?;
    let order =
        std::iter::once(preferred).chain((0..ask.options.len()).filter(|&i| i != preferred));
    let mut card = format!("{}\n", ask.question.trim());
    let mut options = Vec::with_capacity(ask.options.len() + 1);
    for (n, i) in order.enumerate() {
        let Choice { label, why } = &ask.options[i];
        let mark = if n == 0 { " (preferred)" } else { "" };
        card.push_str(&format!(
            "{}. {}{mark}: {}\n",
            n + 1,
            label.trim(),
            why.trim()
        ));
        options.push(label.trim().to_owned());
    }
    options.push(SOMETHING_ELSE.into());
    card.push_str(&format!(
        "{}. {SOMETHING_ELSE}\nAnswer with a number, or in your own words.\n",
        options.len()
    ));
    Ok(Question { card, options })
}

/// The chef's answer for the model: an option's number becomes its label, anything else is their own words.
pub fn answer(options: &[String], text: &str) -> Value {
    let text = text.trim();
    match text
        .parse::<usize>()
        .ok()
        .and_then(|n| Some((n, options.get(n.checked_sub(1)?)?)))
    {
        Some((n, label)) => json!({"answer": label, "option": n}),
        None => json!({"answer": text}),
    }
}

/// Whether a report has its four sections, each a heading line of its own, in the order the chef reads them.
pub fn report_in_order(text: &str) -> bool {
    let seen: Vec<usize> = text
        .lines()
        .filter_map(|line| {
            let heading = line
                .trim()
                .trim_start_matches(['#', '*', ' '])
                .trim_end_matches([':', '*', ' ']);
            REPORT.iter().position(|s| s.eq_ignore_ascii_case(heading))
        })
        .collect();
    seen == [0, 1, 2, 3]
}

fn tail(bytes: &[u8]) -> String {
    String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(10_000)..]).into_owned()
}

/// The executive chef's working session: its kitchen and its journal, on the worker thread.
pub struct Session {
    kitchen: Kitchen,
    journal: Journal,
}
impl Session {
    pub fn open(kitchen: Kitchen, home: &Path) -> Result<Self> {
        let journal = Journal::open_chef(home, &kitchen.root, &kitchen.name)?;
        let session = Self { kitchen, journal };
        // A restart sends every notification the pane host never acknowledged.
        session.push();
        Ok(session)
    }
    /// Sends the journal's unacknowledged notifications. One that is not acknowledged waits for the next push.
    fn push(&self) -> bool {
        self.kitchen
            .jstack
            .call(
                "push",
                json!({"root": self.kitchen.root, "sessions": self.journal.directory()}),
            )
            .is_ok_and(|reply| reply["waiting"].as_array().is_some_and(Vec::is_empty))
    }
    /// Starts a turn: jstack checks the grant again on current records and counts the cooks.
    pub fn start(&mut self, prompt: &str) -> Result<Status> {
        if self.journal.in_turn() {
            self.journal
                .record(json!({"type":"outcome","status":"interrupted"}))?;
        }
        let report = self.kitchen.jstack.report()?;
        if let Some(problem) = report.problems.into_iter().next() {
            return Err(Box::new(problem));
        }
        self.journal
            .record(json!({"type":"prompt","text":prompt}))?;
        Ok(Status {
            on: report.on,
            cooks: report.cooks,
        })
    }
    pub fn finish(&mut self, text: &str, meter: Option<Value>) -> Result<()> {
        if !text.is_empty() {
            self.journal.record(json!({"type":"text","text":text}))?;
        }
        if let Some(meter) = meter {
            self.journal.record(meter)?;
        }
        self.journal
            .record(json!({"type":"outcome","status":"completed"}))
    }
    pub fn record_tool(&mut self, name: &str, reply: &Reply) -> Result<()> {
        let mut event = json!({"type":"tool","name":name,"success":reply.success});
        if let Some(refusal) = &reply.refusal {
            for field in ["code", "reason", "next"] {
                if let Some(value) = refusal.get(field) {
                    event[field] = value.clone();
                }
            }
        }
        self.journal.record(event)
    }
    /// Whether a tool is the executive chef's own; any other is Chipolata's to answer.
    pub fn owns(name: &str) -> bool {
        matches!(
            name,
            "run_readonly" | "trail_append" | "ask_chef" | "tell_chef"
        )
    }
    pub fn call(&mut self, name: &str, args: Value, cancelled: &AtomicBool) -> Result<Reply> {
        match name {
            "run_readonly" => self.shell(args, cancelled),
            "trail_append" => self.trail(args),
            "ask_chef" => self.ask(args),
            "tell_chef" => self.tell(args),
            _ => unreachable!("only the executive chef's own tools reach its session"),
        }
    }
    /// The confined shell: Chipolata's macOS sandbox at the kitchen's main checkout, with no network and writes only
    /// to its own scratch folder.
    fn shell(&mut self, args: Value, cancelled: &AtomicBool) -> Result<Reply> {
        let Shell { command } = tools::decode(args)?;
        if command.trim().is_empty() {
            return Err(Box::new(Refused::new(
                "bad-command",
                "The command is empty",
                "Name one command to run, such as git log -5.",
            )));
        }
        let r = host::run_check_stream(&self.kitchen.root, &command, cancelled, &mut |_, _| {})?;
        if let Some(refusal) = r.refusal {
            return Err(refusal.into());
        }
        let status = r.status.ok_or("The command was interrupted")?;
        let mut reply = Reply::value(
            json!({"status":status,"stdout":tail(&r.stdout),"stderr":tail(&r.stderr)}),
            true,
        )?;
        let shown: String = command.split_whitespace().collect::<Vec<_>>().join(" ");
        reply
            .messages
            .push((Message::Tool, format!("Ran {shown} · exit {status}\n")));
        Ok(reply)
    }
    fn trail(&mut self, args: Value) -> Result<Reply> {
        let d: Decision = tools::decode(args)?;
        // A refused write answers in the contract's shape for its operation, and shows as Chipolata's refusal card.
        let refused = |r: &Refused| {
            let mut reply = Reply::refusal(&r.code, &r.reason, &r.next);
            reply.text = json!({"operation":d.operation,"status":"refused","code":r.code,"reason":r.reason,"next":r.next}).to_string();
            reply
        };
        if d.trail != "kitchen" && !card_id(&d.trail) {
            return Ok(refused(&Refused::new(
                "outside-grant",
                format!("{} is not a card of this kitchen or its own trail", d.trail),
                "Name the card's ID, such as CHP-9, or kitchen for a decision made before any card exists.",
            )));
        }
        let mut request = serde_json::to_value(&d)?;
        request["root"] = json!(self.kitchen.root);
        let value = match self.kitchen.jstack.call("trail", request) {
            Ok(value) => value,
            Err(error) => return error.downcast::<Refused>().map(|r| refused(&r)),
        };
        let mut reply = Reply::value(value, true)?;
        let what = if d.result == "planned" {
            "Planned"
        } else {
            "Recorded"
        };
        reply.messages.push((
            Message::Tool,
            format!("{what} {} · {}\n", d.trail, d.decision),
        ));
        Ok(reply)
    }
    fn ask(&mut self, args: Value) -> Result<Reply> {
        let ask: Ask = tools::decode(args)?;
        let question = question_card(&ask)?;
        self.notify("question", "", ask.question.trim())?;
        let mut reply = Reply::value(json!({"status":"asked"}), true)?;
        reply.ask = Some(question);
        Ok(reply)
    }
    fn tell(&mut self, args: Value) -> Result<Reply> {
        let Tell { card, state, line } = tools::decode(args)?;
        if !matches!(state.as_str(), "done" | "blocked")
            || !card_id(&card)
            || !one_line(&line)
            || line.chars().count() > 160
        {
            return Err(Box::new(Refused::new(
                "tell-refused",
                "Tell the chef only that a card is done or blocked, in one line of up to 160 characters",
                "Name the card's ID, done or blocked, and one plain line for the lock screen.",
            )));
        }
        let (delivery, pushed) = self.notify(&state, &card, line.trim())?;
        let mut reply = Reply::value(
            json!({"status":"done","result":{"delivery":delivery,"pushed":pushed}}),
            true,
        )?;
        reply.messages.push((
            Message::Tool,
            format!("Told the chef · {card} {state}: {}\n", line.trim()),
        ));
        Ok(reply)
    }
    /// The only writes that reach the chef's phone: one notification record each, then a push.
    fn notify(&mut self, kind: &str, card: &str, text: &str) -> Result<(String, bool)> {
        let delivery = uuid()?;
        self.journal.record(
            json!({"type":"notification","delivery":delivery,"kind":kind,"card":card,"text":text}),
        )?;
        Ok((delivery, self.push()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::{Grant, TurnTools};
    use std::{
        net::TcpListener,
        sync::atomic::{AtomicU64, Ordering},
    };

    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn dir() -> Dir {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "chipolata-chef-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Dir(path.canonicalize().unwrap())
    }
    fn git(root: &Path, args: &[&str]) -> String {
        let out = Command::new("/usr/bin/git")
            .arg("-C")
            .arg(root)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    // A kitchen checkout whose jstack routes are a stand-in that logs each route it is asked for and answers done:
    // these tests are about what Chipolata lets through to jstack, and jstack's own tests cover the routes.
    struct Fixture {
        _dir: Dir,
        root: PathBuf,
        session: Session,
    }
    fn fixture() -> Fixture {
        let dir = dir();
        let root = dir.0.join("kitchen");
        let home = dir.0.join("home");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(root.join("jstack/executive-chef")).unwrap();
        git(&root, &["init", "-q", "-b", "main", "--template="]);
        fs::write(
            root.join("kitchen.config"),
            "[team]\ncook_limit = 1\npark_minutes = 5\n",
        )
        .unwrap();
        fs::write(root.join("README.md"), "# Pilot\n").unwrap();
        git(&root, &["add", "README.md", "kitchen.config"]);
        git(
            &root,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.test",
                "commit",
                "-qm",
                "start",
            ],
        );
        fs::write(
            root.join("jstack/executive-chef/chiperus.ts"),
            "import fs from \"node:fs\";\nconst input = fs.readFileSync(0, \"utf8\");\nfs.appendFileSync(\"../routes.log\", `${process.argv[2]} ${input}\\n`);\nconsole.log(JSON.stringify(process.argv[2] === \"push\" ? { sent: [], waiting: [] } : { operation: \"op\", status: \"done\", result: {} }));\n",
        )
        .unwrap();
        let root = root.canonicalize().unwrap();
        let kitchen = Kitchen {
            name: "pilot".into(),
            status: Status {
                on: true,
                cooks: Cooks::default(),
            },
            jstack: Jstack::find(&root).unwrap(),
            _lock: lock(&root).unwrap(),
            root: root.clone(),
        };
        let mut session = Session::open(kitchen, &home).unwrap();
        session
            .journal
            .record(json!({"type":"prompt","text":"plan"}))
            .unwrap();
        Fixture {
            _dir: dir,
            root,
            session,
        }
    }
    impl Fixture {
        fn call(&mut self, name: &str, args: Value) -> Reply {
            let reply = if Session::owns(name) {
                self.session
                    .call(name, args, &AtomicBool::new(false))
                    .unwrap_or_else(|e| tools::error_reply(e.as_ref()))
            } else {
                let mut host = host::Host::read_only(&self.root).unwrap();
                TurnTools::default()
                    .call(&mut host, Grant::Chef, name, Value::Null)
                    .unwrap()
            };
            self.session.record_tool(name, &reply).unwrap();
            reply
        }
        fn routes(&self) -> Vec<String> {
            fs::read_to_string(self.root.parent().unwrap().join("routes.log"))
                .unwrap_or_default()
                .lines()
                .map(|line| line.split(' ').next().unwrap().to_owned())
                .collect()
        }
        fn journal(&self) -> Vec<Value> {
            fs::read_to_string(
                self.session
                    .journal
                    .directory()
                    .join(format!("{}.jsonl", self.session.journal.id)),
            )
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
        }
        fn refused(&mut self, name: &str, args: Value) -> Value {
            let reply = self.call(name, args);
            let refusal = reply.refusal.expect("a refusal");
            assert!(!reply.success);
            assert!(refusal["reason"].as_str().is_some_and(|s| !s.is_empty()));
            assert!(refusal["next"].as_str().is_some_and(|s| !s.is_empty()));
            refusal
        }
    }
    fn decision() -> Value {
        json!({"operation":"op-1","trail":"PIL-1","phase":"plan","decision":"open one cook","why":"one slice","evidence":"the brief","result":"planned"})
    }
    fn ask() -> Value {
        json!({"question":"Split PIL-1 or land it whole?","options":[
            {"label":"Land it whole","why":"one review"},
            {"label":"Split it in two","why":"smaller reviews, each lands alone"},
            {"label":"Wait for PIL-2","why":"it changes the same page"}],"preferred":"Split it in two"})
    }

    #[test]
    fn a_tool_call_with_a_missing_or_unknown_field_is_refused_and_nothing_runs() {
        let mut f = fixture();
        let mut extra = decision();
        extra["slice"] = json!("S1");
        let mut missing = decision();
        missing.as_object_mut().unwrap().remove("why");
        let mut option = ask();
        option["options"][0]["score"] = json!(3);
        for (name, args) in [
            ("trail_append", extra),
            ("trail_append", missing),
            ("ask_chef", option),
            ("tell_chef", json!({"card":"PIL-1","state":"done"})),
            ("run_readonly", json!({"command":"touch ran","cwd":"/"})),
        ] {
            f.refused(name, args);
        }
        assert_eq!(f.routes(), ["push"], "only the start's push reached jstack");
        assert!(!f.root.join("ran").exists());
        assert!(!f.journal().iter().any(|r| r["type"] == "notification"));
    }

    #[test]
    fn outside_the_grant_the_executive_chef_is_refused_and_nothing_is_written() {
        let mut f = fixture();
        let before = git(&f.root, &["status", "--porcelain", "--ignored"]);
        for trail in ["../../elsewhere", "pil-1", "PIL-0", ".plans/x"] {
            let mut d = decision();
            d["trail"] = json!(trail);
            let reply = f.call("trail_append", d);
            assert!(!reply.success);
            let shape: Value = serde_json::from_str(&reply.text).unwrap();
            assert_eq!(
                (&shape["operation"], &shape["status"], &shape["code"]),
                (&json!("op-1"), &json!("refused"), &json!("outside-grant"))
            );
            assert!(shape["reason"].as_str().is_some_and(|s| !s.is_empty()));
            assert!(shape["next"].as_str().is_some_and(|s| !s.is_empty()));
        }
        let declared: Vec<String> = tools::declarations(Grant::Chef)
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect();
        for name in [
            "create_file",
            "edit_file",
            "edit_ranges",
            "propose_edits",
            "run_check",
        ] {
            assert!(!declared.iter().any(|d| d == name), "{name} is declared");
            assert_eq!(f.refused(name, json!({}))["code"], "tool-not-granted");
        }
        assert_eq!(f.routes(), ["push"]);
        assert_eq!(
            git(&f.root, &["status", "--porcelain", "--ignored"]),
            before
        );
    }

    #[test]
    fn the_confined_shell_stops_writes_to_the_project_plans_and_stations_and_network() {
        let mut f = fixture();
        fs::create_dir_all(f.root.join(".stations/S1")).unwrap();
        fs::create_dir_all(f.root.join(".plans/trail")).unwrap();
        let ran = f.call("run_readonly", json!({"command":"echo looked"}));
        assert!(ran.success);
        assert!(ran.text.contains("looked"));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        for command in [
            "echo x > written.txt".to_string(),
            "echo x > .plans/trail/PIL-1.tsv".into(),
            "echo x > .stations/S1/x".into(),
            "mkdir .plans/new".into(),
            format!("/usr/bin/curl -s --max-time 2 http://127.0.0.1:{port}/"),
            format!("/usr/bin/nc -z -w 2 127.0.0.1 {port}"),
        ] {
            let reply = f.call("run_readonly", json!({"command":command}));
            let status: Value = serde_json::from_str(&reply.text).unwrap();
            assert_ne!(status["status"], 0, "{command} ran unchecked");
        }
        assert!(
            listener
                .accept()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::WouldBlock)
        );
        for path in [
            "written.txt",
            ".plans/trail/PIL-1.tsv",
            ".stations/S1/x",
            ".plans/new",
        ] {
            assert!(!f.root.join(path).exists(), "{path} was written");
        }
    }

    #[test]
    fn the_executive_chef_cannot_push_tag_release_or_rewrite_history() {
        let mut f = fixture();
        let root = f.root.clone();
        let refs = || {
            git(
                &root,
                &["for-each-ref", "--format=%(refname) %(objectname)"],
            ) + &git(&root, &["rev-parse", "HEAD"])
        };
        let before = refs();
        for name in ["push", "tag", "release", "land"] {
            assert_eq!(f.refused(name, json!({}))["code"], "tool-not-granted");
        }
        for command in [
            "git push origin main",
            "git tag v1.0.0",
            "git commit --allow-empty -m rewrite",
            "git update-ref refs/heads/main HEAD",
            "git reset --hard HEAD",
        ] {
            let reply = f.call("run_readonly", json!({"command":command}));
            let status: Value = serde_json::from_str(&reply.text).unwrap_or(Value::Null);
            assert_ne!(status["status"], 0, "{command} succeeded");
        }
        assert_eq!(refs(), before);
    }

    #[test]
    fn a_question_card_offers_three_options_preferred_first_and_something_else_last() {
        let mut f = fixture();
        let reply = f.call("ask_chef", ask());
        let question = reply.ask.expect("a question for the pane");
        assert_eq!(
            question.card,
            "Split PIL-1 or land it whole?\n1. Split it in two (preferred): smaller reviews, each lands alone\n2. Land it whole: one review\n3. Wait for PIL-2: it changes the same page\n4. Something else\nAnswer with a number, or in your own words.\n"
        );
        assert_eq!(
            question.options,
            [
                "Split it in two",
                "Land it whole",
                "Wait for PIL-2",
                "Something else"
            ]
        );
        // Nothing is chosen for the chef: only their answer picks an option.
        assert_eq!(
            answer(&question.options, " 2 "),
            json!({"answer":"Land it whole","option":2})
        );
        assert_eq!(
            answer(&question.options, "split, but after PIL-2"),
            json!({"answer":"split, but after PIL-2"})
        );
        let mut two = ask();
        two["options"].as_array_mut().unwrap().pop();
        let mut unnamed = ask();
        unnamed["preferred"] = json!("Split");
        let mut own = ask();
        own["options"][2]["label"] = json!("something else");
        let mut twice = ask();
        twice["question"] = json!("Split it?\nOr wait?");
        for bad in [two, unnamed, own, twice] {
            assert_eq!(f.refused("ask_chef", bad)["code"], "question-refused");
        }
    }

    #[test]
    fn only_asking_and_telling_the_chef_write_a_notification() {
        let mut f = fixture();
        f.call("trail_append", decision());
        f.call("run_readonly", json!({"command":"echo hi"}));
        f.call("ask_chef", ask());
        f.call(
            "tell_chef",
            json!({"card":"PIL-1","state":"done","line":"landed and checked"}),
        );
        f.call(
            "tell_chef",
            json!({"card":"PIL-2","state":"blocked","line":"needs your sign-off"}),
        );
        f.refused(
            "tell_chef",
            json!({"card":"PIL-3","state":"working","line":"still going"}),
        );
        let notices: Vec<_> = f
            .journal()
            .into_iter()
            .filter(|r| r["type"] == "notification")
            .collect();
        assert_eq!(
            notices
                .iter()
                .map(|n| (n["kind"].as_str().unwrap(), n["card"].as_str().unwrap()))
                .collect::<Vec<_>>(),
            [("question", ""), ("done", "PIL-1"), ("blocked", "PIL-2")]
        );
        assert!(notices.iter().all(|n| {
            n["delivery"]
                .as_str()
                .is_some_and(crate::managed::uuid_shape)
        }));
        // Each notification is pushed as it is written, after the start's push of any left from before.
        assert_eq!(f.routes(), ["push", "trail", "push", "push", "push"]);
    }

    #[test]
    fn a_report_lists_pictures_landed_unverified_then_what_waits_on_the_chef() {
        let ordered = "## Pictures\n![board](shot.png)\n## Landed\nPIL-1\n**Unverified:**\nThe phone push.\nWaits on you:\nNothing needs you.\n";
        assert!(report_in_order(ordered));
        let landed_first =
            "## Landed\nPIL-1\n## Pictures\nnone\n## Unverified\nnone\n## Waits on you\nnothing\n";
        assert!(!report_in_order(landed_first));
        assert!(!report_in_order(
            "## Pictures\n## Landed\n## Waits on you\n"
        ));
        assert!(!report_in_order("Landed PIL-1 and it works."));
    }
}
