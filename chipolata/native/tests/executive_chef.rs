//! Chiperus's launch, through the real binary. Every refusal must come before a pane opens or a model connects, so
//! the refusal tests never reach the terminal check, write a session journal or start Codex. The owner's installed
//! jstack is a stand-in at its installed path in a fixture account, which the debug build takes from
//! CHIPOLATA_TEST_ACCOUNT_HOME in place of the system's account record; jstack's own tests (jstack/cli/chef.test.ts)
//! cover the real broker. The Keychain is a test store the debug build takes from CHIPOLATA_TEST_KEYCHAIN; the real
//! one is never asked. A release build ignores both, so under `cargo test --release` this file builds no tests:
//! run there, the binary would ask the chef's login Keychain to store a key for a temporary kitchen. For an
//! optimised run of every test, use `cargo test --profile release-test`, which keeps the test stores.
#![cfg(debug_assertions)]

use std::{
    fs,
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::fs::PermissionsExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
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

/// The installed jstack's routes as a stand-in: it logs each route, accepts a request only once $HOME/granted exists
/// and only when it is one signed envelope addressed to the kitchen, and reports the binding not live while
/// $HOME/not-live exists. read_events answers the events in $HOME/events-after-<place>.json. Which key signs is the
/// unit tests' concern (src/chef.rs), which check each signature.
const BROKER: &str = r#"#!/bin/sh
input=$(cat)
printf '%s\n' "$2" >> "$HOME/routes.log"
env | grep "^NODETERM_" > "$HOME/session.log"
if ! [ -f "$HOME/granted" ]; then
  echo '{"status":"refused","code":"no-actor-grant","reason":"This kitchen has no actor grant for this key","next":"Ask the chef."}'; exit 3
fi
case "$input" in
  '{"envelope":{'*'"destination":"pilot.0123456789abcdef"'*'},"signature":"'*) ;;
  *) echo '{"status":"refused","code":"unsigned","reason":"Not one signed envelope","next":"Sign it."}'; exit 3 ;;
esac
case "$2" in
kitchen) problems='[]'
  [ -f "$HOME/not-live" ] && problems='[{"code":"not-live","reason":"The kitchen binding is pending: its plans are not yet the kitchen records","next":"Finish the cutover with jstack plans cutover."}]'
  printf '{"status":"done","result":{"kitchen":"pilot","checkout":"/k","binding":"live","plans":"","trail":"","problems":%s}}\n' "$problems" ;;
kitchen_status)
  seq=$(cat "$HOME/event-seq" 2>/dev/null || echo 0)
  state=off
  [ -f "$HOME/kitchen-on" ] && state=on
  printf '{"status":"done","result":{"kitchen":"pilot.0123456789abcdef","name":"pilot","binding":"b","level":3,"switch":{"state":"%s","recorded":true,"since":""},"cooks":{"working":0,"quiet":0,"parked":0,"stopped":0},"cook_limit":2,"park_minutes":10,"cook_model":null,"epoch":"e1","seq":%s,"grant":{"paths":[],"actions":[],"check_revision":""}}}\n' "$state" "$seq" ;;
read_trail) echo '{"status":"done","result":{"tip":"t","rows":[],"next":""}}' ;;
read_events) after=$(printf '%s' "$input" | sed -n 's/.*"after":\([0-9]*\).*/\1/p')
  printf '{"status":"done","result":{"epoch":"e1","events":%s,"next":0}}\n' "$(cat "$HOME/events-after-$after.json" 2>/dev/null || echo '[]')" ;;
get_record) echo '{"status":"done","result":{"card":"PIL-1","slice":"PIL-1"}}' ;;
line_check) echo '{"status":"done","result":{"stations":[],"review_relaunches":[]}}' ;;
read_board) echo '{"status":"done","result":{"tip":"t","cards":[]}}' ;;
trail_append) echo '{"status":"done","result":{}}' ;;
land)
  printf '%s\n' "$input" >> "$HOME/land.log"
  if ! [ -f "$HOME/main-green" ]; then
    echo '{"status":"refused","code":"main-check-pending","reason":"The check on main is still pending","next":"Wait for it."}'; exit 3
  fi
  echo '{"status":"done","result":{}}' ;;
esac
"#;

/// The test Keychain, beside each test's home.
fn keychain(home: &Path) -> PathBuf {
    home.parent().unwrap().join("keychain")
}

/// A home with the stand-in installed jstack, and a kitchen's main checkout: a .git folder with the binding, and
/// kitchen.config. The home is the fixture account too, unless a test names another.
fn setup(d: &Dir) -> (PathBuf, PathBuf) {
    let home = d.0.join("home");
    let program = home.join("Library/Application Support/jstack/bin/jstack");
    fs::create_dir_all(program.parent().unwrap()).unwrap();
    fs::write(&program, BROKER).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    let root = d.0.join("kitchen");
    fs::create_dir_all(root.join(".git/jstack")).unwrap();
    fs::write(
        root.join(".git/jstack/binding.json"),
        r#"{"state":"live","binding":{"kitchen":"pilot.0123456789abcdef"}}"#,
    )
    .unwrap();
    fs::write(root.join("kitchen.config"), CONFIG).unwrap();
    fs::create_dir(keychain(&home)).unwrap();
    (home, root)
}

fn chiperus(cwd: &Path, home: &Path) -> Command {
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
        .env("CHIPOLATA_TEST_ACCOUNT_HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env("CHIPOLATA_TEST_KEYCHAIN", keychain(home));
    command
}
fn run(cwd: &Path, home: &Path) -> Output {
    chiperus(cwd, home).stdin(Stdio::null()).output().unwrap()
}

/// The chef's grant of the key Chiperus names when it first refuses to start.
fn grant(root: &Path, home: &Path) -> String {
    let out = run(root, home);
    refused(&out, "no-actor-key");
    let stderr = String::from_utf8_lossy(&out.stderr);
    let public = stderr
        .split("--public-key ")
        .nth(1)
        .and_then(|rest| rest.split(' ').next())
        .unwrap_or_else(|| panic!("no public key named: {stderr}"))
        .to_owned();
    fs::write(home.join("granted"), &public).unwrap();
    let _ = fs::remove_file(home.join("routes.log"));
    public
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
fn routes(home: &Path) -> String {
    fs::read_to_string(home.join("routes.log")).unwrap_or_default()
}

/// The saved places in Chiperus's session journals under `home`, last sequence number first. A line still being
/// written is skipped.
fn places(home: &Path) -> Vec<u64> {
    let mut places = Vec::new();
    for entry in fs::read_dir(home.join(".chipolata-sessions"))
        .into_iter()
        .flatten()
    {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "jsonl") {
            for line in fs::read_to_string(path).unwrap().lines() {
                let Ok(record) = serde_json::from_str::<serde_json::Value>(line) else {
                    continue;
                };
                if record["type"] == "place" {
                    places.push(record["last"].as_u64().unwrap());
                }
            }
        }
    }
    places.sort_unstable_by(|a, b| b.cmp(a));
    places
}

fn event(seq: u64, kind: &str, subject: &str, outcome: &str, record: &str) -> serde_json::Value {
    serde_json::json!({
        "seq": seq, "epoch": "e1", "time": "2026-01-01T00:00:00Z", "operation": format!("pilot/fixture/{seq}"),
        "kind": kind, "subject": subject, "outcome": outcome, "record": record, "step": 1, "closes": "", "final": true,
    })
}

fn publish_events(home: &Path, after: u64, events: &[serde_json::Value]) {
    fs::write(
        home.join(format!("events-after-{after}.json")),
        serde_json::to_vec(events).unwrap(),
    )
    .unwrap();
    fs::write(
        home.join("event-seq"),
        events.last().unwrap()["seq"].to_string(),
    )
    .unwrap();
}

/// Chiperus in a real 40 by 120 terminal, so it opens its pane, with what it has drawn so far.
struct Pane {
    child: Child,
    terminal: fs::File,
    shown: mpsc::Receiver<String>,
    output: String,
}
impl Pane {
    fn open(root: &Path, home: &Path) -> Self {
        Self::open_binary(Path::new(env!("CARGO_BIN_EXE_chipolata")), root, home)
    }

    fn open_binary(binary: &Path, root: &Path, home: &Path) -> Self {
        let (mut master, mut slave) = (0, 0);
        let size = libc::winsize {
            ws_row: 40,
            ws_col: 120,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        let opened = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &size as *const _ as *mut _,
            )
        };
        assert_eq!(opened, 0);
        let terminal = unsafe { fs::File::from_raw_fd(master) };
        let slave = unsafe { OwnedFd::from_raw_fd(slave) };
        let mut command = Command::new(binary);
        command
            .arg("--executive-chef")
            .current_dir(root)
            .env_clear()
            .env("HOME", home)
            .env("CHIPOLATA_TEST_ACCOUNT_HOME", home)
            .env("PATH", "/usr/bin:/bin")
            .env("CHIPOLATA_TEST_KEYCHAIN", keychain(home))
            .env("TERM", "xterm-ghostty")
            .stdin(Stdio::from(slave.try_clone().unwrap()))
            .stdout(Stdio::from(slave.try_clone().unwrap()))
            .stderr(Stdio::from(slave));
        // As a terminal would: a session of its own, with the terminal as its controlling terminal.
        unsafe {
            std::os::unix::process::CommandExt::pre_exec(&mut command, || {
                if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let child = command.spawn().unwrap();
        let mut screen = terminal.try_clone().unwrap();
        let (seen, shown) = mpsc::channel();
        thread::spawn(move || {
            let mut buf = [0; 4096];
            while let Ok(n @ 1..) = screen.read(&mut buf) {
                if seen
                    .send(String::from_utf8_lossy(&buf[..n]).into_owned())
                    .is_err()
                {
                    break;
                }
            }
        });
        let mut pane = Self {
            child,
            terminal,
            shown,
            output: String::new(),
        };
        let switch = if home.join("kitchen-on").exists() {
            "Kitchen on"
        } else {
            "Kitchen off"
        };
        pane.wait_for("Chiperus", Duration::from_secs(10));
        pane.wait_for(switch, Duration::from_secs(10));
        pane.wait_for("Ready", Duration::from_secs(10));
        pane
    }

    /// Waits until the pane's output satisfies `ready`, naming what it waited for if it never does.
    fn wait_until(&mut self, expected: &str, ready: impl Fn(&str) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            self.output.extend(self.shown.try_iter());
            if ready(&self.output) {
                return;
            }
            let exited = self.child.try_wait().unwrap();
            assert!(
                exited.is_none() && Instant::now() < deadline,
                "waiting for {expected} (exit: {exited:?}): {:?}",
                self.output
            );
            thread::sleep(Duration::from_millis(20));
        }
    }
    fn wait_for(&mut self, text: &str, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        while !self.output.contains(text) {
            let next = self
                .shown
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap_or_else(|_| panic!("the pane did not show {text:?}: {:?}", self.output));
            self.output.push_str(&next);
        }
        self.output.extend(self.shown.try_iter());
    }

    /// Quits with /quit, and answers how it ended.
    fn quit(mut self) -> std::process::ExitStatus {
        self.terminal.write_all(b"/quit\r").unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            if Instant::now() > deadline {
                self.output.extend(self.shown.try_iter());
                panic!("the executive chef did not quit: {}", self.output);
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}
/// A test that fails before /quit leaves no executive chef running.
impl Drop for Pane {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn starting_outside_an_approved_kitchen_exits_2_with_the_reason_and_next_step_before_any_model() {
    let d = dir();
    let (home, root) = setup(&d);

    let plain = d.0.join("plain");
    fs::create_dir(&plain).unwrap();
    fs::write(plain.join("kitchen.config"), CONFIG).unwrap();
    refused(&run(&plain, &home), "not-a-kitchen");

    // A station's .git is a file: Chiperus runs only at the main checkout's root.
    let station = d.0.join("station");
    fs::create_dir(&station).unwrap();
    fs::write(station.join(".git"), "gitdir: elsewhere\n").unwrap();
    fs::write(station.join("kitchen.config"), CONFIG).unwrap();
    refused(&run(&station, &home), "not-a-kitchen");
    assert_eq!(
        routes(&home),
        "",
        "jstack was asked before the root was checked"
    );

    // With no key yet, Chiperus makes one in the Keychain and names it for the chef's grant.
    let public = grant(&root, &home);
    assert_eq!(public.len(), 64);

    fs::write(home.join("not-live"), "").unwrap();
    let out = run(&root, &home);
    refused(&out, "not-live");
    assert!(String::from_utf8_lossy(&out.stderr).contains("not yet the kitchen records"));
    fs::remove_file(home.join("not-live")).unwrap();

    // A main checkout with no binding is no kitchen, and jstack is not asked.
    fs::remove_file(root.join(".git/jstack/binding.json")).unwrap();
    let _ = fs::remove_file(home.join("routes.log"));
    refused(&run(&root, &home), "not-a-kitchen");
    assert_eq!(routes(&home), "");

    let bare = d.0.join("bare-home");
    fs::create_dir(&bare).unwrap();
    refused(&run(&root, &bare), "no-jstack");

    for state in [".chipolata-sessions", ".chipolata-codex", ".codex"] {
        assert!(!home.join(state).exists(), "{state} was written");
    }
}

#[test]
fn a_second_executive_chef_for_a_running_kitchen_is_refused_and_the_first_is_untouched() {
    let d = dir();
    let (home, root) = setup(&d);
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

    refused(&run(&root, &home), "kitchen-busy");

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
    assert_eq!(routes(&home), "", "a refused second chef asked jstack");
    assert!(!home.join(".chipolata-sessions").exists());
}

#[test]
fn the_kitchen_lock_is_held_from_a_real_launch_until_quit_and_then_free() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    let first = Pane::open(&root, &home);

    refused(&run(&root, &home), "kitchen-busy");

    let status = first.quit();
    assert!(status.success(), "{status}");

    // A third launch gets past the lock and jstack, and stops only because this test gives it no terminal.
    let third = run(&root, &home);
    let stderr = String::from_utf8_lossy(&third.stderr);
    assert!(!stderr.contains("kitchen-busy"), "{stderr}");
    assert!(stderr.contains("interactive colour terminal"), "{stderr}");
}

#[test]
fn the_installed_jstack_comes_from_the_account_record_and_never_from_home() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    // HOME holds a jstack, but the account record names a folder with none: HOME's is never run.
    let account = d.0.join("account");
    fs::create_dir(&account).unwrap();
    let validate = |home: &Path, account: &Path| {
        chiperus(&root, home)
            .arg("--validate-config")
            .env("CHIPOLATA_TEST_ACCOUNT_HOME", account)
            .stdin(Stdio::null())
            .output()
            .unwrap()
    };
    let out = validate(&home, &account);
    refused(&out, "no-jstack");
    assert!(
        String::from_utf8_lossy(&out.stderr).contains(account.to_str().unwrap()),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(routes(&home), "", "HOME's jstack answered");
    // The account's jstack answers, whatever HOME names.
    let elsewhere = d.0.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    let out = validate(&elsewhere, &home);
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains("Configuration valid."));
    assert_eq!(routes(&home), "kitchen\nkitchen_status\n");
}

#[test]
fn an_event_appended_while_the_pane_waits_is_handled_on_the_tick_with_no_prompt() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    let startup = "The station for PIL-3 is dirty.";
    publish_events(
        &home,
        0,
        &[event(1, "park", "PIL-3", "dirty", "parks/pil-3")],
    );
    let stopped = run(&root, &home);
    let stderr = String::from_utf8_lossy(&stopped.stderr);
    assert!(
        !stopped.status.success() && stderr.contains("interactive colour terminal"),
        "{stderr}"
    );
    assert_eq!(
        places(&home).first(),
        Some(&1),
        "the event was handled before the pane failed"
    );

    let mut pane = Pane::open(&root, &home);
    pane.wait_for(startup, Duration::from_secs(2));

    let notice = "The station for PIL-1 is dirty.";
    publish_events(
        &home,
        1,
        &[
            event(2, "park", "PIL-1", "dirty", "parks/pil-1"),
            event(3, "park", "PIL-1", "dirty", "parks/pil-1"),
            event(4, "park", "PIL-2", "unresolved", "parks/pil-2"),
        ],
    );

    pane.wait_for(
        "The station for PIL-2 is unresolved.",
        Duration::from_secs(15),
    );
    assert_eq!(places(&home).first(), Some(&4));
    assert_eq!(pane.output.matches(notice).count(), 1, "{}", pane.output);
    assert!(pane.quit().success());

    publish_events(
        &home,
        4,
        &[event(5, "park", "PIL-4", "unresolved", "parks/pil-4")],
    );
    let mut pane = Pane::open(&root, &home);
    pane.wait_for(
        "The station for PIL-4 is unresolved.",
        Duration::from_secs(15),
    );
    assert!(
        !pane.output.contains(startup) && !pane.output.contains(notice),
        "{}",
        pane.output
    );
    assert!(pane.quit().success());
}

#[test]
fn a_held_landing_is_retried_after_chiperus_is_killed_and_restarted() {
    use std::os::unix::process::ExitStatusExt;

    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    fs::write(home.join("kitchen-on"), "").unwrap();
    publish_events(
        &home,
        0,
        &[event(
            1,
            "verdict",
            "candidate-1",
            "passed",
            "reviews/review-1",
        )],
    );
    publish_events(
        &home,
        1,
        &[event(
            2,
            "main-check",
            "previous",
            "passed",
            "main-checks/previous",
        )],
    );
    let killed = chiperus(&root, &home)
        .env("CHIPOLATA_CRASH_AT", "chef-retry-held-landing")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(killed.status.signal(), Some(libc::SIGKILL), "{killed:?}");
    assert_eq!(
        places(&home).first(),
        Some(&1),
        "the verdict was already handled"
    );
    let land = home.join("land.log");
    let attempts = || {
        fs::read_to_string(&land)
            .unwrap()
            .lines()
            .map(|line| {
                let signed: serde_json::Value = serde_json::from_str(line).unwrap();
                signed["envelope"].clone()
            })
            .collect::<Vec<_>>()
    };
    let first = attempts();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0]["request"]["candidate"], "candidate-1");
    fs::write(home.join("main-green"), "").unwrap();

    // Startup finishes recovery before requiring a terminal. Capture its refusal through pipes.
    let restart = || {
        let out = run(&root, &home);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(2), "{stderr}");
        assert!(stderr.contains("interactive colour terminal"), "{stderr}");
    };
    restart();
    assert_eq!(places(&home).first(), Some(&2));
    let recovered = attempts();
    assert_eq!(recovered.len(), 2, "the saved verdict was not retried");
    assert_eq!(recovered[1]["request"]["candidate"], "candidate-1");
    assert_ne!(recovered[1]["operation"], first[0]["operation"]);

    publish_events(
        &home,
        2,
        &[event(
            3,
            "main-check",
            "candidate-1",
            "passed",
            "main-checks/candidate-1",
        )],
    );
    restart();
    assert_eq!(places(&home).first(), Some(&3));
    assert_eq!(
        attempts(),
        recovered,
        "a completed landing was retried again"
    );
}

#[test]
fn jstack_gets_the_nodeterm_session_of_chiperus_pane_and_nothing_else_of_hers() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    // jstack's pane host opens cook panes through Nodeterm for the pane Chiperus runs in, so it needs that pane's
    // canvas grant; any other variable of hers stays behind.
    let out = chiperus(&root, &home)
        .arg("--validate-config")
        .env("NODETERM_CANVAS_CONTROL", "1")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        fs::read_to_string(home.join("session.log")).unwrap(),
        "NODETERM_CANVAS_CONTROL=1\n"
    );
}

#[test]
#[ignore = "planned executive chef journal target contract"]
fn chef_journal_records_tool_targets() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    fs::create_dir(root.join("notes")).unwrap();
    fs::write(root.join("notes/handbook.md"), "Refusal guidelines.\n").unwrap();

    // The binary resolves Codex next to its own installation, never via PATH.
    let binary = d.0.join("bin/chipolata");
    fs::create_dir(binary.parent().unwrap()).unwrap();
    fs::copy(env!("CARGO_BIN_EXE_chipolata"), &binary).unwrap();
    let libexec = d.0.join("libexec");
    fs::create_dir(&libexec).unwrap();
    for (name, script) in [
        ("codex", include_str!("chef_journal_provider.sh")),
        ("codex-code-mode-host", "#!/bin/sh\nexit 1\n"),
    ] {
        let path = libexec.join(name);
        fs::write(&path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let profile = home.join(".chipolata-codex");
    fs::create_dir(&profile).unwrap();
    fs::set_permissions(&profile, fs::Permissions::from_mode(0o700)).unwrap();
    let auth = profile.join("auth.json");
    fs::write(&auth, "{}").unwrap();
    fs::set_permissions(&auth, fs::Permissions::from_mode(0o600)).unwrap();

    let mut pane = Pane::open_binary(&binary, &root, &home);
    pane.wait_until("the executive chef to accept input", |output| {
        output.contains("Ready")
    });
    pane.terminal
        .write_all(b"Read the handbook and search the notes.\r")
        .unwrap();
    pane.wait_until(
        "the offline provider to finish both tools and return to Ready",
        |output| {
            output
                .split_once("Journal fixture finished.")
                .is_some_and(|(_, after)| after.contains("Ready"))
        },
    );
    let status = pane.quit();
    assert!(
        status.success(),
        "executive chef did not quit cleanly: {status}"
    );

    let journal = fs::read_dir(home.join(".chipolata-sessions"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|e| e == "jsonl"))
        .expect("the executive chef did not create a journal");
    let records: Vec<serde_json::Value> = fs::read_to_string(journal)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert!(
        records
            .iter()
            .any(|r| r["type"] == "outcome" && r["status"] == "completed"),
        "the journal did not record a completed turn: {records:?}"
    );
    let tools = ["read_file", "search_files"].map(|name| {
        let record = records
            .iter()
            .find(|r| r["type"] == "tool" && r["name"] == name)
            .unwrap_or_else(|| panic!("no {name} tool record in the completed turn"));
        assert_eq!(record["success"], true, "{name} did not succeed: {record}");
        record
    });
    assert_eq!(
        tools.map(|r| r["target"].as_str()),
        [Some("notes/handbook.md"), Some("\"Refusal\" in notes")],
        "the completed read_file and search_files calls did not retain their exact journal targets: {tools:?}"
    );
}
