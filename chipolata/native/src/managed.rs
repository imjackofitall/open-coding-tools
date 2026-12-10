mod checkout;
mod commit;
pub(crate) mod evidence;
pub(crate) mod process;
pub(crate) mod review;
mod station;

use crate::Result;
use crate::host::{self, CargoToolchain, Host};
use crate::trusted_path::{self, FileKind};
pub use evidence::LogRef;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, IsTerminal, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Component, Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

const ORCH: &str = ".scratch/orchestration";
/// How long a level-2 writing cook may run before it is stopped. A real card's cook reads, edits and runs the card's checks,
/// which build and test in a copy of the repository; Chiperus parks a quiet cook long before this.
pub(crate) const COOK_TIME: Duration = Duration::from_secs(60 * 60);
const NO_LINKS: i32 = libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    slice: String,
    holder: String,
    card: String,
    allocation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase", deny_unknown_fields)]
struct Request {
    version: u32,
    root: PathBuf,
    slice: String,
    holder: String,
    card: String,
    #[serde(rename = "AllocationID")]
    allocation_id: String,
    brief: String,
    check: String,
    model: String,
    head: String,
    git: PathBuf,
    native_dir: PathBuf,
}

/// The launch request's version, read before its fields: each version denies the other's.
#[derive(Deserialize)]
struct Version {
    #[serde(rename = "Version")]
    version: u32,
}

/// A version 2 request's role: a writing cook's request has none.
#[derive(Deserialize)]
struct Role {
    #[serde(rename = "Role", default)]
    role: String,
}

/// What `--managed-cook` runs: a writing cook, or from level 3 a reviewing one.
pub enum Cook {
    Write(Managed),
    Review(review::Review),
}

/// Version 2: a standalone station repository. The brief and check come here; the lease goes over the card channel.
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase", deny_unknown_fields)]
struct StationRequest {
    version: u32,
    station: PathBuf,
    slice: String,
    holder: String,
    card: String,
    #[serde(rename = "AllocationID")]
    allocation_id: String,
    brief: String,
    check: String,
    model: String,
    #[serde(rename = "Base")]
    head: String,
    allocation_base: String,
    git: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApprovedCheck {
    brief_hash: String,
    allocation_id: String,
    source: String,
}

struct Authority {
    root: PathBuf,
    workspace: PathBuf,
    common: PathBuf,
    admin: PathBuf,
    assignment: Assignment,
    brief: String,
    source: String,
    identity: [(u64, u64); 4],
}

impl Authority {
    fn brief_path(&self) -> PathBuf {
        self.root
            .join(ORCH)
            .join("sent")
            .join(format!("{}.md", self.assignment.slice))
    }

    fn pass_path(&self) -> PathBuf {
        self.root
            .join(ORCH)
            .join("events")
            .join(format!("{}.json", self.assignment.slice))
    }

    fn branch(&self) -> String {
        format!("refs/heads/slice/{}", self.assignment.slice)
    }

    fn current(&self) -> Result<()> {
        for (path, id) in [&self.root, &self.workspace, &self.common, &self.admin]
            .into_iter()
            .zip(self.identity)
        {
            if directory_id(path)? != id {
                return Err("The assigned workspace or its Git registration changed".into());
            }
        }
        let link = self.workspace.join(".git");
        if pointer(&link, "gitdir: ")? != self.admin
            || pointer(&self.admin.join("commondir"), "")? != self.common
            || pointer(&self.admin.join("gitdir"), "")? != link
        {
            return Err("The workspace does not match its registered station worktree".into());
        }
        if plain(&self.brief_path())? != self.brief.as_bytes() {
            return Err("The assigned station brief changed".into());
        }
        let approved: ApprovedCheck =
            serde_json::from_slice(&plain(&self.root.join(ORCH).join("sent").join(format!(
                "{}.{}.check.json",
                self.assignment.slice, self.assignment.allocation_id
            )))?)?;
        if approved.allocation_id != self.assignment.allocation_id
            || approved.source != self.source
            || approved.brief_hash != digest(self.brief.as_bytes())
        {
            return Err(
                "The approved check changed or no longer belongs to this allocation".into(),
            );
        }
        let lease = regular(&self.admin.join("jstack-lease.json"))?;
        if serde_json::from_reader::<_, Assignment>(&lease)? != self.assignment {
            return Err(
                "This station lease no longer belongs to the assigned holder and Card".into(),
            );
        }
        let now = libc::timespec {
            tv_sec: 0,
            tv_nsec: libc::UTIME_NOW,
        };
        if unsafe { libc::futimens(lease.as_raw_fd(), [now, now].as_ptr()) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
        Ok(())
    }

    fn hold(&self) -> Result<Lock> {
        if directory_id(&self.common)? != self.identity[2] {
            return Err("The station Git directory changed".into());
        }
        let path = self
            .common
            .join(format!("jstack-station-{}.lock", self.assignment.slice));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .map_err(|e| {
                if e.kind() == io::ErrorKind::AlreadyExists {
                    io::Error::new(e.kind(), "Station is busy; wait for the active operation")
                } else {
                    e
                }
            })?;
        let lock = Lock(path);
        writeln!(file, "{}", std::process::id())?;
        self.current()?;
        Ok(lock)
    }

    fn require_no_pass(&self) -> Result<()> {
        if exists(&self.pass_path())? {
            return Err("An existing jstack pass occupies this station's result; ask jstack to reconcile it before retrying".into());
        }
        Ok(())
    }
}

struct Lock(PathBuf);
impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub struct Managed {
    pub workspace: PathBuf,
    pub scope: Vec<String>,
    pub check: Vec<String>,
    pub check_inputs: Vec<String>,
    pub brief: String,
    /// The model's task: the brief, and for a version 2 launch the baseline jstack ran before it.
    pub task: String,
    pub language_styles: String,
    pub model: String,
    pub card: String,
    pub timeout: Duration,
    pub session_id: String,
    pub cargo: Option<CargoToolchain>,
    hold: Hold,
    home: PathBuf,
    git: PathBuf,
    head: String,
    journal: evidence::Journal,
    request: File,
    ack: File,
}

/// What holds the station for this cook: a version 1 kitchen's lease file and gate, or a version 2 card channel.
enum Hold {
    Kitchen(Kitchen),
    Station(station::Station),
}

struct Kitchen {
    authority: Arc<Authority>,
    native_dir: PathBuf,
    trusted: PathBuf,
}

/// jstack's answer to a lease check before a write.
pub enum Lease {
    Held,
    Lost,
    Park,
}

pub struct Finished {
    pub session_id: String,
    pub commit: String,
    pub completion: File,
}

impl Managed {
    pub fn load() -> Result<Cook> {
        if !cfg!(all(target_os = "macos", target_arch = "aarch64")) || !io::stdout().is_terminal() {
            return Err("Launch a managed cook through jstack in an Apple Silicon terminal".into());
        }
        pipe(3, libc::O_WRONLY)?;
        pipe(4, libc::O_RDONLY)?;
        // The validated descriptors become owned here; all spawned programs see neither pipe.
        let (request, ack) = unsafe { (File::from_raw_fd(3), File::from_raw_fd(4)) };
        let mut input = Vec::new();
        io::stdin().take((1 << 20) + 1).read_to_end(&mut input)?;
        if input.len() > 1 << 20 {
            return Err("Managed launch request exceeds 1 MiB".into());
        }
        if serde_json::from_slice::<Version>(&input)?.version == 2 {
            if serde_json::from_slice::<Role>(&input)?.role == "review" {
                return Ok(Cook::Review(review::Review::load(&input, request, ack)?));
            }
            return Ok(Cook::Write(Self::load_station(&input, request, ack)?));
        }
        let req: Request = serde_json::from_slice(&input)?;
        if req.version != 1
            || !assigned(
                &req.slice,
                &req.holder,
                &req.card,
                &req.model,
                &req.allocation_id,
                &req.head,
                &req.check,
            )
        {
            return Err("Invalid jstack managed launch request".into());
        }
        let workspace = req.root.join(".stations").join(&req.slice);
        if req.root == Path::new("/") || std::env::current_dir()? != workspace {
            return Err("Launch a cook in the approved station workspace".into());
        }
        let common = req.root.join(".git");
        let admin = common.join("worktrees").join(&req.slice);
        let assignment = Assignment {
            slice: req.slice,
            holder: req.holder,
            card: req.card.clone(),
            allocation_id: req.allocation_id,
        };
        let identity = [
            directory_id(&req.root)?,
            directory_id(&workspace)?,
            directory_id(&common)?,
            directory_id(&admin)?,
        ];
        let authority = Arc::new(Authority {
            root: req.root,
            workspace: workspace.clone(),
            common,
            admin,
            assignment,
            brief: req.brief.clone(),
            source: req.check.clone(),
            identity,
        });
        let _lock = authority.hold()?;
        authority.require_no_pass()?;
        let home = PathBuf::from(std::env::var_os("HOME").ok_or("A local owner HOME is required")?)
            .canonicalize()?;
        let (install, bun) = installed(&authority.root)?;
        let git = native_git(&req.git, &authority.root)?;
        if !req.native_dir.is_absolute() {
            return Err("Installed tools must use absolute paths".into());
        }
        let native_dir = req.native_dir.canonicalize()?;
        if native_dir.starts_with(&authority.root) {
            return Err("Install trusted jstack tools outside the approved checkout".into());
        }
        trusted_path::directory_chain(&native_dir)?;
        for name in ["git-gate", "invariants", "jstack"] {
            trusted_path::file(&native_dir.join(name), FileKind::Executable)?;
        }
        let trusted = managed_gate(&install)?;
        let (scope, check_inputs) = brief_fields(&req.brief)?;
        let cargo = host::check_uses_cargo(&req.brief)?
            .then(|| CargoToolchain::discover(&authority.root))
            .transpose()?;
        let timeout = Duration::from_secs(if cargo.is_some() { 420 } else { 60 });
        let check = check_argv(&bun, req.check)?;
        host::verify_argv(&check, cargo.as_ref())?;
        commit::verify_head(&authority, &git, &req.head, &AtomicBool::new(false), false)?;
        let language_styles =
            commit::scoped_styles(&authority.root, &workspace, &git, &req.head, &scope)?;
        let grant = digest(&serde_json::to_vec(
            &json!([{"root": authority.root, "mode":"station-write", "assignment": authority.assignment, "brief":req.brief, "paths":scope, "check":check, "checkInputs":check_inputs}, identity[1].0, identity[1].1]),
        )?);
        let journal = evidence::Journal::open(&home, &workspace, &authority.assignment, &grant)?;
        let session_id = journal.id.clone();
        Ok(Cook::Write(Self {
            workspace,
            scope,
            check,
            check_inputs,
            task: req.brief.clone(),
            brief: req.brief,
            language_styles,
            model: req.model,
            card: req.card,
            timeout,
            session_id,
            cargo,
            hold: Hold::Kitchen(Kitchen {
                authority,
                native_dir,
                trusted,
            }),
            home,
            git,
            head: req.head,
            journal,
            request,
            ack,
        }))
    }

    /// Version 2: a standalone station repository whose `.git` is a directory, launched by jstack's level-2 launcher
    /// with the card channel on descriptors 5 and 6. No main checkout, lease file or orchestration file is read.
    fn load_station(input: &[u8], request: File, ack: File) -> Result<Self> {
        pipe(5, libc::O_WRONLY)?;
        pipe(6, libc::O_RDONLY)?;
        let channel = unsafe { station::Channel::new(File::from_raw_fd(5), File::from_raw_fd(6)) };
        let req: StationRequest = serde_json::from_slice(input)?;
        if req.version != 2
            || !req.station.is_absolute()
            || !assigned(
                &req.slice,
                &req.holder,
                &req.card,
                &req.model,
                &req.allocation_id,
                &req.head,
                &req.check,
            )
            || !oid(&req.allocation_base)
        {
            return Err("Invalid jstack managed launch request".into());
        }
        let path = req.station;
        if path == Path::new("/") || std::env::current_dir()? != path {
            return Err("Launch a cook in its approved station".into());
        }
        let identity = [directory_id(&path)?, directory_id(&path.join(".git"))?];
        let home = PathBuf::from(std::env::var_os("HOME").ok_or("A local owner HOME is required")?)
            .canonicalize()?;
        let (_, bun) = installed(&path)?;
        let git = native_git(&req.git, &path)?;
        let (scope, check_inputs) = brief_fields(&req.brief)?;
        let cargo = host::check_uses_cargo(&req.brief)?
            .then(|| CargoToolchain::discover(&path))
            .transpose()?;
        let timeout = COOK_TIME;
        let check = check_argv(&bun, req.check)?;
        host::verify_argv(&check, cargo.as_ref())?;
        let mut station = station::Station {
            path: path.clone(),
            identity,
            allocation_base: req.allocation_base,
            assignment: Assignment {
                slice: req.slice,
                holder: req.holder,
                card: req.card.clone(),
                allocation_id: req.allocation_id,
            },
            channel,
        };
        // jstack confirms the launch on `ready`: no station file is read and no model reached before its `go`.
        let baseline = station.ready()?;
        station::verify_head(
            &git,
            &path,
            &station.branch(),
            &req.head,
            &AtomicBool::new(false),
        )?;
        station::gated(&path)?;
        let language_styles = commit::scoped_styles(&path, &path, &git, &req.head, &scope)?;
        let grant = digest(&serde_json::to_vec(
            &json!([{"root": path, "mode":"station-write", "assignment": station.assignment, "brief":req.brief, "paths":scope, "check":check, "checkInputs":check_inputs}, identity[0].0, identity[0].1]),
        )?);
        let journal = evidence::Journal::open(&home, &path, &station.assignment, &grant)?;
        let session_id = journal.id.clone();
        Ok(Self {
            workspace: path,
            scope,
            check,
            check_inputs,
            task: format!("{}\n\n{baseline}", req.brief.trim_end()),
            brief: req.brief,
            language_styles,
            model: req.model,
            card: req.card,
            timeout,
            session_id,
            cargo,
            hold: Hold::Station(station),
            home,
            git,
            head: req.head,
            journal,
            request,
            ack,
        })
    }

    pub fn authorise(&self) -> Box<dyn Fn() -> Result<Box<dyn Send>> + Send + Sync> {
        match &self.hold {
            Hold::Kitchen(kitchen) => {
                let authority = Arc::clone(&kitchen.authority);
                Box::new(move || Ok(Box::new(authority.hold()?) as Box<dyn Send>))
            }
            // A station has no lock file: jstack answers a lease check before each write. Here the station must
            // still be the directory and repository the cook was launched in.
            Hold::Station(station) => {
                let (path, identity) = (station.path.clone(), station.identity);
                Box::new(move || {
                    station::unchanged(&path, identity)?;
                    Ok(Box::new(()) as Box<dyn Send>)
                })
            }
        }
    }

    /// Whether jstack's card channel reaches this cook: a version 2 launch.
    pub fn card_channel(&self) -> bool {
        matches!(self.hold, Hold::Station(_))
    }

    fn assignment(&self) -> &Assignment {
        match &self.hold {
            Hold::Kitchen(kitchen) => &kitchen.authority.assignment,
            Hold::Station(station) => &station.assignment,
        }
    }

    /// Asks jstack whether the lease still holds, before a write. A version 1 lease is checked by `authorise`.
    pub fn lease(&mut self, cancelled: &AtomicBool) -> Result<Lease> {
        match &mut self.hold {
            Hold::Kitchen(_) => Ok(Lease::Held),
            Hold::Station(station) => station.lease(cancelled),
        }
    }

    /// The model's suggestion, sent to jstack for the card; jstack's answer goes back to the model.
    pub fn suggest(
        &mut self,
        text: &str,
        paths: &[String],
        cancelled: &AtomicBool,
    ) -> Result<serde_json::Value> {
        match &mut self.hold {
            Hold::Kitchen(_) => Err("This launch has no card channel for suggestions".into()),
            Hold::Station(station) => station.suggest(text, paths, cancelled),
        }
    }

    /// jstack asked for a park: at this safe point, commit the station's work as `wip:`, tell jstack the commit
    /// (HEAD when there was nothing to commit) and end the session.
    pub fn park(&mut self, cancelled: &AtomicBool) -> Result<String> {
        let Hold::Station(station) = &mut self.hold else {
            return Err("Only a level-2 cook parks".into());
        };
        let slice = station.assignment.slice.clone();
        let id = evidence::uuid()?;
        self.journal.record(
            json!({"type":"mutation-start", "id":id, "name":"station-park", "path":slice}),
        )?;
        let saved = station::commit(
            &self.git,
            &self.workspace,
            &station.branch(),
            &self.head,
            None,
            &format!("wip: park {slice}"),
            cancelled,
        );
        let status = if saved.is_ok() { "completed" } else { "failed" };
        self.journal
            .record(json!({"type":"mutation-end", "id":id, "status":status}))?;
        let commit = saved?.unwrap_or_else(|| self.head.clone());
        station.parked(&commit, cancelled)?;
        self.journal
            .record(json!({"type":"termination", "status":"parked", "code":"lease-park"}))?;
        Ok(commit)
    }

    pub fn record(&mut self, event: serde_json::Value) -> Result<()> {
        self.journal.record(event)
    }

    pub fn start_write(&mut self, name: &str, path: &str) -> Result<String> {
        let id = evidence::uuid()?;
        self.record(json!({"type":"mutation-start", "id":id, "name":name, "path":path}))?;
        Ok(id)
    }

    pub fn end_write(&mut self, id: &str, status: &str) -> Result<()> {
        if !matches!(status, "completed" | "refused" | "failed") {
            return Err("Invalid managed mutation outcome".into());
        }
        self.record(json!({"type":"mutation-end", "id":id, "status":status}))
    }

    pub fn spill_log(&self, stdout: &[u8], stderr: &[u8]) -> Result<LogRef> {
        self.journal.spill(stdout, stderr)
    }

    pub fn read_log(
        &self,
        id: &str,
        stream: &str,
        first: usize,
        last: usize,
    ) -> Result<serde_json::Value> {
        self.journal.read_log(id, stream, first, last)
    }

    pub fn finish(
        mut self,
        host: &Host,
        snapshot: &str,
        cancelled: &AtomicBool,
    ) -> Result<Finished> {
        if !self.journal.verified() {
            return Err("Managed work has no completed, verified turn".into());
        }
        admit(&mut self.request, &mut self.ack, cancelled)?;
        let lock = match &self.hold {
            Hold::Kitchen(kitchen) => {
                let lock = kitchen.authority.hold()?;
                kitchen.authority.require_no_pass()?;
                Some(lock)
            }
            Hold::Station(station) => {
                station::unchanged(&station.path, station.identity)?;
                None
            }
        };
        if host.check_snapshot_locked(&self.check_inputs)? != snapshot {
            return Err("The station no longer matches the inputs of its approved check".into());
        }
        active(cancelled)?;
        let id = evidence::uuid()?;
        let slice = self.assignment().slice.clone();
        self.journal.record(
            json!({"type":"mutation-start", "id":id, "name":"station-finalize", "path":slice}),
        )?;
        let result = if lock.is_some() {
            self.finish_locked(cancelled, &id, host, snapshot)
        } else {
            self.finish_station(cancelled, &id)
        };
        drop(lock);
        let commit = result.map_err(|error| format!("Station finalisation unresolved (session {}): {error}. Inspect the station and jstack evidence before retrying; nothing will be replayed.", self.session_id))?;
        Ok(Finished {
            session_id: self.session_id,
            commit,
            completion: self.request,
        })
    }

    fn finish_locked(
        &mut self,
        cancelled: &AtomicBool,
        id: &str,
        host: &Host,
        snapshot: &str,
    ) -> Result<String> {
        let commit = commit::station_commit(self, cancelled, || {
            if host.check_snapshot_locked(&self.check_inputs)? != snapshot {
                return Err("Approved check inputs changed while the Git gate was running".into());
            }
            active(cancelled)
        })?;
        let Hold::Kitchen(kitchen) = &self.hold else {
            return Err("A level-1 hand-in needs its kitchen authority".into());
        };
        let authority = Arc::clone(&kitchen.authority);
        commit::verify_head(&authority, &self.git, &commit, cancelled, true)?;
        let checkout = checkout::exact(
            &self.git,
            &authority.common,
            &authority.root,
            &self.workspace,
            &commit,
            cancelled,
        )?;
        let log = self.check_exact(checkout, cancelled)?;
        let hash = digest(&serde_json::to_vec(&self.check)?);
        let events = authority.pass_path();
        let orch = authority.root.join(ORCH);
        for dir in [
            authority.root.join(".scratch"),
            orch.clone(),
            orch.join("events"),
        ] {
            evidence::ensure_dir(&dir)?;
        }
        let assignment = &authority.assignment;
        let pass = json!({"key": assignment.slice, "result":"pass", "holder":assignment.holder, "card":assignment.card,
            "allocationId":assignment.allocation_id, "commit":commit, "check":hash, "fails":0, "status":0,
            "log":{"sessionId":self.session_id, "id":log.id, "bytes":log.bytes}});
        authority.current()?;
        commit::verify_head(&authority, &self.git, &commit, cancelled, true)?;
        evidence::publish(&events, &pass, || active(cancelled))?;
        self.hand_in(assignment, &commit, &log, id, cancelled)?;
        Ok(commit)
    }

    /// Version 2's finalise: the standalone gate's commit, the check on a clean exact checkout of it, then the
    /// journal's evidence. No pass file is published: there is no main checkout to hold one.
    fn finish_station(&mut self, cancelled: &AtomicBool, id: &str) -> Result<String> {
        let Hold::Station(station) = &self.hold else {
            return Err("A level-2 hand-in needs its station".into());
        };
        let (branch, assignment) = (station.branch(), station.assignment.clone());
        let message = format!("{} {}: hand-in", self.card, assignment.slice);
        let commit = match station::commit(
            &self.git,
            &self.workspace,
            &branch,
            &self.head,
            Some(&self.scope),
            &message,
            cancelled,
        )? {
            Some(commit) => commit,
            // The broker proved the allocation base is an ancestor of the launch HEAD.
            None if self.head != station.allocation_base => self.head.clone(),
            None => return Err("The station has no changes to hand in".into()),
        };
        station::verify_head(&self.git, &self.workspace, &branch, &commit, cancelled)?;
        station::verify_scope(
            &self.git,
            &self.workspace,
            &station.allocation_base,
            &commit,
            &self.scope,
            cancelled,
        )?;
        let checkout = station::exact(&self.git, &self.workspace, &commit, cancelled)?;
        let log = self.check_exact(checkout, cancelled)?;
        station::verify_head(&self.git, &self.workspace, &branch, &commit, cancelled)?;
        self.hand_in(&assignment, &commit, &log, id, cancelled)?;
        Ok(commit)
    }

    /// Runs the approved check in the exact checkout, then removes it. Returns the private log once the check passed
    /// with its whole output; otherwise the journal records the failed check and finalising stops.
    fn check_exact(&mut self, checkout: process::Temp, cancelled: &AtomicBool) -> Result<LogRef> {
        let result = host::run_argv(&checkout.0, &self.check, self.cargo.as_ref(), cancelled)?;
        drop(checkout);
        let log = self.journal.spill(&result.stdout, &result.stderr)?;
        let stopped = active(cancelled).err();
        if result.status != Some(0)
            || result.refusal.is_some()
            || stopped.is_some()
            || log.truncated
        {
            let reason = result
                .refusal
                .map(|e| e.to_string())
                .or_else(|| stopped.map(|e| e.to_string()))
                .unwrap_or_else(|| {
                    if log.truncated {
                        "Exact-commit check output exceeded the private log limit".into()
                    } else {
                        format!("Exact-commit check did not pass ({:?})", result.status)
                    }
                });
            self.journal
                .record(json!({"type":"tool", "name":"run_check", "success":false,
                "status":result.status.unwrap_or(1), "check":"default", "log":log}))?;
            return Err(format!("{reason}; see private check log {}", log.id).into());
        }
        Ok(log)
    }

    /// The hand-in's evidence, in order: plate_ready, the finalise mutation's end and the session's termination.
    fn hand_in(
        &mut self,
        assignment: &Assignment,
        commit: &str,
        log: &LogRef,
        id: &str,
        cancelled: &AtomicBool,
    ) -> Result<()> {
        let hash = digest(&serde_json::to_vec(&self.check)?);
        active(cancelled)?;
        self.journal.record(
            json!({"type":"plate_ready", "assignment":assignment, "commit":commit,
            "evidence":{"check":hash, "status":0, "log":log}}),
        )?;
        active(cancelled)?;
        self.journal
            .record(json!({"type":"mutation-end", "id":id, "status":"completed"}))?;
        active(cancelled)?;
        self.journal
            .record(json!({"type":"termination", "status":"completed"}))
    }
}

fn pipe(fd: i32, direction: i32) -> Result<()> {
    let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstat(fd, stat.as_mut_ptr()) } != 0
        || unsafe { stat.assume_init() }.st_mode & libc::S_IFMT != libc::S_IFIFO
        || unsafe { libc::fcntl(fd, libc::F_GETFL) } & libc::O_ACCMODE != direction
        || unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } != 0
    {
        return Err("Managed cook needs jstack's private finalisation pipes".into());
    }
    Ok(())
}

fn admit(request: &mut File, ack: &mut File, cancelled: &AtomicBool) -> Result<()> {
    active(cancelled)?;
    request.write_all(&[1])?;
    let mut event = libc::pollfd {
        fd: ack.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    loop {
        active(cancelled)?;
        let ready = unsafe { libc::poll(&mut event, 1, 100) };
        if ready < 0 {
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error.into());
            }
        } else if ready != 0 {
            let mut flag = [0];
            if ack.read_exact(&mut flag).is_ok() && flag == [1] {
                return active(cancelled);
            }
            return Err("jstack did not admit finalisation; approval or lease changed".into());
        }
    }
}

/// The assignment fields both launch versions carry, each in its approved shape.
fn assigned(
    slice: &str,
    holder: &str,
    card: &str,
    model: &str,
    allocation: &str,
    head: &str,
    check: &str,
) -> bool {
    let bytes = slice.as_bytes();
    bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        && bytes
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(c))
        && !holder.trim().is_empty()
        && !card.trim().is_empty()
        && !model.trim().is_empty()
        && uuid_shape(allocation)
        && oid(head)
        && !check.trim().is_empty()
        && check.len() <= 16 << 10
        && !check.contains('\0')
}

/// The trusted install around this binary, outside `checkout`: its prefix and its Bun.
fn installed(checkout: &Path) -> Result<(PathBuf, PathBuf)> {
    let exe = std::env::current_exe()?.canonicalize()?;
    let install = exe
        .parent()
        .filter(|bin| bin.file_name().is_some_and(|name| name == "bin"))
        .and_then(Path::parent)
        .ok_or("Chipolata is not installed")?;
    if install.starts_with(checkout) {
        return Err("Install trusted jstack tools outside the approved checkout".into());
    }
    trusted_path::directory_chain(install)?;
    trusted_path::directory(&install.join("bin"))?;
    trusted_path::file(&exe, FileKind::Executable)?;
    let libexec = install.join("libexec");
    trusted_path::directory(&libexec)?;
    let bun = libexec.join("bun");
    trusted_path::file(&bun, FileKind::Executable)?;
    Ok((install.to_owned(), bun))
}

fn native_git(git: &Path, checkout: &Path) -> Result<PathBuf> {
    let git = executable(git, checkout)?;
    if git.file_name() != Some(std::ffi::OsStr::new("git")) || git == Path::new("/usr/bin/git") {
        return Err("Use the native installed Git binary rather than the system launcher".into());
    }
    Ok(git)
}

/// The approved check: its TypeScript source, run by the installed Bun with no config, install or env file.
fn check_argv(bun: &Path, source: String) -> Result<Vec<String>> {
    Ok(vec![
        bun.to_str().ok_or("Bun path is not UTF-8")?.to_owned(),
        "--config=/dev/null".into(),
        "--no-install".into(),
        "--no-env-file".into(),
        "-e".into(),
        source,
    ])
}

fn brief_fields(brief: &str) -> Result<(Vec<String>, Vec<String>)> {
    let (mut scope, mut inputs) = (Vec::new(), None);
    for line in brief.lines() {
        if let Some(value) = line.trim_start().strip_prefix("Owns:") {
            let mut cleaned = String::new();
            let mut rest = value;
            while let Some((before, after)) = rest.split_once('(') {
                let Some((_, next)) = after.split_once(')') else {
                    break;
                };
                cleaned.push_str(before);
                rest = next;
            }
            cleaned.push_str(rest);
            let end = cleaned
                .char_indices()
                .find(|(i, c)| {
                    *c == '.'
                        && cleaned[*i + 1..]
                            .chars()
                            .next()
                            .is_none_or(char::is_whitespace)
                })
                .map_or(cleaned.len(), |(i, _)| i);
            for item in cleaned[..end].split(',') {
                let field = item.replace('`', "");
                let Some(item) = field.split_whitespace().next() else {
                    continue;
                };
                let item = item.strip_prefix("./").unwrap_or(item);
                if !safe_path(item.trim_end_matches('/')) {
                    return Err(format!("Unsafe Owns path: {item}").into());
                }
                scope.push(item.to_owned());
            }
        }
        if let Some(prefix) = line.get(..13)
            && prefix.eq_ignore_ascii_case("Check inputs:")
        {
            if inputs.is_some() {
                return Err("The brief must declare check inputs on one line".into());
            }
            let paths: Vec<_> = line[13..]
                .split(',')
                .map(str::trim)
                .map(str::to_owned)
                .collect();
            if paths
                .iter()
                .any(|p| p != "." && !safe_path(p.trim_end_matches('/')))
            {
                return Err("Invalid declared check input".into());
            }
            inputs = Some(paths);
        }
    }
    if scope.is_empty() {
        return Err("The assigned brief has no owned paths".into());
    }
    Ok((scope, inputs.unwrap_or_else(|| vec![".".into()])))
}

fn active(cancelled: &AtomicBool) -> Result<()> {
    if cancelled.load(Ordering::Relaxed) {
        return Err("The managed cook was cancelled; inspect saved work before retrying".into());
    }
    Ok(())
}

fn safe_path(path: &str) -> bool {
    !path.bytes().any(|b| b < 32 || b == 127 || b == b'\\')
        && path
            .split('/')
            .all(|p| !matches!(p, "" | "." | "..") && !p.eq_ignore_ascii_case(".git"))
}

fn oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(hex)
}
fn hex(b: u8) -> bool {
    b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
}
pub(crate) fn uuid_shape(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                hex(b)
            }
        })
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn exists(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

fn mkdirs_beneath(root: &Path, path: &Path) -> Result<()> {
    directory_id(root)?;
    let mut at = root.to_owned();
    for part in path.strip_prefix(root)?.components() {
        let Component::Normal(part) = part else {
            return Err("Invalid checkout directory".into());
        };
        at.push(part);
        if !exists(&at)? {
            fs::create_dir(&at)?;
        }
        directory_id(&at)?;
    }
    Ok(())
}

fn directory_id(path: &Path) -> Result<(u64, u64)> {
    let stat = path.symlink_metadata()?;
    if !stat.is_dir() || path.canonicalize()? != path {
        return Err(format!("Expected an unlinked directory: {}", path.display()).into());
    }
    Ok((stat.dev(), stat.ino()))
}

fn regular(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(NO_LINKS)
        .open(path)?;
    let stat = file.metadata()?;
    if !stat.is_file() || stat.nlink() != 1 || path.canonicalize()? != path {
        return Err(format!("Expected an unlinked regular file: {}", path.display()).into());
    }
    Ok(file)
}

fn plain(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    regular(path)?.read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn trim_text(bytes: &[u8]) -> Result<&str> {
    Ok(std::str::from_utf8(bytes)?.trim_end())
}

fn resolve(base: &Path, value: &Path) -> PathBuf {
    let joined = base.join(value);
    let mut result = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::ParentDir => {
                result.pop();
            }
            other => result.push(other),
        }
    }
    result
}

fn pointer(path: &Path, prefix: &str) -> Result<PathBuf> {
    let mut bytes = Vec::new();
    regular(path)?.take(8193).read_to_end(&mut bytes)?;
    let text = std::str::from_utf8(&bytes)?;
    let value = text
        .strip_suffix('\n')
        .unwrap_or(text)
        .strip_prefix(prefix)
        .ok_or("Invalid Git registration pointer")?;
    if bytes.len() > 8192 || value.is_empty() || value.contains(['\r', '\n', '\0']) {
        return Err("Invalid Git registration pointer".into());
    }
    let parent = path.parent().ok_or("Git pointer has no parent")?;
    let spelled = Path::new(value);
    let target = resolve(parent, spelled);
    let canonical = if spelled.is_absolute() {
        target.clone()
    } else {
        let (ancestor, suffix) = parent
            .ancestors()
            .find_map(|at| target.strip_prefix(at).ok().map(|suffix| (at, suffix)))
            .ok_or("Invalid relative Git pointer")?;
        let mut relative = PathBuf::new();
        for _ in parent.strip_prefix(ancestor)?.components() {
            relative.push("..");
        }
        if !suffix.as_os_str().is_empty() {
            relative.push(suffix);
        }
        relative
    };
    if canonical.as_os_str() != spelled.as_os_str() {
        return Err("Git registration pointer is not canonical".into());
    }
    Ok(target)
}

fn executable(path: &Path, checkout: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        return Err("Installed tools must use absolute paths".into());
    }
    let real = path.canonicalize()?;
    if real.starts_with(checkout) {
        return Err(format!("Untrusted installed executable: {}", real.display()).into());
    }
    trusted_path::directory_chain(real.parent().ok_or("Installed tool has no parent")?)?;
    trusted_path::file(&real, FileKind::Executable)?;
    Ok(real)
}

fn managed_gate(install: &Path) -> Result<PathBuf> {
    let share = install.join("share");
    let gate = share.join("jstack");
    trusted_path::directory(&share)?;
    trusted_path::directory(&gate)?;
    for dir in [
        "cli",
        "dashboard",
        "dashboard/core",
        "dashboard/core/cards",
        "git-hooks",
        "hooks",
    ] {
        trusted_path::directory(&gate.join(dir))?;
    }
    for file in [
        "cli/commit.ts",
        "cli/quote.ts",
        "dashboard/core/config.ts",
        "dashboard/core/cards/proof.ts",
        "git-hooks/_chain",
        "git-hooks/_gate",
        "git-hooks/commit-msg",
        "git-hooks/post-commit",
        "git-hooks/pre-commit",
        "git-hooks/prepare-commit-msg",
        "hooks/_native",
    ] {
        trusted_path::file(&gate.join(file), FileKind::Asset)?;
    }
    Ok(gate)
}

pub(crate) fn verify_staged_install(stage: &Path) -> Result<()> {
    trusted_path::directory_chain(stage)?;
    trusted_path::directory(&stage.join("bin"))?;
    trusted_path::file(&stage.join("bin/chipolata"), FileKind::Executable)?;
    let libexec = stage.join("libexec");
    trusted_path::directory(&libexec)?;
    for name in ["codex", "codex-code-mode-host"] {
        trusted_path::file(&libexec.join(name), FileKind::Executable)?;
    }
    match trusted_path::file(&libexec.join("bun"), FileKind::Executable) {
        Ok(()) => {
            managed_gate(stage)?;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    Ok(())
}
