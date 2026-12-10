//! Chiperus's launch, through the real binary. Every refusal must come before a pane opens or a model connects, so
//! the refusal tests never reach the terminal check, write a session journal or start Codex. The owner's installed
//! jstack is a stand-in at its installed path in a fixture account, which the debug build takes from
//! CHIPOLATA_TEST_ACCOUNT_HOME in place of the system's account record; jstack's own tests (jstack/cli/chef.test.ts)
//! cover the real broker. The Keychain is a test store the debug build takes from CHIPOLATA_TEST_KEYCHAIN; the real
//! one is never asked.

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
kitchen_status) echo '{"status":"done","result":{"kitchen":"pilot.0123456789abcdef","name":"pilot","binding":"b","level":1,"switch":{"state":"off","recorded":false,"since":""},"cooks":{"working":0,"quiet":0,"parked":0,"stopped":0},"cook_limit":2,"park_minutes":10,"cook_model":null,"epoch":"e1","seq":0}}' ;;
read_trail) echo '{"status":"done","result":{"tip":"t","rows":[],"next":""}}' ;;
read_events) after=$(printf '%s' "$input" | sed -n 's/.*"after":\([0-9]*\).*/\1/p')
  printf '{"status":"done","result":{"epoch":"e1","events":%s,"next":0}}\n' "$(cat "$HOME/events-after-$after.json" 2>/dev/null || echo '[]')" ;;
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

/// Chiperus in a real 40 by 120 terminal, so it opens its pane, with what it has drawn so far.
struct Pane {
    child: Child,
    terminal: fs::File,
    shown: mpsc::Receiver<String>,
    output: String,
}
impl Pane {
    fn open(root: &Path, home: &Path) -> Self {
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
        let mut command = Command::new(env!("CARGO_BIN_EXE_chipolata"));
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
        let deadline = Instant::now() + Duration::from_secs(10);
        while !(pane.output.contains("Chiperus") && pane.output.contains("Kitchen off")) {
            assert!(
                Instant::now() < deadline,
                "the pane never opened: {:?}",
                pane.output
            );
            thread::sleep(Duration::from_millis(50));
            pane.output.extend(pane.shown.try_iter());
        }
        pane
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
fn the_kitchen_checkout_and_path_never_choose_what_answers_for_jstack() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    let marker = d.0.join("ran");
    // The old bridge ran the checkout's own chiperus.ts with whatever bun came first on PATH. Neither may run now.
    let script = format!(
        "require('fs').writeFileSync({:?}, 'checkout');\n",
        marker.display().to_string()
    );
    for copy in ["jstack", "kitchen"] {
        let routes = root.join(copy).join("executive-chef");
        fs::create_dir_all(&routes).unwrap();
        fs::write(routes.join("chiperus.ts"), &script).unwrap();
    }
    let path = d.0.join("path");
    fs::create_dir(&path).unwrap();
    // Nor may a `security` found on PATH: the Keychain is reached through its API.
    for name in ["bun", "jstack", "security"] {
        fs::write(
            path.join(name),
            format!(
                "#!/bin/sh\necho path > {:?}\n",
                marker.display().to_string()
            ),
        )
        .unwrap();
        fs::set_permissions(path.join(name), fs::Permissions::from_mode(0o755)).unwrap();
    }
    let out = chiperus(&root, &home)
        .arg("--validate-config")
        .env("PATH", format!("{}:/usr/bin:/bin", path.display()))
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains("Kitchen: pilot"));
    assert_eq!(routes(&home), "kitchen\nkitchen_status\n");
    assert!(!marker.exists(), "something in the checkout or on PATH ran");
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
    assert_eq!(routes(&home), "kitchen\nkitchen_status\n");
}

#[test]
fn an_event_appended_while_the_pane_waits_is_handled_when_the_wake_notice_changes_with_no_prompt() {
    let d = dir();
    let (home, root) = setup(&d);
    grant(&root, &home);
    let pane = Pane::open(&root, &home);
    let event = |seq: u64| {
        format!(
            r#"[{{"seq":{seq},"epoch":"e1","time":"t","operation":"pilot.0123456789abcdef/chiperus/x","kind":"card","subject":"PIL-1","outcome":"changed","record":"","step":{seq},"closes":"","final":true}}]"#
        )
    };
    // jstack rewrites the notice by temp file and rename after each append, making its folder if it must.
    let kitchen = home.join("Library/Application Support/jstack/kitchens/pilot.0123456789abcdef");
    let notice = |seq: u64| {
        fs::create_dir_all(&kitchen).unwrap();
        let temp = kitchen.join(".notice-1");
        fs::write(&temp, format!(r#"{{"epoch":"e1","seq":{seq}}}"#)).unwrap();
        fs::rename(&temp, kitchen.join("notice")).unwrap();
    };
    // Nothing has read past the start, and the notice's folder does not exist yet: Chiperus watches the folder above.
    assert_eq!(places(&home).first(), Some(&0));
    assert!(!kitchen.exists());
    let handled = |seq: u64| {
        let deadline = Instant::now() + Duration::from_secs(5);
        while places(&home).first() != Some(&seq) {
            assert!(
                Instant::now() < deadline,
                "event {seq} was not handled on the notice: places {:?}, routes {}",
                places(&home),
                routes(&home)
            );
            thread::sleep(Duration::from_millis(20));
        }
    };
    for seq in [1, 2] {
        fs::write(
            home.join(format!("events-after-{}.json", seq - 1)),
            event(seq),
        )
        .unwrap();
        notice(seq);
        handled(seq);
    }
    assert!(pane.quit().success());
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
        .env("CHIPERUS_OWN", "x")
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
