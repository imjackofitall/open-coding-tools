use super::{Assignment, NO_LINKS, Result, directory_id, regular, uuid_shape};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};

const MAX_RECORD: usize = 64 << 10;
const MAX_JOURNAL: usize = 32 << 20;
const MAX_OUTPUT: usize = (1 << 20) + 3;

#[derive(Debug, Deserialize)]
pub(crate) struct ChefNotice {
    pub key: String,
    pub text: String,
}

#[derive(Serialize, Deserialize)]
pub struct LogRef {
    #[serde(skip)]
    pub(crate) truncated: bool,
    pub id: String,
    pub bytes: usize,
}

fn log_text(bytes: &[u8], limit: usize) -> (std::borrow::Cow<'_, str>, bool) {
    fn prefix(text: &str, limit: usize) -> &str {
        let mut end = limit.min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        &text[..end]
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        let clipped = prefix(text, limit);
        return (clipped.into(), clipped.len() != text.len());
    }
    let mut text = String::with_capacity(bytes.len().min(limit));
    for chunk in bytes.utf8_chunks() {
        let valid = chunk.valid();
        let clipped = prefix(valid, limit - text.len());
        text.push_str(clipped);
        if clipped.len() != valid.len() {
            return (text.into(), true);
        }
        if !chunk.invalid().is_empty() {
            if limit - text.len() < '\u{fffd}'.len_utf8() {
                return (text.into(), true);
            }
            text.push('\u{fffd}');
        }
    }
    (text.into(), false)
}

pub(crate) fn uuid() -> Result<String> {
    let mut bytes = [0; 16];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    bytes[6] = (bytes[6] & 0xf) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let mut id = String::with_capacity(36);
    for (i, b) in bytes.into_iter().enumerate() {
        use std::fmt::Write;
        if [4, 6, 8, 10].contains(&i) {
            id.push('-');
        }
        write!(id, "{b:02x}")?;
    }
    Ok(id)
}

pub(super) fn sync_dir(path: &Path) -> Result<()> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | NO_LINKS)
        .open(path)?
        .sync_all()?;
    Ok(())
}

pub(super) fn ensure_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.mode(0o700);
    match builder.create(path) {
        Ok(()) => sync_dir(path.parent().ok_or("Directory needs a parent")?)?,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    directory_id(path)?;
    Ok(())
}

fn private_file(path: &Path) -> Result<File> {
    let file = regular(path)?;
    let stat = file.metadata()?;
    if stat.uid() != unsafe { libc::getuid() } || stat.mode() & 0o077 != 0 {
        return Err("Managed session evidence is not private".into());
    }
    Ok(file)
}

fn private_dir(path: &Path) -> Result<()> {
    directory_id(path)?;
    let stat = path.symlink_metadata()?;
    if stat.uid() != unsafe { libc::getuid() } || stat.mode() & 0o077 != 0 {
        return Err("Managed session directory is not private".into());
    }
    Ok(())
}

pub(crate) struct Journal {
    directory: PathBuf,
    file: File,
    pub id: String,
    seq: usize,
    size: usize,
    broken: bool,
    terminated: bool,
    pending: Option<String>,
    turn: bool,
    verified: bool,
    // An executive chef's journal: turns, tool calls and notification records, never a hand-in.
    chef: bool,
}

impl Journal {
    pub(super) fn open(
        home: &Path,
        workspace: &Path,
        assignment: &Assignment,
        grant: &str,
    ) -> Result<Self> {
        let directory = sessions(home, workspace)?;
        refuse_unresolved(&directory, workspace, assignment)?;
        Self::start(
            directory,
            workspace,
            grant,
            serde_json::to_value(assignment)?,
            false,
        )
    }

    /// Chiperus's session journal: the same version-1 records, in the same private folder, as a cook's.
    pub(crate) fn open_chef(home: &Path, kitchen: &Path, name: &str) -> Result<Self> {
        let directory = sessions(home, kitchen)?;
        Self::start(
            directory,
            kitchen,
            "executive-chef",
            json!({"kitchen":name}),
            true,
        )
    }

    /// The kitchen's executive chef session journals, newest first, each as its records after `ready`.
    fn chef_journals(home: &Path, kitchen: &Path) -> Result<Vec<Vec<Value>>> {
        let directory = sessions(home, kitchen)?;
        let mut journals = Vec::new();
        for entry in directory.read_dir()? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                journals.push((entry.metadata()?.modified()?, path));
            }
        }
        journals.sort_by(|a, b| b.cmp(a));
        let mut found = Vec::new();
        for (_, path) in journals {
            let mut lines = BufReader::new(private_file(&path)?).lines();
            let Some(Ok(first)) = lines.next() else {
                continue;
            };
            let ready: Value = serde_json::from_str(&first).unwrap_or_default();
            if ready["grant"] != "executive-chef" || ready["workspace"] != json!(kitchen) {
                continue;
            }
            let mut records = Vec::new();
            for line in lines {
                records.push(serde_json::from_str(&line?).unwrap_or_default());
            }
            found.push(records);
        }
        Ok(found)
    }

    /// The latest checkpoint and host notices not acknowledged by a pane.
    pub(crate) fn chef_state(
        home: &Path,
        kitchen: &Path,
    ) -> Result<(Option<Value>, Vec<ChefNotice>)> {
        let journals = Self::chef_journals(home, kitchen)?;
        let shown: HashSet<_> = journals
            .iter()
            .flatten()
            .filter(|r| r["type"] == "notices-shown")
            .filter_map(|r| r["keys"].as_array())
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let pending = journals
            .iter()
            .rev()
            .flatten()
            .filter(|r| r["type"] == "notification" && r["host"] == true)
            .filter(|r| !r["key"].as_str().is_some_and(|key| shown.contains(key)))
            .map(ChefNotice::deserialize)
            .collect::<std::result::Result<_, _>>()?;
        let place = journals
            .into_iter()
            .find_map(|records| records.into_iter().rev().find(|r| r["type"] == "place"));
        Ok((place, pending))
    }

    /// The notification any of the kitchen's executive chef sessions wrote under `key`, so a question or a report
    /// about one record reaches the chef once, across restarts.
    pub(crate) fn chef_notification(
        home: &Path,
        kitchen: &Path,
        key: &str,
    ) -> Result<Option<Value>> {
        Ok(Self::chef_journals(home, kitchen)?
            .into_iter()
            .flatten()
            .find(|r| r["type"] == "notification" && r["key"] == key))
    }

    fn start(
        directory: PathBuf,
        workspace: &Path,
        grant: &str,
        assignment: Value,
        chef: bool,
    ) -> Result<Self> {
        let id = uuid()?;
        let file = OpenOptions::new()
            .append(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(NO_LINKS)
            .open(directory.join(format!("{id}.jsonl")))?;
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let mut journal = Self {
            directory,
            file,
            id,
            seq: 0,
            size: 0,
            broken: false,
            terminated: false,
            pending: None,
            turn: false,
            verified: false,
            chef,
        };
        journal.record(
            json!({"type":"ready", "workspace":workspace, "grant":grant, "assignment":assignment}),
        )?;
        sync_dir(&journal.directory)?;
        Ok(journal)
    }

    #[cfg(test)]
    pub(crate) fn directory(&self) -> &Path {
        &self.directory
    }

    pub(crate) fn in_turn(&self) -> bool {
        self.turn
    }

    pub(super) fn verified(&self) -> bool {
        self.verified && !self.turn && self.pending.is_none()
    }

    pub(crate) fn record(&mut self, mut event: Value) -> Result<()> {
        let kind = event["type"]
            .as_str()
            .ok_or("Journal event requires a type")?
            .to_owned();
        let object = event
            .as_object_mut()
            .ok_or("Journal event must be an object")?;
        let fields: &[&str] = if self.chef {
            match kind.as_str() {
                "ready" if self.seq == 0 => &["workspace", "grant", "assignment"],
                "prompt" if !self.turn => &["text"],
                "text" if self.turn => &["text"],
                "tool" if self.turn => &["name", "success", "code", "reason", "next"],
                "usage" if self.turn => &[
                    "contextTokens",
                    "totalTokens",
                    "contextWindow",
                    "apiPriceMicrousd",
                ],
                "notification" => &["kind", "card", "text", "key", "host"],
                "notices-shown" => &["keys"],
                "outcome" if self.turn => &["status", "code"],
                "termination" => &["status", "code"],
                // Commit the held landings and the event cursor together, before handling the next event.
                "place" => &["epoch", "last", "held"],
                _ => {
                    return Err(format!("Invalid executive chef journal transition: {kind}").into());
                }
            }
        } else {
            match kind.as_str() {
                "ready" if self.seq == 0 => &["workspace", "grant", "assignment"][..],
                "prompt" if !self.turn => &["text"],
                "text" if self.turn => &["text"],
                "tool" if self.turn || self.pending.is_some() => &[
                    "name", "path", "success", "status", "code", "check", "log", "reason", "next",
                ],
                "usage" if self.turn => &[
                    "contextTokens",
                    "totalTokens",
                    "contextWindow",
                    "apiPriceMicrousd",
                ],
                "command-start" if self.turn => &["name"],
                "outcome" if self.turn && self.pending.is_none() => {
                    &["status", "code", "verification"]
                }
                "mutation-start" if self.pending.is_none() && (self.turn || self.verified) => {
                    &["id", "name", "path"]
                }
                "mutation-end"
                    if self.pending.as_deref() == object.get("id").and_then(Value::as_str)
                        && self.pending.is_some() =>
                {
                    &["id", "status"]
                }
                "plate_ready" if self.verified && self.pending.is_some() => {
                    &["assignment", "commit", "evidence"]
                }
                "termination"
                    if object.get("status").and_then(Value::as_str) != Some("completed")
                        || self.verified() =>
                {
                    &["status", "code"]
                }
                _ => return Err(format!("Invalid managed journal transition: {kind}").into()),
            }
        };
        if self.broken
            || self.terminated
            || object
                .keys()
                .any(|key| key != "type" && !fields.contains(&key.as_str()))
        {
            return Err("Invalid managed journal fields or journal is no longer writable".into());
        }
        let id = object.get("id").and_then(Value::as_str).map(str::to_owned);
        let status = object.get("status").and_then(Value::as_str);
        let verified = status == Some("completed")
            && object.get("verification").and_then(Value::as_str) == Some("passed");
        if kind == "prompt" && !object.get("text").is_some_and(Value::is_string) {
            return Err("Journal prompt requires text".into());
        }
        if kind == "mutation-start" && id.as_deref().is_none_or(|id| !uuid_shape(id)) {
            return Err("Managed mutation requires a UUID".into());
        }
        object.insert("version".into(), json!(1));
        object.insert("seq".into(), json!(self.seq + 1));
        object.insert("sessionId".into(), json!(self.id));
        let mut bytes = serde_json::to_vec(&event)?;
        bytes.push(b'\n');
        let reserve = usize::from(
            kind != "mutation-end" && (kind == "mutation-start" || self.pending.is_some()),
        ) * MAX_RECORD;
        if bytes.len() > MAX_RECORD || self.size + bytes.len() + reserve > MAX_JOURNAL {
            return Err("Managed journal record or journal is too large".into());
        }
        if let Err(error) = self
            .file
            .write_all(&bytes)
            .and_then(|()| self.file.sync_all())
        {
            self.broken = true;
            return Err(error.into());
        }
        self.seq += 1;
        self.size += bytes.len();
        match kind.as_str() {
            "prompt" => {
                self.turn = true;
                self.verified = false;
            }
            "outcome" => {
                self.turn = false;
                self.verified = verified;
            }
            "mutation-start" => self.pending = id,
            "mutation-end" => self.pending = None,
            "termination" => self.terminated = true,
            _ => (),
        }
        Ok(())
    }

    fn log_dir(&self) -> PathBuf {
        self.directory.join(format!("{}.logs", self.id))
    }

    pub(super) fn spill(&self, stdout: &[u8], stderr: &[u8]) -> Result<LogRef> {
        let (stdout, stdout_truncated) = log_text(stdout, MAX_OUTPUT);
        let (stderr, stderr_truncated) = log_text(stderr, MAX_OUTPUT - stdout.len());
        let bytes = stdout.len() + stderr.len();
        let dir = self.log_dir();
        ensure_dir(&dir)?;
        private_dir(&dir)?;
        if dir.read_dir()?.take(64).count() == 64 {
            return Err("This session has retained 64 check logs".into());
        }
        let id = uuid()?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(NO_LINKS)
            .open(dir.join(format!("{id}.json")))?;
        serde_json::to_writer(&mut file, &json!({"stdout":stdout,"stderr":stderr}))?;
        file.sync_all()?;
        sync_dir(&dir)?;
        sync_dir(&self.directory)?;
        Ok(LogRef {
            id,
            bytes,
            truncated: stdout_truncated || stderr_truncated,
        })
    }

    pub(super) fn read_log(
        &self,
        id: &str,
        stream: &str,
        first: usize,
        last: usize,
    ) -> Result<Value> {
        if !uuid_shape(id)
            || !matches!(stream, "stdout" | "stderr")
            || first == 0
            || last < first
            || last - first >= 80
        {
            return Err("Read up to 80 inclusive lines from a check log in this session".into());
        }
        let dir = self.log_dir();
        private_dir(&dir)?;
        let file = private_file(&dir.join(format!("{id}.json")))?;
        if file.metadata()?.len() > (MAX_OUTPUT * 6 + 28) as u64 {
            return Err("Check log exceeds the approved limit".into());
        }
        let record: Value = serde_json::from_reader(file)?;
        let text = record[stream]
            .as_str()
            .ok_or("Check log has no such stream")?;
        let mut remaining = 3000usize;
        let mut lines = Vec::new();
        for line in text.split('\n').skip(first - 1).take(last - first + 1) {
            if remaining == 0 {
                break;
            }
            let mut clean = String::new();
            for c in line.chars().filter(|c| !c.is_control() || *c == '\t') {
                if clean.len() + c.len_utf8() > remaining {
                    clean.push('…');
                    break;
                }
                clean.push(c);
            }
            remaining = remaining.saturating_sub(clean.len() + 1);
            lines.push(clean);
        }
        Ok(
            json!({"id":id,"stream":stream,"first":first,"lines":lines,"total":text.split('\n').count()}),
        )
    }
}

impl Drop for Journal {
    fn drop(&mut self) {
        if !self.terminated && !self.broken {
            let status = if self.chef { "closed" } else { "blocked" };
            let _ = self.record(json!({"type":"termination", "status":status}));
        }
    }
}

/// The private session folder under `home`, which must sit outside the workspace on private, unlinked parents.
fn sessions(home: &Path, workspace: &Path) -> Result<PathBuf> {
    let directory = home.join(".chipolata-sessions");
    if workspace.starts_with(&directory) || directory.starts_with(workspace) {
        return Err("Managed evidence must be outside the station".into());
    }
    let uid = unsafe { libc::getuid() };
    for parent in home.ancestors() {
        let stat = parent.symlink_metadata()?;
        if !stat.is_dir()
            || ![uid, 0].contains(&stat.uid())
            || (stat.mode() & 0o022 != 0 && !(stat.uid() == 0 && stat.mode() & 0o1000 != 0))
        {
            return Err("Managed session storage needs private, unlinked parents".into());
        }
    }
    ensure_dir(&directory)?;
    private_dir(&directory)?;
    Ok(directory)
}

// The launcher never replays a previous mutation, even if publication failed before a pass appeared.
fn refuse_unresolved(directory: &Path, workspace: &Path, assignment: &Assignment) -> Result<()> {
    let assigned = serde_json::to_value(assignment)?;
    for entry in directory.read_dir()? {
        let path = entry?.path();
        let Some(id) = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|id| uuid_shape(id))
        else {
            continue;
        };
        if path.extension().and_then(|ext| ext.to_str()) != Some("jsonl") {
            continue;
        }
        let mut input = BufReader::new(private_file(&path)?);
        let mut bytes = Vec::new();
        if (&mut input)
            .take(MAX_RECORD as u64)
            .read_until(b'\n', &mut bytes)?
            == 0
        {
            continue;
        }
        let Ok(ready) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if ready["assignment"] != assigned || ready["workspace"].as_str() != workspace.to_str() {
            continue;
        }
        if !bytes.ends_with(b"\n")
            || ready["type"] != "ready"
            || ready["seq"] != 1
            || ready["version"] != 1
            || ready["sessionId"] != id
        {
            return Err("Previous station journal has an invalid ready record".into());
        }
        let mut size = bytes.len();
        let mut seq = 1;
        let mut pending = None;
        loop {
            bytes.clear();
            if (&mut input)
                .take(MAX_RECORD as u64)
                .read_until(b'\n', &mut bytes)?
                == 0
            {
                break;
            }
            seq += 1;
            size += bytes.len();
            if !bytes.ends_with(b"\n") || size > MAX_JOURNAL {
                return Err(
                    "Previous station journal is incomplete; inspect it before retrying".into(),
                );
            }
            let event: Value = serde_json::from_slice(&bytes)?;
            if event["seq"].as_u64() != Some(seq)
                || event["sessionId"] != id
                || event["version"] != 1
            {
                return Err(
                    "Previous station journal is invalid; inspect it before retrying".into(),
                );
            }
            match event["type"].as_str() {
                Some("mutation-start") if pending.is_none() => {
                    let id = event["id"]
                        .as_str()
                        .filter(|id| uuid_shape(id))
                        .ok_or("Invalid previous station mutation ID")?;
                    pending = Some(id.to_owned());
                }
                Some("mutation-end")
                    if pending.is_some() && pending.as_deref() == event["id"].as_str() =>
                {
                    pending = None
                }
                Some("mutation-start" | "mutation-end") => {
                    return Err("Previous station mutation evidence is invalid".into());
                }
                Some("plate_ready") => {
                    return Err(
                        "This allocation already has hand-in evidence; ask jstack to reconcile it"
                            .into(),
                    );
                }
                _ => (),
            }
        }
        if pending.is_some() {
            return Err(format!("Session {id} stopped during a workspace operation; inspect it before retrying. Nothing was replayed.").into());
        }
    }
    Ok(())
}

pub(super) fn publish(
    path: &Path,
    payload: &Value,
    admit: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let directory = path.parent().ok_or("Pass needs a parent directory")?;
    let temp = directory.join(format!(".hand-in-{}", uuid()?));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(NO_LINKS)
        .open(&temp)?;
    let result = (|| -> Result<()> {
        serde_json::to_writer(&mut file, payload)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        admit()?;
        fs::hard_link(&temp, path)?;
        Ok(())
    })();
    let remove = fs::remove_file(&temp);
    result?;
    remove?;
    sync_dir(directory)
}
