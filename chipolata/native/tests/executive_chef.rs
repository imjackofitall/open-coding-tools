//! Chiperus's launch, through the real binary with no terminal: every refusal must come before a pane opens or a
//! model connects, so none of these runs reaches the terminal check, writes a session journal or starts Codex.

use std::{
    fs,
    os::fd::AsRawFd,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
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
        "chipolata-executive-chef-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&path).unwrap();
    Dir(path.canonicalize().unwrap())
}

const CONFIG: &str =
    "[paths.shared]\ntrail = \".plans/trail\"\n\n[team]\ncook_limit = 2\npark_minutes = 10\n";

/// A kitchen's main checkout: a .git folder and kitchen.config, with this repository's jstack as its copy.
fn kitchen(root: &Path) {
    fs::create_dir_all(root.join(".git")).unwrap();
    fs::write(root.join("kitchen.config"), CONFIG).unwrap();
    let jstack = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jstack");
    std::os::unix::fs::symlink(jstack.canonicalize().unwrap(), root.join("jstack")).unwrap();
}

fn chiperus(cwd: &Path, home: &Path) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_chipolata"));
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("NODETERM_") {
            command.env_remove(name);
        }
    }
    command
        .arg("--executive-chef")
        .current_dir(cwd)
        .env("HOME", home)
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

fn refused(out: &Output, code: &str) {
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(2), "{stderr}");
    assert!(
        stderr.starts_with(&format!("Refused [{code}]: ")),
        "{stderr}"
    );
    assert!(stderr.contains("\nNext: "), "{stderr}");
    assert!(
        !stderr.contains("interactive colour terminal"),
        "it reached the pane: {stderr}"
    );
}

#[test]
fn starting_outside_an_approved_kitchen_exits_2_with_the_reason_and_next_step_before_any_model() {
    let d = dir();
    let home = d.0.join("home");
    fs::create_dir(&home).unwrap();

    let plain = d.0.join("plain");
    fs::create_dir(&plain).unwrap();
    fs::write(plain.join("kitchen.config"), CONFIG).unwrap();
    refused(&chiperus(&plain, &home), "not-a-kitchen");

    // A station's .git is a file: Chiperus runs only at the main checkout's root.
    let station = d.0.join("station");
    fs::create_dir(&station).unwrap();
    fs::write(station.join(".git"), "gitdir: elsewhere\n").unwrap();
    fs::write(station.join("kitchen.config"), CONFIG).unwrap();
    refused(&chiperus(&station, &home), "not-a-kitchen");

    let ungranted = d.0.join("kitchen");
    kitchen(&ungranted);
    let out = chiperus(&ungranted, &home);
    refused(&out, "no-grant");
    assert!(String::from_utf8_lossy(&out.stderr).contains("no approved checkout grant"));

    // Bun may keep its transpiler cache in the home folder; Chipolata starts no session and no model sign-in.
    for state in [".chipolata-sessions", ".chipolata-codex", ".codex"] {
        assert!(!home.join(state).exists(), "{state} was written");
    }
}

#[test]
fn a_second_executive_chef_for_a_running_kitchen_is_refused_and_the_first_is_untouched() {
    let d = dir();
    let home = d.0.join("home");
    fs::create_dir(&home).unwrap();
    let root = d.0.join("kitchen");
    kitchen(&root);
    // The first executive chef holds the kitchen's lock for as long as it runs.
    fs::create_dir_all(root.join(".git/jstack")).unwrap();
    let lock = root.join(".git/jstack/chiperus.lock");
    fs::write(&lock, "").unwrap();
    let first = fs::File::open(&lock).unwrap();
    assert_eq!(
        unsafe { libc::flock(first.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
        0
    );
    let before: Vec<_> = fs::read_dir(root.join(".git/jstack"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();

    refused(&chiperus(&root, &home), "kitchen-busy");

    let probe = fs::File::open(&lock).unwrap();
    assert_ne!(
        unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
        0,
        "the first lost its lock"
    );
    let after: Vec<_> = fs::read_dir(root.join(".git/jstack"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(after, before);
    assert_eq!(fs::read(&lock).unwrap(), b"");
    assert!(!home.join(".chipolata-sessions").exists());
}
