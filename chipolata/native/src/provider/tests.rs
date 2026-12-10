use super::{
    Event, Provider, TurnRequest,
    process::{Config, fd, poll},
};
use serde_json::json;
use std::ffi::CString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn executable(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

fn fixture(mode: &str) -> (Fixture, Provider) {
    fixture_with_budget(mode, Duration::from_secs(240))
}

fn fixture_with_budget(mode: &str, turn_budget: Duration) -> (Fixture, Provider) {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "chipolata-provider-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    let root = Fixture(root);
    let workspace = root.0.join("work");
    let libexec = root.0.join("libexec");
    fs::create_dir(&workspace).unwrap();
    fs::create_dir(&libexec).unwrap();
    fs::write(libexec.join("mode"), mode).unwrap();
    let fifo = CString::new(libexec.join("continue").as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    executable(&libexec.join("codex-code-mode-host"), "#!/bin/sh\nexit 1\n");
    executable(&libexec.join("codex"), SERVER);
    let provider = Provider::start(Config {
        workspace,
        libexec,
        home: root.0.clone(),
        model: Some("gpt-6.2-sol".into()),
        turn_budget,
        log: Box::new(fs::File::create(root.0.join("stderr")).unwrap()),
    })
    .unwrap();
    (root, provider)
}

fn receive(provider: &mut Provider, mut check: impl FnMut(Event) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        for event in provider.take_events() {
            if check(event) {
                return;
            }
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for provider fixture"
        );
        poll(&mut [fd(provider.wake_fd(), libc::POLLIN)], Some(deadline)).unwrap();
    }
}

/// Writes the chef's settings file into the fixture's home, as Play Pen's Settings does.
fn settings(fixture: &Fixture, text: &str) -> PathBuf {
    let dir = fixture.0.join("Library/Application Support/Chipolata");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("settings.json");
    fs::write(&file, text).unwrap();
    file
}

fn sign_in(provider: &mut Provider) {
    provider.login(false).unwrap();
    receive(provider, |event| match event {
        Event::SignedIn => true,
        Event::Failed(f) => panic!("{f}"),
        _ => false,
    });
    provider.admit_cook().unwrap();
}

fn start(provider: &mut Provider) {
    sign_in(provider);
    receive(provider, |event| match event {
        Event::Admitted => true,
        Event::Failed(f) => panic!("{f}"),
        _ => false,
    });
    provider.turn(TurnRequest {
        prompt: "Run the assigned check".into(), instructions: "Use only registered tools".into(),
        project_rules: Vec::new(), history: None,
        tools: vec![json!({"type":"function","name":"run_check","description":"Run the assigned check","inputSchema":{"type":"object"}})],
    }).unwrap();
}

#[test]
fn cutoff_revokes_work_before_an_inflight_check_replies() {
    let (fixture, mut provider) = fixture("cutoff");
    settings(&fixture, r#"{"cookSpendStopUsd": 5, "other": true}"#);
    start(&mut provider);
    receive(&mut provider, |event| match event {
        Event::Tool { name, .. } => {
            assert_eq!(name, "run_check");
            true
        }
        Event::Failed(f) => panic!("{f}"),
        _ => false,
    });
    let mut signal = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(fixture.0.join("libexec/continue"))
        .unwrap();
    writeln!(signal, "check is still running").unwrap();
    let mut price = None;
    receive(&mut provider, |event| match event {
        Event::Usage(meter) => {
            price = meter.api_price_microusd;
            false
        }
        Event::Tool { .. } | Event::Completed => panic!("admitted work after the cutoff"),
        Event::Failed(f) => {
            assert_eq!((f.code, price), ("codex-cook-cutoff", Some(5_000_000)));
            assert_eq!(f.reason, "The cook reached the US$5 API-equivalent usage stop set in Play Pen's Settings");
            true
        }
        _ => false,
    });
}

#[test]
fn a_spending_stop_that_is_not_a_positive_number_refuses_the_cook() {
    for value in ["0", r#""25""#] {
        let (fixture, mut provider) = fixture("complete");
        let file = settings(&fixture, &format!(r#"{{"cookSpendStopUsd": {value}}}"#));
        sign_in(&mut provider);
        receive(&mut provider, |event| match event {
            Event::Failed(f) => {
                assert_eq!(f.code, "chipolata-settings");
                assert_eq!(
                    f.reason,
                    format!("{} sets cookSpendStopUsd to {value}, which is not a positive number", file.display())
                );
                assert!(f.next.starts_with("Set Cook spending stop in Play Pen's Settings"));
                true
            }
            Event::Admitted => panic!("admitted a cook with cookSpendStopUsd {value}"),
            _ => false,
        });
    }
}

#[test]
fn intermediate_charge_is_not_final_usage() {
    let (_fixture, mut provider) = fixture("late");
    start(&mut provider);
    finish_check(&mut provider);
    receive(&mut provider, |event| match event {
        Event::Failed(f) => {
            assert_eq!(f.code, "codex-cook-usage");
            true
        }
        Event::Completed => panic!("completed without final usage"),
        _ => false,
    });
}

#[test]
fn raw_charges_are_reconciled_without_double_counting() {
    let (_fixture, mut provider) = fixture("complete");
    start(&mut provider);
    finish_check(&mut provider);
    let mut last = None;
    receive(&mut provider, |event| match event {
        Event::Usage(meter) => {
            last = Some((meter.total_tokens, meter.api_price_microusd));
            false
        }
        Event::Completed => {
            assert_eq!(last, Some((24, Some(140))));
            true
        }
        Event::Failed(f) => panic!("{f}"),
        _ => false,
    });
}

#[test]
fn a_managed_check_can_complete_after_the_original_turn_deadline() {
    let budget = Duration::from_secs(1);
    let (_fixture, mut provider) = fixture_with_budget("complete", budget);
    start(&mut provider);
    let call = await_check(&mut provider);
    std::thread::sleep(budget);
    provider.reply(call, "Check result", true).unwrap();
    receive(&mut provider, |event| match event {
        Event::Completed => true,
        Event::Failed(f) => panic!("{f}"),
        _ => false,
    });
}

#[test]
fn a_failed_check_restores_only_the_remaining_turn_budget() {
    let (_fixture, mut provider) = fixture_with_budget("failed-check", Duration::from_secs(3));
    start(&mut provider);
    let call = await_check(&mut provider);
    let replied = Instant::now();
    provider.reply(call, "Check failed", false).unwrap();
    receive(&mut provider, |event| match event {
        Event::Failed(f) => {
            assert_eq!(f.code, "codex-timeout");
            assert!(replied.elapsed() < Duration::from_millis(2500));
            true
        }
        Event::Completed => panic!("completed after a failed check"),
        _ => false,
    });
}

#[test]
fn a_late_check_reply_does_not_revive_an_interrupted_turn() {
    let (_fixture, mut provider) = fixture("interrupted-check");
    start(&mut provider);
    let call = await_check(&mut provider);
    provider.interrupt().unwrap();
    provider.reply(call, "Late check result", true).unwrap();
    receive(&mut provider, |event| match event {
        Event::Failed(f) => {
            assert_eq!(f.code, "codex-cancelled");
            true
        }
        Event::Tool { .. } | Event::Completed => panic!("revived the interrupted turn"),
        _ => false,
    });
}

#[test]
fn a_refused_frame_is_logged_with_its_check() {
    let (fixture, mut provider) = fixture("malformed");
    provider.login(false).unwrap();
    receive(&mut provider, |event| matches!(event, Event::Failed(_)));
    let log = fs::read_to_string(fixture.0.join("stderr")).unwrap();
    let frame = r#"; frame: "{\"id\":1,\"result\":\"bad\"}""#;
    assert!(
        log.starts_with("Codex protocol check failed at src/provider/session.rs:")
            && log.ends_with(&format!("{frame}\n")),
        "{log}"
    );
}

fn finish_check(provider: &mut Provider) {
    let call = await_check(provider);
    provider.reply(call, "Check result", true).unwrap();
}

fn await_check(provider: &mut Provider) -> u64 {
    let mut handle = None;
    receive(provider, |event| match event {
        Event::Tool { call, .. } => {
            handle = Some(call);
            true
        }
        Event::Failed(f) => panic!("{f}"),
        _ => false,
    });
    handle.unwrap()
}
const SERVER: &str = r###"#!/bin/sh
if [ "$1" = --version ]; then printf 'codex-cli 0.172.0\n'; exit; fi
bin=${0%/*}
mode=$(cat "$bin/mode")
reply() { printf '{"id":%s,"result":%s}\n' "$id" "$1"; }
notify() { printf '{"method":"%s","params":%s}\n' "$1" "$2"; }
tokens() { printf '{"totalTokens":%s,"inputTokens":%s,"outputTokens":%s,"cachedInputTokens":0,"cacheWriteInputTokens":0,"reasoningOutputTokens":0}' "$1" "$2" "$3"; }
usage() { notify thread/tokenUsage/updated "{\"threadId\":\"thread-1\",\"turnId\":\"turn-1\",\"tokenUsage\":{\"total\":$1,\"last\":$2,\"modelContextWindow\":32768}}"; }
raw() { notify rawResponse/completed "{\"threadId\":\"thread-1\",\"turnId\":\"turn-1\",\"responseId\":\"$1\",\"usage\":$2,\"usageMetadata\":null}"; }
turn() { printf '{"id":"turn-1","status":"%s","items":[],"itemsView":"notLoaded","rootTurnId":null,"error":null,"startedAt":null,"completedAt":null,"durationMs":null}' "$1"; }
complete() { notify turn/completed "{\"threadId\":\"thread-1\",\"turn\":$(turn "$1")}"; }
call() { printf '{"id":"%s","method":"item/tool/call","params":{"threadId":"thread-1","turnId":"turn-1","callId":"%s","namespace":null,"tool":"run_check","arguments":{}}}\n' "$1" "$1"; }
while IFS= read -r line; do
    id=${line#*'"id":'}; id=${id%%,*}
    case "$line" in
        *'"method":"initialize"'*) if [ "$mode" = malformed ]; then reply '"bad"'; else reply '{"userAgent":"fixture","codexHome":"fixture","platformFamily":"unix","platformOs":"macos"}'; fi ;;
        *'"method":"initialized"'*) : ;;
        *'"method":"account/read"'*) reply '{"requiresOpenaiAuth":true,"userId":null,"workspaceRouting":null,"account":{"type":"chatgpt","email":null,"planType":"plus","workspaceName":null}}' ;;
        *'"method":"account/rateLimits/read"'*) reply '{"ordinaryUsageAllowed":true,"rateLimits":{"limitId":"codex","rateLimitReachedType":null},"rateLimitsByLimitId":null,"accountId":null,"rateLimitResetCredits":null,"rateLimitUpsell":null}' ;;
        *'"method":"model/list"'*) reply '{"data":[{"id":"gpt-6.2-sol","model":"gpt-6.2-sol","hidden":false,"displayName":"GPT","description":"","supportedReasoningEfforts":[],"defaultReasoningEffort":"medium","isDefault":true}],"nextCursor":null}' ;;
        *'"method":"config/read"'*) reply '{"config":{"mcp_servers":{}},"origins":{},"layers":null}' ;;
        *'"method":"thread/start"'*'"experimentalRawEvents":true'*) reply "{\"thread\":{\"id\":\"thread-1\",\"ephemeral\":true,\"environments\":[]},\"cwd\":\"$PWD\",\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"readOnly\",\"networkAccess\":false},\"modelProvider\":\"openai\",\"model\":\"gpt-6.2-sol\",\"runtimeWorkspaceRoots\":[],\"instructionSources\":[],\"serviceTier\":null,\"reasoningEffort\":null}" ;;
        *'"method":"turn/start"'*)
            reply "{\"turn\":$(turn inProgress)}"
            if [ "$mode" = cutoff ]; then
                call running-check
                IFS= read -r signal < "$bin/continue" || exit 1
                raw response-1 "$(tokens 1250000 1250000 0)"
                call never-admitted
            else
                first=$(tokens 12 10 2)
                raw response-1 "$first"
                if [ "$mode" = failed-check ] || [ "$mode" = interrupted-check ]; then
                    usage "$first" "$first"
                fi
                if [ "$mode" = failed-check ]; then sleep 1.25; fi
                call running-check
            fi ;;
        *'"method":"turn/interrupt"'*) reply '{}'; complete interrupted ;;
        *'"id":"running-check"'*'"error":'*) : ;;
        *'"id":"running-check"'*'"result":'*)
            if [ "$mode" = failed-check ]; then
                case "$line" in *'"success":false'*) continue ;; *) exit 1 ;; esac
            fi
            if [ "$mode" = interrupted-check ]; then exit 1; fi
            first=$(tokens 12 10 2)
            usage "$first" "$first"
            notify item/agentMessage/delta '{"threadId":"thread-1","turnId":"turn-1","itemId":"message-1","delta":"Check passed"}'
            if [ "$mode" = late ]; then
                complete completed
                raw response-2 "$first"
                usage "$(tokens 24 20 4)" "$first"
            else
                raw response-2 "$first"
                usage "$(tokens 24 20 4)" "$first"
                complete completed
            fi ;;
        *) exit 1 ;;
    esac
done
"###;
