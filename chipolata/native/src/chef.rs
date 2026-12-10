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
    collections::BTreeMap,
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

/// The checkout grant kitchen_status names from level 2: the paths the chef granted cooks, where a folder holds
/// everything under it.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub struct CheckoutGrant {
    pub paths: Vec<String>,
    pub actions: Vec<String>,
    pub check_revision: String,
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
    /// Absent before level 2, when nothing is inside it.
    #[serde(default)]
    pub grant: CheckoutGrant,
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
    /// key it keeps for the chef's grant, made here if there is none. So a rotation whose grant is not written yet
    /// keeps the key in use, and a grant that is missing for a while costs no key.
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
    /// write's operation is its request ID, a lookup's the operation it looks up, a cook, gate, review, landing,
    /// verification or card change's the operation Chiperus chose for it, and a read's a fresh ID.
    fn sign(&self, route: &str, request: Value) -> Result<Value> {
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs();
        let operation = match route {
            "trail_append" => request["request"].as_str().unwrap_or_default().to_owned(),
            "lookup" | "open_cook" | "park_cook" | "resume_cook" | "card_edit" | "run_gates"
            | "request_review" | "land" | "verify_card" | "request_repair" => {
                request["operation"].as_str().unwrap_or_default().to_owned()
            }
            _ => uuid()?,
        };
        let envelope = json!({"operation":operation,"destination":self.destination,"verb":route,"request":request,"time":time});
        let signature = hex(self.key.pair.sign(&signed_bytes(&envelope)?).as_ref());
        Ok(json!({"envelope": envelope, "signature": signature}))
    }

    /// jstack's reply: done or open. A refusal is a `Refused` and a failure a `Failed`.
    pub fn call(&self, route: &str, request: Value) -> Result<Value> {
        let envelope = self.sign(route, request)?;
        // jstack's pane host opens cook panes for the Nodeterm pane Chiperus runs in, so it gets that pane's
        // NODETERM_ session variables and nothing else of hers.
        let mut child = Command::new(&self.program)
            .arg("__project-chef")
            .arg(route)
            .arg(&self.root)
            .env_clear()
            .envs(nodeterm_session())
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

/// The NODETERM_ variables of the pane Chiperus runs in: its node, its hook endpoint and its canvas grant.
fn nodeterm_session() -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    std::env::vars_os()
        .filter(|(k, _)| k.as_encoded_bytes().starts_with(b"NODETERM_"))
        .collect()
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
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReadBoard {
    lanes: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GetRecord {
    record: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct OpenCook {
    operation: String,
    card: String,
    version: String,
    slice: String,
    title: String,
    brief: String,
    check: String,
    holder: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ParkCook {
    operation: String,
    slice: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ResumeCook {
    operation: String,
    slice: String,
    holder: String,
    reason: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CardEdit {
    operation: String,
    card: String,
    version: String,
    action: String,
    value: Value,
}
/// `run_gates` and `land`: an operation on one candidate.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct OnCandidate {
    operation: String,
    candidate: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RequestReview {
    operation: String,
    candidate: String,
    card: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GetReview {
    candidate: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct VerifyCard {
    operation: String,
    card: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    question: String,
    /// The decision only the chef holds.
    reason: String,
    /// The ID of the record that needs the decision: one question per record.
    key: String,
    options: Vec<Choice>,
    preferred: String,
}
/// Why a question is the chef's to answer (specifications/chiperus/api-contract.md, ask_chef).
const REASONS: [&str; 6] = ["outcome", "grant", "scope", "publish", "switch", "stuck"];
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
    if !REASONS.contains(&ask.reason.as_str()) || !one_line(&ask.key) {
        return Err(refused(
            "A question names why only the chef can decide it, as outcome, grant, scope, publish, switch or stuck, and the key of the record that needs it",
        ));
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

/// The decision a scope settle's park is planned under: its final `parked` event goes on to the card edit and the
/// resume, and its row's evidence is the scope request's record ID.
const SCOPE_PARK: &str = "park for scope";
/// The decisions the line check parks a cook under. Each park's final event goes on to a fresh cook on the slice:
/// a resume near the limit, a replacement for a cook quiet too long.
const NEAR_LIMIT_PARK: &str = "park near its limit";
const QUIET_PARK: &str = "park quiet too long";
const KITCHEN_OFF_PARK: &str = "park for kitchen off";
/// With no event, the line is checked this often (specifications/chiperus/architecture.md, "What wakes it").
const QUIET: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// `read_board`'s answer, as the host reads it to choose what starts next.
#[derive(Deserialize)]
struct Board {
    cards: Vec<BoardCard>,
}
#[derive(Deserialize)]
struct BoardCard {
    id: String,
    #[serde(default)]
    version: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    words: String,
    #[serde(default)]
    lane: String,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    created: String,
    /// `{card, lane}` each; a card that does not exist has an empty lane.
    #[serde(default)]
    depends_on: Vec<Value>,
    #[serde(default)]
    slices: Vec<BoardSlice>,
    #[serde(default)]
    checks: Vec<CardCheck>,
    #[serde(default)]
    owned_paths: Vec<String>,
    #[serde(default)]
    admissible: bool,
}
#[derive(Deserialize)]
struct BoardSlice {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    words: String,
    #[serde(default)]
    state: String,
}
#[derive(Deserialize)]
struct CardCheck {
    id: String,
    #[serde(default)]
    slice: Option<String>,
}
/// One station as `line_check` reports it.
#[derive(Deserialize)]
struct Station {
    slice: String,
    #[serde(default)]
    card: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    allocation: String,
    #[serde(default)]
    parking: bool,
    #[serde(default)]
    running: bool,
    #[serde(default)]
    last_commit_age: Option<f64>,
    #[serde(default)]
    output_age: Option<f64>,
    #[serde(default)]
    heartbeat_age: Option<f64>,
    #[serde(default)]
    context: Option<f64>,
    #[serde(default)]
    spend: Option<f64>,
    /// The operation of the park that parked or is parking the station, as jstack names it.
    #[serde(default)]
    park: Option<String>,
    /// The outcome of the baseline check run of the station's last allocation, as jstack recorded it.
    #[serde(default)]
    baseline: Option<String>,
}

#[derive(Deserialize)]
struct ReviewRelaunch {
    allocation: String,
    candidate: String,
    card: String,
}

/// Why the line check parks a live cook (specifications/chiperus/architecture.md, "Checking the line"), or None.
/// Above 80 per cent of its context or spend, it parks and a fresh cook resumes its slice. Quiet too long, with no
/// new commit, no new output and no command running for `quiet` seconds, it parks, so its launcher stops its group
/// by the park's deadline, and is then replaced. A cook already parking, or with no output yet, is left as it is.
fn judged(station: &Station, quiet: f64) -> Option<&'static str> {
    if station.state != "live" || station.parking || station.allocation.is_empty() {
        return None;
    }
    if station.context.is_some_and(|c| c > 0.8) || station.spend.is_some_and(|s| s > 0.8) {
        return Some(NEAR_LIMIT_PARK);
    }
    let output = station.output_age.or(station.heartbeat_age)?;
    let commit = station.last_commit_age.unwrap_or(f64::INFINITY);
    (!station.running && output >= quiet && commit >= quiet).then_some(QUIET_PARK)
}

/// How long a cook may stay quiet: 30 minutes. A debug build reads CHIPOLATA_QUIET_SECONDS instead, so a test on
/// real processes need not wait half an hour.
fn quiet_seconds() -> f64 {
    #[cfg(debug_assertions)]
    if let Some(seconds) = std::env::var("CHIPOLATA_QUIET_SECONDS")
        .ok()
        .and_then(|s| s.parse().ok())
    {
        return seconds;
    }
    QUIET.as_secs_f64()
}
/// A cook's scope request, as `get_record` gives it for a `scope requested` event.
#[derive(Deserialize)]
struct ScopeRequest {
    paths: Vec<String>,
    #[serde(default)]
    why: String,
    card: String,
    slice: String,
}

/// A slice the host may open a cook on, with its card and the card's check for it.
struct Opening<'a> {
    card: &'a BoardCard,
    slice: &'a BoardSlice,
    check: &'a str,
}

/// What starts next (specifications/chiperus/architecture.md, "What starts next"): each untaken slice of an
/// admissible card whose dependencies are all Done, a Doing card's first, then by priority, P0 first and none last,
/// then the oldest card. A slice opens only with its card's check for it.
fn next(cards: &[BoardCard]) -> Vec<Opening<'_>> {
    let rank = |card: &BoardCard| {
        let priority = match card.priority.as_deref() {
            Some("P0") => 0,
            Some("P1") => 1,
            Some("P2") => 2,
            Some("P3") => 3,
            _ => 4,
        };
        (card.lane != "doing", priority)
    };
    let mut ready: Vec<&BoardCard> = cards
        .iter()
        .filter(|c| {
            c.admissible
                && matches!(c.lane.as_str(), "ready" | "doing")
                && c.depends_on.iter().all(|d| d["lane"] == "done")
        })
        .collect();
    ready.sort_by(|a, b| {
        rank(a)
            .cmp(&rank(b))
            .then_with(|| a.created.cmp(&b.created))
    });
    ready
        .into_iter()
        .flat_map(|card| {
            card.slices
                .iter()
                .filter(|s| s.state == "open")
                .filter_map(move |slice| {
                    let check = card
                        .checks
                        .iter()
                        .find(|c| c.slice.as_deref() == Some(&slice.id))
                        .or_else(|| card.checks.iter().find(|c| c.slice.is_none()))?;
                    Some(Opening {
                        card,
                        slice,
                        check: &check.id,
                    })
                })
        })
        .collect()
}

/// A stock brief, from the card's and the slice's words as the plans hold them.
fn brief(card: &BoardCard, slice: &BoardSlice) -> String {
    let mut text = format!(
        "# {}: {}\n\n{}\n",
        card.id,
        card.title.trim(),
        card.words.trim()
    );
    if slice.id != card.id {
        text.push_str(&format!(
            "\n## Slice {}: {}\n\n{}\n",
            slice.id,
            slice.title.trim(),
            slice.words.trim()
        ));
    }
    text
}

/// The cook name a slice's cooks hold, the same for each cook, so a replay names the same holder.
fn holder(slice: &str) -> String {
    format!("cook-{slice}")
}

/// Whether a repo-relative path lies inside one of `held`: a held file holds itself, a held folder everything under
/// it, and `.` the whole checkout. An absolute path or one climbing out is inside nothing.
fn inside(path: &str, held: &[String]) -> bool {
    let path = path.trim_end_matches('/');
    if path.is_empty() || path.starts_with('/') || path.split('/').any(|p| p == ".." || p == ".") {
        return false;
    }
    held.iter().any(|h| {
        let h = h.trim_end_matches('/');
        h == "."
            || path == h
            || path
                .strip_prefix(h)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// The stations as a waiting scope edit sees them: each slice, its allocation and its state. A path another slice
/// holds can come free only when this changes.
fn holders(stations: &[Station]) -> String {
    let mut all: Vec<String> = stations
        .iter()
        .map(|s| format!("{} {} {}", s.slice, s.allocation, s.state))
        .collect();
    all.sort();
    all.join("\n")
}

/// Whether the machine is too busy for another cook: its one-minute load average above its core count. Unit tests
/// share one loaded machine, so they never count as busy.
fn crowded() -> bool {
    if cfg!(test) {
        return false;
    }
    let mut load = [0f64; 1];
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f64;
    // SAFETY: getloadavg writes at most the one sample asked for into the buffer.
    let samples = unsafe { libc::getloadavg(load.as_mut_ptr(), 1) };
    samples == 1 && load[0] > cores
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
    home: PathBuf,
    place: Place,
    /// Planned rows jstack has accepted or is still admitting: their final events close them.
    open: Vec<Value>,
    /// When the host last checked the line.
    checked: Option<std::time::Instant>,
    /// Scope settles waiting on paths another slice holds, by park operation, with the stations as they were when
    /// jstack refused: the line check asks again once they change.
    waiting: BTreeMap<String, String>,
    /// Reviewed candidates whose landing was refused while a check on main was pending or main was on hold: they ask
    /// again when a check on main ends. Kept in memory, so a restart waits for the candidate's next event instead.
    held: Vec<Landing>,
}

/// A reviewed candidate to land: its card, its slice and the verdict record that passed it.
struct Landing {
    candidate: String,
    card: String,
    slice: String,
    verdict: String,
}
impl Session {
    /// Opens the session's journal with the place the last session saved, then sorts out what a stop left and
    /// checks the line.
    pub fn open(kitchen: Kitchen, home: &Path) -> Result<Self> {
        let place = Journal::chef_place(home, &kitchen.root)?;
        let journal = Journal::open_chef(home, &kitchen.root, &kitchen.status.name)?;
        let mut session = Self {
            kitchen,
            journal,
            home: home.to_owned(),
            place: Place::default(),
            open: Vec::new(),
            checked: None,
            waiting: BTreeMap::new(),
            held: Vec::new(),
        };
        if let Some((epoch, seq)) = place {
            session.save(Place { epoch, seq })?;
        }
        session.close_unfinished()?;
        let relaunched = session.relaunch_reviews()?;
        session.read_events()?;
        session.check_line(relaunched)?;
        Ok(session)
    }
    /// A wake while the pane is open (specifications/chiperus/architecture.md, "What wakes it"): the kitchen read
    /// again, the events since the saved place handled when the wake notice changed or the log is past that place,
    /// then the line checked when events came or after 30 minutes with none.
    pub fn wake(&mut self, notice: bool) -> Result<Status> {
        let status = self.status()?;
        let behind = status.epoch != self.place.epoch || status.seq != self.place.seq;
        let (epoch, seq) = (self.place.epoch.clone(), self.place.seq);
        self.kitchen.status = status.clone();
        if notice || behind {
            self.catch_up()?;
        }
        let read = self.place.epoch != epoch || self.place.seq != seq;
        if behind || read || self.checked.is_none_or(|at| at.elapsed() >= QUIET) {
            self.line()?;
        }
        Ok(status)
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
    /// The kitchen's state as jstack last reported it.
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
    /// Starts a turn, which is a wake too: jstack checks the grant again on current records, and Chiperus catches up
    /// and checks the line first.
    pub fn start(&mut self, prompt: &str) -> Result<Status> {
        if self.journal.in_turn() {
            self.journal
                .record(json!({"type":"outcome","status":"interrupted"}))?;
        }
        let status = self.status()?;
        self.kitchen.status = status.clone();
        self.catch_up()?;
        self.line()?;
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

    /// One event, answering whether it wrote. From level 2 the host first reacts to it, under request IDs built from
    /// the event's operation and step. Then an operation's final event closes its open planned row, matched by the
    /// broker-wide ID; a scope settle's park goes on to its card edit and resume before its row closes, so a stop in
    /// between repeats them under the same IDs. No request ID or words come from the event's place in the log, so the
    /// same event read again, in this epoch or after a reset, sends the same requests. A reviewing cook's final
    /// launch event gets the reviewer's reaction, never level 2's slice logic, then closes its `request_review` row
    /// as any final event of Chiperus's own operation does.
    fn handle(&mut self, event: &Value) -> Result<bool> {
        let mut wrote = match self.reviewing(event)? {
            Some(launch) => self.reviewer_ended(event, &launch)?,
            None => self.react(event)?,
        };
        if event["final"] != true {
            return Ok(wrote);
        }
        let operation = event["operation"].as_str().unwrap_or_default();
        let Some(own) =
            operation.strip_prefix(&format!("{}/chiperus/", self.kitchen.status.kitchen))
        else {
            return Ok(wrote);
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
            rows = self.planned("", |row| row["operation"] == own)?;
        }
        let kind = event["kind"].as_str().unwrap_or_default();
        let outcome = event["outcome"].as_str().unwrap_or_default();
        for row in rows {
            if row["decision"] == SCOPE_PARK
                && kind == "park"
                && matches!(outcome, "parked" | "released")
                && !self.settle(&row, &derived(&[own, "scope"]))?
            {
                // Waiting on a path another slice holds: the row stays open, so no cook resumes the slice without it.
                wrote = true;
                if !self
                    .open
                    .iter()
                    .any(|open| open["operation"] == row["operation"])
                {
                    self.open.push(row);
                }
                continue;
            }
            if matches!(row["decision"].as_str(), Some(NEAR_LIMIT_PARK | QUIET_PARK))
                && kind == "park"
                && matches!(outcome, "parked" | "released")
            {
                self.renew(&row, event["subject"].as_str().unwrap_or_default())?;
            }
            let step = event["step"].to_string();
            let request = derived(&[operation, &step, "close"]);
            let result = format!("{kind}: {outcome}");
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

    /// Whether this kitchen is at level 2 or above, where the host keeps the line moving.
    fn cooks(&self) -> bool {
        self.kitchen.status.level >= 2
    }
    /// Whether this kitchen is at level 3 or above, where the host takes a sealed candidate through gates, review
    /// and landing, and a verified card to Done.
    fn lands(&self) -> bool {
        self.kitchen.status.level >= 3
    }
    /// A final `launch` event's launch record, when it is a reviewing cook's, whose role is `review`.
    fn reviewing(&mut self, event: &Value) -> Result<Option<Value>> {
        if !self.lands() || event["kind"] != "launch" || event["final"] != true {
            return Ok(None);
        }
        let launch = self
            .kitchen
            .jstack
            .done("get_record", json!({"record":event["record"]}))?;
        Ok((launch["role"] == "review").then_some(launch))
    }

    /// Requirement: CHEFREVIEW-1 A reviewer that ends without a verdict gets a next step
    /// Chiperus SHALL tell the chef once unless the trail already records a replacement decision for that allocation.
    /// The replacement reports its own outcome. A stopped reviewer with a verdict needs neither a replacement nor a
    /// notice here: its verdict event follows.
    /// Scenario: WHEN a reviewer's launch fails or stops with no verdict and no replacement, THEN one blocked notice.
    /// Relied on: CHEFREVIEW-1 a_reviewer_that_ends_with_no_verdict_is_told_to_the_chef_once
    fn reviewer_ended(&mut self, event: &Value, launch: &Value) -> Result<bool> {
        let outcome = event["outcome"].as_str().unwrap_or_default();
        let allocation = launch["allocation"].as_str().unwrap_or_default();
        let what = match outcome {
            "failed" => "failed to start",
            "stopped" => match self
                .kitchen
                .jstack
                .call("get_record", json!({"record":format!("reviews/{allocation}")}))
            {
                Ok(_) => return Ok(false),
                Err(e) if e.downcast_ref::<Refused>().is_some_and(|r| r.code == "unknown-record") => "stopped with no verdict",
                Err(e) => return Err(e),
            },
            _ => return Ok(false),
        };
        let card = launch["card"].as_str().unwrap_or_default();
        let evidence = format!("launches/{allocation}");
        if !self
            .planned(card, |row| {
                row["decision"] == "relaunch a review" && row["evidence"] == evidence
            })?
            .is_empty()
        {
            return Ok(false);
        }
        let candidate = launch["review"]["candidate"].as_str().unwrap_or_default();
        self.notify_once(
            &derived(&["launches", allocation, outcome]),
            "blocked",
            card,
            &format!("The reviewing cook for {card}'s candidate {candidate} {what}, so nothing lands. Reopen Chiperus with the kitchen on to request a fresh review if the candidate is still current."),
        )?;
        Ok(true)
    }

    /// The host's reaction to one event (specifications/chiperus/architecture.md, "What wakes it"), answering
    /// whether it wrote. Every wake with events ends with the line check, which resumes a station left with no cook;
    /// `launch stopped` waits for its station's reconcile event. From level 3, a sealed hand-in goes to the gates,
    /// passed gates to a review, a passed review lands, a card moved to Review is verified, and a passed
    /// verification moves it to Done.
    fn react(&mut self, event: &Value) -> Result<bool> {
        if !self.cooks() {
            return Ok(false);
        }
        let text = |field: &str| event[field].as_str().unwrap_or_default().to_owned();
        let (operation, kind, outcome, subject, record) = (
            text("operation"),
            text("kind"),
            text("outcome"),
            text("subject"),
            text("record"),
        );
        let step = event["step"].to_string();
        let id = |action: &str, slice: &str| derived(&[&operation, &step, action, slice]);
        // A landing held back by a check on main asks again once a check on main ends.
        let retried = kind == "main-check" && event["final"] == true && self.lands() && !self.held.is_empty();
        if retried {
            for held in std::mem::take(&mut self.held) {
                self.land(&id("land", &held.candidate), held)?;
            }
        }
        match (kind.as_str(), outcome.as_str()) {
            // A dirty or unresolved station stays blocked, never resumed, until the chef settles it.
            ("park", "dirty" | "unresolved") => {
                let key = if record.is_empty() {
                    id("tell", &subject)
                } else {
                    record
                };
                self.notify_once(
                    &key,
                    "blocked",
                    "",
                    &format!("The station for {subject} is {outcome}. It stays as it is, and no cook resumes it until you settle it."),
                )?;
            }
            ("scope", "requested") => self.scope(&id("park", &subject), &subject, &record)?,
            ("kitchen", "off") => {
                for station in self.stations()? {
                    if station.state == "live" {
                        self.act(
                            "park_cook",
                            json!({"operation":id("park", &station.slice),"slice":station.slice}),
                            &station.card,
                            KITCHEN_OFF_PARK,
                            "The chef switched the kitchen off",
                            &operation,
                        )?;
                    }
                }
            }
            ("hand-in", "sealed") if self.lands() => {
                let card = self.card_of(&record)?;
                self.act(
                    "run_gates",
                    json!({"operation":id("gates", &subject),"candidate":subject}),
                    &card,
                    "run the gates",
                    &format!("{card}'s candidate {subject} is sealed"),
                    &record,
                )?;
            }
            ("gates", "passed") if self.lands() => {
                let card = self.card_of(&record)?;
                self.act(
                    "request_review",
                    json!({"operation":id("review", &subject),"candidate":subject,"card":card}),
                    &card,
                    "request a review",
                    &format!("The gates passed on {card}'s candidate {subject}"),
                    &record,
                )?;
            }
            ("verdict", "passed") if self.lands() => {
                let verdict = self
                    .kitchen
                    .jstack
                    .done("get_record", json!({"record":record}))?;
                let field = |name: &str| verdict[name].as_str().unwrap_or_default().to_owned();
                let landing = Landing {
                    candidate: subject.clone(),
                    card: field("card"),
                    slice: field("slice"),
                    verdict: record,
                };
                self.land(&id("land", &subject), landing)?;
            }
            ("card", "changed") if self.lands() => {
                if !self
                    .board(&["review"])?
                    .cards
                    .iter()
                    .any(|c| c.id == subject && c.lane == "review")
                {
                    return Ok(false);
                }
                let verify = id("verify", &subject);
                let reply = self.act(
                    "verify_card",
                    json!({"operation":verify,"card":subject}),
                    &subject,
                    "verify the card",
                    &format!("{subject} moved to Review"),
                    &operation,
                )?;
                if reply["status"] == "done" && reply["result"]["passed"] == true {
                    self.serve(&derived(&[&verify, "done"]), &subject, &verify)?;
                }
            }
            ("check", _) if self.lands() && event["final"] == true => {
                let verification = self
                    .kitchen
                    .jstack
                    .done("get_record", json!({"record":record}))?;
                if verification["passed"] != true {
                    return Ok(false);
                }
                let card = verification["card"].as_str().unwrap_or_default();
                self.serve(&id("done", card), card, &record)?;
            }
            ("gates", "failed" | "timed-out") | ("verdict", "issues") | ("main-check", "hold")
                if self.lands() =>
            {
                // One correction against the failure record. Past the key's two, the approach stops and only its card
                // waits on the chef.
                let card = self.card_of(&record)?;
                let reply = self.act(
                    "request_repair",
                    json!({"operation":id("repair", &record),"failure":record}),
                    &card,
                    "ask for a correction",
                    &format!("{record} failed on {card}"),
                    &record,
                )?;
                if reply["code"] == "repair-budget" {
                    self.notify_once(
                        &derived(&["repair-budget", &record]),
                        "blocked",
                        &card,
                        &format!("{card}'s approach has had its two corrections and stopped at {record}. Other cards carry on; this one waits for you."),
                    )?;
                }
            }
            _ => return Ok(retried),
        }
        Ok(true)
    }

    /// A reviewed candidate's landing. One refused while a check on main is pending or main is on hold waits for that
    /// check's end; one whose base main has left gets a fresh cook that merges main into its slice, for a new
    /// candidate with its own gates and review.
    fn land(&mut self, operation: &str, landing: Landing) -> Result<()> {
        let reply = self.act(
            "land",
            json!({"operation":operation,"candidate":landing.candidate}),
            &landing.card,
            "land",
            &format!(
                "The review passed {}'s candidate {}",
                landing.card, landing.candidate
            ),
            &landing.verdict,
        )?;
        match reply["code"].as_str() {
            Some("main-check-pending" | "hold") => self.held.push(landing),
            Some("main-moved") => {
                self.resume(
                    &derived(&[operation, "merge-main"]),
                    &landing.slice,
                    &landing.card,
                    "merge-main",
                    &format!("main moved past its candidate {}", landing.candidate),
                )?;
            }
            _ => {}
        }
        Ok(())
    }

    /// The card a gate, hand-in or review record names.
    fn card_of(&mut self, record: &str) -> Result<String> {
        Ok(self
            .kitchen
            .jstack
            .done("get_record", json!({"record":record}))?["card"]
            .as_str()
            .unwrap_or_default()
            .to_owned())
    }

    /// A verified card's move from Review to Done, at its version on the board. A card no longer in Review, as after
    /// the move, is not moved again.
    fn serve(&mut self, operation: &str, card: &str, evidence: &str) -> Result<()> {
        let board = self.board(&["review"])?;
        let Some(found) = board
            .cards
            .iter()
            .find(|c| c.id == card && c.lane == "review")
        else {
            return Ok(());
        };
        self.act(
            "card_edit",
            json!({"operation":operation,"card":card,"version":found.version,"action":"move","value":"done"}),
            card,
            "move to Done",
            &format!("{card} passed its verification"),
            evidence,
        )?;
        Ok(())
    }

    /// A cook's scope request (specifications/chiperus/architecture.md, "Scope"). Every path inside the checkout
    /// grant: the slice is parked, and its park's `parked` event goes on to `settle`. A path outside: one notice for
    /// the chef, keyed to the request, and other work goes on.
    fn scope(&mut self, park: &str, slice: &str, record: &str) -> Result<()> {
        let request: ScopeRequest = serde_json::from_value(
            self.kitchen
                .jstack
                .done("get_record", json!({"record":record}))?,
        )?;
        let paths = request.paths.join(", ");
        if request
            .paths
            .iter()
            .all(|p| inside(p, &self.kitchen.status.grant.paths))
        {
            self.act(
                "park_cook",
                json!({"operation":park,"slice":slice}),
                &request.card,
                SCOPE_PARK,
                &format!("{slice} asks for {paths}, inside the grant: park it, add them to {}, then resume it", request.card),
                record,
            )?;
        } else {
            self.notify_once(
                record,
                "question",
                &request.card,
                &format!(
                    "{slice} asks for paths outside the grant: {paths}. Why: {}",
                    request.why.trim()
                ),
            )?;
        }
        Ok(())
    }

    /// The rest of a scope settle, once its park ended `parked`: the card gains the paths in one card edit at its
    /// current version, under `attempt`, then the slice resumes under an ID from the park's, itself from the scope
    /// event. A card that already owns every path is not edited again. Answers whether it settled: a path another
    /// slice holds leaves the card as it is, the request waiting and the chef told once.
    fn settle(&mut self, park: &Value, attempt: &str) -> Result<bool> {
        let operation = park["operation"].as_str().unwrap_or_default().to_owned();
        let record = park["evidence"].as_str().unwrap_or_default();
        let request: ScopeRequest = serde_json::from_value(
            self.kitchen
                .jstack
                .done("get_record", json!({"record":record}))?,
        )?;
        self.waiting.remove(&operation);
        let board = self.board(&["ready", "doing"])?;
        let Some(card) = board.cards.iter().find(|c| c.id == request.card) else {
            return Ok(true);
        };
        let paths = request.paths.join(", ");
        if !request.paths.iter().all(|p| inside(p, &card.owned_paths)) {
            let reply = self.act(
                "card_edit",
                json!({"operation":attempt,"card":card.id,"version":card.version,"action":"scope","value":request.paths}),
                &card.id,
                "add scope",
                &format!("{} asked for {paths}, inside the grant", request.slice),
                record,
            )?;
            if reply["code"] == "reserved" {
                let mark = holders(&self.stations()?);
                self.waiting.insert(operation, mark);
                let reason = reply["reason"].as_str().unwrap_or_default();
                self.notify_once(
                    &derived(&[record, "waiting"]),
                    "blocked",
                    &request.card,
                    &format!(
                        "{} waits for {paths}: {}. Chiperus adds them to {} and resumes it once they are free.",
                        request.slice,
                        reason.trim_end_matches('.'),
                        request.card
                    ),
                )?;
                return Ok(false);
            }
            if reply["status"] != "done" {
                return Ok(true);
            }
        }
        // Killed here, a restart reads the parked event again, finds the paths owned and only resumes.
        crash_point("chef-scope-edited");
        let card = card.id.clone();
        self.resume(
            &derived(&[&operation, "resume"]),
            &request.slice,
            &card,
            "resume",
            "its scope was added",
        )?;
        Ok(true)
    }

    /// The rest of a line check's park, once its final event says the old cook's group is gone: a fresh cook on the
    /// slice with the same brief, a replacement for a cook quiet too long, else a resume. A replacement jstack refuses
    /// because the old group is not proved gone leaves the station alone, and the chef hears the cook is stuck.
    fn renew(&mut self, park: &Value, slice: &str) -> Result<()> {
        let operation = park["operation"].as_str().unwrap_or_default().to_owned();
        let card = park["card"].as_str().unwrap_or_default().to_owned();
        let (reason, why) = if park["decision"] == QUIET_PARK {
            ("replace", "was quiet too long")
        } else {
            ("resume", "neared its limit")
        };
        let reply = self.resume(
            &derived(&[&operation, "resume"]),
            slice,
            &card,
            reason,
            &format!("its cook {why}"),
        )?;
        if reply["code"] == "not-stopped" {
            self.notify_once(
                &derived(&[&operation, "stuck"]),
                "blocked",
                &card,
                &format!("The cook on {slice} {why}, but jstack has not proved its process gone, so its station is left as it is."),
            )?;
        }
        Ok(())
    }

    /// A fresh cook on a stopped slice, with the same brief and its last commit, answering jstack's reply.
    fn resume(
        &mut self,
        operation: &str,
        slice: &str,
        card: &str,
        reason: &str,
        why: &str,
    ) -> Result<Value> {
        self.act(
            "resume_cook",
            json!({"operation":operation,"slice":slice,"holder":holder(slice),"reason":reason}),
            card,
            "resume a cook",
            &format!("Resume {slice}: {why}"),
            slice,
        )
    }

    fn stations(&mut self) -> Result<Vec<Station>> {
        Ok(serde_json::from_value(
            self.kitchen.jstack.done("line_check", json!({}))?["stations"].take(),
        )?)
    }
    fn board(&mut self, lanes: &[&str]) -> Result<Board> {
        Ok(serde_json::from_value(
            self.kitchen
                .jstack
                .done("read_board", json!({"lanes":lanes}))?,
        )?)
    }
    /// Whether a request for a cook on the station's slice is still open: an opening or resume names the slice as its
    /// evidence, and a scope settle runs from its park's open row on the card, which has one live slice at most.
    fn asked(&self, station: &Station) -> bool {
        self.open.iter().any(|row| {
            row["evidence"] == station.slice.as_str()
                || (row["decision"] == SCOPE_PARK && row["card"] == station.card.as_str())
        })
    }

    /// Record replacement decisions before reading stop events, including stops settled by this line check.
    fn relaunch_reviews(&mut self) -> Result<usize> {
        if !self.lands() || self.kitchen.status.switch.state != "on" {
            return Ok(0);
        }
        let mut result = self
            .kitchen
            .jstack
            .done("line_check", json!({"recover_reviews":true}))?;
        let reviews: Vec<ReviewRelaunch> =
            serde_json::from_value(result["review_relaunches"].take())?;
        let mut relaunched = 0;
        for ReviewRelaunch {
            allocation,
            candidate,
            card,
        } in reviews
        {
            let reply = self.act(
                "request_review",
                json!({"operation":uuid()?,"candidate":candidate,"card":card,"replaces":allocation}),
                &card,
                "relaunch a review",
                &format!("The previous review of {candidate} ended without a verdict"),
                &format!("launches/{allocation}"),
            )?;
            if matches!(reply["status"].as_str(), Some("accepted" | "open")) {
                relaunched += 1;
            } else if reply["status"] == "refused" {
                let text = |field: &str| reply[field].as_str().unwrap_or_default();
                self.notify_once(
                    &derived(&["review-relaunch", &allocation, text("code")]),
                    "blocked",
                    &card,
                    &format!(
                        "The review of {candidate} was not relaunched. {} {} Reopen Chiperus to try again.",
                        text("reason"),
                        text("next")
                    ),
                )?;
            }
        }
        Ok(relaunched)
    }

    /// Checks the line (specifications/chiperus/architecture.md, "Checking the line") while the kitchen is on. A
    /// station with no cook asked for, on a card the board still lists, gets a fresh cook on its slice: a released
    /// one, or a parked one whose park was one of the host's own, since a park the model asked for holds until the
    /// model resumes it. A station whose check could not run at the base is reported rather than resumed. Then it
    /// opens a cook on what starts next while there is room: fewer working cooks than the limit, and a machine no
    /// busier than its cores. Each resume and opening is the line check's own decision, under a fresh operation ID,
    /// at most one slice of a card a pass, since a card's slices share its reserved paths.
    fn line(&mut self) -> Result<()> {
        self.check_line(0)
    }

    fn check_line(&mut self, relaunched: usize) -> Result<()> {
        self.checked = Some(std::time::Instant::now());
        let status = &self.kitchen.status;
        if !self.cooks() || status.switch.state != "on" {
            return Ok(());
        }
        let mut working = status.cooks.working + relaunched;
        let limit = status.cook_limit.unwrap_or(0) as usize;
        let quiet = quiet_seconds();
        let stations = self.stations()?;
        for station in &stations {
            if let Some(decision) = judged(station, quiet) {
                self.act(
                    "park_cook",
                    json!({"operation":derived(&[decision, &station.allocation]),"slice":station.slice}),
                    &station.card,
                    decision,
                    &format!("{}: {decision}", station.slice),
                    &station.allocation,
                )?;
            }
        }
        // Scope settles waiting on a held path, or left by a restart: asked again once the stations change, and only
        // once the slice's park has ended.
        let mark = holders(&stations);
        let waiting: Vec<Value> = self
            .open
            .iter()
            .filter(|row| row["decision"] == SCOPE_PARK)
            .cloned()
            .collect();
        for row in waiting {
            let operation = row["operation"].as_str().unwrap_or_default().to_owned();
            let stopped = stations.iter().any(|s| {
                row["card"] == s.card.as_str() && matches!(s.state.as_str(), "parked" | "released")
            });
            if !stopped || self.waiting.get(&operation) == Some(&mark) {
                continue;
            }
            if self.settle(&row, &uuid()?)?
                && self.close(
                    &row,
                    &derived(&["close", &operation]),
                    "scope: settled",
                    "the line check added the scope and resumed the slice",
                )?
            {
                self.open
                    .retain(|open| open["operation"] != row["operation"]);
            }
        }
        let idle: Vec<&Station> = stations
            .iter()
            .filter(|s| matches!(s.state.as_str(), "parked" | "released") && !self.asked(s))
            .collect();
        // One board read a pass, after the scope settles, whose card edits the openings must see.
        let board = self.board(&["ready", "doing"])?;
        let listed = |s: &Station| board.cards.iter().any(|c| c.id == s.card);
        let prefix = format!("{}/chiperus/", self.kitchen.status.kitchen);
        let own = |s: &Station| s.park.as_ref().is_some_and(|p| p.starts_with(&prefix));
        // The trail is read only while a parked station on a listed card could resume under one of the host's parks.
        let own_parks: Vec<String> = if working < limit
            && idle
                .iter()
                .any(|s| s.state == "parked" && listed(s) && own(s))
        {
            self.planned("", |row| {
                matches!(
                    row["decision"].as_str(),
                    Some(NEAR_LIMIT_PARK | QUIET_PARK | KITCHEN_OFF_PARK | SCOPE_PARK)
                )
            })?
            .into_iter()
            .filter_map(|row| row["operation"].as_str().map(|op| format!("{prefix}{op}")))
            .collect()
        } else {
            Vec::new()
        };
        for station in idle {
            if station.baseline.as_deref() == Some("blocked") {
                self.notify_once(
                    &derived(&["blocked", &station.slice, &station.allocation]),
                    "blocked",
                    &station.card,
                    &format!("The check for {} could not run at the base, so its cook stopped before any edit. No cook resumes it until you fix the check and settle it.", station.slice),
                )?;
                continue;
            }
            if working >= limit
                || !listed(station)
                || (station.state == "parked"
                    && !station.park.as_ref().is_some_and(|p| own_parks.contains(p)))
            {
                continue;
            }
            let reply = self.resume(
                &uuid()?,
                &station.slice,
                &station.card,
                "resume",
                &format!("its station is {} with no cook", station.state),
            )?;
            if matches!(reply["status"].as_str(), Some("accepted" | "open")) {
                working += 1;
            }
        }
        let mut opened: Vec<&str> = Vec::new();
        for Opening { card, slice, check } in next(&board.cards) {
            if working >= limit {
                break;
            }
            if crowded() {
                // Held back only by the machine's load: the next wake checks the line again, not 30 minutes on.
                self.checked = None;
                break;
            }
            if opened.contains(&card.id.as_str()) {
                continue;
            }
            let reply = self.act(
                "open_cook",
                json!({"operation":uuid()?,"card":card.id,"version":card.version,"slice":slice.id,"title":slice.title,
                    "brief":brief(card, slice),"check":check,"holder":holder(&slice.id)}),
                &card.id,
                "open a cook",
                &format!("{} is admitted with no cook, and the kitchen has room", slice.id),
                &slice.id,
            )?;
            if matches!(reply["status"].as_str(), Some("accepted" | "open")) {
                working += 1;
                opened.push(&card.id);
            }
        }
        Ok(())
    }

    /// A routine request the host makes, never the model: its planned trail row first, then the request. done or
    /// refused writes the result row; accepted or open leaves the row open for the operation's final event. Every
    /// request ID and word comes from the operation and its reason, so a replay writes the same rows, and jstack
    /// answers them as repeats. Answers jstack's reply, a refusal as its shape.
    fn act(
        &mut self,
        route: &str,
        request: Value,
        card: &str,
        decision: &str,
        why: &str,
        evidence: &str,
    ) -> Result<Value> {
        let operation = request["operation"].as_str().unwrap_or_default().to_owned();
        let mut row = json!({"request":derived(&["planned", &operation]),"operation":operation,"phase":"planned",
            "card":card,"decision":decision,"why":why,"evidence":evidence,"result":""});
        self.kitchen.jstack.done("trail_append", row.clone())?;
        let reply = match self.kitchen.jstack.call(route, request) {
            Ok(reply) => reply,
            Err(e) => {
                let r = e.downcast::<Refused>()?;
                json!({"operation":operation,"status":"refused","code":r.code,"reason":r.reason,"next":r.next})
            }
        };
        let result = match reply["status"].as_str() {
            Some("done") => format!("done: {}", outcome_line(&reply["result"])),
            Some("refused") => format!(
                "refused, {}: {}",
                reply["code"].as_str().unwrap_or_default(),
                reply["reason"].as_str().unwrap_or_default()
            ),
            _ => {
                if !self.open.iter().any(|r| r["operation"] == row["operation"]) {
                    self.open.push(row);
                }
                return Ok(reply);
            }
        };
        row["request"] = json!(derived(&["result", &operation]));
        row["phase"] = json!("result");
        row["result"] = json!(result);
        self.kitchen.jstack.done("trail_append", row)?;
        Ok(reply)
    }

    /// The planned rows of Chiperus's own operations that `keep` takes, open or closed. Empty card reads the whole trail.
    fn planned(&mut self, card: &str, keep: impl Fn(&Value) -> bool) -> Result<Vec<Value>> {
        let mut found = Vec::new();
        let mut after = String::new();
        loop {
            let page = self.kitchen.jstack.done(
                "read_trail",
                json!({"card":card,"after":after,"limit":100,"unfinished":false}),
            )?;
            found.extend(
                page["rows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|row| row["phase"] == "planned" && keep(row))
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
                | "read_board"
                | "get_record"
                | "open_cook"
                | "park_cook"
                | "resume_cook"
                | "line_check"
                | "card_edit"
                | "run_gates"
                | "request_review"
                | "get_review"
                | "land"
                | "verify_card"
        )
    }
    pub fn call(&mut self, name: &str, args: Value, cancelled: &AtomicBool) -> Result<Reply> {
        match name {
            "run_readonly" => self.shell(args, cancelled),
            "kitchen_status" | "line_check" => {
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
            "read_board" => {
                let request: ReadBoard = tools::decode(args)?;
                self.route(name, serde_json::to_value(request)?, None)
            }
            "get_record" => {
                let request: GetRecord = tools::decode(args)?;
                self.route(name, serde_json::to_value(request)?, None)
            }
            "open_cook" => {
                let request: OpenCook = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "park_cook" => {
                let request: ParkCook = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "resume_cook" => {
                let request: ResumeCook = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "card_edit" => {
                let request: CardEdit = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "run_gates" | "land" => {
                let request: OnCandidate = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "request_review" => {
                let request: RequestReview = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
            }
            "get_review" => {
                let request: GetReview = tools::decode(args)?;
                self.route(name, serde_json::to_value(request)?, None)
            }
            "verify_card" => {
                let request: VerifyCard = tools::decode(args)?;
                let operation = request.operation.clone();
                self.route(name, serde_json::to_value(request)?, Some(&operation))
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
            // A test stops Chiperus here, after jstack answered this request and before anything else, by naming it.
            crash_point(&format!("chef-answered:{}", row.request));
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
    /// A question for the chef, once per record: a second question with the same key, before or after a restart, is
    /// answered with the first's notification record. The key must name a record jstack holds, so a fact the records
    /// hold is read, never asked.
    fn ask(&mut self, args: Value) -> Result<Reply> {
        let ask: Ask = tools::decode(args)?;
        let question = question_card(&ask)?;
        if let Some(first) = Journal::chef_notification(&self.home, &self.kitchen.root, &ask.key)? {
            return Reply::value(json!({"status":"asked","notification":first}), true);
        }
        self.kitchen
            .jstack
            .done("get_record", json!({"record":ask.key}))?;
        self.notify_once(&ask.key, "question", "", ask.question.trim())?;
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
    /// One notification about the record `key` names, across restarts: the first's record if there is one, else a
    /// new one.
    fn notify_once(&mut self, key: &str, kind: &str, card: &str, text: &str) -> Result<Value> {
        if let Some(first) = Journal::chef_notification(&self.home, &self.kitchen.root, key)? {
            return Ok(first);
        }
        let record = json!({"type":"notification","delivery":uuid()?,"kind":kind,"card":card,"text":text,"key":key});
        self.journal.record(record.clone())?;
        Ok(record)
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
    /// no-actor-grant while $HOME/no-grant exists. Its trail, lookups and log come from files the test writes, as do
    /// the level 2 kitchen (status.json), board (board.json), stations (stations.json) and records (record-ID.json);
    /// a cook or park request is accepted and a card edit done. A trail write answers $HOME/append-once once, then
    /// $HOME/append. These tests are about what Chipolata sends and how it acts on the answer; the broker's own tests
    /// (jstack/cli/chef.test.ts) cover the routes.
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
kitchen_status) if [ -f "$HOME/status.json" ]; then printf '{"status":"done","result":%s}\n' "$(cat "$HOME/status.json")"; else
  printf '{"status":"done","result":{"kitchen":"pilot.0123456789abcdef","name":"pilot","binding":"b","level":1,"switch":{"state":"off","recorded":false,"since":""},"cooks":{"working":%s,"quiet":0,"parked":0,"stopped":0},"cook_limit":2,"park_minutes":10,"cook_model":null,"epoch":"e1","seq":0}}\n' "$(cat "$HOME/working" 2>/dev/null || echo 0)"; fi ;;
read_board) printf '{"status":"done","result":{"tip":"t","cards":%s}}\n' "$(cat "$HOME/board.json" 2>/dev/null || echo '[]')" ;;
line_check) printf '{"status":"done","result":{"stations":%s,"review_relaunches":%s}}\n' "$(cat "$HOME/stations.json" 2>/dev/null || echo '[]')" "$(cat "$HOME/review-relaunches.json" 2>/dev/null || echo '[]')" ;;
get_record) id=$(printf '%s' "$input" | sed -n 's/.*"record":"\([^"]*\)".*/\1/p')
  [ -f "$HOME/record-$id.json" ] || refuse unknown-record "$id is not a record of this kitchen"
  printf '{"status":"done","result":%s}\n' "$(cat "$HOME/record-$id.json")" ;;
open_cook|park_cook|resume_cook|run_gates|request_review|verify_card|request_repair) [ "$2" = resume_cook ] && [ -f "$HOME/not-stopped" ] && refuse not-stopped "The old cook is not proved stopped"
  [ "$2" = request_repair ] && [ -f "$HOME/repair-budget" ] && refuse repair-budget "slice:PIL-1 has had its two corrections"
  [ "$2" = resume_cook ] && [ -f "$HOME/cook-limit" ] && refuse cook-limit "The kitchen runs 2 cooks, its limit"
  [ "$2" = verify_card ] && [ -f "$HOME/verified.json" ] && { printf '{"status":"done","result":%s}\n' "$(cat "$HOME/verified.json")"; exit 0; }
  op=$(printf '%s' "$input" | sed -n 's/.*"operation":"\([^"]*\)".*/\1/p')
  printf '{"operation":"%s","id":"pilot.0123456789abcdef/chiperus/%s","status":"accepted","receipt":{}}\n' "$op" "$op" ;;
land) echo '{"status":"done","result":{"landed":"c","main_check":"m"}}' ;;
card_edit) [ -f "$HOME/reserved" ] && refuse reserved "Card PIL-2 slice PIL-2 holds a path PIL-1 owns"
  echo '{"status":"done","result":{"commit":"c"}}' ;;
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
  *UNKNOWN-1*) echo '{"status":"failed","code":"outcome-unknown","reason":"The plans commit outcome is not known","next":"Repeat the call with the same request ID."}'; exit 2 ;;
  *'"decision":"relaunch a review"'*'"phase":"planned"'*)
    printf '%s' "$input" | sed -n 's/.*"request":\({.*}\),"time":.*/[\1]/p' > "$HOME/trail.json" ;;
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
        // The record the test questions are about.
        fs::write(home.join("record-rec-1.json"), r#"{"kind":"approval"}"#).unwrap();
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
        json!({"question":"Split PIL-1 or land it whole?","reason":"outcome","key":"rec-1","options":[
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
        let (session, seen): (Vec<&str>, Vec<&str>) = env
            .lines()
            .filter(|l| {
                !["PWD=", "SHLVL=", "_=", "OLDPWD="]
                    .iter()
                    .any(|p| l.starts_with(p))
            })
            .partition(|l| l.starts_with("NODETERM_"));
        let home = format!("HOME={}", f.home.display());
        assert_eq!(seen, [home.as_str(), "LC_ALL=C", "PATH=/usr/bin:/bin"]);
        // Only the Nodeterm pane's own session passes through, so jstack's pane host can open cook panes for it.
        let mut ours: Vec<String> = nodeterm_session()
            .iter()
            .map(|(k, v)| format!("{}={}", k.to_string_lossy(), v.to_string_lossy()))
            .collect();
        ours.sort();
        assert_eq!(session, ours);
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
    fn the_key_is_made_and_kept_by_generation_so_a_pending_rotation_keeps_the_key_in_use() {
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
        // A new key waits as pending until the chef grants it, and the granted one stays in use.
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
    /// only when the trail shows the operation's result row; otherwise Chiperus refuses to start and says why.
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
        let refused = start()
            .err()
            .expect("a conflict with no result row is not a close");
        assert_eq!(refused.downcast::<Refused>().unwrap().code, "conflict");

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

        // jstack stays open: Chiperus asks a bounded number of times, then refuses with its place before the event.
        fs::write(home.join("append"), open_answer).unwrap();
        let refused = start()
            .err()
            .expect("a close that stays open refuses the read");
        assert_eq!(refused.downcast::<Refused>().unwrap().code, "close-open");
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
            ("read_board", json!({"lanes":["ready"],"cards":1})),
            ("get_record", json!({})),
            ("line_check", json!({"x":1})),
            (
                "open_cook",
                json!({"operation":"o","card":"PIL-1","version":"v","slice":"PIL-1","title":"t","brief":"b","check":"c"}),
            ),
            (
                "park_cook",
                json!({"operation":"o","slice":"PIL-1","now":true}),
            ),
            (
                "resume_cook",
                json!({"operation":"o","slice":"PIL-1","holder":"h"}),
            ),
            (
                "card_edit",
                json!({"operation":"o","card":"PIL-1","version":"v","action":"priority","value":"P1","by":"me"}),
            ),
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
        d["card"] = json!("UNKNOWN-1");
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
        // From level 3 `land` is Chiperus's own model tool; pushing, tagging and releasing never are.
        for name in ["push", "tag", "release"] {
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
        let mut idle = ask();
        idle["reason"] = json!("curious");
        for bad in [two, unnamed, own, twice, idle] {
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
        assert_eq!(f.routes()[STARTUP.len()..], ["trail_append", "get_record"]);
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

    /// One question per record: a second question with the same key, in this session or after a restart, is
    /// answered with the first's notification, and a key naming no record is refused, asking nothing.
    #[test]
    fn a_question_is_asked_once_per_record_and_only_about_a_record_jstack_holds() {
        let mut f = fixture();
        assert!(f.call("ask_chef", ask()).ask.is_some());
        let again = f.call("ask_chef", ask());
        assert!(again.success && again.ask.is_none());
        let first: Value = serde_json::from_str(&again.text).unwrap();
        assert_eq!(first["notification"]["key"], "rec-1");
        let mut unknown = ask();
        unknown["key"] = json!("rec-404");
        assert_eq!(f.refused("ask_chef", unknown)["code"], "unknown-record");
        let notices: Vec<_> = f
            .journal()
            .into_iter()
            .filter(|r| r["type"] == "notification")
            .collect();
        assert_eq!(notices, [first["notification"].clone()]);
    }

    const KITCHEN: &str = "pilot.0123456789abcdef";
    /// A level 2 kitchen as kitchen_status reports it: its switch, cook limit and checkout grant, no cook working.
    fn level2(home: &Path, on: bool, limit: u32, grant: &[&str]) {
        let state = if on { "on" } else { "off" };
        fs::write(
            home.join("status.json"),
            json!({"kitchen":KITCHEN,"name":"pilot","binding":"b","level":2,
                "switch":{"state":state,"recorded":true,"since":"t"},"cooks":{"working":0,"quiet":0,"parked":0,"stopped":0},
                "cook_limit":limit,"park_minutes":10,"cook_model":null,"epoch":"e1","seq":0,
                "grant":{"paths":grant,"actions":[],"check_revision":"r"}})
            .to_string(),
        )
        .unwrap();
    }
    /// A board card, admissible, with the kitchen check `greeting` for every slice.
    fn card(
        id: &str,
        lane: &str,
        priority: &str,
        created: &str,
        slices: Value,
        depends: Value,
    ) -> Value {
        json!({"id":id,"version":format!("v-{id}"),"title":format!("{id} title"),"words":format!("{id} words"),
            "lane":lane,"priority":priority,"created":created,"depends_on":depends,"slices":slices,
            "checks":[{"id":"greeting","slice":null}],"owned_paths":[],"admission":null,"admissible":true,"reasons":[]})
    }
    /// A card's one implicit slice.
    fn whole(id: &str, state: &str) -> Value {
        json!([{"id":id,"title":format!("{id} title"),"words":format!("{id} words"),"state":state,"allocation":null}])
    }
    fn event(
        seq: u64,
        operation: &str,
        step: u64,
        kind: &str,
        subject: &str,
        outcome: &str,
        record: &str,
    ) -> Value {
        json!({"seq":seq,"epoch":"e1","time":"t","operation":operation,"kind":kind,"subject":subject,"outcome":outcome,
            "record":record,"step":step,"closes":"","final":true})
    }
    /// A level 2 kitchen with the board, stations and events the test writes, opened as Chiperus starts.
    fn level2_kitchen(
        on: bool,
        limit: u32,
        grant: &[&str],
        board: Value,
        events: Value,
    ) -> (Dir, PathBuf, Session) {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        level2(&home, on, limit, grant);
        fs::write(home.join("board.json"), board.to_string()).unwrap();
        fs::write(home.join("events-e1.json"), events.to_string()).unwrap();
        let session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
        (dir, home, session)
    }
    /// Reads the whole log again, as a restart that lost its place would.
    fn replay(session: &mut Session) {
        session
            .save(Place {
                epoch: "e1".into(),
                seq: 0,
            })
            .unwrap();
        session.read_events().unwrap();
    }
    fn notices(session: &Session) -> Vec<Value> {
        fs::read_to_string(
            session
                .journal
                .directory()
                .join(format!("{}.jsonl", session.journal.id)),
        )
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|r| r["type"] == "notification")
        .collect()
    }
    /// The cook and card requests sent, in order.
    fn changes(home: &Path) -> Vec<String> {
        routes(home)
            .into_iter()
            .filter(|r| r.ends_with("_cook") || r == "card_edit")
            .collect()
    }

    #[test]
    fn with_the_switch_on_the_host_checks_the_line_and_opens_a_cook_on_a_ready_card_with_its_plan_first()
     {
        let board = json!([card(
            "PIL-1",
            "ready",
            "P2",
            "2026-01-01",
            whole("PIL-1", "open"),
            json!([])
        )]);
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], board, json!([]));
        assert_eq!(
            routes(&home)[STARTUP.len()..],
            ["line_check", "read_board", "trail_append", "open_cook"]
        );
        let planned = &sent(&home, "trail_append")[0];
        let opened = &sent(&home, "open_cook")[0];
        assert_eq!(
            (&planned["phase"], &planned["card"], &planned["operation"]),
            (&json!("planned"), &json!("PIL-1"), &opened["operation"])
        );
        assert_eq!(
            (
                &opened["card"],
                &opened["version"],
                &opened["slice"],
                &opened["check"],
                &opened["holder"]
            ),
            (
                &json!("PIL-1"),
                &json!("v-PIL-1"),
                &json!("PIL-1"),
                &json!("greeting"),
                &json!("cook-PIL-1")
            )
        );
        assert!(opened["brief"].as_str().unwrap().contains("PIL-1 words"));
        assert_eq!(
            envelopes(&home, "open_cook")[0]["envelope"]["operation"],
            opened["operation"]
        );
        // Accepted: the planned row stays open for the launch's final event.
        assert_eq!(session.open.len(), 1);
        // The line check's decision is its own: checking again decides afresh, under a new ID.
        session.line().unwrap();
        let opened = sent(&home, "open_cook");
        assert_eq!(opened.len(), 2);
        assert_ne!(opened[1]["operation"], opened[0]["operation"]);
    }

    #[test]
    fn with_the_switch_off_nothing_opens() {
        let board = json!([card(
            "PIL-1",
            "ready",
            "P0",
            "2026-01-01",
            whole("PIL-1", "open"),
            json!([])
        )]);
        let (_dir, home, mut session) = level2_kitchen(false, 2, &["src"], board, json!([]));
        session.wake(true).unwrap();
        assert!(routes(&home).iter().all(|r| STARTUP.contains(&r.as_str())));
    }

    #[test]
    fn a_wake_on_the_notice_reads_the_events_then_checks_the_line() {
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], json!([]), json!([]));
        assert!(sent(&home, "open_cook").is_empty());
        // A card became ready, and its event is in the log; the kitchen's status still names the saved place.
        let board = json!([card(
            "PIL-1",
            "ready",
            "P2",
            "2026-01-01",
            whole("PIL-1", "open"),
            json!([])
        )]);
        fs::write(home.join("board.json"), board.to_string()).unwrap();
        let changed = event(
            1,
            "pilot.0123456789abcdef/x",
            1,
            "card",
            "PIL-1",
            "changed",
            "",
        );
        fs::write(home.join("events-e1.json"), json!([changed]).to_string()).unwrap();
        session.wake(true).unwrap();
        assert_eq!(session.place.seq, 1);
        assert_eq!(sent(&home, "open_cook").len(), 1);
    }

    #[test]
    fn a_doing_card_s_slice_starts_first_then_priority_then_age_and_never_a_card_waiting_on_another()
     {
        let mut closed = card(
            "PIL-7",
            "ready",
            "P0",
            "2026-01-01",
            whole("PIL-7", "open"),
            json!([]),
        );
        closed["admissible"] = json!(false);
        let board = json!([
            card(
                "PIL-2",
                "doing",
                "P3",
                "2026-03-01",
                json!([
                {"id":"PIL-2a","title":"First","words":"one","state":"taken","allocation":"a"},
                {"id":"PIL-2b","title":"Second","words":"two","state":"open","allocation":null}]),
                json!([])
            ),
            card(
                "PIL-3",
                "ready",
                "P0",
                "2026-01-01",
                whole("PIL-3", "open"),
                json!([{"card":"PIL-9","lane":""}])
            ),
            card(
                "PIL-4",
                "ready",
                "P0",
                "2026-02-01",
                whole("PIL-4", "open"),
                json!([{"card":"PIL-8","lane":"done"}])
            ),
            card(
                "PIL-5",
                "ready",
                "P1",
                "2026-01-01",
                whole("PIL-5", "open"),
                json!([])
            ),
            card(
                "PIL-6",
                "ready",
                "P0",
                "2026-01-01",
                whole("PIL-6", "open"),
                json!([{"card":"PIL-2","lane":"doing"}])
            ),
            closed,
        ]);
        let (_dir, home, _session) = level2_kitchen(true, 3, &["src"], board, json!([]));
        let opened = sent(&home, "open_cook");
        assert_eq!(
            opened
                .iter()
                .map(|o| o["slice"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["PIL-2b", "PIL-4", "PIL-5"]
        );
        let brief = opened[0]["brief"].as_str().unwrap();
        assert!(brief.contains("PIL-2 words") && brief.contains("## Slice PIL-2b: Second\n\ntwo"));
    }

    // R-CHEF-7 and the line check's "No cook": a station with no live cook gets a fresh cook once the kitchen is on, and
    // again on a later check when that cook's launch fails: a released one, or one the host parked itself. A park the
    // model asked for holds, and a station on a card the board no longer lists is left alone. A pass reads the board
    // once, and the trail only for a parked station on a listed card.
    #[test]
    fn a_parked_or_released_station_resumes_on_the_line_check_once_the_kitchen_is_on_and_again_after_a_failed_resume()
     {
        let lane = |id: &str| json!({"id":id,"lane":"doing"});
        let board = json!([lane("PIL-1"), lane("PIL-2"), lane("PIL-5")]);
        let (_dir, home, mut session) = level2_kitchen(false, 2, &["src"], board, json!([]));
        let planned = |op: &str, decision: &str| json!({"operation":op,"phase":"planned","card":"","decision":decision});
        fs::write(
            home.join("trail.json"),
            json!([planned("park-1", KITCHEN_OFF_PARK), planned("park-5", "the model wants the slice held")]).to_string(),
        )
        .unwrap();
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-5","card":"PIL-5","state":"parked","allocation":"a-5","park":format!("{KITCHEN}/chiperus/park-5")},
                {"slice":"PIL-6","card":"PIL-6","state":"released","allocation":""},
                {"slice":"PIL-1","card":"PIL-1","state":"parked","allocation":"a-1","park":format!("{KITCHEN}/chiperus/park-1")},
                {"slice":"PIL-2","card":"PIL-2","state":"released","allocation":""},
                {"slice":"PIL-3","card":"PIL-3","state":"dirty","allocation":"a-3"},
                {"slice":"PIL-4","card":"PIL-4","state":"live","allocation":"a-4"}])
            .to_string(),
        )
        .unwrap();
        session.line().unwrap();
        assert!(changes(&home).is_empty(), "the kitchen is off");
        level2(&home, true, 2, &["src"]);
        let switch = format!("{KITCHEN}/switch/s-1");
        let on = event(1, &switch, 1, "kitchen", KITCHEN, "on", "");
        fs::write(home.join("events-e1.json"), json!([on]).to_string()).unwrap();
        session.wake(true).unwrap();
        let resumed = sent(&home, "resume_cook");
        assert_eq!(
            resumed
                .iter()
                .map(|r| (r["slice"].as_str().unwrap(), r["reason"].as_str().unwrap()))
                .collect::<Vec<_>>(),
            [("PIL-1", "resume"), ("PIL-2", "resume")]
        );
        // While those launches run, a check asks for no second cook on either slice.
        session.line().unwrap();
        assert_eq!(sent(&home, "resume_cook").len(), 2);
        // PIL-1's fresh launch failed: its final event closes the row, and the next check resumes it afresh.
        let first = resumed[0]["operation"].as_str().unwrap();
        let first = format!("{KITCHEN}/chiperus/{first}");
        let failed = event(2, &first, 9, "launch", "a-5", "failed", "");
        fs::write(home.join("events-e1.json"), json!([on, failed]).to_string()).unwrap();
        replay(&mut session);
        session.line().unwrap();
        let resumed = sent(&home, "resume_cook");
        assert_eq!(resumed.len(), 3);
        assert_eq!(resumed[2]["slice"], "PIL-1");
        assert_ne!(resumed[2]["operation"], resumed[0]["operation"]);
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-6","card":"PIL-6","state":"parked","allocation":"a-6","park":format!("{KITCHEN}/chiperus/park-6")}])
                .to_string(),
        )
        .unwrap();
        let before = routes(&home).len();
        session.line().unwrap();
        let pass = &routes(&home)[before..];
        assert_eq!(pass.iter().filter(|r| *r == "read_board").count(), 1);
        assert!(!pass.iter().any(|r| r == "read_trail"), "{pass:?}");
    }

    // R-CHEF-7: the kitchen switched off parks each live cook once, opens and resumes nothing, and tells the chef
    // once of each station that ends dirty or unresolved.
    #[test]
    fn the_kitchen_switched_off_parks_each_live_cook_once_and_tells_the_chef_of_a_dirty_or_unresolved_station()
     {
        let (_dir, home, mut session) = level2_kitchen(true, 2, &["src"], json!([]), json!([]));
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-1","card":"PIL-1","state":"live","allocation":"a-1"},
                {"slice":"PIL-2","card":"PIL-2","state":"live","allocation":"a-2"},
                {"slice":"PIL-3","card":"PIL-3","state":"parked","allocation":"a-3"}])
            .to_string(),
        )
        .unwrap();
        level2(&home, false, 2, &["src"]);
        let off = event(1, &format!("{KITCHEN}/switch/s-1"), 1, "kitchen", KITCHEN, "off", "");
        fs::write(home.join("events-e1.json"), json!([off]).to_string()).unwrap();
        session.wake(true).unwrap();
        let parks = sent(&home, "park_cook");
        assert_eq!(
            parks
                .iter()
                .map(|p| p["slice"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["PIL-1", "PIL-2"]
        );
        assert_eq!(changes(&home), ["park_cook", "park_cook"], "nothing opens or resumes");
        let park = |n: usize| format!("{KITCHEN}/chiperus/{}", parks[n]["operation"].as_str().unwrap());
        let ended = json!([
            off,
            event(2, &park(0), 2, "park", "PIL-1", "dirty", "r-1"),
            event(3, &park(1), 2, "park", "PIL-2", "unresolved", "r-2")
        ]);
        fs::write(home.join("events-e1.json"), ended.to_string()).unwrap();
        session.wake(true).unwrap();
        replay(&mut session);
        let told = notices(&session);
        assert_eq!(
            told.iter()
                .map(|n| (n["kind"].as_str().unwrap(), n["text"].as_str().unwrap().contains("PIL-1")))
                .collect::<Vec<_>>(),
            [("blocked", true), ("blocked", false)]
        );
        assert!(told[1]["text"].as_str().unwrap().contains("PIL-2 is unresolved"));
        let again = sent(&home, "park_cook");
        assert_eq!(again[2..], parks[..], "the replay repeats the same park requests, so jstack parks each once");
    }

    #[test]
    fn a_scope_request_inside_the_grant_parks_edits_once_and_resumes_and_a_replay_repeats_the_same_ids()
     {
        let scope = format!("{KITCHEN}/cook/a-1");
        let park = derived(&[&scope, "3", "park", "PIL-1"]);
        let events = json!([
            event(1, &scope, 3, "scope", "PIL-1", "requested", "scope-1"),
            event(
                2,
                &format!("{KITCHEN}/chiperus/{park}"),
                4,
                "park",
                "PIL-1",
                "parked",
                ""
            ),
        ]);
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        level2(&home, true, 1, &["src"]);
        let board = |owned: Value| {
            let mut c = card(
                "PIL-1",
                "doing",
                "P1",
                "2026-01-01",
                whole("PIL-1", "taken"),
                json!([]),
            );
            c["owned_paths"] = owned;
            json!([c]).to_string()
        };
        fs::write(home.join("board.json"), board(json!(["lib/a.rs"]))).unwrap();
        fs::write(home.join("events-e1.json"), events.to_string()).unwrap();
        fs::write(
            home.join("record-scope-1.json"),
            json!({"paths":["src/new.rs"],"why":"the parser lives there","card":"PIL-1","slice":"PIL-1"}).to_string(),
        )
        .unwrap();
        let mut session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
        assert_eq!(changes(&home), ["park_cook", "card_edit", "resume_cook"]);
        assert_eq!(
            sent(&home, "park_cook")[0],
            json!({"operation":park,"slice":"PIL-1"})
        );
        assert_eq!(
            sent(&home, "card_edit")[0],
            json!({"operation":derived(&[&park, "scope"]),"card":"PIL-1","version":"v-PIL-1","action":"scope","value":["src/new.rs"]})
        );
        assert_eq!(
            sent(&home, "resume_cook")[0]["operation"],
            derived(&[&park, "resume"])
        );
        // The replay finds the card owning the path: the same park and resume IDs, and no second edit.
        fs::write(
            home.join("board.json"),
            board(json!(["lib/a.rs", "src/new.rs"])),
        )
        .unwrap();
        replay(&mut session);
        assert_eq!(
            changes(&home),
            [
                "park_cook",
                "card_edit",
                "resume_cook",
                "park_cook",
                "resume_cook"
            ]
        );
        assert_eq!(sent(&home, "park_cook")[1], sent(&home, "park_cook")[0]);
        assert_eq!(sent(&home, "resume_cook")[1], sent(&home, "resume_cook")[0]);
    }

    // Scope step 2: a path another slice holds leaves the card as it is. The request waits, named, with one notice,
    // and the slice is not resumed without it. The host asks again once the stations change, and after a restart
    // from the open request.
    #[test]
    fn a_scope_edit_refused_reserved_waits_tells_the_chef_once_and_settles_when_the_path_is_free_or_after_a_restart()
     {
        let scope = format!("{KITCHEN}/cook/a-1");
        let park = derived(&[&scope, "3", "park", "PIL-1"]);
        let events = json!([
            event(1, &scope, 3, "scope", "PIL-1", "requested", "scope-1"),
            event(
                2,
                &format!("{KITCHEN}/chiperus/{park}"),
                4,
                "park",
                "PIL-1",
                "parked",
                ""
            ),
        ]);
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        level2(&home, true, 2, &["src"]);
        let mut c = card(
            "PIL-1",
            "doing",
            "P1",
            "2026-01-01",
            whole("PIL-1", "taken"),
            json!([]),
        );
        c["owned_paths"] = json!(["lib/a.rs"]);
        fs::write(home.join("board.json"), json!([c]).to_string()).unwrap();
        fs::write(home.join("events-e1.json"), events.to_string()).unwrap();
        fs::write(
            home.join("record-scope-1.json"),
            json!({"paths":["src/new.rs"],"why":"the parser lives there","card":"PIL-1","slice":"PIL-1"}).to_string(),
        )
        .unwrap();
        let stations = |holder: bool| {
            let mut all =
                vec![json!({"slice":"PIL-1","card":"PIL-1","state":"parked","allocation":"a-1"})];
            if holder {
                all.push(json!({"slice":"PIL-2","card":"PIL-2","state":"live","allocation":"a-2"}));
            }
            Value::Array(all).to_string()
        };
        fs::write(home.join("stations.json"), stations(true)).unwrap();
        fs::write(home.join("reserved"), "").unwrap();
        let mut session = Session::open(open(root.clone(), &home, &store).unwrap(), &home).unwrap();
        assert_eq!(changes(&home), ["park_cook", "card_edit"]);
        let told = notices(&session);
        assert_eq!(told.len(), 1);
        assert_eq!(
            (&told[0]["kind"], &told[0]["card"]),
            (&json!("blocked"), &json!("PIL-1"))
        );
        assert!(told[0]["text"].as_str().unwrap().contains("src/new.rs"));
        // Nothing changed: no second edit, no resume without the path, and no second notice.
        session.line().unwrap();
        assert_eq!(changes(&home), ["park_cook", "card_edit"]);
        assert_eq!(notices(&session).len(), 1);
        // A restart asks again from the open request: still held, it waits and tells the chef nothing new.
        let planned: Vec<Value> = sent(&home, "trail_append")
            .into_iter()
            .filter(|r| r["phase"] == "planned" && r["decision"] == SCOPE_PARK)
            .collect();
        fs::write(
            home.join("unfinished.json"),
            Value::Array(planned).to_string(),
        )
        .unwrap();
        fs::write(
            home.join("lookup.json"),
            json!({"state":"accepted","id":"x","receipt":{"slice":"PIL-1"},"outcome":null,"fenced":false}).to_string(),
        )
        .unwrap();
        drop(session);
        let mut session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
        assert_eq!(changes(&home), ["park_cook", "card_edit", "card_edit"]);
        // The path is free, but the slice's station ended dirty: the scope waits, with no edit and no resume.
        fs::remove_file(home.join("reserved")).unwrap();
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-1","card":"PIL-1","state":"dirty","allocation":"a-1"}]).to_string(),
        )
        .unwrap();
        session.line().unwrap();
        assert_eq!(changes(&home), ["park_cook", "card_edit", "card_edit"]);
        // The holder's station is gone and the slice's is parked: the edit, then the resume under the park's ID, which
        // the kitchen at its limit refuses. The scope's row closes, and the station stays parked under its scope park.
        fs::write(home.join("stations.json"), stations(false)).unwrap();
        fs::write(home.join("cook-limit"), "").unwrap();
        session.line().unwrap();
        assert_eq!(
            changes(&home),
            [
                "park_cook",
                "card_edit",
                "card_edit",
                "card_edit",
                "resume_cook"
            ]
        );
        assert_eq!(
            sent(&home, "resume_cook")[0]["operation"],
            derived(&[&park, "resume"])
        );
        let edits = sent(&home, "card_edit");
        assert_ne!(edits[2]["operation"], edits[0]["operation"]);
        // A scope park is one of the host's own, so a later check with room resumes the station under a fresh ID.
        fs::remove_file(home.join("cook-limit")).unwrap();
        let planned: Vec<Value> = sent(&home, "trail_append")
            .into_iter()
            .filter(|r| r["phase"] == "planned")
            .collect();
        fs::write(home.join("trail.json"), Value::Array(planned).to_string()).unwrap();
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-1","card":"PIL-1","state":"parked","allocation":"a-1","park":format!("{KITCHEN}/chiperus/{park}")}])
                .to_string(),
        )
        .unwrap();
        session.line().unwrap();
        let resumed = sent(&home, "resume_cook");
        assert_eq!(resumed.len(), 2);
        assert_eq!(resumed[1]["slice"], "PIL-1");
        assert_ne!(resumed[1]["operation"], resumed[0]["operation"]);
    }

    #[test]
    fn a_scope_request_outside_the_grant_is_one_question_for_the_chef_and_other_work_still_starts()
    {
        let events = json!([event(
            1,
            &format!("{KITCHEN}/cook/a-1"),
            3,
            "scope",
            "PIL-1",
            "requested",
            "scope-1"
        )]);
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        level2(&home, true, 1, &["docs"]);
        let board = json!([card(
            "PIL-2",
            "ready",
            "P2",
            "2026-01-01",
            whole("PIL-2", "open"),
            json!([])
        )]);
        fs::write(home.join("board.json"), board.to_string()).unwrap();
        fs::write(home.join("events-e1.json"), events.to_string()).unwrap();
        fs::write(
            home.join("record-scope-1.json"),
            json!({"paths":["src/new.rs"],"why":"the parser lives there","card":"PIL-1","slice":"PIL-1"}).to_string(),
        )
        .unwrap();
        let mut session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
        assert_eq!(changes(&home), ["open_cook"]);
        assert_eq!(sent(&home, "open_cook")[0]["card"], "PIL-2");
        replay(&mut session);
        let notices = notices(&session);
        assert_eq!(notices.len(), 1);
        assert_eq!(
            (&notices[0]["kind"], &notices[0]["card"], &notices[0]["key"]),
            (&json!("question"), &json!("PIL-1"), &json!("scope-1"))
        );
        assert!(notices[0]["text"].as_str().unwrap().contains("src/new.rs"));
    }

    #[test]
    fn a_dirty_park_tells_the_chef_once_and_is_never_resumed() {
        let events = json!([event(
            1,
            &format!("{KITCHEN}/reconcile/r-2"),
            1,
            "park",
            "PIL-1",
            "dirty",
            "rec-d"
        )]);
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], json!([]), events);
        replay(&mut session);
        let notices = notices(&session);
        assert_eq!(notices.len(), 1);
        assert_eq!(
            (&notices[0]["kind"], &notices[0]["key"]),
            (&json!("blocked"), &json!("rec-d"))
        );
        assert!(changes(&home).is_empty());
    }

    #[test]
    fn a_station_released_because_its_check_could_not_run_at_the_base_is_reported_never_resumed() {
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], json!([]), json!([]));
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-1","card":"PIL-1","state":"released","allocation":"a-1","baseline":"blocked"}]).to_string(),
        )
        .unwrap();
        let released = event(
            1,
            &format!("{KITCHEN}/jstack/stop-a-1"),
            2,
            "park",
            "PIL-1",
            "released",
            "stations/PIL-1",
        );
        fs::write(home.join("events-e1.json"), json!([released]).to_string()).unwrap();
        replay(&mut session);
        replay(&mut session);
        session.line().unwrap();
        assert!(changes(&home).is_empty(), "{:?}", changes(&home));
        let notices = notices(&session);
        assert_eq!(notices.len(), 1);
        assert_eq!(
            (&notices[0]["kind"], &notices[0]["card"]),
            (&json!("blocked"), &json!("PIL-1"))
        );
    }

    /// PIL-1's live cook as the line check reports it, with its context and the age of its last output.
    fn live(home: &Path, context: Option<f64>, output_age: f64, running: bool) {
        fs::write(
            home.join("stations.json"),
            json!([{"slice":"PIL-1","card":"PIL-1","state":"live","allocation":"alloc-1","parking":false,
                "running":running,"last_commit_age":4000.0,"output_age":output_age,"heartbeat_age":output_age,
                "context":context,"spend":null}])
            .to_string(),
        )
        .unwrap();
    }
    fn parked(home: &Path, park: &str, outcome: &str) {
        fs::write(
            home.join("events-e1.json"),
            json!([event(
                1,
                &format!("{KITCHEN}/chiperus/{park}"),
                4,
                "park",
                "PIL-1",
                outcome,
                ""
            )])
            .to_string(),
        )
        .unwrap();
    }

    #[test]
    fn a_cook_above_80_per_cent_of_its_context_parks_and_its_park_resumes_the_slice() {
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], json!([]), json!([]));
        live(&home, Some(0.8), 5.0, false);
        session.line().unwrap();
        assert!(changes(&home).is_empty(), "80 per cent is not above it");
        live(&home, Some(0.85), 5.0, false);
        session.line().unwrap();
        let park = derived(&[NEAR_LIMIT_PARK, "alloc-1"]);
        assert_eq!(changes(&home), ["park_cook"]);
        assert_eq!(
            sent(&home, "park_cook")[0],
            json!({"operation":park,"slice":"PIL-1"})
        );
        parked(&home, &park, "parked");
        replay(&mut session);
        assert_eq!(changes(&home), ["park_cook", "resume_cook"]);
        assert_eq!(
            sent(&home, "resume_cook")[0],
            json!({"operation":derived(&[&park, "resume"]),"slice":"PIL-1","holder":"cook-PIL-1","reason":"resume"})
        );
    }

    #[test]
    fn a_cook_quiet_too_long_is_parked_then_replaced_and_a_working_one_is_left_alone() {
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], json!([]), json!([]));
        live(&home, None, 1799.0, false);
        session.line().unwrap();
        live(&home, None, 4000.0, true);
        session.line().unwrap();
        assert!(
            changes(&home).is_empty(),
            "a recent output or a running command is working"
        );
        live(&home, None, 4000.0, false);
        session.line().unwrap();
        let park = derived(&[QUIET_PARK, "alloc-1"]);
        assert_eq!(
            sent(&home, "park_cook"),
            [json!({"operation":park,"slice":"PIL-1"})]
        );
        // Its group stopped at the park's deadline and the station was released: one replacement, no plain resume.
        parked(&home, &park, "released");
        replay(&mut session);
        assert_eq!(
            sent(&home, "resume_cook"),
            [
                json!({"operation":derived(&[&park, "resume"]),"slice":"PIL-1","holder":"cook-PIL-1","reason":"replace"})
            ]
        );
    }

    #[test]
    fn a_replacement_jstack_refuses_leaves_the_station_alone_and_tells_the_chef_the_cook_is_stuck()
    {
        let (_dir, home, mut session) = level2_kitchen(true, 1, &["src"], json!([]), json!([]));
        live(&home, None, 4000.0, false);
        session.line().unwrap();
        let park = derived(&[QUIET_PARK, "alloc-1"]);
        fs::write(home.join("not-stopped"), "").unwrap();
        parked(&home, &park, "released");
        replay(&mut session);
        replay(&mut session);
        let notices = notices(&session);
        assert_eq!(notices.len(), 1);
        assert_eq!(
            (&notices[0]["kind"], &notices[0]["key"]),
            (&json!("blocked"), &json!(derived(&[&park, "stuck"])))
        );
    }

    /// A reviewing cook's confirm closes its request_review row. A failed start, or a stop with no review record,
    /// tells the chef once however often it is read; a stop with a verdict tells nothing.
    #[test]
    fn a_reviewer_that_ends_with_no_verdict_is_told_to_the_chef_once() {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        level2(&home, false, 2, &["src"]);
        let mut status: Value = serde_json::from_str(&fs::read_to_string(home.join("status.json")).unwrap()).unwrap();
        status["level"] = json!(3);
        fs::write(home.join("status.json"), status.to_string()).unwrap();
        fs::create_dir_all(home.join("record-launches")).unwrap();
        fs::create_dir_all(home.join("record-reviews")).unwrap();
        for a in ["a1", "a2", "a3"] {
            let launch = json!({"allocation":a,"card":"PIL-1","role":"review","review":{"candidate":format!("c-{a}")}});
            fs::write(home.join(format!("record-launches/{a}.json")), launch.to_string()).unwrap();
        }
        fs::write(home.join("record-reviews/a3.json"), r#"{"verdict":"passed"}"#).unwrap();
        let row = json!({"request":"p-review-1","operation":"review-1","phase":"planned","card":"PIL-1","decision":"request a review","why":"w","evidence":"e","result":"","commit":"c"});
        fs::write(home.join("unfinished.json"), json!([row]).to_string()).unwrap();
        fs::write(home.join("lookup.json"), json!({"state":"accepted","id":format!("{KITCHEN}/chiperus/review-1"),"receipt":{},"outcome":null,"fenced":false}).to_string()).unwrap();
        let stop = |a: &str| format!("{KITCHEN}/jstack/stop-{a}");
        let events = json!([
            event(1, &format!("{KITCHEN}/chiperus/review-1"), 6, "launch", "a1", "confirmed", "launches/a1"),
            event(2, &stop("a2"), 1, "launch", "a2", "failed", "launches/a2"),
            event(3, &stop("a1"), 1, "launch", "a1", "stopped", "launches/a1"),
            event(4, &stop("a3"), 1, "launch", "a3", "stopped", "launches/a3"),
            event(5, &stop("a2"), 9, "launch", "a2", "failed", "launches/a2"),
        ]);
        fs::write(home.join("events-e1.json"), events.to_string()).unwrap();
        let mut session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
        let closes = sent(&home, "trail_append");
        assert_eq!(closes.len(), 1, "the confirm closes the request_review row: {closes:?}");
        assert_eq!((&closes[0]["operation"], &closes[0]["result"]), (&json!("review-1"), &json!("launch: confirmed")));
        assert!(session.open.is_empty());
        replay(&mut session);
        let notices = notices(&session);
        let told: Vec<_> = notices.iter().map(|n| (n["key"].clone(), n["card"].clone())).collect();
        assert_eq!(
            told,
            [
                (json!(derived(&["launches", "a2", "failed"])), json!("PIL-1")),
                (json!(derived(&["launches", "a1", "stopped"])), json!("PIL-1")),
            ]
        );
        assert!(notices[0]["text"].as_str().unwrap().contains("c-a2 failed to start"), "{notices:?}");
        assert!(notices[1]["text"].as_str().unwrap().contains("c-a1 stopped with no verdict"), "{notices:?}");
    }

    #[test]
    fn restart_requests_a_fresh_review_after_the_saved_stop_event() {
        let (dir, root, home) = kitchen();
        let store = granted(&dir.0, &root, &home);
        level2(&home, true, 2, &["src"]);
        let status_path = home.join("status.json");
        let mut status: Value =
            serde_json::from_str(&fs::read_to_string(&status_path).unwrap()).unwrap();
        status["level"] = json!(3);
        status["seq"] = json!(43);
        fs::write(status_path, status.to_string()).unwrap();
        let mut journal = Journal::open_chef(&home, &root, "pilot").unwrap();
        journal
            .record(json!({"type":"place","epoch":"e1","last":43}))
            .unwrap();
        drop(journal);
        let candidate = "0123456789012345678901234567890123456789";
        let stopped = "a0000000-0000-0000-0000-000000000001";
        fs::write(
            home.join("review-relaunches.json"),
            json!([{"candidate":candidate,"card":"PIL-1","allocation":stopped}]).to_string(),
        )
        .unwrap();

        let session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();

        let requests = sent(&home, "request_review");
        let [request] = requests.as_slice() else {
            panic!("expected one replacement review, got {requests:?}");
        };
        assert_eq!(
            request,
            &json!({"operation":request["operation"],"candidate":candidate,"card":"PIL-1","replaces":stopped})
        );
        assert_ne!(request["operation"], stopped);
        let planned = sent(&home, "trail_append");
        assert_eq!(planned[0]["operation"], request["operation"]);
        assert_eq!(planned[0]["phase"], "planned");
        assert_eq!(planned[0]["evidence"], format!("launches/{stopped}"));
        let routes = routes(&home);
        assert!(
            routes.iter().position(|r| r == "trail_append").unwrap()
                < routes.iter().position(|r| r == "request_review").unwrap()
        );
        assert_eq!(session.place.seq, 43);
    }

    #[test]
    fn startup_relaunch_does_not_report_the_replaced_review_as_blocked() {
        for stop_before_start in [true, false] {
            let (dir, root, home) = kitchen();
            let store = granted(&dir.0, &root, &home);
            level2(&home, true, 2, &["src"]);
            let status_path = home.join("status.json");
            let mut status: Value =
                serde_json::from_str(&fs::read_to_string(&status_path).unwrap()).unwrap();
            status["level"] = json!(3);
            fs::write(status_path, status.to_string()).unwrap();
            let candidate = "0123456789012345678901234567890123456789";
            let stopped = "a0000000-0000-0000-0000-000000000001";
            fs::write(
                home.join("review-relaunches.json"),
                json!([{"candidate":candidate,"card":"PIL-1","allocation":stopped}]).to_string(),
            )
            .unwrap();
            fs::create_dir_all(home.join("record-launches")).unwrap();
            fs::write(
                home.join(format!("record-launches/{stopped}.json")),
                json!({"allocation":stopped,"card":"PIL-1","role":"review","review":{"candidate":candidate}}).to_string(),
            )
            .unwrap();
            let stop = || {
                let e = event(
                    1,
                    &format!("{KITCHEN}/jstack/stop-{stopped}"),
                    1,
                    "launch",
                    stopped,
                    "stopped",
                    &format!("launches/{stopped}"),
                );
                fs::write(home.join("events-e1.json"), json!([e]).to_string()).unwrap();
            };
            if stop_before_start {
                stop();
            }
            let mut session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
            if !stop_before_start {
                stop();
                session.watch().unwrap();
            }
            assert_eq!(session.place.seq, 1, "the stop was handled");
            assert_eq!(sent(&home, "request_review").len(), 1);
            let told = notices(&session);
            assert!(
                told.is_empty(),
                "the replacement was already requested: {told:?}"
            );
        }
    }

    /// A failed gate run, a verdict with issues and a hold each ask for a correction against their failure record,
    /// from events alone, under one operation however often they are read. Past the budget, the refusal tells the
    /// chef once.
    #[test]
    fn each_failure_asks_once_for_a_correction_and_past_the_budget_tells_the_chef() {
        for over in [false, true] {
            let (dir, root, home) = kitchen();
            let store = granted(&dir.0, &root, &home);
            level2(&home, false, 2, &["src"]);
            let mut status: Value = serde_json::from_str(&fs::read_to_string(home.join("status.json")).unwrap()).unwrap();
            status["level"] = json!(3);
            fs::write(home.join("status.json"), status.to_string()).unwrap();
            for (kind, id) in [("gates", "g1"), ("reviews", "r1"), ("main-checks", "m1")] {
                fs::create_dir_all(home.join(format!("record-{kind}"))).unwrap();
                fs::write(home.join(format!("record-{kind}/{id}.json")), json!({"card":"PIL-1","slice":"PIL-1"}).to_string()).unwrap();
            }
            if over {
                fs::write(home.join("repair-budget"), "").unwrap();
            }
            let events = json!([
                event(1, &format!("{KITCHEN}/chiperus/g"), 4, "gates", "c1", "failed", "gates/g1"),
                event(2, &format!("{KITCHEN}/chiperus/r"), 4, "verdict", "c1", "issues", "reviews/r1"),
                event(3, &format!("{KITCHEN}/chiperus/l"), 4, "main-check", "c1", "hold", "main-checks/m1"),
            ]);
            fs::write(home.join("events-e1.json"), events.to_string()).unwrap();
            let mut session = Session::open(open(root, &home, &store).unwrap(), &home).unwrap();
            replay(&mut session);
            let mut asked: Vec<_> = sent(&home, "request_repair").iter().map(|r| (r["operation"].to_string(), r["failure"].clone())).collect();
            asked.sort_by(|x, y| x.0.cmp(&y.0));
            asked.dedup();
            let mut failures: Vec<_> = asked.iter().map(|x| x.1.as_str().unwrap().to_owned()).collect();
            failures.sort();
            assert_eq!(failures, ["gates/g1", "main-checks/m1", "reviews/r1"], "one operation each, over budget: {over}");
            let told: Vec<_> = notices(&session).iter().map(|n| (n["kind"].clone(), n["key"].clone())).collect();
            let expected: Vec<_> = if over {
                ["gates/g1", "reviews/r1", "main-checks/m1"].iter().map(|r| (json!("blocked"), json!(derived(&["repair-budget", r])))).collect()
            } else {
                vec![]
            };
            assert_eq!(told, expected);
        }
    }
}
