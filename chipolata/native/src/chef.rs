//! Chiperus: Chipolata's executive chef mode (specifications/chiperus). It looks after one kitchen from the root of
//! the kitchen's main checkout. Its model reads the kitchen, looks around in the confined shell, records each
//! decision in the trail, and asks and tells the chef. Every route goes to the owner's installed jstack
//! (`jstack __project-chef`), which finds the kitchen from its signed installation record and checks the grant again
//! on current records. Nothing in the kitchen's checkout is ever run.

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

use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::Ed25519KeyPair;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    Result, host,
    managed::evidence::{Journal, uuid},
    tools::{self, Reply},
    trusted_path::{self, FileKind},
    ui::Message,
};

const ROOT_NEXT: &str = "Open a pane at the root of the kitchen's main checkout, the folder holding kitchen.config and its .git folder, and run chipolata --executive-chef there.";
const SOMETHING_ELSE: &str = "Something else";
/// The owner's installed jstack, under their home folder.
const INSTALLED: &str = "Library/Application Support/jstack/bin/jstack";
/// The Keychain service that holds each kitchen's Chiperus key, by its main checkout root.
const KEYCHAIN: &str = "jstack chiperus actor";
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

/// A route that could not finish, in jstack's words. `outcome-unknown` means a write may have been made: the same
/// operation ID, repeated, finishes it or says what happened.
#[derive(Debug, Deserialize)]
pub struct Failed {
    pub code: String,
    pub reason: String,
    pub next: String,
}
impl fmt::Display for Failed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}\nNext: {}", self.reason, self.next)
    }
}
impl Error for Failed {}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct Cooks {
    pub working: usize,
}

/// What the pane shows of the kitchen: its working cooks. Until jstack's level 2 there is no kitchen switch and no
/// parking, so the kitchen is on with none parked, and the pane says so as a default, not a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Status {
    pub working: usize,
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
    pub cook_limit: Option<u32>,
    pub park_minutes: Option<u32>,
    pub cook_model: Option<String>,
    pub problems: Vec<Refused>,
    pub cooks: Cooks,
    /// The values jstack reports as level 1 defaults rather than records: the switch and parking.
    pub defaults: Vec<String>,
}

/// Chiperus's actor key, loaded from the Keychain at launch and never shown to the model. The chef's
/// `jstack chiperus grant` stores it there as "GENERATION SEEDHEX", under the kitchen's main checkout root, and
/// signs the grant that names its public key. Every request to jstack carries its signature.
pub struct ActorKey {
    generation: u64,
    pair: Ed25519KeyPair,
}
impl ActorKey {
    /// The key the Keychain holds for the kitchen at `root`, through `security` on PATH.
    pub fn load(root: &Path) -> Result<Self> {
        let missing = || {
            Refused::new(
                "no-actor-key",
                "The Keychain holds no Chiperus key for this kitchen",
                "Run jstack chiperus grant --owner ACCOUNT in the kitchen's main checkout, then start Chiperus again.",
            )
        };
        let out = Command::new("security")
            .args(["find-generic-password", "-s", KEYCHAIN, "-a"])
            .arg(root)
            .arg("-w")
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("The Keychain could not be read ({e})"))?;
        let text = String::from_utf8(out.stdout).map_err(|_| missing())?;
        let (generation, seed) = text.trim().split_once(' ').ok_or_else(missing)?;
        if !out.status.success() || seed.len() != 64 {
            return Err(Box::new(missing()));
        }
        let mut bytes = [0u8; 32];
        for (i, byte) in bytes.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&seed[2 * i..2 * i + 2], 16).map_err(|_| missing())?;
        }
        Self::from_seed(generation.parse().map_err(|_| missing())?, &bytes)
    }
    fn from_seed(generation: u64, seed: &[u8; 32]) -> Result<Self> {
        let pair = Ed25519KeyPair::from_seed_unchecked(seed)
            .map_err(|_| "The Chiperus key is not an Ed25519 seed")?;
        Ok(Self { generation, pair })
    }
}

/// The owner's installed jstack: one signed JSON request in, one JSON reply out. It runs with a cleared environment,
/// from `/`, so nothing in the kitchen's checkout, PATH or shell settings chooses what answers.
struct Jstack {
    root: PathBuf,
    home: PathBuf,
    program: PathBuf,
    key: ActorKey,
}
impl Jstack {
    fn find(root: &Path, home: &Path, key: ActorKey) -> std::result::Result<Self, Refused> {
        // The home folder may be reached through a symlink; nothing inside the installation may be.
        let program = home
            .canonicalize()
            .unwrap_or_else(|_| home.to_owned())
            .join(INSTALLED);
        if !installed(&program) {
            return Err(Refused::new(
                "no-jstack",
                format!("jstack is not installed for you at {}", program.display()),
                "Install jstack with its installer, then run jstack init in the kitchen's main checkout.",
            ));
        }
        Ok(Self {
            root: root.to_owned(),
            home: home.to_owned(),
            program,
            key,
        })
    }
    /// The request as jstack verifies it: its body's bytes, and the actor key's signature over them.
    fn sign(&self, route: &str, request: Value) -> Result<Value> {
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        let signed = json!({"route":route,"root":self.root,"generation":self.key.generation,"time":time,"request":request})
            .to_string();
        let mut payload = b"jstack-chiperus-request-v1\0".to_vec();
        payload.extend_from_slice(signed.as_bytes());
        let signature = STANDARD.encode(self.key.pair.sign(&payload));
        Ok(json!({"signed": signed, "signature": signature}))
    }
    fn call(&self, route: &str, request: Value) -> Result<Value> {
        let envelope = self.sign(route, request)?;
        let mut child = Command::new(&self.program)
            .args(["__project-chef", route])
            .env_clear()
            .env("HOME", &self.home)
            .env("PATH", "/usr/bin:/bin")
            .env("LC_ALL", "C")
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("jstack could not start ({e})"))?;
        child
            .stdin
            .take()
            .ok_or("jstack has no input")?
            .write_all(&serde_json::to_vec(&envelope)?)?;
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
            _ => Err(Box::new(serde_json::from_value::<Failed>(reply)?)),
        }
    }
    fn report(&self) -> Result<Report> {
        Ok(serde_json::from_value(self.call("kitchen", json!({}))?)?)
    }
}

/// A program this user installed: an executable only they can change, in folders only they or the system can
/// change, reached without a symlink, as Chipolata trusts its own Bun.
fn installed(program: &Path) -> bool {
    program
        .parent()
        .is_some_and(|bin| trusted_path::directory_chain(bin).is_ok())
        && trusted_path::file(program, FileKind::Executable).is_ok()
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
pub fn report(root: &Path, home: &Path, key: ActorKey) -> Result<Report> {
    Jstack::find(root, home, key)?.report()
}

/// `--validate-config`'s lines: the kitchen, its grant, paths, switch, cook limit, park time and cooks' model, then
/// each thing missing with its next step.
pub fn describe(report: &Report) -> String {
    let or = |value: Option<String>, none: &str| value.unwrap_or_else(|| none.into());
    let path = |p: &Option<PathBuf>| p.as_ref().map(|p| p.display().to_string());
    let mut text = format!(
        "Kitchen: {}\nCheckout: {}\nGrant: {}\nPlans: {}\nTrail: {}\nCook limit: {}\nPark time: {}\nCooks' model: {}\nCooks: {} working\n",
        or(report.kitchen.clone(), "none"),
        report.checkout.display(),
        report.grant,
        or(path(&report.plans), "none"),
        or(path(&report.trail), "none"),
        or(report.cook_limit.map(|n| n.to_string()), "not set"),
        or(
            report.park_minutes.map(|n| format!("{n} minutes")),
            "not set"
        ),
        or(report.cook_model.clone(), "not set"),
        report.cooks.working,
    );
    for default in &report.defaults {
        text.push_str(&format!("Default, {default}\n"));
    }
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
/// second executive chef is refused before it reads anything, and the first is untouched. Then the actor key.
pub fn open(
    root: PathBuf,
    home: &Path,
    key: impl FnOnce(&Path) -> Result<ActorKey>,
) -> Result<Kitchen> {
    let lock = lock(&root)?;
    let jstack = Jstack::find(&root, home, key(&root)?)?;
    let report = jstack.report()?;
    if let Some(problem) = report.problems.into_iter().next() {
        return Err(Box::new(problem));
    }
    Ok(Kitchen {
        name: report.kitchen.ok_or("jstack named no kitchen")?,
        status: Status {
            working: report.cooks.working,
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
    pictures: Vec<String>,
    landed: Vec<String>,
    unverified: Vec<String>,
    waits: Vec<String>,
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
        Ok(Self { kitchen, journal })
    }
    /// The kitchen as jstack reports it now, refused if the grant no longer holds.
    pub fn status(&self) -> Result<Status> {
        let report = self.kitchen.jstack.report()?;
        if let Some(problem) = report.problems.into_iter().next() {
            return Err(Box::new(problem));
        }
        Ok(Status {
            working: report.cooks.working,
        })
    }
    /// Starts a turn: jstack checks the grant again on current records and counts the cooks.
    pub fn start(&mut self, prompt: &str) -> Result<Status> {
        if self.journal.in_turn() {
            self.journal
                .record(json!({"type":"outcome","status":"interrupted"}))?;
        }
        let status = self.status()?;
        self.journal
            .record(json!({"type":"prompt","text":prompt}))?;
        Ok(status)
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
        let r = host::run_confined_shell(&self.kitchen.root, &command, cancelled)?;
        if let Some(refusal) = r.refusal {
            return Err(refusal.into());
        }
        // A command's own failure is its outcome, not a refusal: the model reads why from its status and output.
        let status = r.status.ok_or("The command was interrupted")?;
        let mut reply = Reply::value(
            json!({"status":status,"stdout":tail(&r.stdout),"stderr":tail(&r.stderr)}),
            status == 0,
        )?;
        let shown: String = command.split_whitespace().collect::<Vec<_>>().join(" ");
        reply
            .messages
            .push((Message::Tool, format!("Ran {shown} · exit {status}\n")));
        Ok(reply)
    }
    fn trail(&mut self, args: Value) -> Result<Reply> {
        let d: Decision = tools::decode(args)?;
        let request = serde_json::to_value(&d)?;
        // A write that did not happen answers in the contract's shape for its operation: a refusal shows as
        // Chipolata's refusal card, and an unknown outcome says to repeat the same operation ID.
        let value = match self.kitchen.jstack.call("trail", request) {
            Ok(value) => value,
            Err(error) => {
                let (status, code, reason, next) = match error.downcast::<Refused>() {
                    Ok(r) => ("refused", r.code, r.reason, r.next),
                    Err(error) => {
                        let f = error.downcast::<Failed>()?;
                        ("failed", f.code, f.reason, f.next)
                    }
                };
                let mut reply = Reply::refusal(&code, &reason, &next);
                reply.text = json!({"operation":d.operation,"status":status,"code":code,"reason":reason,"next":next}).to_string();
                return Ok(reply);
            }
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
        let Tell {
            card,
            state,
            line,
            pictures,
            landed,
            unverified,
            waits,
        } = tools::decode(args)?;
        let sections = [pictures, landed, unverified, waits];
        if !matches!(state.as_str(), "done" | "blocked")
            || !card_id(&card)
            || !one_line(&line)
            || line.chars().count() > 160
            || sections.iter().flatten().any(|item| !one_line(item))
        {
            return Err(Box::new(Refused::new(
                "tell-refused",
                "Tell the chef only that a card is done or blocked, in one line of up to 160 characters, with a report whose items are each one line",
                "Name the card's ID, done or blocked, one plain line for the lock screen, and each report section as a list of one-line items.",
            )));
        }
        let delivery = self.notify(&state, &card, line.trim())?;
        let mut reply = Reply::value(
            json!({"status":"done","result":{"delivery":delivery}}),
            true,
        )?;
        reply.messages.push((
            Message::Chef,
            render_report(&card, &state, &line, &sections),
        ));
        Ok(reply)
    }
    /// The only writes meant for the chef's phone: one notification record each in the session journal, which the
    /// pane host sends and acknowledges.
    fn notify(&mut self, kind: &str, card: &str, text: &str) -> Result<String> {
        let delivery = uuid()?;
        self.journal.record(
            json!({"type":"notification","delivery":delivery,"kind":kind,"card":card,"text":text}),
        )?;
        Ok(delivery)
    }
}

/// A report as the pane shows it, once: the card and its line, then its four sections in the chef's order, each the
/// items Chiperus gave, or none when it gave none.
pub fn render_report(card: &str, state: &str, line: &str, sections: &[Vec<String>; 4]) -> String {
    let mut text = format!("{card} {state}: {}\n", line.trim());
    for (name, items) in REPORT.iter().zip(sections) {
        text.push_str(&format!("\n## {name}\n"));
        if items.is_empty() {
            text.push_str("None.\n");
        }
        for item in items {
            text.push_str(&format!("- {}\n", item.trim()));
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::{Grant, TurnTools};
    use ring::signature::{ED25519, KeyPair, UnparsedPublicKey};
    use std::{
        net::TcpListener,
        os::unix::fs::PermissionsExt,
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

    /// A stand-in for the owner's installed jstack, at its installed path: it logs each route and its environment,
    /// and answers as the broker does. These tests are about what Chipolata sends and how it shows the answer; the
    /// broker's own tests (jstack/cli/chef.test.ts) cover the routes.
    const BROKER: &str = r#"#!/bin/sh
input=$(cat)
printf '%s %s\n' "$2" "$input" >> "$HOME/routes.log"
env | sort > "$HOME/env-$2.log"
case "$2" in
kitchen) printf '{"kitchen":"pilot","checkout":"/k","grant":"approved","plans":null,"trail":null,"on":true,"cookLimit":2,"parkMinutes":10,"cookModel":null,"cooks":{"working":%s,"parked":0},"defaults":["on: no kitchen switch before jstack level 2","parked: no parking before jstack level 2"],"problems":[]}\n' "$(cat "$HOME/working" 2>/dev/null || echo 0)" ;;
trail) case "$input" in
  *OTHER-9*) echo '{"status":"refused","code":"outside-grant","reason":"OTHER-9 is not a card in this kitchen","next":"Name a card of this kitchen."}'; exit 3 ;;
  *STOPPED-1*) echo '{"status":"failed","code":"outcome-unknown","reason":"The plans commit stopped","next":"Repeat the call with the same operation ID."}'; exit 2 ;;
  esac
  echo '{"operation":"op-1","status":"done","result":{}}' ;;
esac
"#;
    fn broker(home: &Path) -> PathBuf {
        let program = home.join(INSTALLED);
        fs::create_dir_all(program.parent().unwrap()).unwrap();
        fs::write(&program, BROKER).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        program
    }

    struct Fixture {
        _dir: Dir,
        root: PathBuf,
        home: PathBuf,
        session: Session,
    }
    fn fixture() -> Fixture {
        let dir = dir();
        let root = dir.0.join("kitchen");
        let home = dir.0.join("home");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&root).unwrap();
        broker(&home);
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
        let kitchen = open(root.clone(), &home, |_| test_key()).unwrap();
        let mut session = Session::open(kitchen, &home).unwrap();
        session
            .journal
            .record(json!({"type":"prompt","text":"plan"}))
            .unwrap();
        Fixture {
            _dir: dir,
            root,
            home,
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
            fs::read_to_string(self.home.join("routes.log"))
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
        /// A shell command's outcome: its exit status, which must be there, and whether the call succeeded.
        fn ran(&mut self, command: &str) -> (i64, bool, Reply) {
            let reply = self.call("run_readonly", json!({"command":command}));
            let outcome: Value = serde_json::from_str(&reply.text).unwrap();
            let status = outcome["status"]
                .as_i64()
                .unwrap_or_else(|| panic!("{command} answered no exit status: {outcome}"));
            (status, reply.success, reply)
        }
    }
    fn test_key() -> Result<ActorKey> {
        ActorKey::from_seed(4, &[7; 32])
    }
    fn tell(card: &str, state: &str, line: &str) -> Value {
        json!({"card":card,"state":state,"line":line,"pictures":[],"landed":["PIL-1 merged"],"unverified":[],"waits":["Your sign-off on PIL-2"]})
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
    fn every_request_is_signed_by_the_actor_key_and_goes_only_to_the_installed_jstack_with_a_cleared_environment()
     {
        let f = fixture();
        // A shell sets PWD, SHLVL and _ itself.
        let env = fs::read_to_string(f.home.join("env-kitchen.log")).unwrap();
        let seen: Vec<&str> = env
            .lines()
            .filter(|l| {
                !["PWD=", "SHLVL=", "_=", "OLDPWD="]
                    .iter()
                    .any(|p| l.starts_with(p))
            })
            .collect();
        let home = format!("HOME={}", f.home.display());
        assert_eq!(seen, [home.as_str(), "LC_ALL=C", "PATH=/usr/bin:/bin"]);
        assert_eq!(f.routes(), ["kitchen"]);
        // What jstack received verifies against the actor key's public half, over the exact signed bytes.
        let log = fs::read_to_string(f.home.join("routes.log")).unwrap();
        let envelope: Value = serde_json::from_str(log.split_once(' ').unwrap().1.trim()).unwrap();
        let signed = envelope["signed"].as_str().unwrap();
        let body: Value = serde_json::from_str(signed).unwrap();
        assert_eq!(
            (
                &body["route"],
                &body["root"],
                &body["generation"],
                &body["request"]
            ),
            (&json!("kitchen"), &json!(f.root), &json!(4), &json!({}))
        );
        let mut payload = b"jstack-chiperus-request-v1\0".to_vec();
        payload.extend_from_slice(signed.as_bytes());
        let signature = STANDARD
            .decode(envelope["signature"].as_str().unwrap())
            .unwrap();
        let public = test_key().unwrap().pair.public_key().as_ref().to_vec();
        assert!(
            UnparsedPublicKey::new(&ED25519, &public)
                .verify(&payload, &signature)
                .is_ok()
        );
        payload.push(b' ');
        assert!(
            UnparsedPublicKey::new(&ED25519, &public)
                .verify(&payload, &signature)
                .is_err()
        );

        let d = dir();
        let program = broker(&d.0);
        fs::set_permissions(&program, fs::Permissions::from_mode(0o722)).unwrap();
        let find = |home: &Path| Jstack::find(&f.root, home, test_key().unwrap()).err();
        assert_eq!(find(&d.0).unwrap().code, "no-jstack");
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        let bin = program.parent().unwrap();
        fs::set_permissions(bin, fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(find(&d.0).unwrap().code, "no-jstack");
        fs::set_permissions(bin, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(find(&d.0).is_none());
        // A symlink to a program elsewhere is not the installation.
        let linked = dir();
        let link = linked.0.join(INSTALLED);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&program, &link).unwrap();
        assert_eq!(find(&linked.0).unwrap().code, "no-jstack");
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
            (
                "tell_chef",
                json!({"card":"PIL-1","state":"done","line":"landed"}),
            ),
            ("run_readonly", json!({"command":"touch ran","cwd":"/"})),
        ] {
            f.refused(name, args);
        }
        assert_eq!(
            f.routes(),
            ["kitchen"],
            "nothing after the start reached jstack"
        );
        assert!(!f.root.join("ran").exists());
        assert!(!f.journal().iter().any(|r| r["type"] == "notification"));
    }

    #[test]
    fn jstack_refusing_a_card_outside_the_kitchen_answers_in_the_contract_shape_and_writes_nothing()
    {
        let mut f = fixture();
        let before = git(&f.root, &["status", "--porcelain", "--ignored"]);
        let mut d = decision();
        d["trail"] = json!("OTHER-9");
        let reply = f.call("trail_append", d);
        assert!(!reply.success);
        let shape: Value = serde_json::from_str(&reply.text).unwrap();
        assert_eq!(
            (&shape["operation"], &shape["status"], &shape["code"]),
            (&json!("op-1"), &json!("refused"), &json!("outside-grant"))
        );
        assert!(shape["reason"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(shape["next"].as_str().is_some_and(|s| !s.is_empty()));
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
        assert_eq!(f.routes(), ["kitchen", "trail"]);
        assert_eq!(
            git(&f.root, &["status", "--porcelain", "--ignored"]),
            before
        );
    }

    #[test]
    fn a_trail_write_that_may_have_happened_says_so_and_never_that_nothing_changed() {
        let mut f = fixture();
        let mut d = decision();
        d["trail"] = json!("STOPPED-1");
        let reply = f.call("trail_append", d);
        assert!(!reply.success);
        let shape: Value = serde_json::from_str(&reply.text).unwrap();
        assert_eq!(
            (&shape["status"], &shape["code"]),
            (&json!("failed"), &json!("outcome-unknown"))
        );
        assert!(
            shape["next"]
                .as_str()
                .unwrap()
                .contains("same operation ID")
        );
        assert!(!reply.text.to_lowercase().contains("nothing was changed"));
    }

    #[test]
    fn a_failed_command_is_not_a_success_and_is_told_apart_from_a_refusal() {
        let mut f = fixture();
        let (status, success, reply) = f.ran("echo looked");
        assert_eq!((status, success), (0, true));
        assert!(reply.text.contains("looked"));
        let (status, success, reply) = f.ran("/usr/bin/false");
        assert_eq!((status, success), (1, false));
        assert!(
            reply.refusal.is_none(),
            "a command's own failure is not a refusal"
        );
        assert_eq!(
            f.refused("run_readonly", json!({"command":" "}))["code"],
            "bad-command"
        );
    }

    #[test]
    fn a_sandbox_denial_is_a_refusal_even_when_the_command_would_exit_0_and_apart_from_its_own_failure()
     {
        let mut f = fixture();
        for command in [
            "echo x > written.txt",
            "echo x > written.txt 2>/dev/null; exit 0",
            "/usr/bin/nc -z -w 2 127.0.0.1 9",
        ] {
            let refusal = f.refused("run_readonly", json!({ "command": command }));
            assert_eq!(refusal["code"], "sandbox-denied", "{command}");
        }
        let (status, success, reply) = f.ran("/usr/bin/false");
        assert_eq!((status, success), (1, false));
        assert!(reply.refusal.is_none());
        let (status, success, _) = f.ran("echo x > \"$TMPDIR/scratch\" && cat \"$TMPDIR/scratch\"");
        assert_eq!((status, success), (0, true), "scratch stays writable");
        assert!(!f.root.join("written.txt").exists());
    }

    #[test]
    fn the_confined_shell_stops_writes_to_the_project_plans_and_stations_and_network() {
        let mut f = fixture();
        fs::create_dir_all(f.root.join(".stations/S1")).unwrap();
        fs::create_dir_all(f.root.join(".plans/trail")).unwrap();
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
            let reply = f.call("run_readonly", json!({ "command": command }));
            assert!(!reply.success, "{command} ran unchecked");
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
            let reply = f.call("run_readonly", json!({ "command": command }));
            assert!(!reply.success, "{command} succeeded");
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
        f.call("tell_chef", tell("PIL-1", "done", "landed and checked"));
        f.call("tell_chef", tell("PIL-2", "blocked", "needs your sign-off"));
        f.refused("tell_chef", tell("PIL-3", "working", "still going"));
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
        // Chipolata only journals them; the pane host sends them. jstack sees no push.
        assert_eq!(f.routes(), ["kitchen", "trail"]);
    }

    #[test]
    fn the_pane_counts_the_cooks_again_each_time_it_asks() {
        let f = fixture();
        assert_eq!(f.session.status().unwrap(), Status { working: 0 });
        fs::write(f.home.join("working"), "3").unwrap();
        assert_eq!(f.session.status().unwrap(), Status { working: 3 });
        assert_eq!(f.routes(), ["kitchen", "kitchen", "kitchen"]);
    }

    #[test]
    fn a_report_is_shown_once_pictures_landed_unverified_then_what_waits_on_the_chef() {
        let mut f = fixture();
        let report = json!({"card":"PIL-1","state":"done","line":"landed and checked",
            "waits":["Your sign-off on PIL-2"],"unverified":["The phone push"],"landed":["PIL-1 merged"],"pictures":[]});
        let reply = f.call("tell_chef", report);
        assert!(reply.success);
        let shown: Vec<_> = reply
            .messages
            .iter()
            .filter(|(kind, _)| *kind == Message::Chef)
            .map(|(_, text)| text.as_str())
            .collect();
        assert_eq!(
            shown,
            [
                "PIL-1 done: landed and checked\n\n## Pictures\nNone.\n\n## Landed\n- PIL-1 merged\n\n## Unverified\n- The phone push\n\n## Waits on you\n- Your sign-off on PIL-2\n"
            ]
        );
        let mut split = tell("PIL-1", "done", "landed");
        split["landed"] = json!(["two\nlines"]);
        assert_eq!(f.refused("tell_chef", split)["code"], "tell-refused");
    }
}
