mod store;
#[cfg(test)]
mod tests;

pub use store::{Receipt, Review, ReviewCheck, ReviewStore};

use crate::{Result, host, managed::process::capture_command};
use std::collections::{BTreeMap, HashSet};
use std::ffi::{CStr, CString, OsStr};
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt, symlink};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const MAX_BYTES: usize = 64 << 20;
const MAX_FILE: usize = 1 << 20;
const MAX_PATCH: usize = 128 << 10;

pub struct PreparedEdit {
    pub path: String,
    pub before: Vec<u8>,
    pub after: Vec<u8>,
}

pub struct CheckOutput {
    pub status: Option<i32>,
    pub failure: Option<String>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

pub struct Candidate {
    private: TempDir,
    root: PathBuf,
    project: PathBuf,
    git_dir: PathBuf,
    objects: PathBuf,
    base: String,
    entries: Tree,
    scopes: Vec<String>,
}

fn deny(reason: impl std::fmt::Display) -> Box<dyn std::error::Error + Send + Sync> {
    format!("{reason} Choose a committed Git project and propose only approved existing files.")
        .into()
}

fn oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && hex(value)
}

fn hex(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn check_name(name: &str) -> bool {
    name.len() <= 32
        && name.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn make_private(path: &Path) -> std::io::Result<()> {
    DirBuilder::new().mode(0o700).create(path)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(parent: &Path, prefix: &str) -> Result<Self> {
        let mut template = CString::new(
            parent
                .join(format!("{prefix}XXXXXX"))
                .as_os_str()
                .as_bytes(),
        )?
        .into_bytes_with_nul();
        let path = unsafe { libc::mkdtemp(template.as_mut_ptr().cast()) };
        if path.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(Self(PathBuf::from(OsStr::from_bytes(
            unsafe { CStr::from_ptr(path) }.to_bytes(),
        ))))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn active(cancelled: &AtomicBool) -> Result<()> {
    if cancelled.load(Ordering::Acquire) {
        return Err("Proposal cancelled".into());
    }
    Ok(())
}

fn git(
    cwd: &Path,
    objects: Option<&Path>,
    args: &[&str],
    input: &[u8],
    cancelled: &AtomicBool,
) -> Result<Vec<u8>> {
    let mut command = Command::new("/usr/bin/git");
    command.current_dir(cwd).env_clear().envs([
        ("PATH", "/usr/bin:/bin"),
        ("HOME", "/private/var/empty"),
        ("LC_ALL", "C"),
        ("GIT_CONFIG_NOSYSTEM", "1"),
        ("GIT_CONFIG_GLOBAL", "/dev/null"),
        ("GIT_ATTR_NOSYSTEM", "1"),
        ("GIT_NO_REPLACE_OBJECTS", "1"),
        ("GIT_NO_LAZY_FETCH", "1"),
        ("GIT_ALLOW_PROTOCOL", ""),
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GIT_OPTIONAL_LOCKS", "0"),
        ("GIT_AUTHOR_NAME", "Chipolata"),
        ("GIT_AUTHOR_EMAIL", "chipolata@localhost"),
        ("GIT_COMMITTER_NAME", "Chipolata"),
        ("GIT_COMMITTER_EMAIL", "chipolata@localhost"),
    ]);
    if let Some(objects) = objects {
        command.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", objects);
    }
    command
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
        ])
        .args(args);
    capture_command(
        command,
        (!input.is_empty()).then_some(input),
        &[0],
        MAX_BYTES,
        Duration::from_secs(10),
        cancelled,
    )
    .map_err(|e| deny(format!("Git could not {} the candidate: {e}.", args[0])))
}

fn text(bytes: &[u8]) -> Result<&str> {
    Ok(std::str::from_utf8(bytes)?)
}

fn records(bytes: &[u8]) -> Result<Vec<&str>> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    Ok(text(bytes)?
        .strip_suffix('\0')
        .ok_or_else(|| deny("Git returned an incomplete tree record."))?
        .split('\0')
        .collect())
}

fn safe_path(path: &str) -> bool {
    !path.bytes().any(|b| b < 32 || b == 127 || b == b'\\')
        && path
            .split('/')
            .all(|part| !matches!(part, "" | "." | "..") && !part.eq_ignore_ascii_case(".git"))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Regular,
    Executable,
    Symlink,
}

impl Mode {
    fn git(self) -> &'static str {
        match self {
            Self::Regular => "100644",
            Self::Executable => "100755",
            Self::Symlink => "120000",
        }
    }
}

struct Entry {
    id: String,
    mode: Mode,
}
struct Tree {
    files: BTreeMap<String, Entry>,
    directories: Vec<String>,
}

type Git<'a> = dyn Fn(&[&str], &[u8]) -> Result<Vec<u8>> + 'a;

fn tree(git: &Git<'_>, commit: &str) -> Result<Tree> {
    let data = git(&["ls-tree", "-rtz", "--full-tree", commit], &[])?;
    let mut files = BTreeMap::new();
    let mut directories = Vec::new();
    let mut spellings = HashSet::new();
    let mut parents = HashSet::new();
    for record in records(&data)? {
        let (meta, path) = record
            .split_once('\t')
            .ok_or_else(|| deny("Git returned an invalid tree record."))?;
        let fields: Vec<_> = meta.split(' ').collect();
        let [mode, kind, id] = fields.as_slice() else {
            return Err(deny("Git returned an invalid tree entry."));
        };
        if !safe_path(path) || !oid(id) || !spellings.insert(path.to_lowercase()) {
            return Err(deny(format!(
                "The committed tree contains an unsafe or aliased path: {path}."
            )));
        }
        if let Some((parent, _)) = path.rsplit_once('/') {
            parents.insert(parent);
        }
        let mode = match (*mode, *kind) {
            ("040000", "tree") => {
                directories.push(path.to_owned());
                continue;
            }
            ("100644", "blob") => Mode::Regular,
            ("100755", "blob") => Mode::Executable,
            ("120000", "blob") => Mode::Symlink,
            _ => {
                return Err(deny(format!(
                    "The committed tree contains an unsupported entry: {path}."
                )));
            }
        };
        files.insert(
            path.to_owned(),
            Entry {
                id: (*id).to_owned(),
                mode,
            },
        );
        if files.len() > 4096 {
            return Err(deny("The committed tree exceeds the candidate file limit."));
        }
    }
    if directories
        .iter()
        .any(|path| !parents.contains(path.as_str()))
    {
        return Err(deny("The committed tree contains an empty directory."));
    }
    Ok(Tree { files, directories })
}

fn contained_link(root: &Path, file: &Path, target: &Path) -> Result<()> {
    let mut lexical = file.parent().unwrap().strip_prefix(root)?.to_path_buf();
    for part in target.components() {
        match part {
            Component::Normal(part) => lexical.push(part),
            Component::CurDir => (),
            Component::ParentDir if lexical.pop() => (),
            _ => return Err(deny("Committed symlink points outside the snapshot.")),
        }
    }
    let within = |path: &Path| {
        path.strip_prefix(root)
            .is_ok_and(|p| p.as_os_str().is_empty() || p.to_str().is_some_and(safe_path))
    };
    if !within(&root.join(lexical)) {
        return Err(deny("Committed symlink points outside the snapshot."));
    }
    let joined = file.parent().unwrap().join(target);
    for path in joined.ancestors() {
        match path.canonicalize() {
            Ok(actual) if within(&actual) => return Ok(()),
            Ok(_) => break,
            Err(e) if matches!(e.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR)) => (),
            Err(e) => return Err(e.into()),
        }
    }
    Err(deny("Committed symlink points outside the snapshot."))
}

fn materialise(root: &Path, tree: &Tree, git: &Git<'_>, cancelled: &AtomicBool) -> Result<()> {
    active(cancelled)?;
    make_private(root)?;
    for path in &tree.directories {
        active(cancelled)?;
        fs::create_dir(root.join(path))?;
    }
    if tree.files.is_empty() {
        return Ok(());
    }
    let mut request = String::new();
    for entry in tree.files.values() {
        request.push_str(&entry.id);
        request.push('\n');
    }
    let data = git(&["cat-file", "--batch"], request.as_bytes())?;
    let mut rest = data.as_slice();
    let mut links = Vec::new();
    let invalid = || deny("Git returned incomplete candidate bytes.");
    for (path, entry) in &tree.files {
        active(cancelled)?;
        let end = rest
            .iter()
            .position(|&byte| byte == b'\n')
            .ok_or_else(invalid)?;
        let mut header = text(&rest[..end])?.split(' ');
        if header.next() != Some(&entry.id) || header.next() != Some("blob") {
            return Err(invalid());
        }
        let len: usize = header.next().ok_or_else(invalid)?.parse()?;
        rest = &rest[end + 1..];
        if header.next().is_some() || rest.get(len) != Some(&b'\n') {
            return Err(invalid());
        }
        let file = root.join(path);
        let bytes = &rest[..len];
        if entry.mode == Mode::Symlink {
            let target = text(bytes)?;
            if target.is_empty() || target.contains('\0') {
                return Err(deny(format!("Invalid committed symlink: {path}.")));
            }
            links.push((file, Path::new(target)));
        } else {
            let mut handle = OpenOptions::new().create_new(true).write(true).open(file)?;
            handle.write_all(bytes)?;
            handle.set_permissions(fs::Permissions::from_mode(
                if entry.mode == Mode::Executable {
                    0o755
                } else {
                    0o644
                },
            ))?;
        }
        rest = &rest[len + 1..];
    }
    if !rest.is_empty() {
        return Err(invalid());
    }
    for (file, target) in &links {
        active(cancelled)?;
        symlink(target, file)?;
    }
    for (file, target) in links {
        active(cancelled)?;
        contained_link(root, &file, target)?;
    }
    Ok(())
}

fn in_scope(scope: &str, path: &str) -> bool {
    if scope.ends_with('/') {
        path.starts_with(scope)
    } else {
        path == scope
    }
}

impl Candidate {
    pub fn open(workspace: &Path, scopes: &[String], cancelled: &AtomicBool) -> Result<Self> {
        active(cancelled)?;
        let project = host::canonical_root(workspace).map_err(deny)?;
        let scopes = host::proposal_scope(scopes).map_err(deny)?;
        host::require_visible_tree(
            &project,
            scopes.iter().map(|scope| scope.trim_end_matches('/')),
        )
        .map_err(deny)?;
        let source = |args: &[&str], input: &[u8]| git(&project, None, args, input, cancelled);
        let git_path = |args: &[&str]| -> Result<PathBuf> {
            let bytes = source(args, &[])?;
            Ok(PathBuf::from(
                text(&bytes)?
                    .strip_suffix('\n')
                    .ok_or_else(|| deny("Git returned an invalid path."))?,
            ))
        };
        if git_path(&["rev-parse", "--show-toplevel"])? != project {
            return Err(deny("Open the Git project at its root."));
        }
        let git_dir = git_path(&["rev-parse", "--absolute-git-dir"])?.canonicalize()?;
        let common = git_path(&["rev-parse", "--path-format=absolute", "--git-common-dir"])?
            .canonicalize()?;
        let objects = git_path(&[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects",
        ])?
        .canonicalize()?;
        let base = String::from_utf8(source(&["rev-parse", "--verify", "HEAD^{commit}"], &[])?)?
            .trim_end()
            .to_owned();
        if !oid(&base)
            || common != git_dir
            || !objects.starts_with(&git_dir)
            || objects.as_os_str().as_bytes().contains(&b':')
            || !objects.is_dir()
        {
            return Err(deny(
                "Use a committed Git project with a local object directory. Linked checkouts are not supported.",
            ));
        }
        let entries = tree(&source, &base)?;
        for scope in &scopes {
            if !entries
                .files
                .iter()
                .any(|(path, entry)| entry.mode != Mode::Symlink && in_scope(scope, path))
            {
                return Err(deny(format!(
                    "Scope does not name committed regular files: {scope}."
                )));
            }
        }
        let temporary = Path::new("/private/tmp").canonicalize()?;
        store::outside(&temporary, [&project, &git_dir])?;
        let private = TempDir::new(&temporary, "chipolata-candidate-")?;
        let root = private.0.join("base");
        materialise(&root, &entries, &source, cancelled)?;
        Ok(Self {
            private,
            root,
            project,
            git_dir,
            objects,
            base,
            entries,
            scopes,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
    pub fn base(&self) -> &str {
        &self.base
    }

    pub fn check_store(&self, store: &ReviewStore) -> Result<()> {
        store.check_workspace(self)
    }

    pub fn seal(
        &self,
        store: &ReviewStore,
        edits: &[PreparedEdit],
        checks: &BTreeMap<String, String>,
        cancelled: &AtomicBool,
        mut run: impl FnMut(&Path, &str) -> Result<CheckOutput>,
    ) -> Result<Review> {
        active(cancelled)?;
        self.check_store(store)?;
        if !(1..=4).contains(&edits.len()) {
            return Err(deny("Propose edits to one to four distinct paths."));
        }
        if checks.len() > 8
            || checks
                .iter()
                .any(|(name, command)| !check_name(name) || command.trim().is_empty())
        {
            return Err(deny(
                "Checks must be non-empty, uniquely named and limited to eight.",
            ));
        }
        let private = TempDir::new(&self.private.0, "seal-")?;
        let bare = private.0.join("objects");
        git(
            &private.0,
            None,
            &[
                "init",
                "--bare",
                "--quiet",
                "--template=",
                if self.base.len() == 40 {
                    "--object-format=sha1"
                } else {
                    "--object-format=sha256"
                },
                "objects",
            ],
            &[],
            cancelled,
        )?;
        let candidate_git =
            |args: &[&str], input: &[u8]| git(&bare, Some(&self.objects), args, input, cancelled);
        candidate_git(&["read-tree", self.base()], &[])?;
        let mut seen = HashSet::new();
        let mut changed = BTreeMap::new();
        let mut index = String::new();
        for PreparedEdit {
            path,
            before,
            after,
        } in edits
        {
            host::validate_proposal_path(path).map_err(deny)?;
            host::require_visible_tree(&self.project, [path]).map_err(deny)?;
            let entry = self
                .entries
                .files
                .get(path)
                .filter(|e| e.mode != Mode::Symlink)
                .filter(|_| self.scopes.iter().any(|scope| in_scope(scope, path)))
                .ok_or_else(|| {
                    deny(format!(
                        "Proposed path is outside the committed grant: {path}."
                    ))
                })?;
            if !seen.insert(path) {
                return Err(deny(format!("More than one proposal targets {path}.")));
            }
            if before.len() > MAX_FILE || after.len() > MAX_FILE {
                return Err(deny(format!("Proposed file exceeds 1 MiB: {path}.")));
            }
            text(before)?;
            text(after)?;
            if before.contains(&0) || after.contains(&0) {
                return Err(deny(format!("Proposed file is not text: {path}.")));
            }
            let original = candidate_git(&["cat-file", "blob", &entry.id], &[])?;
            if original.as_slice() != before.as_slice() {
                return Err(deny(format!(
                    "The proposal was not prepared from the pinned bytes: {path}."
                )));
            }
            let blob = String::from_utf8(candidate_git(
                &["hash-object", "--no-filters", "-w", "--stdin"],
                after,
            )?)?
            .trim_end()
            .to_owned();
            if blob == entry.id {
                continue;
            }
            use std::fmt::Write as _;
            write!(index, "{} {blob}\t{path}\0", entry.mode.git())?;
            changed.insert(
                path.as_str(),
                format!(":{0} {0} {1} {blob} M", entry.mode.git(), entry.id),
            );
        }
        if changed.is_empty() {
            return Err(deny("The proposal changes no committed bytes."));
        }
        candidate_git(&["update-index", "-z", "--index-info"], index.as_bytes())?;
        let tree_id = candidate_git(&["write-tree"], &[])?;
        let commit = candidate_git(
            &["commit-tree", text(&tree_id)?.trim_end(), "-p", self.base()],
            b"Chipolata proposal\n",
        )?;
        let commit = text(&commit)?.trim_end();
        let delta = candidate_git(
            &[
                "diff-tree",
                "--no-commit-id",
                "-r",
                "--no-renames",
                "--no-abbrev",
                "--raw",
                "-z",
                self.base(),
                commit,
            ],
            &[],
        )?;
        let delta = records(&delta)?;
        if delta.len() != changed.len() * 2
            || delta
                .chunks_exact(2)
                .any(|pair| changed.remove(pair[1]).as_deref() != Some(pair[0]))
        {
            return Err(deny(
                "The commit does not match the approved paths, bytes and modes.",
            ));
        }
        let patch = candidate_git(
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--text",
                self.base(),
                commit,
            ],
            &[],
        )?;
        if patch.len() > MAX_PATCH {
            return Err(deny("The proposed diff exceeds 128 KiB. Split the task."));
        }
        let patch = String::from_utf8(patch)?;
        candidate_git(&["update-ref", "refs/heads/review", commit], &[])?;
        let bundle = candidate_git(
            &[
                "bundle",
                "create",
                "-",
                "refs/heads/review",
                &format!("^{}", self.base()),
            ],
            &[],
        )?;
        let end = bundle
            .windows(2)
            .position(|pair| pair == b"\n\n")
            .ok_or_else(|| deny("Invalid bundle header."))?;
        let header = text(&bundle[..end])?;
        let mut bases = header.lines().filter(|line| line.starts_with('-'));
        let mut heads = header
            .lines()
            .filter(|line| line.as_bytes().first().is_some_and(u8::is_ascii_hexdigit));
        let expected_head = format!("{commit} refs/heads/review");
        if !bases
            .next()
            .is_some_and(|line| line.starts_with(&format!("-{} ", self.base())))
            || bases.next().is_some()
            || heads.next() != Some(expected_head.as_str())
            || heads.next().is_some()
        {
            return Err(deny(
                "The bundle does not advertise the exact candidate and pinned base.",
            ));
        }
        let mut results = Vec::with_capacity(checks.len());
        let mut incomplete = None;
        if !checks.is_empty() {
            let snapshot = private.0.join("candidate");
            let prepare = || -> Result<()> {
                host::require_visible_tree(
                    &self.project,
                    self.entries.files.keys().chain(&self.entries.directories),
                )
                .map_err(deny)?;
                materialise(
                    &snapshot,
                    &tree(&candidate_git, commit)?,
                    &candidate_git,
                    cancelled,
                )
            };
            let snapshot_ready = match prepare() {
                Ok(()) => true,
                Err(error) => {
                    incomplete = Some(format!(
                        "Checks cannot read the exact committed tree: {error}"
                    ));
                    false
                }
            };
            for (name, command) in checks {
                let mut output = if !snapshot_ready {
                    CheckOutput {
                        status: None,
                        failure: None,
                        stdout: Vec::new(),
                        stderr: Vec::new(),
                    }
                } else if cancelled.load(Ordering::Acquire) {
                    CheckOutput {
                        status: None,
                        failure: Some("Skipped after cancellation.".into()),
                        stdout: Vec::new(),
                        stderr: Vec::new(),
                    }
                } else {
                    run(&snapshot, command).unwrap_or_else(|error| CheckOutput {
                        status: None,
                        failure: Some(error.to_string()),
                        stdout: Vec::new(),
                        stderr: Vec::new(),
                    })
                };
                if output
                    .status
                    .is_some_and(|status| !(0..=255).contains(&status))
                {
                    output.status = None;
                    output
                        .failure
                        .get_or_insert_with(|| "Check returned an invalid status.".into());
                }
                if output.stdout.len() > MAX_FILE || output.stderr.len() > MAX_FILE {
                    output.stdout.truncate(MAX_FILE);
                    output.stderr.truncate(MAX_FILE);
                    output.failure.get_or_insert_with(|| {
                        "Check output exceeded the approved log limit.".into()
                    });
                }
                // The saved format cannot put failure on a zero exit; refuse the whole review.
                if output.status == Some(0)
                    && let Some(failure) = output.failure.take()
                {
                    incomplete.get_or_insert_with(|| format!("{name}: {failure}"));
                }
                let CheckOutput {
                    status,
                    failure,
                    stdout,
                    stderr,
                } = output;
                results.push(ReviewCheck {
                    name: name.clone(),
                    status,
                    failure,
                    stdout: Some(stdout),
                    stderr: Some(stderr),
                });
            }
            if snapshot_ready {
                if let Err(error) = fs::remove_dir_all(&snapshot) {
                    incomplete.get_or_insert_with(|| {
                        format!("Could not remove the check snapshot: {error}")
                    });
                }
            }
        }
        if cancelled.load(Ordering::Acquire) {
            if checks.is_empty() {
                return Err("Proposal cancelled".into());
            }
            incomplete.get_or_insert_with(|| "Checks cancelled.".into());
        }
        store.seal(self, commit, patch, &bundle, results, incomplete)
    }
}
