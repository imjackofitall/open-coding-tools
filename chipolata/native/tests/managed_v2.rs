//! A version 2 managed cook through the real binary, launched as jstack's level-2 launcher launches it: a staged
//! install (the built binary, the Bun on PATH, a scripted Codex app-server), a private HOME with a saved sign-in, a
//! standalone shallow station on its slice branch, a terminal for the pane, the request on stdin, the hand-in pair on
//! descriptors 3 and 4, and the card channel on 5 and 6. The test plays jstack on both pairs.

use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd, RawFd},
        unix::{fs::PermissionsExt, process::CommandExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const ALLOCATION: &str = "0b7d5a8e-3c1f-4e2a-9d6b-1f2e3d4c5b6a";
const SLICE: &str = "CARD-1";
const MODEL: &str = "gpt-6.2-sol";
const BRIEF: &str = "Write the greeting.\nOwns: notes/\nCheck inputs: notes\n";
const CHECK: &str = "const fs = require('node:fs'); if (fs.readFileSync('notes/hello.txt', 'utf8') !== 'hello\\n') process.exit(1); console.log(process.cwd());";
const HELLO: &str = r#"create_file|{"path":"notes/hello.txt","text":"hello\n"}"#;
const CHECKED: &str = "run_check|{}";

/// The Codex app-server stand-in: signs in, admits the cook, then plays the tool calls in `calls`, one per line as
/// `tool|arguments`, each after the previous call's result, and completes the turn with priced usage. Every line it
/// receives goes to `model.log`.
const SERVER: &str = r###"#!/bin/sh
if [ "$1" = --version ]; then printf 'codex-cli 0.172.0\n'; exit; fi
dir='__DIR__'
reply() { printf '{"id":%s,"result":%s}\n' "$id" "$1"; }
notify() { printf '{"method":"%s","params":%s}\n' "$1" "$2"; }
tokens() { printf '{"totalTokens":%s,"inputTokens":%s,"outputTokens":%s,"cachedInputTokens":0,"cacheWriteInputTokens":0,"reasoningOutputTokens":0}' "$1" "$2" "$3"; }
usage() { notify thread/tokenUsage/updated "{\"threadId\":\"thread-1\",\"turnId\":\"turn-1\",\"tokenUsage\":{\"total\":$1,\"last\":$2,\"modelContextWindow\":32768}}"; }
raw() { notify rawResponse/completed "{\"threadId\":\"thread-1\",\"turnId\":\"turn-1\",\"responseId\":\"$1\",\"usage\":$2,\"usageMetadata\":null}"; }
turn() { printf '{"id":"turn-1","status":"%s","items":[],"itemsView":"notLoaded","rootTurnId":null,"error":null,"startedAt":null,"completedAt":null,"durationMs":null}' "$1"; }
complete() { notify turn/completed "{\"threadId\":\"thread-1\",\"turn\":$(turn "$1")}"; }
n=0
step() {
    n=$((n+1))
    spec=$(sed -n "${n}p" "$dir/calls")
    if [ -z "$spec" ]; then
        notify item/agentMessage/delta '{"threadId":"thread-1","turnId":"turn-1","itemId":"message-1","delta":"Done."}'
        raw "response-$n" "$(tokens 12 10 2)"
        usage "$(tokens $((12*n)) $((10*n)) $((2*n)))" "$(tokens 12 10 2)"
        complete completed
        return
    fi
    raw "response-$n" "$(tokens 12 10 2)"
    printf '{"id":"c%s","method":"item/tool/call","params":{"threadId":"thread-1","turnId":"turn-1","callId":"c%s","namespace":null,"tool":"%s","arguments":%s}}\n' "$n" "$n" "${spec%%|*}" "${spec#*|}"
}
while IFS= read -r line; do
    printf '%s\n' "$line" >> "$dir/model.log"
    id=${line#*'"id":'}; id=${id%%,*}
    case "$line" in
        '{"id":"c'*) step ;;
        *'"method":"initialize"'*) reply '{"userAgent":"fixture","codexHome":"fixture","platformFamily":"unix","platformOs":"macos"}' ;;
        *'"method":"initialized"'*) : ;;
        *'"method":"account/read"'*) reply '{"requiresOpenaiAuth":true,"userId":null,"workspaceRouting":null,"account":{"type":"chatgpt","email":null,"planType":"plus","workspaceName":null}}' ;;
        *'"method":"account/rateLimits/read"'*) reply '{"ordinaryUsageAllowed":true,"rateLimits":{"limitId":"codex","rateLimitReachedType":null},"rateLimitsByLimitId":null,"accountId":null,"rateLimitResetCredits":null,"rateLimitUpsell":null}' ;;
        *'"method":"model/list"'*) reply '{"data":[{"id":"gpt-6.2-sol","model":"gpt-6.2-sol","hidden":false,"displayName":"GPT","description":"","supportedReasoningEfforts":[],"defaultReasoningEffort":"medium","isDefault":true}],"nextCursor":null}' ;;
        *'"method":"config/read"'*) reply '{"config":{"mcp_servers":{}},"origins":{},"layers":null}' ;;
        *'"method":"thread/start"'*'"experimentalRawEvents":true'*) reply "{\"thread\":{\"id\":\"thread-1\",\"ephemeral\":true,\"environments\":[]},\"cwd\":\"$PWD\",\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"readOnly\",\"networkAccess\":false},\"modelProvider\":\"openai\",\"model\":\"gpt-6.2-sol\",\"runtimeWorkspaceRoots\":[],\"instructionSources\":[],\"serviceTier\":null,\"reasoningEffort\":null}" ;;
        *'"method":"turn/start"'*) reply "{\"turn\":$(turn inProgress)}"; step ;;
        *'"method":"turn/interrupt"'*) reply '{}'; complete interrupted ;;
        *) exit 1 ;;
    esac
done
"###;

struct Dir(PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn executable(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn copy_executable(from: &Path, to: &Path) {
    fs::copy(from, to).unwrap();
    fs::set_permissions(to, fs::Permissions::from_mode(0o755)).unwrap();
}

fn run(program: &Path, cwd: &Path, args: &[&str]) -> String {
    let out = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim_end().to_owned()
}

/// Test git, never the binary under test's: it builds the origin and inspects the station.
fn git(cwd: &Path, args: &[&str]) -> String {
    run(Path::new("/usr/bin/git"), cwd, args)
}

struct Kitchen {
    dir: Dir,
    prefix: PathBuf,
    home: PathBuf,
    station: PathBuf,
    base: String,
}

/// The staged install, private home and shallow standalone station on its slice branch, with the model's calls.
fn kitchen(calls: &[&str]) -> Kitchen {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let path = std::env::temp_dir().join(format!(
        "chipolata-managed-v2-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&path).unwrap();
    let dir = Dir(path.canonicalize().unwrap());
    let root = dir.0.clone();

    let prefix = root.join("prefix");
    fs::create_dir_all(prefix.join("bin")).unwrap();
    fs::create_dir_all(prefix.join("libexec")).unwrap();
    copy_executable(
        Path::new(env!("CARGO_BIN_EXE_chipolata")),
        &prefix.join("bin/chipolata"),
    );
    let bun = run(Path::new("/usr/bin/which"), &root, &["bun"]);
    copy_executable(
        &Path::new(&bun).canonicalize().unwrap(),
        &prefix.join("libexec/bun"),
    );
    executable(
        &prefix.join("libexec/codex"),
        &SERVER.replace("__DIR__", root.to_str().unwrap()),
    );
    executable(
        &prefix.join("libexec/codex-code-mode-host"),
        "#!/bin/sh\nexit 1\n",
    );
    fs::write(root.join("calls"), calls.join("\n") + "\n").unwrap();

    let home = root.join("home");
    let profile = home.join(".chipolata-codex");
    fs::create_dir_all(&profile).unwrap();
    fs::set_permissions(&profile, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(profile.join("auth.json"), "{}").unwrap();
    fs::set_permissions(profile.join("auth.json"), fs::Permissions::from_mode(0o600)).unwrap();

    let origin = root.join("origin");
    fs::create_dir(&origin).unwrap();
    git(&origin, &["init", "--quiet", "-b", "main"]);
    // Two commits, so the depth-1 clone is shallow; the owned folder exists for create_file.
    for (file, text) in [("README.md", "first\n"), ("notes/.keep", "second\n")] {
        fs::create_dir_all(origin.join(file).parent().unwrap()).unwrap();
        fs::write(origin.join(file), text).unwrap();
        git(&origin, &["add", file]);
        git(
            &origin,
            &[
                "-c",
                "user.name=Origin",
                "-c",
                "user.email=origin@example.invalid",
                "commit",
                "--quiet",
                "-m",
                text.trim(),
            ],
        );
    }
    let url = format!("file://{}", origin.display());
    git(&root, &["clone", "--quiet", "--depth=1", &url, "station"]);
    let station = root.join("station");
    git(
        &station,
        &["checkout", "--quiet", "-b", &format!("slice/{SLICE}")],
    );
    assert!(station.join(".git/shallow").is_file());
    // jstack's station gate stand-in: it records each commit it judged and refuses while `.git/gate-refuse` exists.
    executable(
        &station.join(".git/hooks/pre-commit"),
        "#!/bin/sh\ngit diff --cached --name-only >> .git/gate.log || exit 1\n[ ! -e .git/gate-refuse ] || { echo 'jstack station gate: refused' >&2; exit 1; }\n",
    );
    let base = git(&station, &["rev-parse", "HEAD"]);
    Kitchen {
        dir,
        prefix,
        home,
        station,
        base,
    }
}

struct Ran {
    code: Option<i32>,
    stderr: String,
    requests: Vec<Value>,
    completion: Option<Vec<u8>>,
}

fn pipe() -> (OwnedFd, OwnedFd) {
    let mut fds = [0; 2];
    assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
    // Above the cook's descriptors, and closed on exec: the child sees only what is moved into 3 to 6.
    let high = |fd: RawFd| unsafe {
        let moved = libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 20);
        assert!(moved >= 20);
        libc::close(fd);
        OwnedFd::from_raw_fd(moved)
    };
    (high(fds[0]), high(fds[1]))
}

fn broker_request(k: &Kitchen) -> fs::File {
    let git_path = run(Path::new("/usr/bin/xcrun"), &k.station, &["--find", "git"]);
    let request = k.dir.0.join("writer-request.json");
    let fixture = json!({
        "Launch": {
            "station": k.station, "slice": SLICE, "card": "CARD-1", "holder": "cook-a",
            "allocation": ALLOCATION, "brief": BRIEF, "check": {"source": CHECK},
            "model": MODEL, "base": k.base,
        },
        "Git": Path::new(&git_path).canonicalize().unwrap(),
        "Request": request,
    });
    let out = Command::new("go")
        .args([
            "test",
            "-count=1",
            "-run",
            "^TestManagedWriterRequestFixture$",
        ])
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../jstack/cli/go"))
        .env("GO111MODULE", "off")
        .env("GOENV", "off")
        .env("GOTOOLCHAIN", "local")
        .env("CGO_ENABLED", "0")
        .env("JSTACK_MANAGED_WRITER_FIXTURE", fixture.to_string())
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "jstack launch request: {}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    fs::File::open(request).unwrap()
}

/// Launches the cook as jstack's launcher does, with `answer` playing jstack on the card channel: it answers each
/// request, or closes the channel when it returns None.
fn launch(k: &Kitchen, answer: impl Fn(&Value) -> Option<Value> + Send + 'static) -> Ran {
    let request = broker_request(k);
    let (finalise_read, finalise_write) = pipe();
    let (ack_read, ack_write) = pipe();
    let (cards_read, cards_write) = pipe();
    let (answers_read, answers_write) = pipe();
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
    let mut command = Command::new(k.prefix.join("bin/chipolata"));
    command
        .arg("--managed-cook")
        .current_dir(&k.station)
        .env_clear()
        .env("HOME", &k.home)
        .env("PATH", "/usr/bin:/bin")
        .env("TERM", "xterm-ghostty")
        .stdin(Stdio::from(request))
        .stdout(Stdio::from(slave))
        .stderr(Stdio::piped());
    let moves = [
        (finalise_write.as_raw_fd(), 3),
        (ack_read.as_raw_fd(), 4),
        (cards_write.as_raw_fd(), 5),
        (answers_read.as_raw_fd(), 6),
    ];
    unsafe {
        command.pre_exec(move || {
            // A session of its own, with the pane's terminal as its controlling terminal, as a canvas pane gives.
            if libc::setsid() < 0 || libc::ioctl(1, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            for (from, to) in moves {
                if libc::dup2(from, to) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut child = command.spawn().unwrap();
    drop((finalise_write, ack_read, cards_write, answers_read));

    let mut screen = terminal.try_clone().unwrap();
    let pane = thread::spawn(move || {
        let (mut buf, mut seen) = ([0; 4096], Vec::new());
        while let Ok(n @ 1..) = screen.read(&mut buf) {
            seen.extend_from_slice(&buf[..n]);
        }
        // The pane's words without its escape sequences: enough to read a refusal in a failure message.
        let (mut text, mut escape) = (String::new(), false);
        for c in String::from_utf8_lossy(&seen).chars() {
            match c {
                '\x1b' => escape = true,
                c if escape => escape = c == '[' || !c.is_ascii_alphabetic() && c != '~',
                c if !c.is_control() => text.push(c),
                _ => text.push(' '),
            }
        }
        text.split_whitespace().collect::<Vec<_>>().join(" ")
    });
    let mut stderr = child.stderr.take().unwrap();
    let errors = thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&requests);
    let channel = thread::spawn(move || {
        let mut answers = fs::File::from(answers_write);
        for line in BufReader::new(fs::File::from(cards_read)).lines() {
            let Ok(line) = line else { break };
            let request: Value = serde_json::from_str(&line).unwrap();
            seen.lock().unwrap().push(request.clone());
            let Some(mut reply) = answer(&request) else {
                break;
            };
            reply["request"] = request["request"].clone();
            if writeln!(answers, "{reply}").is_err() {
                break;
            }
        }
    });
    // jstack's side of the hand-in: admit on byte 1, then read the completion to EOF.
    let handin = thread::spawn(move || {
        let mut finalise = fs::File::from(finalise_read);
        let mut flag = [0];
        finalise.read_exact(&mut flag).ok()?;
        assert_eq!(flag, [1]);
        fs::File::from(ack_write).write_all(&[1]).unwrap();
        let mut rest = Vec::new();
        finalise.read_to_end(&mut rest).unwrap();
        Some(rest)
    });
    let deadline = Instant::now() + Duration::from_secs(90);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("the cook did not finish");
        }
        thread::sleep(Duration::from_millis(50));
    };
    drop(terminal);
    // The pane is shown after the process's own error output, so a failure message carries both.
    let stderr = format!(
        "{}\n--- pane ---\n{}",
        errors.join().unwrap(),
        pane.join().unwrap()
    );
    channel.join().unwrap();
    let completion = handin.join().unwrap();
    let requests = requests.lock().unwrap().clone();
    Ran {
        code: status.code(),
        stderr,
        requests,
        completion,
    }
}

fn go(request: &Value) -> Value {
    match request["verb"].as_str() {
        Some("ready") => {
            json!({"verb":"go","baseline":{"outcome":"fail","status":1,"output":"Error: notes/hello.txt is missing\n"}})
        }
        Some("lease") => json!({"verb":"lease","held":true,"park":null}),
        Some(verb) => json!({"verb":verb,"status":"done"}),
        None => panic!("a request with no verb: {request}"),
    }
}

fn verbs(ran: &Ran) -> Vec<&str> {
    ran.requests
        .iter()
        .map(|r| r["verb"].as_str().unwrap())
        .collect()
}

fn model_log(k: &Kitchen) -> String {
    fs::read_to_string(k.dir.0.join("model.log")).unwrap_or_default()
}

fn journal(k: &Kitchen, session: &str) -> Vec<Value> {
    fs::read_to_string(
        k.home
            .join(".chipolata-sessions")
            .join(format!("{session}.jsonl")),
    )
    .unwrap()
    .lines()
    .map(|line| serde_json::from_str(line).unwrap())
    .collect()
}

fn assert_untouched(k: &Kitchen) {
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), k.base);
    assert_eq!(git(&k.station, &["status", "--porcelain"]), "");
}

#[test]
fn go_then_a_suggestion_one_owned_write_and_a_passing_check_hands_in_one_commit_with_v1_evidence() {
    let suggest = r#"suggest|{"text":"The greeting also needs docs/greeting.md","paths":["docs/greeting.md"]}"#;
    let k = kitchen(&[suggest, HELLO, CHECKED]);
    let ran = launch(&k, |request| Some(go(request)));
    assert_eq!(ran.code, Some(0), "{}", ran.stderr);

    assert_eq!(verbs(&ran), ["ready", "suggest", "lease"]);
    assert_eq!(ran.requests[0]["allocation"], ALLOCATION);
    assert_eq!(ran.requests[1]["paths"], json!(["docs/greeting.md"]));
    assert_eq!(
        ran.requests[1]["text"],
        "The greeting also needs docs/greeting.md"
    );
    let ids: std::collections::BTreeSet<_> = ran
        .requests
        .iter()
        .map(|r| r["request"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), ran.requests.len(), "request IDs repeat");
    // jstack's answer went back to the model, which carried on with what it owns.
    assert!(model_log(&k).contains(r#"\"verb\":\"suggest\""#));
    assert!(
        model_log(&k).contains("notes/hello.txt is missing"),
        "the model's task lacks the baseline"
    );

    let completion: Value = serde_json::from_slice(&ran.completion.unwrap()).unwrap();
    let commit = completion["commit"].as_str().unwrap();
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), commit);
    assert_eq!(
        git(&k.station, &["rev-parse", &format!("{commit}^")]),
        k.base
    );
    assert_eq!(
        git(&k.station, &["diff", "--name-only", &k.base, commit]),
        "notes/hello.txt"
    );
    assert_eq!(
        git(
            &k.station,
            &["log", "-1", "--format=%an <%ae>|%cn <%ce>|%s", commit]
        ),
        "Chipolata cook <cook@jstack.invalid>|Chipolata cook <cook@jstack.invalid>|CARD-1 CARD-1: hand-in"
    );
    assert_eq!(git(&k.station, &["status", "--porcelain"]), "");
    // The hand-in went through the station's own gate, which judged exactly the committed path.
    assert_eq!(
        fs::read_to_string(k.station.join(".git/gate.log")).unwrap(),
        "notes/hello.txt\n"
    );

    let records = journal(&k, completion["sessionId"].as_str().unwrap());
    let kinds: Vec<_> = records
        .iter()
        .map(|r| r["type"].as_str().unwrap())
        .collect();
    assert_eq!(kinds[0], "ready");
    assert_eq!(records[0]["workspace"], json!(k.station));
    assert_eq!(
        records[0]["assignment"],
        json!({"slice":SLICE,"holder":"cook-a","card":"CARD-1","allocationId":ALLOCATION})
    );
    let finalise = records
        .iter()
        .find(|r| r["type"] == "mutation-start" && r["name"] == "station-finalize")
        .expect("no station-finalize mutation");
    let plate = records.iter().find(|r| r["type"] == "plate_ready").unwrap();
    assert_eq!(plate["commit"], commit);
    assert_eq!(plate["assignment"], records[0]["assignment"]);
    assert_eq!(plate["evidence"]["status"], 0);
    let tail = &records[records.len() - 2..];
    assert_eq!(tail[0]["type"], "mutation-end");
    assert_eq!(tail[0]["id"], finalise["id"]);
    assert_eq!(tail[0]["status"], "completed");
    assert_eq!(tail[1]["type"], "termination");
    assert_eq!(tail[1]["status"], "completed");
    assert!(records.iter().all(|r| r["version"] == 1));
}

#[test]
fn clean_station_hands_in_launch_head_only_above_allocation_base() {
    for ahead in [false, true] {
        let mut k = kitchen(&[CHECKED]);
        fs::write(k.station.join("notes/hello.txt"), "hello\n").unwrap();
        git(&k.station, &["add", "notes/hello.txt"]);
        git(
            &k.station,
            &[
                "-c",
                "user.name=Cook",
                "-c",
                "user.email=cook@example.invalid",
                "commit",
                "--quiet",
                "-m",
                "Earlier work",
            ],
        );
        let head = git(&k.station, &["rev-parse", "HEAD"]);
        if !ahead {
            k.base = head.clone();
        }

        let ran = launch(&k, |request| Some(go(request)));
        assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), head);
        assert_eq!(git(&k.station, &["status", "--porcelain"]), "");
        if !ahead {
            assert_eq!(ran.code, Some(3), "{}", ran.stderr);
            assert!(
                ran.stderr.contains("The station has no changes"),
                "{}",
                ran.stderr
            );
            assert_eq!(ran.completion.as_deref(), Some(&b""[..]));
            continue;
        }
        assert_eq!(ran.code, Some(0), "{}", ran.stderr);
        let completion: Value = serde_json::from_slice(&ran.completion.unwrap()).unwrap();
        assert_eq!(completion["commit"], head);
        let session = completion["sessionId"].as_str().unwrap();
        let records = journal(&k, session);
        let plate = records.iter().find(|r| r["type"] == "plate_ready").unwrap();
        assert_eq!(plate["commit"], head);
        assert_eq!(plate["evidence"]["status"], 0);
        let log_cwd = |reference: &Value| {
            let id = reference["id"].as_str().unwrap();
            let log: Value = serde_json::from_slice(
                &fs::read(
                    k.home
                        .join(".chipolata-sessions")
                        .join(format!("{session}.logs"))
                        .join(format!("{id}.json")),
                )
                .unwrap(),
            )
            .unwrap();
            PathBuf::from(log["stdout"].as_str().unwrap().trim_end())
        };
        let live = records
            .iter()
            .find(|r| r["type"] == "tool" && r["name"] == "run_check" && r["status"] == 0)
            .unwrap();
        assert_eq!(log_cwd(&live["log"]), k.station);
        let cwd = log_cwd(&plate["evidence"]["log"]);
        assert!(
            cwd.parent() == Some(Path::new("/private/tmp"))
                && cwd
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("chipolata-plate-")),
            "retained hand-in check ran in {}, not a fresh checkout",
            cwd.display()
        );
        assert_eq!(records.last().unwrap()["status"], "completed");
    }
}

#[test]
fn clean_merge_with_the_allocation_base_tree_cannot_hand_in() {
    let mut k = kitchen(&[CHECKED]);
    git(&k.station, &["checkout", "-qb", "fixture-main"]);
    fs::write(k.station.join("notes/hello.txt"), "hello\n").unwrap();
    git(&k.station, &["add", "notes/hello.txt"]);
    git(
        &k.station,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-qm",
            "Main adds the greeting",
        ],
    );
    k.base = git(&k.station, &["rev-parse", "HEAD"]);
    git(&k.station, &["checkout", "-q", &format!("slice/{SLICE}")]);
    git(
        &k.station,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "merge",
            "-q",
            "--no-ff",
            "--no-edit",
            "fixture-main",
        ],
    );
    let head = git(&k.station, &["rev-parse", "HEAD"]);
    assert_ne!(head, k.base);
    assert_eq!(
        git(&k.station, &["diff", "--name-only", &k.base, &head]),
        ""
    );

    let ran = launch(&k, |request| Some(go(request)));
    assert_eq!(ran.code, Some(3), "{}", ran.stderr);
    assert!(
        ran.stderr.contains("The station has no changes"),
        "{}",
        ran.stderr
    );
    assert_eq!(ran.completion.as_deref(), Some(&b""[..]));
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&k.station, &["status", "--porcelain"]), "");
}

#[test]
fn clean_merge_cannot_hand_in_an_edit_main_moved_outside_scope() {
    let mut k = kitchen(&[CHECKED]);
    let commit = |message| {
        git(
            &k.station,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-qam",
                message,
            ],
        )
    };
    fs::write(k.station.join("notes/hello.txt"), "hello\n").unwrap();
    git(&k.station, &["add", "notes/hello.txt"]);
    commit("Common base");
    git(&k.station, &["checkout", "-qb", "fixture-main"]);
    git(&k.station, &["mv", "notes/.keep", "outside.txt"]);
    commit("Main moves the file outside the slice");
    k.base = git(&k.station, &["rev-parse", "HEAD"]);

    git(&k.station, &["checkout", "-q", &format!("slice/{SLICE}")]);
    fs::write(k.station.join("notes/.keep"), "second\nSlice edit\n").unwrap();
    commit("The slice edits the owned file");
    git(
        &k.station,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "merge",
            "-q",
            "--no-edit",
            "fixture-main",
        ],
    );
    let head = git(&k.station, &["rev-parse", "HEAD"]);
    assert_eq!(
        git(&k.station, &["diff", "--name-only", &k.base, &head]),
        "outside.txt"
    );

    let ran = launch(&k, |request| Some(go(request)));
    assert_eq!(ran.code, Some(3), "a clean merge handed in outside scope");
    assert!(ran.stderr.contains("does not own"));
    assert!(ran.stderr.contains("outside.txt"));
    assert_eq!(ran.completion.as_deref(), Some(&b""[..]));
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&k.station, &["status", "--porcelain"]), "");
}

#[test]
fn stop_ends_the_cook_before_any_model_turn_and_leaves_the_station_alone() {
    let k = kitchen(&[HELLO, CHECKED]);
    let ran = launch(&k, |request| {
        assert_eq!(request["verb"], "ready");
        Some(json!({"verb":"stop","reason":"the card changed since admission"}))
    });
    assert_ne!(ran.code, Some(0));
    assert!(
        ran.stderr.contains("the card changed since admission"),
        "{}",
        ran.stderr
    );
    assert_eq!(verbs(&ran), ["ready"]);
    assert!(!model_log(&k).contains("turn/start"));
    assert!(ran.completion.is_none());
    assert!(!k.home.join(".chipolata-sessions").exists());
    assert_untouched(&k);
}

#[test]
fn a_station_gate_that_refuses_stops_the_hand_in_and_the_branch_stays_on_base() {
    let k = kitchen(&[HELLO, CHECKED]);
    fs::write(k.station.join(".git/gate-refuse"), "").unwrap();
    let ran = launch(&k, |request| Some(go(request)));
    assert_eq!(ran.code, Some(3), "{}", ran.stderr);
    assert!(
        ran.stderr.contains("jstack station gate: refused"),
        "the gate's words were lost: {}",
        ran.stderr
    );
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), k.base);
    assert_eq!(ran.completion.as_deref(), Some(&b""[..]));
}

#[test]
fn a_station_without_its_gate_or_with_hooks_pointed_away_is_refused_before_the_model() {
    for unset in [true, false] {
        let k = kitchen(&[HELLO, CHECKED]);
        if unset {
            fs::remove_file(k.station.join(".git/hooks/pre-commit")).unwrap();
        } else {
            git(&k.station, &["config", "core.hooksPath", "/dev/null"]);
        }
        let ran = launch(&k, |request| Some(go(request)));
        assert_ne!(ran.code, Some(0));
        assert!(ran.stderr.contains("gate"), "{}", ran.stderr);
        assert!(!model_log(&k).contains("turn/start"));
        assert_untouched(&k);
    }
}

#[test]
fn a_lost_lease_refuses_the_write_and_ends_the_cook() {
    let k = kitchen(&[HELLO, CHECKED]);
    let ran = launch(&k, |request| match request["verb"].as_str() {
        Some("lease") => Some(json!({"verb":"lease","held":false,"park":null})),
        _ => Some(go(request)),
    });
    assert_eq!(ran.code, Some(3), "{}", ran.stderr);
    assert!(model_log(&k).contains("turn/start"));
    assert_eq!(verbs(&ran), ["ready", "lease"]);
    assert!(
        ran.stderr.contains("no longer holds this station's lease"),
        "{}",
        ran.stderr
    );
    assert!(!k.station.join("notes/hello.txt").exists());
    assert!(ran.completion.is_none());
    assert_untouched(&k);
}

#[test]
fn a_park_at_the_next_write_commits_the_work_as_wip_names_it_and_exits_0() {
    let second = r#"create_file|{"path":"notes/second.txt","text":"second\n"}"#;
    let k = kitchen(&[HELLO, second, CHECKED]);
    let leases = AtomicU64::new(0);
    let ran = launch(&k, move |request| match request["verb"].as_str() {
        Some("lease") if leases.fetch_add(1, Ordering::Relaxed) == 1 => {
            Some(json!({"verb":"lease","held":true,"park":{"deadline":"2026-12-08T00:10:00Z"}}))
        }
        _ => Some(go(request)),
    });
    assert_eq!(ran.code, Some(0), "{}", ran.stderr);
    assert_eq!(verbs(&ran), ["ready", "lease", "lease", "parked"]);
    let parked = ran.requests[3]["commit"].as_str().unwrap();
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), parked);
    assert_eq!(
        git(&k.station, &["rev-parse", &format!("{parked}^")]),
        k.base
    );
    assert_eq!(
        git(&k.station, &["log", "-1", "--format=%s", parked]),
        format!("wip: park {SLICE}")
    );
    assert_eq!(
        git(&k.station, &["diff", "--name-only", &k.base, parked]),
        "notes/hello.txt"
    );
    assert!(!k.station.join("notes/second.txt").exists());
    assert_eq!(git(&k.station, &["status", "--porcelain"]), "");
    assert!(ran.completion.is_none());
}

#[test]
fn a_park_with_nothing_to_commit_names_head() {
    let k = kitchen(&[HELLO, CHECKED]);
    let ran = launch(&k, |request| match request["verb"].as_str() {
        Some("lease") => {
            Some(json!({"verb":"lease","held":true,"park":{"deadline":"2026-12-08T00:10:00Z"}}))
        }
        _ => Some(go(request)),
    });
    assert_eq!(ran.code, Some(0), "{}", ran.stderr);
    assert_eq!(verbs(&ran), ["ready", "lease", "parked"]);
    assert_eq!(ran.requests[2]["commit"], k.base.as_str());
    assert!(!k.station.join("notes/hello.txt").exists());
    assert_untouched(&k);
}

#[test]
fn writes_outside_owns_are_refused_by_scope_and_by_the_finalise_gate() {
    let outside = r#"create_file|{"path":"outside.txt","text":"no\n"}"#;
    let k = kitchen(&[outside, HELLO, CHECKED]);
    // A change outside the brief's Owns already in the station: only the gate stands between it and the hand-in.
    fs::write(k.station.join("stray.txt"), "stray\n").unwrap();
    let ran = launch(&k, |request| Some(go(request)));
    assert_eq!(ran.code, Some(3), "{}", ran.stderr);
    assert!(!k.station.join("outside.txt").exists());
    assert!(
        ran.stderr.contains("does not own: stray.txt"),
        "the gate did not name the path: {}",
        ran.stderr
    );
    assert!(model_log(&k).contains("write-out-of-scope"));
    assert_eq!(verbs(&ran), ["ready", "lease", "lease"]);
    assert_eq!(git(&k.station, &["rev-parse", "HEAD"]), k.base);
    // jstack admitted the finalise; the gate then refused, so no completion followed the byte.
    assert_eq!(ran.completion.as_deref(), Some(&b""[..]));
    let sessions = k.home.join(".chipolata-sessions");
    let journal = fs::read_dir(&sessions)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .unwrap();
    let text = fs::read_to_string(journal).unwrap();
    assert!(!text.contains("plate_ready"));
    assert!(text.contains("station-finalize"));
}
