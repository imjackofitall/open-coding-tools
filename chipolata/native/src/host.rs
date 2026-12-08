mod command;
mod diagnostic;
mod files;
mod worker;

pub use command::{
    CargoToolchain, check_profile, check_uses_cargo, run_argv, run_check, run_check_stream,
    run_confined_shell, verify_argv,
};
pub use files::{Edit, Excerpt, FileChange, LineRange, RangeEdit};
pub use worker::{DirectoryEntry, DirectoryListing, file_worker};

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

const LIMIT: usize = 1024 * 1024;
const RULE_LIMIT: usize = 8192;
const FILE_NEXT: &str = "Use a regular, non-protected path inside the current workspace grant.";
const RULE_NEXT: &str = "Ask the workspace owner to fix the rule file before retrying.";
const SKILL_ROOT: &str = ".agents/skills";
pub const DEV_GUIDANCE: &str = "\
Read the request, affected code, callers and project rules before editing. Fix the cause with the smallest complete change. \
Reuse the project or standard library before adding anything. Delete code made redundant. YAGNI: no speculative options, abstractions or dependencies. Keep validation and finish affected callers.\n\
For behaviour changes use one caller-visible regression at a time. Use an expected result from the requirement, real project code and the existing runner. \
When your grant allows it, run the test before the fix and confirm the intended failure, not a setup error. Make the smallest fix, rerun after the final edit, and simplify only while green. \
Don't add tests for copy edits or unchanged behaviour. Don't change an assertion to hide a failure. If the scope excludes a required edit or check, say exactly what is blocked.\n\
When steered, reconcile the remaining work and inspect current files before writing. Don't repeat confirmed writes. \
At finish distinguish saved work from proposals, and what was verified from what is unverified. Leave host-run results to the host.";
pub type Result<T, E = Refusal> = std::result::Result<T, E>;
type Authority = dyn Fn() -> crate::Result<Box<dyn Send>> + Send + Sync;

#[derive(Debug, Clone, Serialize)]
pub struct Refusal {
    pub kind: &'static str,
    pub code: &'static str,
    pub reason: String,
    pub next: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence: Option<Excerpt>,
}

impl Refusal {
    pub fn new(code: &'static str, reason: impl Into<String>, next: &'static str) -> Self {
        Self {
            kind: "refusal",
            code,
            reason: reason.into(),
            next,
            evidence: None,
        }
    }

    fn evidence(mut self, evidence: Excerpt) -> Self {
        self.evidence = Some(evidence);
        self
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.reason, self.next)
    }
}

impl std::error::Error for Refusal {}

fn file_error(err: impl fmt::Display) -> Refusal {
    Refusal::new("file-unavailable", err.to_string(), FILE_NEXT)
}

fn workspace_error(err: impl fmt::Display) -> Refusal {
    Refusal::new(
        "workspace-unavailable",
        err.to_string(),
        "Choose a supported workspace or request a current jstack grant.",
    )
}

#[derive(Debug, Serialize)]
pub struct ProjectRule {
    pub source: String,
    pub scope: String,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct SkillMetadata {
    pub name: String,
    pub description: String,
}

struct Scope {
    path: String,
    subtree: bool,
}

enum Grant {
    Read,
    Propose(Vec<Scope>),
    Managed(Vec<Scope>, Box<Authority>),
}

pub struct Host {
    root: PathBuf,
    executable: PathBuf,
    grant: Grant,
    views: HashMap<String, files::View>,
    tag: u64,
}

pub fn proposal_scope(scope: &[String]) -> Result<Vec<String>> {
    let mut scope = scope.to_vec();
    scope.sort_unstable();
    scope.dedup();
    for entry in &scope {
        validate_proposal_path(entry.strip_suffix('/').unwrap_or(entry))?;
    }
    Ok(scope)
}

pub fn validate_proposal_path(path: &str) -> Result<()> {
    validate_relative(path, true)
}

pub fn require_visible_tree(
    root: &Path,
    paths: impl IntoIterator<Item = impl AsRef<str>>,
) -> Result<()> {
    if protected(root) {
        return Err(file_error("Protected paths cannot be workspaces"));
    }
    for entry in paths {
        validate_at(root, entry.as_ref(), false)?;
    }
    Ok(())
}

fn secret(part: &str) -> bool {
    let lower = part.to_ascii_lowercase();
    lower.ends_with(".git")
        || lower.ends_with(".pem")
        || lower.ends_with(".p12")
        || lower.ends_with(".key")
        || lower.starts_with(".env.")
        || matches!(
            lower.as_str(),
            ".env"
                | ".omp"
                | ".claude"
                | ".codex"
                | ".chipolata"
                | ".chipolata-codex"
                | ".chipolata-sessions"
                | ".chipolata-reviews"
                | ".ssh"
                | ".aws"
                | ".gnupg"
                | ".netrc"
                | ".npmrc"
        )
}

fn protected(path: &Path) -> bool {
    let mut previous = "";
    for part in path.iter().filter_map(|part| part.to_str()) {
        if secret(part)
            || (previous.eq_ignore_ascii_case(".scratch")
                && part.eq_ignore_ascii_case("orchestration"))
            || (previous.eq_ignore_ascii_case(".cargo")
                && (part.eq_ignore_ascii_case("credentials")
                    || part.eq_ignore_ascii_case("credentials.toml")))
        {
            return true;
        }
        previous = part;
    }
    false
}

fn validate_relative(relative: &str, write: bool) -> Result<()> {
    if relative.len() > 4096
        || relative.bytes().any(|b| b == b'\\' || b.is_ascii_control())
        || relative.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || part.eq_ignore_ascii_case(".stations")
                || (write
                    && matches!(
                        part.to_ascii_lowercase().as_str(),
                        "agents.md" | ".agents" | "kitchen.config" | "worker.md"
                    ))
        })
        || protected(Path::new(relative))
    {
        return Err(file_error(format!(
            "Protected or invalid workspace path: {relative}"
        )));
    }
    Ok(())
}

fn validate_at(root: &Path, relative: &str, write: bool) -> Result<()> {
    validate_relative(relative, write)?;
    if protected(&root.join(relative)) {
        return Err(file_error(format!(
            "Protected or invalid workspace path: {relative}"
        )));
    }
    Ok(())
}

pub(crate) fn canonical_root(root: &Path) -> Result<PathBuf> {
    let root = fs::canonicalize(root).map_err(workspace_error)?;
    if root == Path::new("/")
        || protected(&root)
        || !root.is_dir()
        || root.to_str().is_none()
        || root.to_string_lossy().bytes().any(|b| b.is_ascii_control())
    {
        return Err(workspace_error(
            "The workspace must be a real, non-protected directory, not the filesystem root",
        ));
    }
    Ok(root)
}

fn exact_path(root: &Path, relative: &str, missing: bool) -> io::Result<Option<fs::Metadata>> {
    let mut at = root.to_path_buf();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        let parent = at.as_path();
        let file = parent.join(part);
        let stat = match fs::symlink_metadata(&file) {
            Err(err) if missing && err.kind() == io::ErrorKind::NotFound => return Ok(None),
            other => other?,
        };
        if stat.file_type().is_symlink() || (parts.peek().is_some() && !stat.is_dir()) {
            return Err(io::Error::other(format!(
                "Invalid or linked path: {relative}"
            )));
        }
        let mut exact = false;
        for entry in fs::read_dir(parent)? {
            if entry?.file_name() == part {
                exact = true;
                break;
            }
        }
        if !exact {
            return Err(io::Error::other(format!(
                "Aliased workspace path: {relative}"
            )));
        }
        if parts.peek().is_none() {
            return Ok(Some(stat));
        }
        at = file;
    }
    unreachable!()
}

fn reject_hard_links(
    dir: &Path,
    omit: &Path,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<()> {
    let mut dirs = vec![dir.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).map_err(workspace_error)? {
            if cancel.load(std::sync::atomic::Ordering::Acquire) {
                return Err(command::cancelled());
            }
            let entry = entry.map_err(workspace_error)?;
            let path = entry.path();
            if path == omit || protected(&path) {
                continue;
            }
            let meta = fs::symlink_metadata(&path).map_err(workspace_error)?;
            if meta.is_dir() {
                dirs.push(path);
            } else if meta.is_file() && meta.nlink() != 1 {
                return Err(Refusal::new(
                    "workspace-hard-link",
                    format!("Hard-linked file in workspace: {}", path.display()),
                    "Use a private copy of the workspace with independent files.",
                ));
            }
        }
    }
    Ok(())
}

impl Host {
    pub fn read_only(root: &Path) -> Result<Self> {
        Self::open(root, Grant::Read)
    }

    pub fn proposal(root: &Path, scope: &[String]) -> Result<Self> {
        let paths = proposal_scope(scope)?
            .into_iter()
            .map(|entry| Scope {
                subtree: entry.ends_with('/'),
                path: entry.trim_end_matches('/').into(),
            })
            .collect();
        Self::open(root, Grant::Propose(paths))
    }

    pub fn managed(
        root: &Path,
        scope: &[String],
        authorise: impl Fn() -> crate::Result<Box<dyn Send>> + Send + Sync + 'static,
    ) -> Result<Self> {
        let canonical = canonical_root(root)?;
        if canonical != root {
            return Err(workspace_error(
                "The assigned workspace must be an unlinked directory",
            ));
        }
        let root = canonical;
        let _guard = authorise().map_err(authority_error)?;
        if scope.is_empty() {
            return Err(workspace_error("The assigned brief has no owned paths"));
        }
        let mut paths = Vec::with_capacity(scope.len());
        for entry in scope {
            let path = entry
                .strip_prefix("./")
                .unwrap_or(entry)
                .trim_end_matches('/');
            validate_at(&root, path, true)?;
            let stat = exact_path(&root, path, true).map_err(workspace_error)?;
            let subtree = entry.ends_with('/') || stat.as_ref().is_some_and(fs::Metadata::is_dir);
            if stat.is_some_and(|stat| {
                if subtree {
                    !stat.is_dir()
                } else {
                    !stat.is_file()
                }
            }) {
                return Err(workspace_error(format!(
                    "Write scope must name a file or directory: {entry}"
                )));
            }
            paths.push(Scope {
                path: path.into(),
                subtree,
            });
        }
        Self::open(&root, Grant::Managed(paths, Box::new(authorise)))
    }

    fn open(root: &Path, grant: Grant) -> Result<Self> {
        if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            return Err(workspace_error(
                "Chipolata confinement requires Apple Silicon macOS",
            ));
        }
        let root = canonical_root(root)?;
        let executable = fs::canonicalize(std::env::current_exe().map_err(workspace_error)?)
            .map_err(workspace_error)?;
        if matches!(grant, Grant::Managed(..)) && executable.starts_with(&root) {
            return Err(workspace_error(
                "Install Chipolata outside its writable workspace",
            ));
        }
        reject_hard_links(&root, &root.join(".stations"), &command::NEVER_CANCEL)?;
        Ok(Self {
            root,
            executable,
            grant,
            views: HashMap::new(),
            tag: 0,
        })
    }

    fn access(&self) -> Result<Option<Box<dyn Send>>> {
        match &self.grant {
            Grant::Managed(_, authorise) => authorise().map(Some).map_err(authority_error),
            _ => Ok(None),
        }
    }

    fn target(&self, path: &str, propose: bool) -> Result<()> {
        let scope = match (&self.grant, propose) {
            (Grant::Propose(scope), true) | (Grant::Managed(scope, _), false) => scope,
            _ => {
                return Err(Refusal::new(
                    "read-only",
                    "This workspace grant cannot save this edit",
                    "Use an authorised managed edit or an approved proposal.",
                ));
            }
        };
        if !scope.iter().any(|s| {
            if s.subtree {
                path.strip_prefix(&s.path)
                    .is_some_and(|tail| tail.starts_with('/'))
            } else {
                path == s.path
            }
        }) {
            return Err(Refusal::new(
                "write-out-of-scope",
                "This path is outside the workspace write scope",
                "Use an authorised file or ask for an updated grant.",
            ));
        }
        validate_at(&self.root, path, true)
    }

    fn worker(
        &self,
        request: worker::Operation<&str, &[String]>,
        writes: &[&Path],
    ) -> Result<Vec<u8>> {
        let data = serde_json::to_vec(&worker::Request {
            root: &self.root,
            request,
        })
        .map_err(file_error)?;
        let cwd = self
            .executable
            .parent()
            .expect("canonical executable has a directory");
        let mut proc = command::launch(
            cwd,
            &command::file_profile(&self.executable, &self.root, writes)?,
            &self.executable,
            &["--native-file-worker"],
            None,
        )?;
        let result = command::capture(
            &mut proc,
            &data,
            Duration::from_secs(5),
            &command::NEVER_CANCEL,
            &mut |_, _| {},
        )?;
        match result.status {
            Some(0) => Ok(result.stdout),
            Some(3) => Err(Refusal::new(
                "stale-snapshot",
                "Stale file snapshot. Nothing written.",
                "Read the file again and plan the edit against its current snapshot.",
            )),
            Some(status) => {
                let reason = String::from_utf8_lossy(&result.stderr);
                Err(if reason.is_empty() {
                    file_error(format!("Confined file operation exited {status}"))
                } else {
                    file_error(reason.trim())
                })
            }
            None => Err(result.refusal.expect("stopped child has a refusal")),
        }
    }

    fn text(&self, path: &str, limit: usize) -> Result<String> {
        validate_at(&self.root, path, false)?;
        String::from_utf8(self.worker(worker::Operation::Read { path, limit }, &[])?)
            .map_err(file_error)
    }

    fn discover(&self, path: &str, query: &str) -> Result<worker::Discovery> {
        if path != "." {
            validate_at(&self.root, path, false)?;
        }
        let result = self.worker(worker::Operation::Discover { path, query }, &[])?;
        serde_json::from_slice(&result).map_err(file_error)
    }

    pub fn list(&self, path: &str) -> Result<DirectoryListing> {
        let _guard = self.access()?;
        Ok(self.discover(path, "")?.listing)
    }

    pub fn check_snapshot_locked(&self, paths: &[String]) -> Result<String> {
        let default = ".".to_string();
        let paths = if paths.is_empty() {
            std::slice::from_ref(&default)
        } else {
            paths
        };
        if paths.len() > 128 {
            return Err(file_error("Declare between 1 and 128 check paths"));
        }
        for path in paths {
            if path != "." {
                validate_at(&self.root, path, false)?;
            }
        }
        String::from_utf8(self.worker(worker::Operation::Snapshot { paths }, &[])?)
            .map_err(file_error)
    }

    pub fn rules_for(
        &self,
        path: Option<&str>,
        seen: &HashSet<String>,
    ) -> Result<Vec<ProjectRule>> {
        let _guard = self.access()?;
        if let Some(path) = path.filter(|path| *path != ".") {
            validate_at(&self.root, path, false)?;
            exact_path(&self.root, path, true).map_err(file_error)?;
        }
        let mut scope = PathBuf::new();
        let mut rules = Vec::new();
        for part in std::iter::once(None).chain(
            path.and_then(|p| p.rsplit_once('/'))
                .map(|(p, _)| p)
                .into_iter()
                .flat_map(|p| p.split('/').map(Some)),
        ) {
            if let Some(part) = part {
                scope.push(part);
            }
            let source = scope
                .join("AGENTS.md")
                .to_str()
                .expect("source has UTF-8 components")
                .to_string();
            if seen.contains(&source) {
                continue;
            }
            let invalid = || {
                Refusal::new(
                    "rule-source-invalid",
                    format!("{source} must be a regular, unlinked UTF-8 file of at most 8 KiB"),
                    RULE_NEXT,
                )
            };
            let Some(meta) = exact_path(&self.root, &source, true).map_err(|_| invalid())? else {
                continue;
            };
            if !meta.is_file() || meta.nlink() != 1 || meta.len() > RULE_LIMIT as u64 {
                return Err(invalid());
            }
            let mut text = self.text(&source, RULE_LIMIT).map_err(|_| invalid())?;
            if text.starts_with('\u{feff}') {
                text.drain(..3);
            }
            if !text.trim().is_empty() {
                rules.push(ProjectRule {
                    source,
                    scope: if scope.as_os_str().is_empty() {
                        ".".into()
                    } else {
                        scope.to_string_lossy().into_owned()
                    },
                    text,
                });
            }
        }
        Ok(rules)
    }

    fn entries(&self, path: &str) -> Result<Vec<DirectoryEntry>> {
        if exact_path(&self.root, path, true)
            .map_err(file_error)?
            .is_none()
        {
            return Ok(Vec::new());
        }
        Ok(self.discover(path, "")?.listing.entries)
    }

    fn skill_directories(&self) -> Result<Vec<DirectoryEntry>> {
        if !matches!(exact_path(&self.root, ".agents", true), Ok(Some(stat)) if stat.is_dir()) {
            return Ok(Vec::new());
        }
        if self
            .entries(".agents")?
            .iter()
            .any(|entry| entry.path == SKILL_ROOT && entry.kind == "directory")
        {
            self.entries(SKILL_ROOT)
        } else {
            Ok(Vec::new())
        }
    }

    fn skill(&self, directory: &str, name: &str) -> Result<Option<(SkillMetadata, String)>> {
        let path = format!("{directory}/SKILL.md");
        if !self
            .entries(directory)?
            .iter()
            .any(|entry| entry.path == path && entry.kind == "file")
        {
            return Ok(None);
        }
        let text = self.text(&path, LIMIT)?;
        let (description, body) = skill_parts(&text, name).ok_or_else(|| Refusal::new("skill-invalid", "SKILL.md has invalid front matter.",
            "Fix the SKILL.md front matter: make name match its directory and provide a non-empty description of at most 1024 characters."))?;
        let start = text.len() - body.len();
        let mut text = text;
        text.drain(..start);
        Ok(Some((
            SkillMetadata {
                name: name.into(),
                description,
            },
            text,
        )))
    }

    pub fn list_skills(&self) -> Result<Vec<SkillMetadata>> {
        let _guard = self.access()?;
        let mut skills = Vec::new();
        for entry in self.skill_directories()? {
            let name = entry
                .path
                .rsplit('/')
                .next()
                .expect("skill path has a name");
            if entry.kind != "directory" || !portable_skill(name) {
                continue;
            }
            match self.skill(&entry.path, name) {
                Ok(Some((skill, _))) => skills.push(skill),
                Ok(None)
                | Err(Refusal {
                    code: "skill-invalid" | "file-unavailable",
                    ..
                }) => (),
                Err(err) => return Err(err),
            }
        }
        Ok(skills)
    }

    pub fn load_skill(&self, name: &str) -> Result<String> {
        let _guard = self.access()?;
        let missing = || {
            Refusal::new(
                "skill-not-found",
                "No portable project skill has that name",
                "Use list_skills to find an available skill.",
            )
        };
        if !portable_skill(name) {
            return Err(missing());
        }
        let directory = format!("{SKILL_ROOT}/{name}");
        if !self
            .skill_directories()?
            .iter()
            .any(|entry| entry.kind == "directory" && entry.path == directory)
        {
            return Err(missing());
        }
        self.skill(&directory, name)?
            .map(|(_, body)| body)
            .ok_or_else(missing)
    }
}

fn authority_error(err: impl fmt::Display) -> Refusal {
    Refusal::new(
        "station-authority",
        err.to_string(),
        "Stop working in this station. Ask jstack for a current assignment.",
    )
}

fn portable_skill(name: &str) -> bool {
    name.len() <= 64
        && name.split('-').all(|word| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

fn skill_parts<'a>(text: &'a str, name: &str) -> Option<(String, &'a str)> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let marker = |line: &str| {
        line.trim_end_matches(['\r', '\n'])
            .trim_end_matches([' ', '\t'])
            == "---"
    };
    let (opening, rest) = text.split_once('\n')?;
    if !marker(opening) {
        return None;
    }
    let mut end = 0;
    for line in rest.split_inclusive('\n') {
        if marker(line) {
            let meta: serde_json::Value = serde_saphyr::from_str(&rest[..end]).ok()?;
            let description = meta.get("description")?.as_str()?.trim();
            return (meta.get("name")?.as_str()? == name
                && !description.is_empty()
                && description.encode_utf16().count() <= 1024)
                .then(|| (description.into(), &rest[end + line.len()..]));
        }
        end += line.len();
    }
    None
}
