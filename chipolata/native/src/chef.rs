//! Chiperus: Chipolata's executive chef mode (specifications/chiperus). It looks after one kitchen from the root of
//! the kitchen's main checkout. Its model reads the kitchen, its trail and its events, looks around in the confined
//! shell, records each decision in the trail, and asks and tells the chef. Every route goes to the owner's installed
//! jstack (`jstack __project-chef ROUTE ROOT`), which finds the kitchen from its signed installation record and its
//! signed binding, and checks the grant again on current records. Nothing in the kitchen's checkout is ever run.
//!
//! Each request is the frozen envelope, `{operation, destination, verb, request, time}`, signed with Chiperus's actor
//! key over "jstack-chiperus-request-v1\0" and the envelope's RFC 8785 canonical JSON
//! (specifications/jstack/api-contract.md, "Settled while building").
//!
//! On start, Chiperus first sorts out what a stop left half done, from jstack's records alone: it closes each planned
//! decision jstack has answered or fenced, then reads the event log from the place it saved, or from the start of a
//! new epoch, saving its place after each event it handled.

use std::{
    error::Error,
    ffi::{CStr, CString, OsStr},
    fmt,
    fs::{self, File, OpenOptions},
    io::Write,
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd, RawFd},
        unix::{
            ffi::OsStrExt,
            fs::{DirBuilderExt, OpenOptionsExt},
        },
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::Duration,
};

use ring::{rand::SecureRandom, signature::Ed25519KeyPair, signature::KeyPair};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    Result, host,
    keychain::Credentials,
    managed::evidence::{Journal, uuid},
    tools::{self, Reply},
    trusted_path::{self, FileKind},
    ui::Message,
};

const ROOT_NEXT: &str = "Open a pane at the root of the kitchen's main checkout, the folder holding kitchen.config and its .git folder, and run chipolata --executive-chef there.";
const SOMETHING_ELSE: &str = "Something else";
/// The owner's installed jstack, under their account folder.
const INSTALLED: &str = "Library/Application Support/jstack/bin/jstack";
/// How many times Chiperus asks for a result row jstack answers `open`, and the first pause between asks, doubled
/// each time: jstack is still admitting the write, which seldom takes long.
const OPEN_ASKS: u32 = 5;
const OPEN_PAUSE: Duration = Duration::from_millis(50);
/// A report's sections, in the order the chef reads them (specifications/chiperus/display.md, "A report").
pub const REPORT: [&str; 4] = ["Pictures", "Landed", "Unverified", "Waits on you"];
/// jstack's refusals that mean this key is not the one the current actor grant names: try the next stored key.
const NOT_THIS_KEY: [&str; 3] = ["stale-grant", "revoked", "no-actor-grant"];
/// Of those, the ones that confirm the key is retired: the current grant names another key, or none. Only these
/// remove a granted key; a missing or unreadable grant may be put right, and the key kept for it.
const RETIRED: [&str; 2] = ["stale-grant", "revoked"];
/// The domain tag every actor request is signed under.
const DOMAIN: &[u8] = b"jstack-chiperus-request-v1\0";

/// A refusal in jstack's words: what stopped, and the next step. Nothing changed. `read_events` adds the new epoch
/// when the log was reset.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Refused {
    pub code: String,
    pub reason: String,
    pub next: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<String>,
}
impl Refused {
    fn new(code: &str, reason: impl Into<String>, next: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            reason: reason.into(),
            next: next.into(),
            epoch: None,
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
/// request ID, repeated, finishes it or says what happened.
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

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct Switch {
    pub state: String,
    pub recorded: bool,
    pub since: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct Cooks {
    pub working: usize,
    pub quiet: usize,
    pub parked: usize,
    pub stopped: usize,
}

/// `kitchen_status`: the kitchen as jstack records it, which the pane renders as it is.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct Status {
    pub kitchen: String,
    pub name: String,
    pub binding: String,
    pub level: u32,
    pub switch: Switch,
    pub cooks: Cooks,
    pub cook_limit: Option<u32>,
    pub park_minutes: Option<u32>,
    pub cook_model: Option<String>,
    pub epoch: String,
    pub seq: u64,
}

/// jstack's kitchen route: the kitchen, its binding's state and paths, and each problem that stops Chiperus
/// starting. The settings come from kitchen_status.
#[derive(Debug, Deserialize)]
pub struct Report {
    pub kitchen: String,
    pub checkout: PathBuf,
    pub binding: String,
    pub plans: String,
    pub trail: String,
    pub problems: Vec<Refused>,
}

/// One of Chiperus's actor keys, never shown to the model. Chipolata makes it, keeps it in the Keychain and names only
/// its public half; the chef's `jstack actor grant` names that half in the kitchen's grant.
pub struct ActorKey {
    pair: Ed25519KeyPair,
    public: String,
}
impl ActorKey {
    fn from_seed(seed: &[u8]) -> Result<Self> {
        let pair = Ed25519KeyPair::from_seed_unchecked(seed)
            .map_err(|_| "The Chiperus key is not an Ed25519 seed")?;
        let public = hex(pair.public_key().as_ref());
        Ok(Self { pair, public })
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A kitchen's keys in the store, each `<root> <state> <public key>`: granted once jstack has accepted it, pending
/// until then. A retired key is removed; a pending one waits for the chef's grant.
struct Stored {
    account: String,
    granted: bool,
    key: ActorKey,
}

fn stored(root: &Path, credentials: &dyn Credentials) -> Result<Vec<Stored>> {
    let prefix = format!("{} ", root.display());
    let mut keys = Vec::new();
    for account in credentials.accounts()? {
        let Some((state, public)) = account
            .strip_prefix(&prefix)
            .and_then(|rest| rest.split_once(' '))
        else {
            continue;
        };
        if !matches!(state, "granted" | "pending") {
            continue;
        }
        let secret = credentials.get(&account)?;
        let seed: Vec<u8> = std::str::from_utf8(&secret)
            .ok()
            .filter(|s| s.len() == 64)
            .and_then(|s| {
                (0..32)
                    .map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok())
                    .collect()
            })
            .ok_or("A Chiperus key in the Keychain is not a seed")?;
        let key = ActorKey::from_seed(&seed)?;
        if key.public == public {
            keys.push(Stored {
                granted: state == "granted",
                account,
                key,
            });
        }
    }
    // Granted keys first, then pending ones, each in one fixed order.
    keys.sort_by(|a, b| (!a.granted, &a.account).cmp(&(!b.granted, &b.account)));
    Ok(keys)
}

/// The owner's installed jstack: one signed JSON request in, one JSON reply out. It runs with a cleared environment,
/// from `/`, so nothing in the kitchen's checkout, PATH or shell settings chooses what answers.
pub struct Jstack {
    root: PathBuf,
    /// The owner's account folder, from the system's account record: the broker's HOME.
    account: PathBuf,
    program: PathBuf,
    /// The kitchen's ID, as its binding names it: every envelope's destination. jstack checks it against the binding
    /// it verifies, so reading it here unverified only addresses the request.
    destination: String,
    key: ActorKey,
}

/// This user's account folder, from the system's account record, as jstack finds its own: never $HOME, so a
/// caller's environment cannot choose which jstack answers. A debug build, which only tests run, takes a fixture
/// account from CHIPOLATA_TEST_ACCOUNT_HOME instead, so a test never reaches the real one. A release build never
/// reads it.
pub fn account_home() -> Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(home) = std::env::var_os("CHIPOLATA_TEST_ACCOUNT_HOME") {
        return Ok(home.into());
    }
    // SAFETY: getpwuid_r writes only into the record and the buffer it is given, whose length it is told.
    let mut record: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found = std::ptr::null_mut();
    let mut buffer = vec![0 as libc::c_char; 4096];
    loop {
        let code = unsafe {
            libc::getpwuid_r(
                libc::getuid(),
                &mut record,
                buffer.as_mut_ptr(),
                buffer.len(),
                &mut found,
            )
        };
        if code == libc::ERANGE && buffer.len() < 1 << 20 {
            buffer.resize(buffer.len() * 2, 0);
            continue;
        }
        if code != 0 || found.is_null() || record.pw_dir.is_null() {
            return Err("This user has no account record naming a home folder".into());
        }
        break;
    }
    // SAFETY: pw_dir points into the buffer, as a C string getpwuid_r ended.
    let home = PathBuf::from(OsStr::from_bytes(
        unsafe { CStr::from_ptr(record.pw_dir) }.to_bytes(),
    ));
    if !home.is_absolute() {
        return Err("This user's account record names no absolute home folder".into());
    }
    Ok(home)
}

/// The kitchen ID the binding at `root/.git/jstack/binding.json` names.
fn destination(root: &Path) -> std::result::Result<String, Refused> {
    let unbound = || {
        Refused::new(
            "not-a-kitchen",
            format!("{} has no binding naming a kitchen", root.display()),
            "Ask the chef to bind the kitchen with jstack binding sign in its main checkout.",
        )
    };
    let data = fs::read(root.join(".git/jstack/binding.json")).map_err(|_| unbound())?;
    let binding: Value = serde_json::from_slice(&data).map_err(|_| unbound())?;
    binding["binding"]["kitchen"]
        .as_str()
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(unbound)
}

/// RFC 8785 canonical JSON: object keys sorted by their UTF-16 code units, no white space, strings as JSON.stringify
/// writes them, and integers only.
fn canonical(value: &Value, out: &mut String) -> Result<()> {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, key) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(key)?);
                out.push(':');
                canonical(&map[key], out)?;
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical(item, out)?;
            }
            out.push(']');
        }
        Value::Number(n) if !n.is_f64() => out.push_str(&n.to_string()),
        Value::Number(_) => return Err("A request holds a number that is not an integer".into()),
        other => out.push_str(&serde_json::to_string(other)?),
    }
    Ok(())
}

/// The bytes the actor key signs for an envelope: the domain tag and the envelope's canonical JSON.
fn signed_bytes(envelope: &Value) -> Result<Vec<u8>> {
    let mut text = String::new();
    canonical(envelope, &mut text)?;
    let mut payload = DOMAIN.to_vec();
    payload.extend_from_slice(text.as_bytes());
    Ok(payload)
}
impl Jstack {
    fn program(account: &Path) -> std::result::Result<PathBuf, Refused> {
        // The account folder may be reached through a symlink; nothing inside the installation may be.
        let program = account
            .canonicalize()
            .unwrap_or_else(|_| account.to_owned())
            .join(INSTALLED);
        if !installed(&program) {
            return Err(Refused::new(
                "no-jstack",
                format!("jstack is not installed for you at {}", program.display()),
                "Install jstack with its installer, then run jstack init in the kitchen's main checkout.",
            ));
        }
        Ok(program)
    }

    /// The jstack this kitchen's current grant admits, with its kitchen report: the stored key it accepts, found by
    /// asking the kitchen route with each. A granted key is removed only when jstack confirms it retired: the grant
    /// names another key, or none. A pending key it accepts becomes granted. With none accepted, Chiperus names one
    /// key it keeps for the chef's grant, made here if there is none. So a rotation stopped before its grant was
    /// written keeps the key in use, and a grant that is missing for a while costs no key.
    pub fn find(
        root: &Path,
        owner: &Path,
        credentials: &dyn Credentials,
    ) -> Result<(Self, Report)> {
        let program = Self::program(owner)?;
        let destination = destination(root)?;
        let mut retired: Vec<String> = Vec::new();
        let mut pending = None;
        let mut refusal = None;
        for Stored {
            account,
            granted,
            key,
        } in stored(root, credentials)?
        {
            let jstack = Self {
                root: root.to_owned(),
                account: owner.to_owned(),
                program: program.clone(),
                destination: destination.clone(),
                key,
            };
            match jstack.call("kitchen", json!({})) {
                Ok(mut reply) => {
                    if !granted {
                        let public = &jstack.key.public;
                        credentials.add(
                            &format!("{} granted {public}", root.display()),
                            &credentials.get(&account)?,
                        )?;
                        credentials.delete(&account)?;
                    }
                    for account in retired {
                        credentials.delete(&account)?;
                    }
                    return Ok((jstack, serde_json::from_value(reply["result"].take())?));
                }
                Err(e) => match e.downcast::<Refused>() {
                    Ok(r) if NOT_THIS_KEY.contains(&r.code.as_str()) => {
                        if granted && RETIRED.contains(&r.code.as_str()) {
                            retired.push(account);
                        } else if pending.is_none() {
                            // Not confirmed retired: this key is the one to name for the chef's grant.
                            pending = Some(jstack.key.public.clone());
                        }
                        refusal = Some(r);
                    }
                    Ok(r) => return Err(r),
                    Err(e) => return Err(e),
                },
            }
        }
        for account in retired {
            credentials.delete(&account)?;
        }
        let public = match pending {
            Some(public) => public,
            None => {
                let mut seed = [0u8; 32];
                ring::rand::SystemRandom::new()
                    .fill(&mut seed)
                    .map_err(|_| "No random bytes for a Chiperus key")?;
                let key = ActorKey::from_seed(&seed)?;
                credentials.add(
                    &format!("{} pending {}", root.display(), key.public),
                    hex(&seed).as_bytes(),
                )?;
                key.public
            }
        };
        let (code, reason) = refusal.map_or(
            (
                "no-actor-key".to_owned(),
                "Chiperus has no key for this kitchen yet".to_owned(),
            ),
            |r| (r.code, r.reason),
        );
        Err(Box::new(Refused::new(
            &code,
            reason,
            format!(
                "Run jstack actor grant --public-key {public} --owner ACCOUNT in the kitchen's main checkout, then start Chiperus again."
            ),
        )))
    }

    /// The wire form jstack verifies: the envelope for `route`, and the actor key's signature over it, in hex. A
    /// write's operation is its request ID, a lookup's the operation it looks up, and a read's a fresh ID.
    fn sign(&self, route: &str, request: Value) -> Result<Value> {
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        let operation = match route {
            "trail_append" => request["request"].as_str().unwrap_or_default().to_owned(),
            "lookup" => request["operation"].as_str().unwrap_or_default().to_owned(),
            _ => uuid()?,
        };
        let envelope = json!({"operation":operation,"destination":self.destination,"verb":route,"request":request,"time":time});
        let signature = hex(self.key.pair.sign(&signed_bytes(&envelope)?).as_ref());
        Ok(json!({"envelope": envelope, "signature": signature}))
    }

    /// jstack's reply: done or open. A refusal is a `Refused` and a failure a `Failed`.
    pub fn call(&self, route: &str, request: Value) -> Result<Value> {
        let envelope = self.sign(route, request)?;
        let mut child = Command::new(&self.program)
            .arg("__project-chef")
            .arg(route)
            .arg(&self.root)
            .env_clear()
            .env("HOME", &self.account)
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

    /// A route's result, when it is done.
    fn done(&self, route: &str, request: Value) -> Result<Value> {
        let mut reply = self.call(route, request)?;
        if reply["status"] != "done" {
            return Err(format!("jstack's {route} route answered {}", reply["status"]).into());
        }
        Ok(reply["result"].take())
    }

    fn status(&self) -> Result<Status> {
        Ok(serde_json::from_value(
            self.done("kitchen_status", json!({}))?,
        )?)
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

/// jstack's report on the kitchen at `root`, and its status when nothing stops a start, for --validate-config. It
/// takes no lock and starts nothing.
pub fn report(
    root: &Path,
    account: &Path,
    credentials: &dyn Credentials,
) -> Result<(Report, Option<Status>)> {
    let (jstack, report) = Jstack::find(root, account, credentials)?;
    let status = match report.problems.is_empty() {
        true => Some(jstack.status()?),
        false => None,
    };
    Ok((report, status))
}

/// `--validate-config`'s lines: the kitchen, its binding and paths, then from kitchen_status whether it is on or off,
/// its cook limit, park time and cooks' model, then each thing missing with its next step.
pub fn describe(report: &Report, status: Option<&Status>) -> String {
    let or = |value: Option<String>, none: &str| value.unwrap_or_else(|| none.into());
    let named = |text: &str| if text.is_empty() { "none" } else { text }.to_owned();
    let mut text = format!(
        "Kitchen: {}\nCheckout: {}\nBinding: {}\nPlans: {}\nTrail: {}\n",
        named(&report.kitchen),
        report.checkout.display(),
        named(&report.binding),
        named(&report.plans),
        named(&report.trail),
    );
    if let Some(s) = status {
        text.push_str(&format!(
            "Switch: {}{}\nCook limit: {}\nPark time: {}\nCooks' model: {}\nCooks: {} working, {} quiet, {} parked, {} stopped\n",
            s.switch.state,
            if s.switch.recorded { "" } else { " (not recorded)" },
            or(s.cook_limit.map(|n| n.to_string()), "not set"),
            or(s.park_minutes.map(|n| format!("{n} minutes")), "not set"),
            or(s.cook_model.clone(), "not set"),
            s.cooks.working,
            s.cooks.quiet,
            s.cooks.parked,
            s.cooks.stopped,
        ));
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

/// A kitchen Chiperus may run in: its grants current, its settings present, and its lock held.
pub struct Kitchen {
    pub root: PathBuf,
    pub status: Status,
    jstack: Jstack,
    _lock: File,
}

/// Opens the kitchen at `root` for this process, before any pane or model connection. The lock comes first, so a
/// second executive chef is refused before it reads anything, and the first is untouched. Then the actor key, and
/// jstack, both from the owner's account folder.
pub fn open(root: PathBuf, account: &Path, credentials: &dyn Credentials) -> Result<Kitchen> {
    let lock = lock(&root)?;
    let (jstack, report) = Jstack::find(&root, account, credentials)?;
    if let Some(problem) = report.problems.into_iter().next() {
        return Err(Box::new(problem));
    }
    Ok(Kitchen {
        status: jstack.status()?,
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
/// One trail row: its own request ID, the operation it is about, and its phase.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Row {
    request: String,
    operation: String,
    phase: String,
    card: String,
    decision: String,
    why: String,
    evidence: String,
    result: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReadTrail {
    card: String,
    after: String,
    limit: u32,
    unfinished: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    operation: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReadEvents {
    epoch: String,
    after: u64,
    limit: u32,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Nothing {}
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

/// Where Chiperus has read the kitchen's event log to: the epoch, and the last sequence number it handled.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Place {
    pub epoch: String,
    pub seq: u64,
}

/// A debug build, which only tests run, stops here with SIGKILL when CHIPOLATA_CRASH_AT names the point, as a power
/// cut would, so a test can restart Chiperus from the state a stop leaves. A release build never stops here.
fn crash_point(name: &str) {
    #[cfg(debug_assertions)]
    if std::env::var_os("CHIPOLATA_CRASH_AT").is_some_and(|at| at == name) {
        // SAFETY: kill with this process's own pid and a constant signal has no memory effects.
        unsafe { libc::kill(libc::getpid(), libc::SIGKILL) };
    }
    #[cfg(not(debug_assertions))]
    let _ = name;
}

/// A request ID Chiperus derives, so a restart sends the same ID for the same reaction and jstack answers it as a
/// repeat: a digest of what it reacts to.
fn derived(parts: &[&str]) -> String {
    let mut digest = Sha256::new();
    for part in parts {
        digest.update(part.as_bytes());
        digest.update([0]);
    }
    format!("c-{}", &hex(&digest.finalize())[..32])
}

/// An outcome, as one line of a result row.
fn outcome_line(outcome: &Value) -> String {
    let text = outcome.to_string();
    match text.char_indices().nth(300) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}

/// The kitchen's wake notice, which jstack rewrites in the owner account after each event it appends
/// (`kitchens/<kitchen ID>/notice`). Chiperus's host watches its folder with kqueue, so it reads the log only when
/// the notice changes. While the folder is missing it watches the nearest folder above that exists, and moves down
/// as they appear; it creates nothing.
pub struct Notice {
    path: PathBuf,
    queue: OwnedFd,
    watched: Option<(PathBuf, OwnedFd)>,
    /// The notice as last read, so a write that left it unchanged, or a change only to a folder above, wakes nothing.
    seen: Option<Vec<u8>>,
}
impl Notice {
    fn new(path: PathBuf) -> Result<Self> {
        // SAFETY: kqueue takes no arguments; its result is checked before use.
        let fd = unsafe { libc::kqueue() };
        if fd == -1 {
            return Err(std::io::Error::last_os_error().into());
        }
        let queue = unsafe { OwnedFd::from_raw_fd(fd) };
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
            return Err(std::io::Error::last_os_error().into());
        }
        let mut notice = Self {
            path,
            queue,
            watched: None,
            seen: None,
        };
        notice.arm()?;
        notice.seen = fs::read(&notice.path).ok();
        Ok(notice)
    }
    /// Readable when a watched folder changed.
    pub fn fd(&self) -> RawFd {
        self.queue.as_raw_fd()
    }
    /// Watches the deepest folder on the notice's path that exists, unless it is already watched. Replacing a watch
    /// closes the old folder, which drops its registration.
    fn arm(&mut self) -> Result<()> {
        let folder = self.path.parent().ok_or("The wake notice has no folder")?;
        // A folder made below a new watch before it was registered sent no event, so look again after each new watch
        // until the deepest folder that exists is the one watched.
        'look: loop {
            for dir in folder.ancestors() {
                if self.watched.as_ref().is_some_and(|(at, _)| at == dir) {
                    return Ok(());
                }
                let name = CString::new(dir.as_os_str().as_bytes())?;
                // SAFETY: open with a C string this function owns; the result is checked. O_EVTONLY watches without
                // holding the folder open for reading.
                let fd = unsafe {
                    libc::open(
                        name.as_ptr(),
                        libc::O_EVTONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
                    )
                };
                if fd == -1 {
                    continue;
                }
                let handle = unsafe { OwnedFd::from_raw_fd(fd) };
                let event = libc::kevent {
                    ident: fd as _,
                    filter: libc::EVFILT_VNODE,
                    flags: libc::EV_ADD | libc::EV_CLEAR,
                    fflags: libc::NOTE_WRITE
                        | libc::NOTE_DELETE
                        | libc::NOTE_RENAME
                        | libc::NOTE_REVOKE,
                    data: 0,
                    udata: std::ptr::null_mut(),
                };
                let queue = self.queue.as_raw_fd();
                if unsafe {
                    libc::kevent(queue, &event, 1, std::ptr::null_mut(), 0, std::ptr::null())
                } == -1
                {
                    return Err(std::io::Error::last_os_error().into());
                }
                self.watched = Some((dir.to_owned(), handle));
                continue 'look;
            }
            return Err(format!("No folder above {} exists to watch", self.path.display()).into());
        }
    }
    /// Whether the notice changed since it was last read: takes what the queue holds, watches again where a folder
    /// appeared or went, then reads the notice.
    pub fn changed(&mut self) -> Result<bool> {
        // SAFETY: an all-zero kevent is a valid empty event for the kernel to overwrite.
        let mut events: [libc::kevent; 4] = unsafe { std::mem::zeroed() };
        let now = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        let queue = self.queue.as_raw_fd();
        let n = unsafe {
            libc::kevent(
                queue,
                std::ptr::null(),
                0,
                events.as_mut_ptr(),
                events.len() as _,
                &now,
            )
        };
        if n == -1 {
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::Interrupted {
                return Err(error.into());
            }
        }
        let gone = libc::NOTE_DELETE | libc::NOTE_RENAME | libc::NOTE_REVOKE;
        if events[..n.max(0) as usize]
            .iter()
            .any(|e| e.fflags & gone != 0)
        {
            // The watched folder itself went: one at the same path later is another folder.
            self.watched = None;
        }
        self.arm()?;
        let notice = fs::read(&self.path).ok();
        if notice == self.seen {
            return Ok(false);
        }
        self.seen = notice;
        Ok(true)
    }
}

/// The executive chef's working session: its kitchen, its journal and its place in the event log, on the worker
/// thread.
pub struct Session {
    kitchen: Kitchen,
    journal: Journal,
    place: Place,
    /// Planned rows jstack has accepted or is still admitting: their final events close them.
    open: Vec<Value>,
}
impl Session {
    /// Opens the session's journal with the place the last session saved, then sorts out what a stop left.
    pub fn open(kitchen: Kitchen, home: &Path) -> Result<Self> {
        let place = Journal::chef_place(home, &kitchen.root)?;
        let journal = Journal::open_chef(home, &kitchen.root, &kitchen.status.name)?;
        let mut session = Self {
            kitchen,
            journal,
            place: Place::default(),
            open: Vec::new(),
        };
        if let Some((epoch, seq)) = place {
            session.save(Place { epoch, seq })?;
        }
        session.catch_up()?;
        Ok(session)
    }
    /// Starts watching the kitchen's wake notice, then reads once more, so an event written between the first read
    /// and the watch is not missed. jstack's installation holds the account's kitchens folder.
    pub fn watch(&mut self) -> Result<Notice> {
        let jstack = self
            .kitchen
            .jstack
            .program
            .parent()
            .and_then(Path::parent)
            .ok_or("jstack's installation has no folder")?;
        // Requirement: CHEFWAKE-1 Chiperus handles each event when the kitchen's wake notice changes, prompt or not
        // Chiperus's host SHALL watch the kitchen's wake notice and, on each change, read the event log on from its
        // saved place without waking the model. On start it MUST read, then watch, then read once more, so nothing
        // written in between is missed.
        // Scenario: WHEN an event is appended and the notice rewritten while the pane waits with no prompt THEN
        // Chiperus handles the event and saves its place past it.
        // Relied on: CHEFWAKE-1 an_event_appended_while_the_pane_waits_is_handled_when_the_wake_notice_changes_with_no_prompt
        let notice = Notice::new(
            jstack
                .join("kitchens")
                .join(&self.kitchen.status.kitchen)
                .join("notice"),
        )?;
        self.catch_up()?;
        Ok(notice)
    }
    /// Closes each planned decision jstack has answered or fenced, then reads the events after the saved place.
    pub fn catch_up(&mut self) -> Result<()> {
        self.close_unfinished()?;
        self.read_events()
    }
    pub fn root(&self) -> &Path {
        &self.kitchen.root
    }
    /// The kitchen's state as jstack reported it when Chiperus opened it.
    pub fn kitchen_status(&self) -> &Status {
        &self.kitchen.status
    }
    #[cfg(test)]
    pub fn place(&self) -> &Place {
        &self.place
    }
    /// The kitchen as jstack records it now, refused if the grant no longer holds.
    pub fn status(&self) -> Result<Status> {
        self.kitchen.jstack.status()
    }
    /// Starts a turn: jstack checks the grant again on current records, and Chiperus catches up first.
    pub fn start(&mut self, prompt: &str) -> Result<Status> {
        if self.journal.in_turn() {
            self.journal
                .record(json!({"type":"outcome","status":"interrupted"}))?;
        }
        let status = self.status()?;
        self.catch_up()?;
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

    fn save(&mut self, place: Place) -> Result<()> {
        self.journal
            .record(json!({"type":"place","epoch":place.epoch,"last":place.seq}))?;
        self.place = place;
        Ok(())
    }

    /// Each planned row with no result row, looked up. `answered` closes it with its outcome; `planned` and
    /// `unknown` come back fenced, and close it as never sent, as does a key an earlier lookup fenced. `accepted` and
    /// `open` stay open until their final event, as does a row whose close jstack is still carrying. Each close's
    /// request ID and words come only from the row's operation and what the lookup settled, so a restart that
    /// closes it again sends the same request, which jstack answers as a repeat.
    fn close_unfinished(&mut self) -> Result<()> {
        self.open.clear();
        let mut after = String::new();
        loop {
            let page = self.kitchen.jstack.done(
                "read_trail",
                json!({"card":"","after":after,"limit":100,"unfinished":true}),
            )?;
            for row in page["rows"].as_array().cloned().unwrap_or_default() {
                let operation = row["operation"].as_str().unwrap_or_default().to_owned();
                let found = self
                    .kitchen
                    .jstack
                    .done("lookup", json!({"operation": operation}))?;
                let id = found["id"].as_str().unwrap_or_default();
                let (result, evidence) = match found["state"].as_str().unwrap_or_default() {
                    "answered" => (
                        format!("answered: {}", outcome_line(&found["outcome"])),
                        format!("lookup of {id}: answered"),
                    ),
                    "planned" | "unknown" | "fenced" => (
                        "never sent: jstack fenced it when Chiperus started".to_owned(),
                        format!("lookup of {id}: fenced, never sent"),
                    ),
                    _ => {
                        self.open.push(row);
                        continue;
                    }
                };
                if !self.close(&row, &derived(&["close", &operation]), &result, &evidence)? {
                    self.open.push(row);
                }
            }
            after = page["next"].as_str().unwrap_or_default().to_owned();
            if after.is_empty() {
                return Ok(());
            }
        }
    }

    /// Writes a planned row's result row under a derived request ID, and answers whether the row is closed. done
    /// closes it. open means jstack is still carrying the write, so the row is not closed yet. A conflict means another
    /// request already wrote a result row for the operation, or this request ID ran with other words; the row counts
    /// as closed only once the trail shows its result row.
    fn close(&mut self, row: &Value, request: &str, result: &str, evidence: &str) -> Result<bool> {
        let reply = self.kitchen.jstack.call(
            "trail_append",
            json!({"request":request,"operation":row["operation"],"phase":"result","card":row["card"],
                "decision":row["decision"],"why":"Closed from jstack's records when Chiperus started or woke",
                "evidence":evidence,"result":result}),
        );
        match reply {
            Ok(reply) => match reply["status"].as_str() {
                Some("done") => Ok(true),
                Some("open") => Ok(false),
                _ => Err(format!("jstack answered a close with {}", reply["status"]).into()),
            },
            Err(e) => match e.downcast::<Refused>() {
                Ok(r) if r.code == "conflict" => {
                    if self.closed(row)? {
                        Ok(true)
                    } else {
                        Err(r)
                    }
                }
                Ok(r) => Err(r),
                Err(e) => Err(e),
            },
        }
    }

    /// Whether the trail at the tip holds a result row for the row's operation, on the row's card.
    fn closed(&mut self, row: &Value) -> Result<bool> {
        let mut after = String::new();
        loop {
            let page = self.kitchen.jstack.done(
                "read_trail",
                json!({"card":row["card"],"after":after,"limit":100,"unfinished":false}),
            )?;
            let rows = page["rows"].as_array().cloned().unwrap_or_default();
            if rows.iter().any(|r| {
                r["phase"] == "result"
                    && r["operation"] == row["operation"]
                    && r["card"] == row["card"]
            }) {
                return Ok(true);
            }
            after = page["next"].as_str().unwrap_or_default().to_owned();
            if after.is_empty() {
                return Ok(false);
            }
        }
    }

    /// Reads the log from the saved place, handling each event and saving the place after it. A reset first has every
    /// open row looked up again, then reads the new epoch from its start.
    fn read_events(&mut self) -> Result<()> {
        loop {
            let reply = self.kitchen.jstack.call(
                "read_events",
                json!({"epoch":self.place.epoch,"after":self.place.seq,"limit":100}),
            );
            let mut reply = match reply {
                Ok(reply) => reply,
                Err(e) => match e.downcast::<Refused>() {
                    Ok(r) if r.code == "epoch-changed" => {
                        self.close_unfinished()?;
                        self.save(Place {
                            epoch: r.epoch.unwrap_or_default(),
                            seq: 0,
                        })?;
                        continue;
                    }
                    Ok(r) => return Err(r),
                    Err(e) => return Err(e),
                },
            };
            let result = reply["result"].take();
            let epoch = result["epoch"].as_str().unwrap_or_default().to_owned();
            let events = result["events"].as_array().cloned().unwrap_or_default();
            if events.is_empty() {
                if epoch != self.place.epoch {
                    self.save(Place { epoch, seq: 0 })?;
                }
                return Ok(());
            }
            for event in events {
                if self.handle(&event)? {
                    crash_point("chef-event-handled");
                }
                self.save(Place {
                    epoch: epoch.clone(),
                    seq: event["seq"].as_u64().unwrap_or_default(),
                })?;
            }
        }
    }

    /// One event, answering whether it wrote. At level 1 Chiperus records and reports, and starts nothing: an
    /// operation's final event closes its open planned row, matched by the broker-wide ID. The request ID and words
    /// come from the event's operation, step, kind and outcome, never its place in the log, so the same event read
    /// again, in this epoch or after a reset, sends the same request.
    fn handle(&mut self, event: &Value) -> Result<bool> {
        if event["final"] != true {
            return Ok(false);
        }
        let operation = event["operation"].as_str().unwrap_or_default();
        let Some(own) =
            operation.strip_prefix(&format!("{}/chiperus/", self.kitchen.status.kitchen))
        else {
            return Ok(false);
        };
        let mut rows: Vec<Value> = self
            .open
            .iter()
            .filter(|row| row["operation"] == own)
            .cloned()
            .collect();
        // Requirement: CHEFREPLAY-1 An event Chiperus handles twice sends the same close again
        // A final event of Chiperus's own operation whose planned row is no longer open SHALL still send that row's
        // close, with the same request ID and words, so an event read again after a stop before its place was saved
        // reaches jstack as a repeat, answered with its first receipt. A row another close already wrote MUST stay
        // closed: jstack refuses the second close as a conflict, and the trail shows the result row.
        // Scenario: WHEN a final event is read again after its row was closed THEN the same close request is sent.
        // Relied on: CHEFREPLAY-1 a_final_event_read_again_sends_the_same_close_which_jstack_answers_as_a_repeat
        if rows.is_empty() {
            rows = self.planned(own)?;
        }
        let mut wrote = false;
        for row in rows {
            let step = event["step"].to_string();
            let request = derived(&[operation, &step, "close"]);
            let kind = event["kind"].as_str().unwrap_or_default();
            let result = format!("{kind}: {}", event["outcome"].as_str().unwrap_or_default());
            let evidence = format!("final event of {operation}, step {step}, {kind}");
            // Requirement: CHEFPLACE-1 Chiperus's saved place never passes the final event of a row still open
            // An `open` answer to a row's close on its final event SHALL be asked again, a bounded number of times,
            // before the place is saved past that event. While jstack still answers open, the read MUST stop with
            // the place before the event, so the next wake or start asks again with the same request.
            // Scenario: WHEN jstack answers open to the close and done to the repeat THEN the place passes the event
            // only after the done; WHEN it stays open THEN the read stops and the place stays before the event.
            // Relied on: CHEFPLACE-1 an_open_close_is_asked_again_and_the_place_stays_before_its_final_event_until_done
            let mut asks = 1;
            while !self.close(&row, &request, &result, &evidence)? {
                if asks == OPEN_ASKS {
                    let operation = row["operation"].as_str().unwrap_or_default();
                    return Err(Box::new(Refused::new(
                        "close-open",
                        format!(
                            "jstack is still writing the result row for {operation}, so Chiperus kept its place before that operation's final event"
                        ),
                        "Chiperus asks again from the same place on its next wake or start, and jstack answers with the same result row.",
                    )));
                }
                std::thread::sleep(OPEN_PAUSE * (1 << (asks - 1)));
                asks += 1;
            }
            wrote = true;
            self.open
                .retain(|open| open["operation"] != row["operation"]);
        }
        Ok(wrote)
    }

    /// The planned rows of one of Chiperus's operations, open or closed, read from the whole trail.
    fn planned(&mut self, operation: &str) -> Result<Vec<Value>> {
        let mut found = Vec::new();
        let mut after = String::new();
        loop {
            let page = self.kitchen.jstack.done(
                "read_trail",
                json!({"card":"","after":after,"limit":100,"unfinished":false}),
            )?;
            found.extend(
                page["rows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|row| row["phase"] == "planned" && row["operation"] == operation)
                    .cloned(),
            );
            after = page["next"].as_str().unwrap_or_default().to_owned();
            if after.is_empty() {
                return Ok(found);
            }
        }
    }

    /// Whether a tool is the executive chef's own; any other is Chipolata's to answer.
    pub fn owns(name: &str) -> bool {
        matches!(
            name,
            "run_readonly"
                | "kitchen_status"
                | "read_trail"
                | "trail_append"
                | "lookup"
                | "read_events"
                | "ask_chef"
                | "tell_chef"
        )
    }
    pub fn call(&mut self, name: &str, args: Value, cancelled: &AtomicBool) -> Result<Reply> {
        match name {
            "run_readonly" => self.shell(args, cancelled),
            "kitchen_status" => {
                let Nothing {} = tools::decode(args)?;
                self.route(name, json!({}), None)
            }
            "read_trail" => {
                let request: ReadTrail = tools::decode(args)?;
                self.route(name, serde_json::to_value(request)?, None)
            }
            "lookup" => {
                let request: Lookup = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "read_events" => {
                let request: ReadEvents = tools::decode(args)?;
                self.route(name, serde_json::to_value(request)?, None)
            }
            "trail_append" => self.trail(args),
            "ask_chef" => self.ask(args),
            "tell_chef" => self.tell(args),
            _ => unreachable!("only the executive chef's own tools reach its session"),
        }
    }
    /// One jstack route, answered in the contract's shape: done or open as jstack gave it; a refusal as Chipolata's
    /// refusal card; and a failure that may have written, saying to repeat the same request ID.
    fn route(&mut self, name: &str, request: Value, operation: Option<&str>) -> Result<Reply> {
        let error = match self.kitchen.jstack.call(name, request) {
            Ok(value) => return Reply::value(value, true),
            Err(error) => error,
        };
        let (status, code, reason, next, epoch) = match error.downcast::<Refused>() {
            Ok(r) => ("refused", r.code, r.reason, r.next, r.epoch),
            Err(error) => {
                let f = error.downcast::<Failed>()?;
                ("failed", f.code, f.reason, f.next, None)
            }
        };
        let mut reply = Reply::refusal(&code, &reason, &next);
        let mut shape = json!({"status":status,"code":code,"reason":reason,"next":next});
        if let Some(operation) = operation {
            shape["operation"] = json!(operation);
        }
        if let Some(epoch) = epoch {
            shape["epoch"] = json!(epoch);
        }
        reply.text = shape.to_string();
        Ok(reply)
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
        let row: Row = tools::decode(args)?;
        let mut reply = self.route(
            "trail_append",
            serde_json::to_value(&row)?,
            Some(&row.request),
        )?;
        if reply.success {
            let what = if row.phase == "planned" {
                "Planned"
            } else {
                "Recorded"
            };
            let card = if row.card.is_empty() {
                "kitchen"
            } else {
                &row.card
            };
            reply
                .messages
                .push((Message::Tool, format!("{what} {card} · {}\n", row.decision)));
        }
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
    use crate::keychain::Files;
    use crate::tools::{Grant, TurnTools};
    use ring::signature::{ED25519, UnparsedPublicKey};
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

    /// A stand-in for the owner's installed jstack, at its installed path: it logs each route, its root argument and
    /// its environment, and answers as the broker does. It accepts only requests the key named in $HOME/granted
    /// signed, over the frozen envelope, as this test binary's verify_request checks them, and refuses every key with
    /// no-actor-grant while $HOME/no-grant exists. Its trail, lookups and log come from files the test writes; a
    /// trail write answers $HOME/append-once once, then $HOME/append. These tests are about what Chipolata sends and
    /// how it acts on the answer; the broker's own tests (jstack/cli/chef.test.ts) cover the routes.
    const BROKER: &str = r#"#!/bin/sh
input=$(cat)
printf '%s %s\n' "$2" "$input" >> "$HOME/routes.log"
printf '%s\n' "$3" >> "$HOME/roots.log"
env | sort > "$HOME/env-$2.log"
refuse() { printf '{"status":"refused","code":"%s","reason":"%s","next":"Ask the chef."%s}\n' "$1" "$2" "$3"; exit 3; }
[ -f "$HOME/no-grant" ] && refuse no-actor-grant "This kitchen has no actor grant for Chiperus"
printf '%s' "$input" > "$HOME/last-input"
[ -f "$HOME/granted" ] && CHIPOLATA_VERIFY="$HOME" "$(cat "$HOME/verifier")" --exact chef::tests::verify_request --quiet >/dev/null 2>&1 || refuse stale-grant "The key is not the granted one"
case "$2" in
kitchen) echo '{"status":"done","result":{"kitchen":"pilot","checkout":"/k","binding":"live","plans":"","trail":"","cookLimit":2,"parkMinutes":10,"cookModel":null,"problems":[]}}' ;;
kitchen_status) printf '{"status":"done","result":{"kitchen":"pilot.0123456789abcdef","name":"pilot","binding":"b","level":1,"switch":{"state":"off","recorded":false,"since":""},"cooks":{"working":%s,"quiet":0,"parked":0,"stopped":0},"cook_limit":2,"park_minutes":10,"cook_model":null,"epoch":"e1","seq":0}}\n' "$(cat "$HOME/working" 2>/dev/null || echo 0)" ;;
read_trail) case "$input" in
  *'"unfinished":true'*) rows=$(cat "$HOME/unfinished.json" 2>/dev/null || echo '[]') ;;
  *) rows=$(cat "$HOME/trail.json" 2>/dev/null || echo '[]') ;;
  esac
  printf '{"status":"done","result":{"tip":"t","rows":%s,"next":""}}\n' "$rows" ;;
lookup) printf '{"status":"done","result":%s}\n' "$(cat "$HOME/lookup.json" 2>/dev/null || echo '{"state":"unknown","id":"x","receipt":null,"outcome":null,"fenced":true}')" ;;
read_events) epoch=$(cat "$HOME/epoch" 2>/dev/null || echo e1)
  printf '%s' "$input" | grep -qF "\"epoch\":\"$epoch\"" || printf '%s' "$input" | grep -qF '"epoch":""' || refuse epoch-changed "The log was reset" ",\"epoch\":\"$epoch\""
  events='[]'; printf '%s' "$input" | grep -qF '"after":0,' && events=$(cat "$HOME/events-$epoch.json" 2>/dev/null || echo '[]')
  printf '{"status":"done","result":{"epoch":"%s","events":%s,"next":0}}\n' "$epoch" "$events" ;;
trail_append) case "$input" in
  *OTHER-9*) refuse outside-grant "OTHER-9 is not a card in this kitchen" ;;
  *STOPPED-1*) echo '{"status":"failed","code":"outcome-unknown","reason":"The plans commit stopped","next":"Repeat the call with the same request ID."}'; exit 2 ;;
  esac
  if [ -f "$HOME/append-once" ]; then cat "$HOME/append-once"; rm "$HOME/append-once"; exit 0; fi
  if [ -f "$HOME/append" ]; then
    reply=$(cat "$HOME/append"); echo "$reply"
    case "$reply" in *'"refused"'*) exit 3 ;; esac
    exit 0
  fi
  echo '{"operation":"r-1","id":"pilot.0123456789abcdef/chiperus/r-1","status":"done","result":{"row":{"operation":"op-1","phase":"planned"},"commit":"c"}}' ;;
esac
"#;
    fn broker(home: &Path) -> PathBuf {
        let program = home.join(INSTALLED);
        fs::create_dir_all(program.parent().unwrap()).unwrap();
        fs::write(&program, BROKER).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(
            home.join("verifier"),
            std::env::current_exe()
                .unwrap()
                .as_os_str()
                .as_encoded_bytes(),
        )
        .unwrap();
        program
    }

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len() / 2)
            .map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
            .collect()
    }

    /// The stand-in's signature check, run by the stand-in as this test binary: the request in
    /// $CHIPOLATA_VERIFY/last-input must be one envelope for the kitchen, signed by the key in
    /// $CHIPOLATA_VERIFY/granted over the domain tag and its canonical JSON. Run by cargo test on its own, it checks
    /// nothing.
    #[test]
    fn verify_request() {
        let Some(home) = std::env::var_os("CHIPOLATA_VERIFY").map(PathBuf::from) else {
            return;
        };
        let wire: Value =
            serde_json::from_slice(&fs::read(home.join("last-input")).unwrap()).unwrap();
        let public = unhex(fs::read_to_string(home.join("granted")).unwrap().trim());
        let signature = unhex(wire["signature"].as_str().unwrap());
        assert_eq!(wire["envelope"]["destination"], "pilot.0123456789abcdef");
        UnparsedPublicKey::new(&ED25519, &public)
            .verify(&signed_bytes(&wire["envelope"]).unwrap(), &signature)
            .unwrap();
    }

    const SEED: [u8; 32] = [7; 32];
    /// A test store holding one granted key for the kitchen at root, which the stand-in accepts.
    fn granted(dir: &Path, root: &Path, home: &Path) -> Files {
        let store = Files(dir.join("keychain"));
        fs::create_dir_all(&store.0).unwrap();
        let key = ActorKey::from_seed(&SEED).unwrap();
        store
            .add(
                &format!("{} granted {}", root.display(), key.public),
                hex(&SEED).as_bytes(),
            )
            .unwrap();
        fs::write(home.join("granted"), &key.public).unwrap();
        store
    }

    struct Fixture {
        dir: Dir,
        root: PathBuf,
        home: PathBuf,
        session: Session,
    }
    fn kitchen() -> (Dir, PathBuf, PathBuf) {
        let dir = dir();
        let root = dir.0.join("kitchen");
        let home = dir.0.join("home");
        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&root).unwrap();
        broker(&home);
        git(&root, &["init", "-q", "-b", "main", "--template="]);
        // The binding names the kitchen; the stand-in checks every envelope is addressed to it.
        fs::create_dir_all(root.join(".git/jstack")).unwrap();
        fs::write(
            root.join(".git/jstack/binding.json"),
            r#"{"state":"live","binding":{"kitchen":"pilot.0123456789abcdef"}}"#,
        )
        .unwrap();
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
        (dir, root, home)
    }
    fn fixture() -> Fixture {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        let kitchen = open(root.clone(), &home, &store).unwrap();
        let mut session = Session::open(kitchen, &home).unwrap();
        session
            .journal
            .record(json!({"type":"prompt","text":"plan"}))
            .unwrap();
        Fixture {
            dir,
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
            routes(&self.home)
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
    fn routes(home: &Path) -> Vec<String> {
        fs::read_to_string(home.join("routes.log"))
            .unwrap_or_default()
            .lines()
            .map(|line| line.split(' ').next().unwrap().to_owned())
            .collect()
    }
    /// The requests sent on one route, as jstack received them.
    fn sent(home: &Path, route: &str) -> Vec<Value> {
        envelopes(home, route)
            .into_iter()
            .map(|wire| wire["envelope"]["request"].clone())
            .collect()
    }
    /// The wire envelopes sent on one route.
    fn envelopes(home: &Path, route: &str) -> Vec<Value> {
        fs::read_to_string(home.join("routes.log"))
            .unwrap_or_default()
            .lines()
            .filter_map(|line| line.strip_prefix(&format!("{route} ")))
            .map(|wire| serde_json::from_str(wire).unwrap())
            .collect()
    }
    const STARTUP: [&str; 4] = ["kitchen", "kitchen_status", "read_trail", "read_events"];
    fn tell(card: &str, state: &str, line: &str) -> Value {
        json!({"card":card,"state":state,"line":line,"pictures":[],"landed":["PIL-1 merged"],"unverified":[],"waits":["Your sign-off on PIL-2"]})
    }
    fn decision() -> Value {
        json!({"request":"r-1","operation":"op-1","phase":"planned","card":"PIL-1","decision":"open one cook","why":"one slice","evidence":"the brief","result":""})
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
        assert_eq!(f.routes(), STARTUP);
        // jstack is told the kitchen's main checkout as its argument, and every envelope names the kitchen's binding.
        let roots = fs::read_to_string(f.home.join("roots.log")).unwrap();
        assert!(
            roots.lines().all(|r| r == f.root.to_str().unwrap()),
            "{roots}"
        );
        // What jstack received verifies against the actor key's public half, over the envelope's canonical bytes.
        let wire = &envelopes(&f.home, "kitchen")[0];
        let envelope = &wire["envelope"];
        assert_eq!(
            (
                &envelope["verb"],
                &envelope["destination"],
                &envelope["request"]
            ),
            (
                &json!("kitchen"),
                &json!("pilot.0123456789abcdef"),
                &json!({})
            )
        );
        assert!(crate::managed::uuid_shape(
            envelope["operation"].as_str().unwrap()
        ));
        let key = ActorKey::from_seed(&SEED).unwrap();
        let signature = unhex(wire["signature"].as_str().unwrap());
        let public = key.pair.public_key().as_ref().to_vec();
        let mut payload = signed_bytes(envelope).unwrap();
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
        // A lookup's operation is the operation it looks up, and a row's is its own request ID.
        let mut f = f;
        f.call("lookup", json!({"operation":"op-7"}));
        f.call("trail_append", decision());
        assert_eq!(
            envelopes(&f.home, "lookup")[0]["envelope"]["operation"],
            "op-7"
        );
        assert_eq!(
            envelopes(&f.home, "trail_append")[0]["envelope"]["operation"],
            "r-1"
        );
        // A checkout with no binding is no kitchen: nothing is sent.
        let (unbound_dir, unbound, unbound_home) = kitchen();
        fs::remove_file(unbound.join(".git/jstack/binding.json")).unwrap();
        let store = granted(&unbound_dir.0, &unbound, &unbound_home);
        let refused = *Jstack::find(&unbound, &unbound_home, &store)
            .map(|(j, _)| j)
            .err()
            .unwrap()
            .downcast::<Refused>()
            .unwrap();
        assert_eq!(refused.code, "not-a-kitchen");
        assert!(routes(&unbound_home).is_empty());
    }

    /// R-CHEF-2: the same fixed vector the broker (jstack/cli/go/project_chef_test.go) and the TypeScript test assert,
    /// the seed 01..20 signing one trail_append envelope with a non-ASCII and a control character.
    #[test]
    fn the_actor_envelope_is_signed_over_its_canonical_bytes_as_the_broker_verifies_them() {
        let seed: Vec<u8> = (1..=32).collect();
        let key = ActorKey::from_seed(&seed).unwrap();
        assert_eq!(
            key.public,
            "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664"
        );
        // Keys in an order other than the canonical one, as serde_json keeps them.
        let envelope = json!({"verb":"trail_append","time":1_800_000_000u64,"operation":"r-1","destination":"pilot.0123456789abcdef",
            "request":{"request":"r-1","operation":"op-1","phase":"planned","card":"PIL-1","decision":"open a slice","why":"ready \u{1f}","evidence":"card PIL-1 é \u{2028}","result":""}});
        let mut want = DOMAIN.to_vec();
        want.extend(unhex("7b2264657374696e6174696f6e223a2270696c6f742e30313233343536373839616263646566222c226f7065726174696f6e223a22722d31222c2272657175657374223a7b2263617264223a2250494c2d31222c226465636973696f6e223a226f70656e206120736c696365222c2265766964656e6365223a22636172642050494c2d3120c3a920e280a8222c226f7065726174696f6e223a226f702d31222c227068617365223a22706c616e6e6564222c2272657175657374223a22722d31222c22726573756c74223a22222c22776879223a227265616479205c7530303166227d2c2274696d65223a313830303030303030302c2276657262223a22747261696c5f617070656e64227d"));
        let payload = signed_bytes(&envelope).unwrap();
        assert_eq!(
            String::from_utf8_lossy(&payload),
            String::from_utf8_lossy(&want)
        );
        assert_eq!(
            hex(key.pair.sign(&payload).as_ref()),
            "ef9502768d7df310099bf35fe930730b0c9abca7ac57346930ce0c943e52449be1829b510aa113f4147df425a8e5aaeae62ad001cf92533a1f8e27dc0eb58900"
        );
        // A fraction has no canonical form here: it is refused, never signed.
        assert!(signed_bytes(&json!({"time": 1.5})).is_err());
    }

    #[test]
    fn the_installed_jstack_is_a_program_only_its_owner_can_change() {
        let d = dir();
        let program = broker(&d.0);
        fs::set_permissions(&program, fs::Permissions::from_mode(0o722)).unwrap();
        let find = |home: &Path| Jstack::program(home).err();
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
    fn the_key_is_made_and_kept_by_generation_so_a_stopped_rotation_keeps_the_key_in_use() {
        let (dir, root, home) = kitchen();
        let store = Files(dir.0.join("keychain"));
        fs::create_dir_all(&store.0).unwrap();
        let accounts = || store.accounts().unwrap();
        let refusal = |store: &Files| {
            *Jstack::find(&root, &home, store)
                .map(|(j, _)| j)
                .err()
                .unwrap()
                .downcast::<Refused>()
                .unwrap()
        };
        // No key yet: Chiperus makes one, keeps it pending, and names its public half for the chef's grant.
        let first = refusal(&store);
        let [pending] = &accounts()[..] else {
            panic!("{:?}", accounts())
        };
        let public = pending.rsplit(' ').next().unwrap().to_owned();
        assert!(pending.starts_with(&format!("{} pending ", root.display())));
        assert!(
            first.next.contains(&format!("--public-key {public}")),
            "{}",
            first.next
        );
        // Starting again before the grant names the same key.
        assert!(refusal(&store).next.contains(&public));
        assert_eq!(accounts().len(), 1);
        // The chef grants it: it is used, and kept as granted.
        fs::write(home.join("granted"), &public).unwrap();
        let jstack = Jstack::find(&root, &home, &store).unwrap().0;
        assert_eq!(jstack.key.public, public);
        assert_eq!(accounts(), [format!("{} granted {public}", root.display())]);
        // A rotation stops before its grant is written: the new key waits as pending and the granted one stays in use.
        let next = ActorKey::from_seed(&[9; 32]).unwrap();
        let pending = format!("{} pending {}", root.display(), next.public);
        store.add(&pending, hex(&[9; 32]).as_bytes()).unwrap();
        assert_eq!(
            Jstack::find(&root, &home, &store).unwrap().0.key.public,
            public
        );
        assert_eq!(accounts().len(), 2);
        // Once the grant names the new key, the old one is retired and removed.
        fs::write(home.join("granted"), &next.public).unwrap();
        assert_eq!(
            Jstack::find(&root, &home, &store).unwrap().0.key.public,
            next.public
        );
        assert_eq!(
            accounts(),
            [format!("{} granted {}", root.display(), next.public)]
        );
        // A missing grant is not a retirement: the granted key is kept, and named again for the chef's grant.
        fs::write(home.join("no-grant"), "").unwrap();
        let missing = refusal(&store);
        assert_eq!(missing.code, "no-actor-grant");
        assert!(missing.next.contains(&next.public), "{}", missing.next);
        assert_eq!(
            accounts(),
            [format!("{} granted {}", root.display(), next.public)]
        );
        fs::remove_file(home.join("no-grant")).unwrap();
        // Revoked: the granted key is removed and a fresh pending one is named. The retired key is never offered again.
        fs::write(home.join("granted"), "nobody").unwrap();
        let revoked = refusal(&store);
        let [fresh] = &accounts()[..] else {
            panic!("{:?}", accounts())
        };
        assert!(fresh.contains(" pending ") && !fresh.contains(&next.public));
        assert!(revoked.next.contains(fresh.rsplit(' ').next().unwrap()));
    }

    #[test]
    fn on_start_chiperus_closes_answered_and_fenced_decisions_and_reads_on_from_its_saved_place() {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        let row = |op: &str| json!({"request":format!("p-{op}"),"operation":op,"phase":"planned","card":"PIL-1","decision":"open one cook","why":"w","evidence":"e","result":"","commit":"c"});
        fs::write(
            home.join("unfinished.json"),
            json!([row("op-1")]).to_string(),
        )
        .unwrap();
        fs::write(home.join("lookup.json"), json!({"state":"answered","id":"pilot.0123456789abcdef/chiperus/op-1","receipt":{"status":"done"},"outcome":{"status":"done"},"fenced":false}).to_string()).unwrap();
        let event = |seq: u64, op: &str| json!({"seq":seq,"epoch":"e1","time":"t","operation":format!("pilot.0123456789abcdef/chiperus/{op}"),"kind":"card","subject":"PIL-1","outcome":"changed","record":"","step":1,"closes":"","final":true});
        fs::write(
            home.join("events-e1.json"),
            json!([event(1, "x"), event(2, "y")]).to_string(),
        )
        .unwrap();
        let start = || Session::open(open(root.clone(), &home, &store).unwrap(), &home).unwrap();
        let session = start();
        assert_eq!(
            session.place(),
            &Place {
                epoch: "e1".into(),
                seq: 2
            }
        );
        let closed = sent(&home, "trail_append");
        assert_eq!(closed.len(), 1);
        assert_eq!(
            (&closed[0]["operation"], &closed[0]["phase"]),
            (&json!("op-1"), &json!("result"))
        );
        assert!(
            closed[0]["result"]
                .as_str()
                .unwrap()
                .starts_with("answered")
        );
        drop(session);

        // A restart that finds the decision still unfinished sends the very same request, words and all, which jstack
        // answers as a repeat; then it reads on from the saved place.
        let session = start();
        let closed = sent(&home, "trail_append");
        assert_eq!(closed[1], closed[0]);
        let reads = sent(&home, "read_events");
        assert_eq!(
            reads.last().unwrap(),
            &json!({"epoch":"e1","after":2,"limit":100}),
            "{reads:?}"
        );
        assert_eq!(session.place().seq, 2);
        drop(session);
        // A decision jstack fenced closes as never sent, the same each time whether the lookup found it planned,
        // unknown or already fenced.
        fs::write(
            home.join("unfinished.json"),
            json!([row("op-2")]).to_string(),
        )
        .unwrap();
        for state in ["unknown", "fenced"] {
            fs::write(home.join("lookup.json"), json!({"state":state,"id":"pilot.0123456789abcdef/chiperus/op-2","receipt":null,"outcome":null,"fenced":true}).to_string()).unwrap();
            drop(start());
        }
        let closed = sent(&home, "trail_append");
        assert!(
            closed[2]["result"]
                .as_str()
                .unwrap()
                .starts_with("never sent")
        );
        assert_eq!(closed[3], closed[2]);

        // The log is reset: an accepted row stays open, and its final event in the new epoch closes it.
        fs::write(
            home.join("unfinished.json"),
            json!([row("op-1")]).to_string(),
        )
        .unwrap();
        fs::write(home.join("lookup.json"), json!({"state":"accepted","id":"pilot.0123456789abcdef/chiperus/op-1","receipt":{},"outcome":null,"fenced":false}).to_string()).unwrap();
        fs::write(home.join("epoch"), "e2").unwrap();
        let mut last = event(1, "op-1");
        last["epoch"] = json!("e2");
        fs::write(home.join("events-e2.json"), json!([last]).to_string()).unwrap();
        let session = start();
        assert_eq!(
            session.place(),
            &Place {
                epoch: "e2".into(),
                seq: 1
            }
        );
        let closed = sent(&home, "trail_append");
        assert_eq!(closed.len(), 5);
        assert_eq!(closed[4]["result"], "card: changed");
        assert_ne!(closed[4]["request"], closed[0]["request"]);
        drop(session);
        // The same final event read again at another place, after another reset, sends the same request: nothing in
        // it comes from the event's epoch or sequence number.
        fs::write(home.join("epoch"), "e3").unwrap();
        let mut again = event(7, "op-1");
        again["epoch"] = json!("e3");
        fs::write(home.join("events-e3.json"), json!([again]).to_string()).unwrap();
        drop(start());
        let closed = sent(&home, "trail_append");
        assert_eq!(closed[5], closed[4]);
    }

    /// A close jstack answers open is not done: the row stays open for its next wake. A conflict counts as closed
    /// only when the trail shows the operation's result row; otherwise Chiperus stops and says so.
    #[test]
    fn a_close_is_done_only_when_jstack_says_done_or_the_trail_holds_its_result_row() {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        let row = json!({"request":"p-op-1","operation":"op-1","phase":"planned","card":"PIL-1","decision":"open one cook","why":"w","evidence":"e","result":"","commit":"c"});
        fs::write(home.join("unfinished.json"), json!([row]).to_string()).unwrap();
        fs::write(home.join("lookup.json"), json!({"state":"answered","id":"pilot.0123456789abcdef/chiperus/op-1","receipt":{},"outcome":{"status":"done"},"fenced":false}).to_string()).unwrap();
        let start = || Session::open(open(root.clone(), &home, &store).unwrap(), &home);

        fs::write(
            home.join("append"),
            r#"{"operation":"c","id":"x","status":"open"}"#,
        )
        .unwrap();
        let session = start().unwrap();
        assert_eq!(
            session.open.len(),
            1,
            "a close jstack is still carrying keeps its row open"
        );
        drop(session);

        fs::write(home.join("append"), r#"{"status":"refused","code":"conflict","reason":"Another request wrote it","next":"Use a new ID."}"#).unwrap();
        let stopped = start()
            .err()
            .expect("a conflict with no result row is not a close");
        assert_eq!(stopped.downcast::<Refused>().unwrap().code, "conflict");

        let mut result = row.clone();
        result["phase"] = json!("result");
        result["result"] = json!("answered");
        fs::write(home.join("trail.json"), json!([result]).to_string()).unwrap();
        let session = start().unwrap();
        assert!(session.open.is_empty());
    }

    /// An `open` answer to a row's close on its final event is asked again before the place is saved, so the saved
    /// place never passes the final event of a row whose result row jstack is still writing.
    #[test]
    fn an_open_close_is_asked_again_and_the_place_stays_before_its_final_event_until_done() {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        let row = json!({"request":"p-op-1","operation":"op-1","phase":"planned","card":"PIL-1","decision":"open one cook","why":"w","evidence":"e","result":"","commit":"c"});
        fs::write(home.join("unfinished.json"), json!([row]).to_string()).unwrap();
        fs::write(home.join("lookup.json"), json!({"state":"accepted","id":"pilot.0123456789abcdef/chiperus/op-1","receipt":{},"outcome":null,"fenced":false}).to_string()).unwrap();
        let last = json!({"seq":1,"epoch":"e1","time":"t","operation":"pilot.0123456789abcdef/chiperus/op-1","kind":"card","subject":"PIL-1","outcome":"changed","record":"","step":1,"closes":"","final":true});
        fs::write(home.join("events-e1.json"), json!([last]).to_string()).unwrap();
        let start = || Session::open(open(root.clone(), &home, &store).unwrap(), &home);
        let open_answer = r#"{"operation":"c","id":"x","status":"open"}"#;

        // jstack stays open: Chiperus asks a bounded number of times, then stops with its place before the event.
        fs::write(home.join("append"), open_answer).unwrap();
        let stopped = start()
            .err()
            .expect("a close that stays open stops the read");
        assert_eq!(stopped.downcast::<Refused>().unwrap().code, "close-open");
        let asks = sent(&home, "trail_append");
        assert_eq!(asks.len(), OPEN_ASKS as usize);
        assert!(asks.iter().all(|ask| ask == &asks[0]), "{asks:?}");
        assert_eq!(Journal::chef_place(&home, &root).unwrap(), None);

        // The first close answers open and the repeat done: only then does the place pass the event.
        fs::remove_file(home.join("append")).unwrap();
        fs::write(home.join("append-once"), open_answer).unwrap();
        let session = start().unwrap();
        let closes = sent(&home, "trail_append");
        assert_eq!(closes.len(), asks.len() + 2);
        assert!(closes.iter().all(|close| close == &asks[0]));
        assert!(session.open.is_empty());
        assert_eq!(
            session.place(),
            &Place {
                epoch: "e1".into(),
                seq: 1
            }
        );
    }

    /// A final event read again after its row was closed, here from the start of a new epoch, sends the row's close
    /// again with the same request ID and words, which jstack answers as a repeat.
    #[test]
    fn a_final_event_read_again_sends_the_same_close_which_jstack_answers_as_a_repeat() {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        let row = json!({"request":"p-op-1","operation":"op-1","phase":"planned","card":"PIL-1","decision":"open one cook","why":"w","evidence":"e","result":"","commit":"c"});
        fs::write(home.join("unfinished.json"), json!([row]).to_string()).unwrap();
        fs::write(home.join("lookup.json"), json!({"state":"accepted","id":"pilot.0123456789abcdef/chiperus/op-1","receipt":{},"outcome":null,"fenced":false}).to_string()).unwrap();
        let last = json!({"seq":1,"epoch":"e1","time":"t","operation":"pilot.0123456789abcdef/chiperus/op-1","kind":"card","subject":"PIL-1","outcome":"changed","record":"","step":1,"closes":"","final":true});
        fs::write(home.join("events-e1.json"), json!([last]).to_string()).unwrap();
        let start = || Session::open(open(root.clone(), &home, &store).unwrap(), &home).unwrap();
        drop(start());
        let first = sent(&home, "trail_append");
        assert_eq!(first.len(), 1, "the final event closes the open row");

        // The row is closed now: the trail holds its result row and nothing is unfinished.
        let mut result = row.clone();
        result["phase"] = json!("result");
        result["result"] = json!("card: changed");
        fs::write(home.join("unfinished.json"), "[]").unwrap();
        fs::write(home.join("trail.json"), json!([row, result]).to_string()).unwrap();
        fs::write(home.join("epoch"), "e2").unwrap();
        let mut again = last.clone();
        again["epoch"] = json!("e2");
        fs::write(home.join("events-e2.json"), json!([again]).to_string()).unwrap();
        let session = start();
        let closes = sent(&home, "trail_append");
        assert_eq!(
            closes.len(),
            2,
            "the event read again sends its close again"
        );
        assert_eq!(closes[1], closes[0]);
        assert_eq!(
            session.place(),
            &Place {
                epoch: "e2".into(),
                seq: 1
            }
        );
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
            ("read_trail", json!({"card":""})),
            ("lookup", json!({"operation":"op-1","why":"x"})),
            ("read_events", json!({"epoch":"e1","after":"2","limit":10})),
            ("kitchen_status", json!({"x":1})),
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
            STARTUP,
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
        d["card"] = json!("OTHER-9");
        let reply = f.call("trail_append", d);
        assert!(!reply.success);
        let shape: Value = serde_json::from_str(&reply.text).unwrap();
        assert_eq!(
            (&shape["operation"], &shape["status"], &shape["code"]),
            (&json!("r-1"), &json!("refused"), &json!("outside-grant"))
        );
        assert!(shape["reason"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(shape["next"].as_str().is_some_and(|s| !s.is_empty()));
        let declared: Vec<String> = tools::declarations(Grant::Chef)
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect();
        for name in [
            "kitchen_status",
            "read_trail",
            "trail_append",
            "lookup",
            "read_events",
        ] {
            assert!(declared.iter().any(|d| d == name), "{name} is not declared");
        }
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
        assert_eq!(f.routes()[STARTUP.len()..], ["trail_append"]);
        assert_eq!(
            git(&f.root, &["status", "--porcelain", "--ignored"]),
            before
        );
    }

    #[test]
    fn a_trail_write_that_may_have_happened_says_so_and_never_that_nothing_changed() {
        let mut f = fixture();
        let mut d = decision();
        d["card"] = json!("STOPPED-1");
        let reply = f.call("trail_append", d);
        assert!(!reply.success);
        let shape: Value = serde_json::from_str(&reply.text).unwrap();
        assert_eq!(
            (&shape["status"], &shape["code"]),
            (&json!("failed"), &json!("outcome-unknown"))
        );
        assert!(shape["next"].as_str().unwrap().contains("same request ID"));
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
    fn a_sandbox_denial_is_a_refusal_only_on_the_sandbox_s_own_evidence() {
        let mut f = fixture();
        for command in [
            "echo x > written.txt",
            // A denied child inside a command that otherwise succeeds.
            "echo x > written.txt 2>/dev/null; exit 0",
            "/usr/bin/touch written.txt; echo still here",
            "/usr/bin/nc -z -w 2 127.0.0.1 9",
        ] {
            let refusal = f.refused("run_readonly", json!({ "command": command }));
            assert_eq!(refusal["code"], "sandbox-denied", "{command}");
        }
        // A leader killed by another process, with no denial, is that command's own end: stopped by a signal, never a
        // sandbox denial.
        let marker = format!("29.{}", std::process::id());
        let killer = {
            let pattern = format!("^/bin/sleep {marker}$");
            std::thread::spawn(move || {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
                while std::time::Instant::now() < deadline {
                    let killed = Command::new("/usr/bin/pkill")
                        .args(["-KILL", "-f", &pattern])
                        .status()
                        .is_ok_and(|s| s.success());
                    if killed {
                        return true;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                false
            })
        };
        let reply = f.call(
            "run_readonly",
            json!({ "command": format!("exec /bin/sleep {marker}") }),
        );
        assert!(
            killer.join().unwrap(),
            "the other process found no command to stop"
        );
        assert!(!reply.success);
        assert_eq!(
            reply.refusal.as_ref().map(|r| r["code"].clone()),
            Some(json!("command-stopped")),
            "{}",
            reply.text
        );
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
        assert_eq!(f.routes()[STARTUP.len()..], ["trail_append"]);
    }

    #[test]
    fn the_pane_reads_the_kitchen_s_state_from_kitchen_status_each_time_it_asks() {
        let f = fixture();
        let status = f.session.status().unwrap();
        assert_eq!(
            (&status.switch, status.cooks),
            (
                &Switch {
                    state: "off".into(),
                    recorded: false,
                    since: String::new()
                },
                Cooks::default()
            )
        );
        fs::write(f.home.join("working"), "3").unwrap();
        assert_eq!(f.session.status().unwrap().cooks.working, 3);
        let _ = &f.dir;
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
