//! Version 2: a cook in a standalone station repository. Its lease, park signal and suggestions travel over the card
//! channel, one JSON object per line each way; its hand-in is committed and checked from the station's own Git.

use super::process::{Env, Runner, Temp, env, git_path, literal, profile};
use super::{Assignment, Lease, Result, active, directory_id, exists, oid, plain, trim_text};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::fd::AsRawFd,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

const AUTHOR: &[(&str, &str)] = &[
    ("GIT_AUTHOR_NAME", "Chipolata cook"),
    ("GIT_AUTHOR_EMAIL", "cook@jstack.invalid"),
    ("GIT_COMMITTER_NAME", "Chipolata cook"),
    ("GIT_COMMITTER_EMAIL", "cook@jstack.invalid"),
];
/// How much of the baseline's output the model sees: its end, where a failure usually shows.
const TAIL: usize = 2000;

/// Descriptors 5 (to jstack) and 6 (from jstack). Each request carries an ID unique within the allocation, and the
/// cook waits for the answer naming it before going on.
pub(super) struct Channel {
    out: File,
    input: File,
    buffer: Vec<u8>,
    sent: u64,
}

impl Channel {
    pub fn new(out: File, input: File) -> Self {
        Self {
            out,
            input,
            buffer: Vec::new(),
            sent: 0,
        }
    }

    /// jstack's answer, or None once jstack has closed the channel. A request ID in `fields` is kept; otherwise the
    /// channel numbers the request.
    pub(super) fn ask(
        &mut self,
        verb: &str,
        mut fields: Value,
        cancelled: &AtomicBool,
    ) -> Result<Option<Value>> {
        let request = match fields["request"].as_str() {
            Some(id) => id.to_owned(),
            None => {
                self.sent += 1;
                format!("r{}", self.sent)
            }
        };
        fields["request"] = json!(request);
        fields["verb"] = json!(verb);
        let mut line = serde_json::to_vec(&fields)?;
        line.push(b'\n');
        match self.out.write_all(&line) {
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => return Ok(None),
            other => other?,
        }
        loop {
            if let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
                let answer: Value = serde_json::from_slice(&self.buffer[..end])?;
                self.buffer.drain(..=end);
                if answer["request"] != request.as_str() {
                    return Err(format!(
                        "jstack's card channel answer does not name request {request}"
                    )
                    .into());
                }
                return Ok(Some(answer));
            }
            if self.buffer.len() > 1 << 20 {
                return Err("A card channel answer exceeds 1 MiB".into());
            }
            active(cancelled)?;
            let mut event = libc::pollfd {
                fd: self.input.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            if unsafe { libc::poll(&mut event, 1, 100) } < 0 {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error.into());
                }
                continue;
            }
            if event.revents == 0 {
                continue;
            }
            let mut chunk = [0; 4096];
            match self.input.read(&mut chunk) {
                Ok(0) => return Ok(None),
                Ok(n) => self.buffer.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => (),
                Err(e) => return Err(e.into()),
            }
        }
    }
}

#[derive(Deserialize)]
struct Baseline {
    outcome: String,
    status: Option<i64>,
    #[serde(default)]
    output: String,
}

pub(super) struct Station {
    pub path: PathBuf,
    /// The station directory and its `.git` directory, as launched.
    pub identity: [(u64, u64); 2],
    pub allocation_base: String,
    pub assignment: Assignment,
    pub channel: Channel,
}

impl Station {
    pub fn branch(&self) -> String {
        format!("refs/heads/slice/{}", self.assignment.slice)
    }

    /// Waits, with no timeout of its own, for jstack to confirm the launch. Returns the baseline for the model's task.
    pub fn ready(&mut self) -> Result<String> {
        let allocation = self.assignment.allocation_id.clone();
        let answer = self
            .channel
            .ask(
                "ready",
                json!({"allocation": allocation}),
                &AtomicBool::new(false),
            )?
            .ok_or("jstack closed the card channel before the cook began")?;
        match answer["verb"].as_str() {
            Some("go") => {
                let baseline: Baseline = serde_json::from_value(answer["baseline"].clone())?;
                let output = baseline.output.trim_end();
                let mut start = output.len().saturating_sub(TAIL);
                while !output.is_char_boundary(start) {
                    start += 1;
                }
                let status = baseline.status.map_or("none".into(), |s| s.to_string());
                Ok(format!(
                    "Baseline: before your work, the assigned check on the base commit gave {} (status {status}). The end of its output:\n```\n{}\n```",
                    baseline.outcome,
                    &output[start..]
                ))
            }
            Some("stop") => Err(format!(
                "jstack stopped the cook before it began: {}",
                answer["reason"].as_str().unwrap_or("no reason given")
            )
            .into()),
            _ => Err("jstack answered ready with neither go nor stop".into()),
        }
    }

    pub fn lease(&mut self, cancelled: &AtomicBool) -> Result<Lease> {
        let Some(answer) = self.channel.ask("lease", json!({}), cancelled)? else {
            return Ok(Lease::Lost);
        };
        if answer["verb"] != "lease" || !answer["held"].is_boolean() {
            return Err("jstack's lease answer is malformed".into());
        }
        Ok(if answer["held"] != true {
            Lease::Lost
        } else if answer["park"].is_null() {
            Lease::Held
        } else {
            Lease::Park
        })
    }

    pub fn suggest(
        &mut self,
        text: &str,
        paths: &[String],
        cancelled: &AtomicBool,
    ) -> Result<Value> {
        self.channel
            .ask("suggest", json!({"text": text, "paths": paths}), cancelled)?
            .ok_or_else(|| "jstack closed the card channel; the suggestion was not sent".into())
    }

    /// Names the parked commit. The commit is saved either way: jstack's answer only acknowledges it.
    pub fn parked(&mut self, commit: &str, cancelled: &AtomicBool) -> Result<()> {
        self.channel
            .ask("parked", json!({"commit": commit}), cancelled)?;
        Ok(())
    }
}

pub(super) fn unchanged(path: &Path, identity: [(u64, u64); 2]) -> Result<()> {
    if [directory_id(path)?, directory_id(&path.join(".git"))?] != identity {
        return Err("The station or its Git directory changed".into());
    }
    Ok(())
}

/// Git with a cleared environment, confined to executing itself, reading the station, and writing `scratch` and
/// `writes`: a station's own filters or helpers cannot run. `execs` adds what else may run, the station gate alone.
fn confined(
    git: &Path,
    station: &Path,
    scratch: &Path,
    writes: &[&Path],
    execs: &[String],
) -> Result<(Env, String)> {
    let developer = git
        .parent()
        .and_then(Path::parent)
        .ok_or("Native Git has no developer directory")?;
    let mut reads = vec![station, developer, scratch];
    reads.extend_from_slice(writes);
    let mut written = vec![scratch];
    written.extend_from_slice(writes);
    let mut executables = vec![literal(git)?];
    executables.extend_from_slice(execs);
    Ok((
        env(git, scratch, scratch, None)?,
        profile(&reads, &written, &executables)?,
    ))
}

/// jstack's station gate is the station's own pre-commit hook, which jstack writes for each allocation, and no Git
/// configuration may point the hooks elsewhere. A station without it is refused, so no cook commit skips the gate.
pub(super) fn gated(station: &Path) -> Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let hook = station.join(".git/hooks/pre-commit");
    let meta = fs::symlink_metadata(&hook)
        .map_err(|_| "The station has no jstack gate at .git/hooks/pre-commit")?;
    if !meta.file_type().is_file() || meta.permissions().mode() & 0o111 == 0 {
        return Err("The station's jstack gate is not an executable file".into());
    }
    if String::from_utf8_lossy(&plain(&station.join(".git/config"))?)
        .to_ascii_lowercase()
        .contains("hookspath")
    {
        return Err(
            "The station's Git configuration points its hooks away from jstack's gate".into(),
        );
    }
    Ok(hook)
}

fn head(runner: &Runner<'_>, git: &Path, station: &Path) -> Result<String> {
    let head = runner.git(
        station,
        git,
        &["rev-parse", "--verify", "HEAD^{commit}"],
        None,
    )?;
    let head = trim_text(&head)?;
    if !oid(head) {
        return Err("The station HEAD is not a commit".into());
    }
    Ok(head.to_owned())
}

fn on_branch(station: &Path, branch: &str) -> Result<()> {
    if trim_text(&plain(&station.join(".git/HEAD"))?)? != format!("ref: {branch}") {
        return Err(format!("The station is not on {branch}").into());
    }
    Ok(())
}

pub(super) fn verify_head(
    git: &Path,
    station: &Path,
    branch: &str,
    expected: &str,
    cancelled: &AtomicBool,
) -> Result<()> {
    on_branch(station, branch)?;
    let scratch = Temp::new(Path::new("/private/tmp"), "chipolata-station-")?;
    let (vars, profile) = confined(git, station, &scratch.0, &[], &[])?;
    let runner = Runner {
        sandbox: Some(&profile),
        env: &vars,
        cancelled,
    };
    if head(&runner, git, station)? != expected {
        return Err("The station HEAD is not the approved commit".into());
    }
    Ok(())
}

pub(super) fn verify_scope(
    git: &Path,
    station: &Path,
    base: &str,
    commit: &str,
    owns: &[String],
    cancelled: &AtomicBool,
) -> Result<()> {
    let scratch = Temp::new(Path::new("/private/tmp"), "chipolata-station-")?;
    let (vars, profile) = confined(git, station, &scratch.0, &[], &[])?;
    let runner = Runner {
        sandbox: Some(&profile),
        env: &vars,
        cancelled,
    };
    let changed = runner.git(
        station,
        git,
        &[
            "diff-tree",
            "--no-commit-id",
            "-r",
            "--no-renames",
            "--ignore-submodules=none",
            "--name-only",
            "-z",
            base,
            commit,
            "--",
        ],
        None,
    )?;
    let paths = changed_paths(&changed)?;
    if paths.is_empty() {
        return Err("The station has no changes to hand in".into());
    }
    require_owned_paths(&paths, owns)
}

fn changed_paths(diff: &[u8]) -> Result<Vec<&str>> {
    Ok(diff
        .split(|b| *b == 0)
        .filter(|path| !path.is_empty())
        .map(std::str::from_utf8)
        .collect::<std::result::Result<Vec<_>, _>>()?)
}

fn require_owned_paths(paths: &[&str], owns: &[String]) -> Result<()> {
    let outside: Vec<_> = paths
        .iter()
        .filter(|path| !owns.iter().any(|own| Path::new(path).starts_with(own)))
        .copied()
        .collect();
    if !outside.is_empty() {
        return Err(format!(
            "The hand-in changes paths its brief does not own: {}",
            outside.join(", ")
        )
        .into());
    }
    Ok(())
}

/// A review station: HEAD is the candidate and its worktree, untracked files included, matches it.
pub(super) fn candidate(
    git: &Path,
    station: &Path,
    candidate: &str,
    cancelled: &AtomicBool,
) -> Result<()> {
    let scratch = Temp::new(Path::new("/private/tmp"), "chipolata-station-")?;
    let (mut vars, profile) = confined(git, station, &scratch.0, &[], &[])?;
    // The station is read-only: status must not try to refresh its index.
    vars.insert("GIT_OPTIONAL_LOCKS".into(), "0".into());
    let runner = Runner {
        sandbox: Some(&profile),
        env: &vars,
        cancelled,
    };
    if head(&runner, git, station)? != candidate {
        return Err("The review station HEAD is not the candidate".into());
    }
    let status = runner.git(
        station,
        git,
        &["status", "--porcelain", "--untracked-files=all"],
        None,
    )?;
    if !status.is_empty() {
        return Err("The review station's worktree is not clean".into());
    }
    Ok(())
}

struct Remove(PathBuf);
impl Drop for Remove {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// The standalone gate: on the slice branch at `base`, with no merge, rebase or cherry-pick under way, every change
/// (modified, deleted and untracked, honouring .gitignore) is committed on `base` as the fixed cook author, by a
/// plain `git commit` that runs the station's jstack gate. With `owns`, a change outside the brief's owned paths (a
/// folder owns everything under it) refuses the commit first. Returns None when nothing changed. The station's index
/// changes only once the branch has the commit.
pub(super) fn commit(
    git: &Path,
    station: &Path,
    branch: &str,
    base: &str,
    owns: Option<&[String]>,
    message: &str,
    cancelled: &AtomicBool,
) -> Result<Option<String>> {
    active(cancelled)?;
    on_branch(station, branch)?;
    let admin = station.join(".git");
    let hook = gated(station)?;
    for file in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-apply",
        "rebase-merge",
        "sequencer",
    ] {
        if exists(&admin.join(file))? {
            return Err(format!("Unsupported station Git state: {file}").into());
        }
    }
    let scratch = Temp::new(Path::new("/private/tmp"), "chipolata-station-")?;
    // The gate runs under the same sandbox, so it may run the shell and Git and nothing the station supplies.
    let execs = [
        literal(&hook)?,
        literal(Path::new("/bin/sh"))?,
        literal(Path::new("/bin/bash"))?,
        literal(Path::new("/bin/dash"))?,
    ];
    let (mut vars, profile) = confined(git, station, &scratch.0, &[&admin], &execs)?;
    let index = admin.join(format!("chipolata-index-{}", super::evidence::uuid()?));
    let _index = Remove(index.clone());
    if exists(&admin.join("index"))? {
        fs::copy(admin.join("index"), &index)?;
    }
    vars.insert("GIT_INDEX_FILE".into(), index.as_os_str().into());
    for (key, value) in AUTHOR {
        vars.insert(key.into(), value.into());
    }
    let runner = Runner {
        sandbox: Some(&profile),
        env: &vars,
        cancelled,
    };
    if head(&runner, git, station)? != base {
        return Err("The station HEAD is not the approved commit".into());
    }
    runner.git(station, git, &["add", "-A"], None)?;
    let changed = runner.git(
        station,
        git,
        &[
            "diff",
            "--cached",
            "--no-renames",
            "--name-only",
            "-z",
            base,
            "--",
        ],
        None,
    )?;
    let paths = changed_paths(&changed)?;
    if paths.is_empty() {
        return Ok(None);
    }
    if let Some(owns) = owns {
        require_owned_paths(&paths, owns)?;
    }
    // Every other Git call here runs with hooks off; this one turns them on at the station's gate, the later setting.
    let hooks = format!("core.hooksPath={}", git_path(&admin.join("hooks"))?);
    runner
        .git(
            station,
            git,
            &[
                "-c",
                &hooks,
                "-c",
                "commit.gpgSign=false",
                "commit",
                "--quiet",
                "--no-edit",
                "-m",
                message,
            ],
            None,
        )
        .map_err(|e| format!("The station gate refused the commit: {e}"))?;
    let made = head(&runner, git, station)?;
    let parent = runner.git(station, git, &["rev-parse", &format!("{made}^")], None)?;
    if trim_text(&parent)? != base {
        return Err("The station commit is not on the approved commit".into());
    }
    fs::rename(&index, admin.join("index"))?;
    Ok(Some(made))
}

/// A clean exact checkout of `commit` in a fresh temporary directory, read from the station's own object store with
/// no attributes, so the check sees the committed bytes and nothing uncommitted.
pub(super) fn exact(
    git: &Path,
    station: &Path,
    commit: &str,
    cancelled: &AtomicBool,
) -> Result<Temp> {
    let checkout = Temp::new(Path::new("/private/tmp"), "chipolata-plate-")?;
    let scratch = Temp::new(Path::new("/private/tmp"), "chipolata-objects-")?;
    let (mut vars, profile) = confined(git, station, &scratch.0, &[&checkout.0], &[])?;
    vars.insert(
        "GIT_INDEX_FILE".into(),
        scratch.0.join("index").into_os_string(),
    );
    let runner = Runner {
        sandbox: Some(&profile),
        env: &vars,
        cancelled,
    };
    runner.git(station, git, &["read-tree", commit], None)?;
    let empty = runner.git(
        station,
        git,
        &["hash-object", "-t", "tree", "--stdin"],
        Some(b""),
    )?;
    let attr = format!("--attr-source={}", trim_text(&empty)?);
    let prefix = format!("--prefix={}/", git_path(&checkout.0)?);
    runner.git(
        station,
        git,
        &[
            "-c",
            "core.protectHFS=true",
            "-c",
            "core.protectNTFS=true",
            &attr,
            "checkout-index",
            "--all",
            &prefix,
        ],
        None,
    )?;
    Ok(checkout)
}
