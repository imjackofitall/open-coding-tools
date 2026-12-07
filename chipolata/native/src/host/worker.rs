use super::{LIMIT, exact_path, protected, validate_relative};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::ffi::{CStr, CString};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

const MAX_ENTRIES: usize = 2048;
const MAX_OUTPUT: usize = 18 * 1024;
const MAX_HITS: usize = 40;
const MAX_LINE: usize = 2048;
const SNAPSHOT_LIMIT: &str =
    "Check snapshot exceeds the 8192-entry or 64 MiB limit; declare narrower check paths";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request<P, S, L> {
    pub root: P,
    pub request: Operation<S, L>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
pub(super) enum Operation<S, L> {
    Read {
        path: S,
        limit: usize,
    },
    Discover {
        path: S,
        query: S,
    },
    Snapshot {
        paths: L,
    },
    Write {
        path: S,
        expected: Option<S>,
        temporary: S,
        text: S,
    },
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DirectoryEntry {
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct DirectoryListing {
    pub entries: Vec<DirectoryEntry>,
    pub truncated: bool,
}

#[derive(Serialize, Deserialize)]
pub(super) struct RawLine {
    pub line: usize,
    pub text: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct RawMatch {
    pub path: String,
    pub snapshot: String,
    pub total: usize,
    pub lines: Vec<RawLine>,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Discovery {
    pub listing: DirectoryListing,
    pub matches: Vec<RawMatch>,
}

pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn opened(fd: libc::c_int) -> io::Result<File> {
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

const DIR_FLAGS: libc::c_int =
    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
const READ_FLAGS: libc::c_int =
    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

fn directory(root: &File, path: &str) -> io::Result<File> {
    let mut fd = root.try_clone()?;
    if path.is_empty() {
        return Ok(fd);
    }
    for part in path.split('/') {
        let name = CString::new(part)?;
        fd = opened(unsafe { libc::openat(fd.as_raw_fd(), name.as_ptr(), DIR_FLAGS) })?;
    }
    Ok(fd)
}

fn parent(root: &File, path: &str) -> io::Result<(File, CString)> {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    Ok((directory(root, dir)?, CString::new(name)?))
}

fn source(dir: &File, name: &CStr) -> io::Result<(File, fs::Metadata)> {
    let file = opened(unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), READ_FLAGS) })?;
    let stat = file.metadata()?;
    if !stat.is_file() || stat.nlink() != 1 {
        return Err(io::Error::other("Expected a regular, unlinked file"));
    }
    Ok((file, stat))
}

fn unchanged(stat: &fs::Metadata, after: &fs::Metadata) -> bool {
    stat.dev() == after.dev()
        && stat.ino() == after.ino()
        && stat.nlink() == after.nlink()
        && stat.len() == after.len()
        && stat.ctime() == after.ctime()
        && stat.ctime_nsec() == after.ctime_nsec()
        && stat.mtime() == after.mtime()
        && stat.mtime_nsec() == after.mtime_nsec()
}

fn read_source(dir: &File, name: &CStr, limit: usize) -> io::Result<(Vec<u8>, fs::Metadata)> {
    let (mut file, stat) = source(dir, name)?;
    if stat.len() > limit as u64 {
        return Err(io::Error::other(if limit == LIMIT {
            "File exceeds 1 MiB"
        } else {
            "File exceeds the protected read limit"
        }));
    }
    let mut bytes = Vec::with_capacity(stat.len() as usize + 1);
    (&mut file).take(stat.len() + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != stat.len() || !unchanged(&stat, &file.metadata()?) {
        return Err(io::Error::other("File changed while being read"));
    }
    Ok((bytes, stat))
}

struct Workspace<'a> {
    path: &'a Path,
    root: File,
}

impl<'a> Workspace<'a> {
    fn open(path: &'a Path) -> crate::Result<Self> {
        if path == Path::new("/") || protected(path) || path.canonicalize()? != path {
            return Err("Expected a real, non-protected workspace".into());
        }
        let path_c = CString::new(std::os::unix::ffi::OsStrExt::as_bytes(path.as_os_str()))?;
        Ok(Self {
            path,
            root: opened(unsafe { libc::open(path_c.as_ptr(), DIR_FLAGS) })?,
        })
    }

    fn read(&self, path: &str, limit: usize) -> io::Result<Vec<u8>> {
        let stat = exact_path(self.path, path, false)?.expect("missing paths return an error");
        let (dir, name) = parent(&self.root, path)?;
        let (bytes, found) = read_source(&dir, &name, limit)?;
        let after = exact_path(self.path, path, false)?.expect("missing paths return an error");
        if !unchanged(&stat, &found) || !unchanged(&found, &after) {
            return Err(io::Error::other("File changed while being read"));
        }
        Ok(bytes)
    }

    fn read_known(&self, path: &str, limit: usize) -> io::Result<Vec<u8>> {
        let canonical = self.canonical(path)?;
        let (dir, name) = parent(&self.root, path)?;
        let (bytes, found) = read_source(&dir, &name, limit)?;
        if !unchanged(&found, &canonical.symlink_metadata()?) {
            return Err(io::Error::other("File changed while being read"));
        }
        Ok(bytes)
    }

    fn canonical(&self, path: &str) -> io::Result<PathBuf> {
        let file = if path.is_empty() {
            self.path.to_path_buf()
        } else {
            self.path.join(path)
        };
        if file.canonicalize()? != file {
            return Err(io::Error::other("Expected an unlinked workspace path"));
        }
        Ok(file)
    }
}

fn join(path: &str, name: &str) -> String {
    if path.is_empty() || path == "." {
        name.into()
    } else {
        format!("{path}/{name}")
    }
}

fn skipped_directory(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "node_modules"
            | "vendor"
            | "dist"
            | "build"
            | "coverage"
            | ".next"
            | ".nuxt"
            | ".turbo"
            | ".cache"
            | "target"
    )
}

fn temporary(name: &str) -> bool {
    let Some(id) = name.strip_prefix(".chipolata-") else {
        return false;
    };
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn permitted(path: &str) -> bool {
    validate_relative(path, false).is_ok() && !path.split('/').any(temporary)
}

#[derive(Clone, Copy)]
enum Token {
    Literal(u16),
    Single,
    Segment,
    Any,
    Directories,
}

struct Ignore {
    depth: usize,
    tokens: Vec<Token>,
    anywhere: bool,
    include: bool,
    directory: bool,
}

impl Ignore {
    fn compile(line: &str, depth: usize) -> Option<Self> {
        let line = line.trim_end();
        if line.is_empty()
            || line.starts_with('#')
            || line.encode_utf16().count() > 256
            || line.contains(['\\', '[', ']'])
            || line.bytes().filter(|b| matches!(b, b'?' | b'*')).count() > 8
        {
            return None;
        }
        let include = line.starts_with('!');
        let line = line.strip_prefix('!').unwrap_or(line);
        let directory = line.ends_with('/');
        let line = line.strip_suffix('/').unwrap_or(line);
        let anywhere = !line.contains('/');
        let line = line.strip_prefix('/').unwrap_or(line);
        if line.is_empty() {
            return None;
        }
        let mut pattern = line.encode_utf16().peekable();
        let mut tokens = Vec::new();
        while let Some(ch) = pattern.next() {
            tokens.push(match ch {
                42 if pattern.next_if_eq(&42).is_some() => {
                    if pattern.next_if_eq(&47).is_some() {
                        Token::Directories
                    } else {
                        Token::Any
                    }
                }
                42 => Token::Segment,
                63 => Token::Single,
                _ => Token::Literal(ch),
            });
        }
        Some(Self {
            depth,
            tokens,
            anywhere,
            include,
            directory,
        })
    }

    fn matches(&self, path: &str) -> bool {
        let path = &path[self.depth..];
        let path: Vec<_> = path.encode_utf16().collect();
        let mut before = vec![false; path.len() + 1];
        let mut after = before.clone();
        before[0] = true;
        if self.anywhere {
            for (index, &ch) in path.iter().enumerate() {
                if ch == 47 {
                    before[index + 1] = true;
                }
            }
        }
        for token in &self.tokens {
            after.fill(false);
            match token {
                Token::Literal(literal) => {
                    for (i, ch) in path.iter().enumerate() {
                        after[i + 1] = before[i] && ch == literal;
                    }
                }
                Token::Single => {
                    for (i, &ch) in path.iter().enumerate() {
                        after[i + 1] = before[i] && ch != 47;
                    }
                }
                Token::Segment | Token::Any => {
                    after[0] = before[0];
                    for (i, &ch) in path.iter().enumerate() {
                        after[i + 1] = before[i + 1]
                            || (after[i] && (ch != 47 || matches!(token, Token::Any)));
                    }
                }
                Token::Directories => {
                    after[0] = before[0];
                    let mut seen = before[0];
                    for (i, &ch) in path.iter().enumerate() {
                        after[i + 1] = before[i + 1] || (seen && ch == 47);
                        seen |= before[i + 1];
                    }
                }
            }
            std::mem::swap(&mut before, &mut after);
        }
        before[path.len()]
    }
}

fn ignored(path: &str, directory: bool, rules: &[Ignore]) -> bool {
    rules
        .iter()
        .rev()
        .find(|rule| (!rule.directory || directory) && rule.matches(path))
        .is_some_and(|rule| !rule.include)
}

struct Discover<'a, 'q> {
    source: &'a Workspace<'a>,
    query: &'q str,
    result: Discovery,
    entries: usize,
    output: usize,
    bytes: usize,
    hits: usize,
}

impl Discover<'_, '_> {
    fn rules_at(&mut self, path: &str, rules: &mut Vec<Ignore>) {
        let relative = join(path, ".gitignore");
        if let Ok(bytes) = self.source.read(&relative, 8192.min(self.bytes)) {
            self.bytes -= bytes.len();
            if let Ok(text) = std::str::from_utf8(&bytes) {
                let offset = if path.is_empty() { 0 } else { path.len() + 1 };
                rules.extend(
                    text.lines()
                        .filter_map(|line| Ignore::compile(line, offset))
                        .take(128),
                );
            }
        }
    }

    fn search_file(&mut self, path: String, size: u64) -> crate::Result<()> {
        if size > LIMIT as u64 {
            return Ok(());
        }
        if size > self.bytes as u64 {
            self.result.listing.truncated = true;
            return Ok(());
        }
        let Ok(bytes) = self.source.read_known(&path, LIMIT.min(self.bytes)) else {
            return Ok(());
        };
        self.bytes -= bytes.len();
        if bytes.contains(&0) {
            return Ok(());
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            return Ok(());
        };
        let mut lines = Vec::new();
        let mut total = 0;
        let mut source = text.split_inclusive('\n').enumerate();
        while let Some((i, text)) = source.next() {
            total = i + 1;
            if text.len() > MAX_LINE || !text.contains(self.query) {
                continue;
            }
            let hit = RawLine {
                line: total,
                text: text.into(),
            };
            let mut cost = serde_json::to_vec(&hit)?.len() + 32;
            if lines.is_empty() {
                cost += serde_json::to_vec(&path)?.len() + 150;
            }
            if self.hits == 0 || self.output < cost {
                self.result.listing.truncated = true;
                total += source.count();
                break;
            }
            self.output -= cost;
            self.hits -= 1;
            lines.push(hit);
        }
        if !lines.is_empty() {
            self.result.matches.push(RawMatch {
                path,
                snapshot: digest(&bytes),
                total,
                lines,
            });
        }
        Ok(())
    }

    fn walk(&mut self, path: &str, rules: &mut Vec<Ignore>) -> crate::Result<()> {
        let file = self.source.canonical(path)?;
        let inherited = rules.len();
        self.rules_at(path, rules);
        let mut children = Vec::new();
        for entry in fs::read_dir(file)? {
            if self.entries == 0 {
                self.result.listing.truncated = true;
                break;
            }
            self.entries -= 1;
            let entry = entry?;
            let ty = entry.file_type()?;
            if !ty.is_dir() && !ty.is_file() {
                continue;
            }
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            children.push(join(path, &name));
        }
        self.source.canonical(path)?;
        children.sort_unstable();
        for child in children {
            if !permitted(&child) {
                continue;
            }
            let Ok(stat) = fs::symlink_metadata(self.source.path.join(&child)) else {
                continue;
            };
            let directory = stat.is_dir();
            if (directory && skipped_directory(child.rsplit('/').next().expect("child has a name")))
                || (!directory && (!stat.is_file() || stat.nlink() != 1))
                || ignored(&child, directory, rules)
            {
                continue;
            }
            if self.query.is_empty() {
                let entry = DirectoryEntry {
                    path: child,
                    kind: if directory { "directory" } else { "file" }.into(),
                };
                let cost = serde_json::to_vec(&entry)?.len() + 2;
                if self.result.listing.entries.len() == 100 || self.output < cost {
                    self.result.listing.truncated = true;
                    break;
                }
                self.output -= cost;
                self.result.listing.entries.push(entry);
            } else {
                if self.hits == 0 || self.output < 256 || self.entries == 0 && directory {
                    self.result.listing.truncated = true;
                    break;
                }
                if directory {
                    self.walk(&child, rules)?;
                } else {
                    self.search_file(child, stat.len())?;
                }
            }
        }
        rules.truncate(inherited);
        Ok(())
    }
}

fn discover(source: &Workspace<'_>, path: &str, query: &str) -> crate::Result<Discovery> {
    let mut work = Discover {
        source,
        query,
        result: Discovery::default(),
        entries: MAX_ENTRIES,
        output: MAX_OUTPUT,
        bytes: 8 * LIMIT,
        hits: MAX_HITS,
    };
    let mut rules = Vec::new();
    if path == "." {
        work.walk("", &mut rules)?;
    } else {
        validate_relative(path, false)?;
        let stat = exact_path(source.path, path, false)?.expect("missing paths return an error");
        work.rules_at("", &mut rules);
        let mut end = 0;
        for part in path.split('/') {
            end += part.len();
            let directory = end < path.len() || stat.is_dir();
            if (directory && skipped_directory(part)) || ignored(&path[..end], directory, &rules) {
                return Ok(work.result);
            }
            if end < path.len() {
                work.rules_at(&path[..end], &mut rules);
                end += 1;
            }
        }
        if stat.is_dir() {
            work.walk(path, &mut rules)?;
        } else if !query.is_empty() && stat.is_file() && stat.nlink() == 1 {
            work.search_file(path.into(), stat.len())?;
        } else {
            return Err("Expected an eligible directory or source file".into());
        }
    }
    Ok(work.result)
}

struct Snapshot {
    hash: Sha256,
    buffer: Box<[u8]>,
    bytes: u64,
    entries: usize,
}

impl Snapshot {
    fn record(&mut self, entry: impl Serialize) -> crate::Result<()> {
        self.hash.update(serde_json::to_vec(&entry)?);
        self.hash.update(b"\n");
        Ok(())
    }

    fn walk(
        &mut self,
        workspace: &Workspace<'_>,
        path: &str,
        stat: fs::Metadata,
    ) -> crate::Result<()> {
        let canonical = if path == "." {
            workspace.canonical("")?
        } else {
            workspace.canonical(path)?
        };
        if stat.is_file() {
            let (dir, name) = parent(&workspace.root, path)?;
            let (mut file, opened) = source(&dir, &name)?;
            if !unchanged(&stat, &opened) {
                return Err("File changed during the check snapshot".into());
            }
            if stat.len() > self.bytes {
                return Err(SNAPSHOT_LIMIT.into());
            }
            let mut content = Sha256::new();
            let mut size = 0;
            while size <= stat.len() {
                let limit = self.buffer.len().min((stat.len() - size + 1) as usize);
                let n = file.read(&mut self.buffer[..limit])?;
                if n == 0 {
                    break;
                }
                content.update(&self.buffer[..n]);
                size += n as u64;
            }
            if size != stat.len()
                || !unchanged(&stat, &file.metadata()?)
                || !unchanged(&stat, &fs::symlink_metadata(&canonical)?)
            {
                return Err("File changed during the check snapshot".into());
            }
            workspace.canonical(path)?;
            self.bytes -= size;
            return self.record((
                "file",
                path,
                stat.mode() & 0o777,
                format!("{:x}", content.finalize()),
            ));
        }
        if !stat.is_dir() {
            return Err("Check snapshot requires a regular file or directory".into());
        }
        self.record(("directory", path))?;
        let mut children = Vec::new();
        for entry in fs::read_dir(&canonical)? {
            if self.entries == 0 {
                return Err(SNAPSHOT_LIMIT.into());
            }
            self.entries -= 1;
            let entry = entry?;
            if protected(&entry.path())
                || entry
                    .file_name()
                    .as_encoded_bytes()
                    .eq_ignore_ascii_case(b".stations")
            {
                continue;
            }
            let ty = entry.file_type()?;
            if ty.is_file() || ty.is_dir() || ty.is_symlink() {
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| "Check snapshot requires UTF-8 paths")?;
                children.push(name);
            }
        }
        children.sort_unstable();
        for name in children {
            let rel = join(path, &name);
            let file = canonical.join(name);
            let meta = fs::symlink_metadata(&file)?;
            if meta.file_type().is_symlink() {
                let target = fs::read_link(&file)?;
                self.record((
                    "link",
                    &rel,
                    digest(std::os::unix::ffi::OsStrExt::as_bytes(target.as_os_str())),
                ))?;
            } else {
                self.walk(workspace, &rel, meta)?;
            }
        }
        if !unchanged(&stat, &fs::symlink_metadata(&canonical)?) {
            return Err("Directory changed during the check snapshot".into());
        }
        Ok(())
    }
}

fn snapshot(workspace: &Workspace<'_>, paths: &[String]) -> crate::Result<String> {
    if paths.is_empty() || paths.len() > 128 {
        return Err("Declare between 1 and 128 check paths".into());
    }
    let mut state = Snapshot {
        hash: Sha256::new(),
        buffer: vec![0; 64 * 1024].into_boxed_slice(),
        bytes: 64 * LIMIT as u64,
        entries: 8192,
    };
    for path in paths.iter().collect::<BTreeSet<_>>() {
        let stat = if path == "." {
            Some(workspace.root.metadata()?)
        } else {
            validate_relative(path, false)?;
            exact_path(workspace.path, path, true)?
        };
        if let Some(stat) = stat {
            state.walk(workspace, path, stat)?;
        } else {
            state.record(("missing", path))?;
        }
    }
    Ok(format!("{:x}", state.hash.finalize()))
}

fn current(dir: &File, name: &CStr) -> io::Result<Option<(String, fs::Metadata)>> {
    match read_source(dir, name, LIMIT) {
        Ok((bytes, stat)) => Ok(Some((digest(&bytes), stat))),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn write(
    workspace: &Workspace<'_>,
    path: &str,
    expected: Option<&str>,
    temp: &str,
    text: &str,
) -> crate::Result<bool> {
    validate_relative(path, true)?;
    let tmp_dir = temp.rsplit_once('/').map_or("", |(dir, _)| dir);
    let dir_name = path.rsplit_once('/').map_or("", |(dir, _)| dir);
    let tmp_name = temp.rsplit('/').next().ok_or("Invalid temporary path")?;
    if text.len() > LIMIT
        || tmp_dir != dir_name
        || !temporary(tmp_name)
        || expected.is_some_and(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Invalid protected write request".into());
    }
    exact_path(workspace.path, path, true)?;
    let (dir, name) = parent(&workspace.root, path)?;
    let temp = CString::new(tmp_name)?;
    let before = current(&dir, &name)?;
    if before.as_ref().map(|(hash, _)| hash.as_str()) != expected {
        return Ok(false);
    }
    let mode = before
        .as_ref()
        .map_or(0o644, |(_, stat)| stat.mode() & 0o777);
    let dfd = dir.as_raw_fd();
    let mut file = opened(unsafe {
        libc::openat(
            dfd,
            temp.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600 as libc::c_int,
        )
    })?;
    let result = (|| -> crate::Result<bool> {
        file.write_all(text.as_bytes())?;
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        drop(file);
        exact_path(workspace.path, path, true)?;
        let latest = current(&dir, &name)?;
        if latest.as_ref().map(|(hash, _)| hash.as_str()) != expected
            || before
                .as_ref()
                .zip(latest.as_ref())
                .is_some_and(|((_, before), (_, latest))| !unchanged(before, latest))
        {
            return Ok(false);
        }
        // A new file must not replace an entry that arrived after the last snapshot read.
        let status = if expected.is_none() {
            unsafe { libc::renameatx_np(dfd, temp.as_ptr(), dfd, name.as_ptr(), libc::RENAME_EXCL) }
        } else {
            unsafe { libc::renameat(dfd, temp.as_ptr(), dfd, name.as_ptr()) }
        };
        if status != 0 {
            let err = io::Error::last_os_error();
            if expected.is_none() && err.kind() == io::ErrorKind::AlreadyExists {
                return Ok(false);
            }
            return Err(err.into());
        }
        Ok(true)
    })();
    let cleaned = unsafe { libc::unlinkat(dfd, temp.as_ptr(), 0) };
    if cleaned != 0 {
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::NotFound && result.is_ok() {
            return Err(error.into());
        }
    }
    result
}

fn execute() -> crate::Result<i32> {
    let mut input = Vec::new();
    io::stdin()
        .lock()
        .take((6 * LIMIT + 16384) as u64)
        .read_to_end(&mut input)?;
    let req: Request<PathBuf, String, Vec<String>> = serde_json::from_slice(&input)?;
    let workspace = Workspace::open(&req.root)?;
    let mut out = io::stdout().lock();
    match req.request {
        Operation::Read { path, limit } => {
            validate_relative(&path, false)?;
            if limit > LIMIT {
                return Err("Read exceeds 1 MiB".into());
            }
            out.write_all(&workspace.read(&path, limit)?)?;
        }
        Operation::Discover { path, query } => {
            serde_json::to_writer(&mut out, &discover(&workspace, &path, &query)?)?
        }
        Operation::Snapshot { paths } => out.write_all(snapshot(&workspace, &paths)?.as_bytes())?,
        Operation::Write {
            path,
            expected,
            temporary,
            text,
        } => {
            if !write(&workspace, &path, expected.as_deref(), &temporary, &text)? {
                return Ok(3);
            }
        }
    }
    out.flush()?;
    Ok(0)
}

pub fn file_worker() -> i32 {
    match execute() {
        Ok(status) => status,
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}
