use super::{
    Candidate, MAX_BYTES, MAX_FILE, MAX_PATCH, capture_command, check_name, hex, make_private, oid,
};
use crate::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const BUNDLE: &str = "candidate.bundle";
const PATCH: &str = "review.patch";
const MANIFEST: &str = "review.json";
const RECORD_LIMIT: usize = 64 << 10;
const READ_FLAGS: i32 = libc::O_NOFOLLOW | libc::O_NONBLOCK;

pub struct Review {
    pub id: String,
    pub base: Option<String>,
    pub commit: Option<String>,
    pub scope: Vec<String>,
    pub patch: Option<String>,
    pub approved: bool,
    pub incomplete: Option<String>,
    pub record_hash: Option<String>,
    pub log_directory: Option<PathBuf>,
    pub checks: Vec<ReviewCheck>,
}

pub struct ReviewCheck {
    pub name: String,
    pub status: Option<i32>,
    pub failure: Option<String>,
    pub stdout: Option<Vec<u8>>,
    pub stderr: Option<Vec<u8>>,
}

pub struct ReviewLog {
    pub path: PathBuf,
    pub first: usize,
    pub total: usize,
    pub lines: Vec<String>,
}

pub struct CheckStatus {
    pub name: String,
    pub status: Option<i32>,
}

pub struct Receipt {
    pub path: PathBuf,
    pub commit: String,
    pub checks: Vec<CheckStatus>,
}

pub struct ReviewStore {
    home: PathBuf,
    root: PathBuf,
    uid: u32,
    dev: u64,
}

#[derive(Serialize, Deserialize)]
struct CheckRecord {
    name: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    status: Option<i32>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_string"
    )]
    failure: Option<String>,
    stdout: String,
    stderr: String,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    id: String,
    base: String,
    commit: String,
    scope: Vec<String>,
    bundle: String,
    patch: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present_string"
    )]
    incomplete: Option<String>,
    checks: Vec<CheckRecord>,
}

fn present_string<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

struct Evidence {
    file: File,
    stat: Metadata,
    path: PathBuf,
}

struct Loaded {
    folder: PathBuf,
    result: PathBuf,
    consent: PathBuf,
    record: Manifest,
    manifest: Evidence,
    hash: String,
    bundle: Option<Evidence>,
    patch: Option<String>,
    logs: Vec<ReviewCheck>,
    leaves: Vec<Evidence>,
    incomplete: Option<String>,
}

fn refuse(reason: impl std::fmt::Display) -> Box<dyn std::error::Error + Send + Sync> {
    format!("{reason} Reopen a complete review with chipolata --resume ID. Do not replace files in the review store.").into()
}

fn unconfirmed(id: &str) -> Box<dyn std::error::Error + Send + Sync> {
    format!("Publication unconfirmed. Use chipolata --resume {id} to confirm the same result. Do not remove or replace the result.").into()
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 36
        && bytes[14] == b'4'
        && b"89ab".contains(&bytes[19])
        && bytes.iter().enumerate().all(|(i, byte)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(byte)
            }
        })
}

fn review_id() -> String {
    let mut bytes = [0u8; 16];
    unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast(), bytes.len()) };
    bytes[6] = (bytes[6] & 0xf) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        u32::from_be_bytes(bytes[..4].try_into().unwrap()),
        u16::from_be_bytes(bytes[4..6].try_into().unwrap()),
        u16::from_be_bytes(bytes[6..8].try_into().unwrap()),
        u16::from_be_bytes(bytes[8..10].try_into().unwrap()),
        u64::from_be_bytes([
            0, 0, bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        ])
    )
}

impl Manifest {
    fn validate(&self, id: &str) -> Result<()> {
        let digest = |s: &str| s.len() == 64 && hex(s);
        let mut names = HashSet::new();
        if self.id != id
            || !oid(&self.base)
            || !oid(&self.commit)
            || self.base.len() != self.commit.len()
            || self.scope.is_empty()
            || self.scope.iter().any(String::is_empty)
            || !digest(&self.bundle)
            || !digest(&self.patch)
            || self.incomplete.as_ref().is_some_and(String::is_empty)
            || self.checks.len() > 8
            || self.checks.iter().any(|check| {
                !check_name(&check.name)
                    || !names.insert(&check.name)
                    || check
                        .status
                        .is_some_and(|status| !(0..=255).contains(&status))
                    || check.status == Some(0) && check.failure.is_some()
                    || !digest(&check.stdout)
                    || !digest(&check.stderr)
            })
        {
            return Err(refuse("The review record does not match its evidence."));
        }
        Ok(())
    }
}

fn same(a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev() && a.ino() == b.ino()
}

pub(super) fn outside(path: &Path, protected: [&PathBuf; 2]) -> Result<()> {
    let roots = [fs::metadata(protected[0])?, fs::metadata(protected[1])?];
    for parent in path.ancestors() {
        let stat = fs::metadata(parent)?;
        if roots.iter().any(|root| same(&stat, root)) {
            return Err(refuse(
                "Private data must stay outside the project and Git directories.",
            ));
        }
    }
    Ok(())
}

fn system(file: &str, args: &[&std::ffi::OsStr], input: &[u8]) -> Result<String> {
    let mut command = Command::new(file);
    command
        .env_clear()
        .envs([("PATH", "/usr/bin:/bin"), ("LC_ALL", "C")])
        .args(args);
    Ok(String::from_utf8(capture_command(
        command,
        (!input.is_empty()).then_some(input),
        &[0],
        RECORD_LIMIT,
        Duration::from_secs(5),
        &AtomicBool::new(false),
    )?)?)
}

fn reject_grants<'a>(paths: impl IntoIterator<Item = &'a Path>) -> Result<()> {
    let args: Vec<_> = std::iter::once(std::ffi::OsStr::new("-lde"))
        .chain(paths.into_iter().map(Path::as_os_str))
        .collect();
    let lines = system("/bin/ls", &args, &[])?;
    if lines.lines().any(|line| {
        line.trim_start().split_once(':').is_some_and(|(n, entry)| {
            !n.is_empty()
                && n.bytes().all(|b| b.is_ascii_digit())
                && entry
                    .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .any(|word| {
                        matches!(
                            word,
                            "allow" | "file_inherit" | "directory_inherit" | "only_inherit"
                        )
                    })
        })
    }) {
        return Err(refuse(
            "Review storage cannot inherit or grant access through macOS ACLs.",
        ));
    }
    Ok(())
}

fn local_disk(device: &str) -> bool {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    let Some(disk) = device.strip_prefix("/dev/disk") else {
        return false;
    };
    disk.contains('s') && disk.split('s').all(digits)
}

fn sync_dir(path: &Path) -> Result<()> {
    OpenOptions::new()
        .read(true)
        .custom_flags(READ_FLAGS | libc::O_DIRECTORY)
        .open(path)?
        .sync_all()?;
    Ok(())
}

fn flush(file: &File) -> Result<()> {
    #[cfg(target_os = "macos")]
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_FULLFSYNC, 0) } == 0 {
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    let _ = file.as_raw_fd();
    Err(refuse("The APFS device did not confirm a full flush."))
}

fn match_link(path: &Path, evidence: &Evidence) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(stat) if stat.is_file() && same(&stat, &evidence.stat) => Ok(true),
        Ok(_) => Err(refuse(
            "An unrelated file occupies the review or result path. Nothing was replaced.",
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn no_replace(target: &Evidence, dest: &Path) -> Result<()> {
    match fs::hard_link(&target.path, dest) {
        Ok(()) => (),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => (),
        Err(error) => return Err(error.into()),
    }
    if !match_link(dest, target)? {
        return Err(refuse("The link disappeared before it could be confirmed."));
    }
    Ok(())
}

fn save(folder: &Path, name: &str, bytes: &[u8], limit: usize) -> Result<File> {
    if bytes.len() > limit {
        return Err(refuse("Review evidence exceeds its approved size."));
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o400)
        .open(folder.join(name))?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(file)
}

impl ReviewStore {
    pub fn open(home: &Path) -> Result<Self> {
        if !cfg!(target_os = "macos") {
            return Err(refuse("Publication requires local APFS on macOS."));
        }
        let home = home.canonicalize()?;
        let root = home.join(".chipolata-reviews");
        let uid = unsafe { libc::getuid() };
        let stat = fs::symlink_metadata(&home)?;
        if !stat.is_dir() || stat.uid() != uid || stat.mode() & 0o022 != 0 {
            return Err(refuse("HOME must be a directory controlled by your user."));
        }
        for path in home.ancestors().skip(1) {
            let stat = fs::symlink_metadata(path)?;
            if !stat.is_dir()
                || (stat.uid() != uid && stat.uid() != 0)
                || stat.mode() & 0o022 != 0
                    && !(path == Path::new("/private/tmp")
                        && stat.uid() == 0
                        && stat.mode() & 0o1777 == 0o1777)
            {
                return Err(refuse("A parent of HOME is not a trusted directory."));
            }
        }
        reject_grants(home.ancestors())?;
        let args: Vec<_> = std::iter::once(std::ffi::OsStr::new("-P"))
            .chain(home.ancestors().map(Path::as_os_str))
            .collect();
        let output = system("/bin/df", &args, &[])?;
        let devices: Vec<_> = output
            .lines()
            .skip(1)
            .filter_map(|line| line.split_whitespace().next())
            .collect();
        if devices.len() != args.len() - 1 || devices.iter().any(|device| !local_disk(device)) {
            return Err(refuse("Review storage must have local volume ancestors."));
        }
        let mut seen = HashSet::new();
        for device in devices {
            if !seen.insert(device) {
                continue;
            }
            let info = system(
                "/usr/sbin/diskutil",
                &["info".as_ref(), "-plist".as_ref(), device.as_ref()],
                &[],
            )?;
            let property = |name: &str| {
                system(
                    "/usr/bin/plutil",
                    &["-extract", name, "raw", "-o", "-", "-"].map(std::ffi::OsStr::new),
                    info.as_bytes(),
                )
            };
            if (seen.len() == 1 && property("FilesystemType")?.trim() != "apfs")
                || property("GlobalPermissionsEnabled")?.trim() != "true"
            {
                return Err(refuse(
                    "Review storage requires local APFS and ownership enforcement on its ancestors.",
                ));
            }
        }
        Ok(Self {
            home,
            root,
            uid,
            dev: stat.dev(),
        })
    }

    fn directory(&self, path: &Path) -> Result<Metadata> {
        let stat = fs::symlink_metadata(path)?;
        if !stat.is_dir()
            || stat.dev() != self.dev
            || stat.uid() != self.uid
            || stat.mode() & 0o777 != 0o700
        {
            return Err(refuse(
                "Review storage is not a private directory on the expected volume.",
            ));
        }
        reject_grants([path])?;
        Ok(stat)
    }

    fn leaf(
        &self,
        path: PathBuf,
        limit: usize,
        expected: Option<&str>,
        retain: bool,
    ) -> Result<(Evidence, Vec<u8>)> {
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(READ_FLAGS)
            .open(&path)?;
        let stat = file.metadata()?;
        if !stat.is_file()
            || stat.dev() != self.dev
            || stat.uid() != self.uid
            || stat.mode() & 0o777 != 0o400
            || stat.len() > limit as u64
        {
            return Err(refuse(
                "Review evidence is not a sealed regular file on the expected volume.",
            ));
        }
        let mut reader = (&mut file).take(limit as u64 + 1);
        let mut bytes = Vec::new();
        let valid = if retain {
            bytes.reserve_exact(stat.len() as usize);
            reader.read_to_end(&mut bytes)?;
            bytes.len() <= limit && expected.is_none_or(|expected| hash(&bytes) == expected)
        } else {
            let mut digest = Sha256::new();
            let mut buffer = [0u8; 8192];
            loop {
                let count = reader.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                digest.update(&buffer[..count]);
            }
            reader.limit() != 0
                && expected.is_some_and(|expected| format!("{:x}", digest.finalize()) == expected)
        };
        if !valid {
            return Err(refuse("Review evidence has changed."));
        }
        Ok((Evidence { file, stat, path }, bytes))
    }

    fn load(&self, id: &str, diagnostic: bool, approved_record: Option<&str>) -> Result<Loaded> {
        if !valid_id(id) {
            return Err(refuse("That is not a review ID."));
        }
        let folder = self.root.join(id);
        self.directory(&self.root)?;
        self.directory(&folder)?;
        let (manifest, bytes) = self.leaf(folder.join(MANIFEST), RECORD_LIMIT, None, true)?;
        let hash = hash(&bytes);
        if approved_record.is_some_and(|expected| expected != hash) {
            return Err(refuse(
                "The saved record changed after it was displayed. Reopen the review before approving.",
            ));
        }
        let record: Manifest = serde_json::from_slice(&bytes)
            .map_err(|_| refuse("The review record is incomplete or invalid."))?;
        record.validate(id)?;
        let mut incomplete = None;
        let mut evidence = |name: &str, limit, expected: &str, retain| -> Result<_> {
            match self.leaf(folder.join(name), limit, Some(expected), retain) {
                Ok(evidence) => Ok(Some(evidence)),
                Err(_) if diagnostic => {
                    incomplete
                        .get_or_insert_with(|| format!("Missing or invalid evidence: {name}"));
                    Ok(None)
                }
                Err(error) => Err(error),
            }
        };
        let bundle = evidence(BUNDLE, MAX_BYTES, &record.bundle, false)?.map(|(leaf, _)| leaf);
        let mut leaves = Vec::with_capacity(record.checks.len() * 2 + 1);
        let patch = if let Some((leaf, bytes)) = evidence(PATCH, MAX_PATCH, &record.patch, true)? {
            leaves.push(leaf);
            Some(bytes)
        } else {
            None
        };
        let mut logs = Vec::with_capacity(record.checks.len());
        for check in &record.checks {
            let mut log = |stream: &str, expected: &str| -> Result<Option<Vec<u8>>> {
                Ok(evidence(
                    &format!("{}.{stream}", check.name),
                    MAX_FILE,
                    expected,
                    diagnostic,
                )?
                .and_then(|(leaf, bytes)| {
                    leaves.push(leaf);
                    diagnostic.then_some(bytes)
                }))
            };
            logs.push(ReviewCheck {
                name: check.name.clone(),
                status: check.status,
                failure: check.failure.clone(),
                stdout: log("stdout", &check.stdout)?,
                stderr: log("stderr", &check.stderr)?,
            });
        }
        let patch = match patch.map(String::from_utf8).transpose() {
            Ok(patch) => patch,
            Err(_) if diagnostic => {
                incomplete
                    .get_or_insert_with(|| "Missing or invalid evidence: review.patch".into());
                None
            }
            Err(error) => return Err(error.into()),
        };
        let consent = folder.join("consent");
        let result = self.root.join(format!("{id}.bundle"));
        Ok(Loaded {
            folder,
            result,
            consent,
            record,
            manifest,
            hash,
            bundle,
            patch,
            logs,
            leaves,
            incomplete,
        })
    }

    fn review_barrier(&self, folder: &Path, manifest: &File) -> Result<()> {
        sync_dir(folder)?;
        sync_dir(&self.root)?;
        sync_dir(&self.home)?;
        flush(manifest)
    }

    fn reestablish_evidence(&self, disk: &Loaded, bundle: &Evidence) -> Result<()> {
        bundle.file.sync_all()?;
        for leaf in &disk.leaves {
            leaf.file.sync_all()?;
        }
        disk.manifest.file.sync_all()?;
        self.review_barrier(&disk.folder, &disk.manifest.file)
    }

    pub fn inspect(&self, id: &str) -> Result<Review> {
        if !valid_id(id) {
            return Err(refuse("That is not a review ID."));
        }
        let disk = match self.load(id, true, None) {
            Ok(disk) => disk,
            Err(error) => {
                return Ok(Review {
                    id: id.into(),
                    base: None,
                    commit: None,
                    scope: Vec::new(),
                    patch: None,
                    approved: false,
                    incomplete: Some(error.to_string()),
                    record_hash: None,
                    log_directory: None,
                    checks: Vec::new(),
                });
            }
        };
        let mut approved = false;
        let operation = (|| -> Result<()> {
            let published = if let Some(bundle) = &disk.bundle {
                match_link(&disk.result, bundle)?
            } else {
                false
            };
            approved = match_link(&disk.consent, &disk.manifest)?;
            if published && !approved {
                return Err(refuse("A result was found without matching consent."));
            }
            if disk.incomplete.is_none()
                && disk.record.incomplete.is_none()
                && !approved
                && disk.record.checks.iter().all(|c| c.status == Some(0))
            {
                self.reestablish_evidence(&disk, disk.bundle.as_ref().unwrap())?;
            }
            Ok(())
        })();
        let incomplete = disk
            .incomplete
            .or(disk.record.incomplete)
            .or_else(|| operation.err().map(|error| error.to_string()));
        Ok(Review {
            id: id.into(),
            base: Some(disk.record.base),
            commit: Some(disk.record.commit),
            scope: disk.record.scope,
            patch: disk.patch,
            checks: disk.logs,
            approved: approved && incomplete.is_none(),
            incomplete,
            record_hash: Some(disk.hash),
            log_directory: Some(disk.folder),
        })
    }

    pub(super) fn check_workspace(&self, candidate: &Candidate) -> Result<()> {
        outside(&self.home, [&candidate.project, &candidate.git_dir])?;
        match self.directory(&self.root) {
            Ok(stat) => Self::check_root_overlap(candidate, &stat),
            Err(error)
                if error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|error| error.kind() == ErrorKind::NotFound) =>
            {
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    fn check_root_overlap(candidate: &Candidate, stat: &Metadata) -> Result<()> {
        for path in [&candidate.project, &candidate.git_dir] {
            for parent in path.ancestors() {
                if same(stat, &fs::metadata(parent)?) {
                    return Err(refuse(
                        "Review storage must be outside the project and Git directories.",
                    ));
                }
            }
        }
        Ok(())
    }

    pub(super) fn seal(
        &self,
        candidate: &Candidate,
        commit: &str,
        patch: String,
        bundle: &[u8],
        checks: Vec<ReviewCheck>,
        incomplete: Option<String>,
    ) -> Result<Review> {
        self.check_workspace(candidate)?;
        let id = review_id();
        let record = Manifest {
            id: id.clone(),
            base: candidate.base.clone(),
            commit: commit.into(),
            scope: candidate.scopes.clone(),
            bundle: hash(bundle),
            patch: hash(patch.as_bytes()),
            incomplete,
            checks: checks
                .iter()
                .map(|check| CheckRecord {
                    name: check.name.clone(),
                    status: check.status,
                    failure: check.failure.clone(),
                    stdout: hash(check.stdout.as_deref().unwrap()),
                    stderr: hash(check.stderr.as_deref().unwrap()),
                })
                .collect(),
        };
        record.validate(&id)?;
        let bytes = serde_json::to_vec(&record)?;
        match make_private(&self.root) {
            Ok(()) => (),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.into()),
        }
        let stat = self.directory(&self.root)?;
        Self::check_root_overlap(candidate, &stat)?;
        let folder = self.root.join(&id);
        make_private(&folder)?;
        self.directory(&folder)?;
        save(&folder, BUNDLE, bundle, MAX_BYTES)?;
        save(&folder, PATCH, patch.as_bytes(), MAX_PATCH)?;
        for check in &checks {
            save(
                &folder,
                &format!("{}.stdout", check.name),
                check.stdout.as_deref().unwrap(),
                MAX_FILE,
            )?;
            save(
                &folder,
                &format!("{}.stderr", check.name),
                check.stderr.as_deref().unwrap(),
                MAX_FILE,
            )?;
        }
        save(&folder, MANIFEST, &bytes, RECORD_LIMIT)?;
        let record_hash = hash(&bytes);
        let manifest = self
            .leaf(
                folder.join(MANIFEST),
                RECORD_LIMIT,
                Some(&record_hash),
                false,
            )?
            .0;
        self.review_barrier(&folder, &manifest.file)?;
        Ok(Review {
            id,
            base: Some(record.base),
            commit: Some(record.commit),
            scope: record.scope,
            patch: Some(patch),
            approved: false,
            incomplete: record.incomplete,
            record_hash: Some(record_hash),
            log_directory: Some(folder),
            checks,
        })
    }

    pub fn publish(&self, id: &str, approved_record: Option<&str>) -> Result<Receipt> {
        let disk = self.load(id, false, approved_record)?;
        let bundle = disk.bundle.as_ref().unwrap();
        if let Some(incomplete) = &disk.record.incomplete {
            return Err(refuse(format!("Review incomplete: {incomplete}")));
        }
        if disk
            .record
            .checks
            .iter()
            .any(|check| check.status != Some(0))
        {
            return Err(refuse("This review has required checks that did not pass."));
        }
        let result_exists = match_link(&disk.result, bundle)?;
        let consent_exists = match_link(&disk.consent, &disk.manifest)?;
        if result_exists && !consent_exists {
            return Err(refuse("A result was found without matching consent."));
        }
        if !consent_exists && approved_record.is_none() {
            return Err(refuse("This exact review has not been approved."));
        }
        let before_result = |result: Result<()>| -> Result<()> {
            if let Err(error) = result {
                if result_exists || match_link(&disk.result, bundle)? {
                    return Err(unconfirmed(id));
                }
                return Err(error);
            }
            Ok(())
        };
        if !consent_exists {
            before_result(self.reestablish_evidence(&disk, bundle))?;
            no_replace(&disk.manifest, &disk.consent)?;
        }
        // A visible hard link does not prove the previous process finished its flush.
        before_result(sync_dir(&disk.folder).and_then(|()| flush(&disk.manifest.file)))?;
        no_replace(bundle, &disk.result)?;
        sync_dir(&self.root)
            .and_then(|()| flush(&bundle.file))
            .map_err(|_| unconfirmed(id))?;
        Ok(Receipt {
            path: disk.result,
            commit: disk.record.commit,
            checks: disk
                .record
                .checks
                .into_iter()
                .map(|check| CheckStatus {
                    name: check.name,
                    status: check.status,
                })
                .collect(),
        })
    }
}

impl Review {
    pub fn log(&self, name: &str, stream: &str, first: usize, last: usize) -> Result<ReviewLog> {
        if first == 0 || first > last || last - first >= 80 {
            return Err(refuse("Read between 1 and 80 log lines at a time."));
        }
        let check = self.checks.iter().find(|check| check.name == name);
        let bytes = check
            .and_then(|check| match stream {
                "stdout" => check.stdout.as_deref(),
                "stderr" => check.stderr.as_deref(),
                _ => None,
            })
            .ok_or_else(|| refuse("That check log is unavailable."))?;
        let path = self
            .log_directory
            .as_ref()
            .ok_or_else(|| refuse("That check log is unavailable."))?
            .join(format!("{name}.{stream}"));
        let text = String::from_utf8_lossy(bytes);
        let total = text.bytes().filter(|&b| b == b'\n').count() + 1;
        let mut remaining = 3000;
        let mut lines = Vec::new();
        for line in text.split('\n').skip(first - 1).take(last - first + 1) {
            if remaining == 0 {
                break;
            }
            let mut line = clean_line(line);
            if let Some((cut, _)) = line.char_indices().nth(remaining) {
                line.truncate(cut);
                line.push('…');
                remaining = 0;
            } else {
                remaining = remaining.saturating_sub(line.chars().count() + 1);
            }
            lines.push(line);
        }
        Ok(ReviewLog {
            path,
            first,
            total,
            lines,
        })
    }
}

fn clean_line(line: &str) -> String {
    let mut out = String::new();
    let mut chars = line.chars();
    while let Some(ch) = chars.next() {
        let sequence = if ch == '\x1b' {
            chars.next()
        } else {
            match ch {
                '\u{9b}' => Some('['),
                '\u{9d}' => Some(']'),
                '\u{90}' => Some('P'),
                '\u{9e}' => Some('^'),
                '\u{9f}' => Some('_'),
                _ => {
                    if ch == '\t' || !ch.is_control() {
                        out.push(ch);
                    }
                    continue;
                }
            }
        };
        match sequence {
            Some('[') => {
                for ch in chars.by_ref() {
                    if ('@'..='~').contains(&ch) {
                        break;
                    }
                }
            }
            Some(']' | 'P' | '^' | '_' | 'X') => {
                let mut escape = false;
                for ch in chars.by_ref() {
                    if ch == '\x07' || ch == '\u{9c}' || escape && ch == '\\' {
                        break;
                    }
                    escape = ch == '\x1b';
                }
            }
            Some(' '..='/') => {
                for ch in chars.by_ref() {
                    if ('0'..='~').contains(&ch) {
                        break;
                    }
                }
            }
            _ => (),
        }
    }
    out
}
