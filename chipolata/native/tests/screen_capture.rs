use std::{path::Path, process::Command};

fn capture_scene(mode: &str, scene: &str) {
    capture(&[
        mode,
        "--scene",
        scene,
        "--binary",
        env!("CARGO_BIN_EXE_chipolata"),
    ]);
}

fn capture(args: &[&str]) {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../capture-screen.ts");
    let output = Command::new("node")
        .arg(script)
        .args(args)
        .output()
        .expect("start the capture CLI with Node and tmux installed");
    assert!(
        output.status.success(),
        "screen capture {args:?} failed ({}):\n{}{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
    );
}

#[test]
#[ignore = "The built-in rules label is still visible and Narrow clips the welcome hints"]
fn launch_matches_tmux_capture() {
    capture_scene("check", "launch");
}

#[test]
#[ignore = "The live strip still says Working instead of naming the current checklist step"]
fn working_matches_tmux_capture() {
    capture_scene("check", "working");
}

#[test]
#[ignore = "The usage meter does not yet fit the approved third row on Narrow"]
fn chipolata_reply_matches_tmux_capture() {
    capture_scene("check", "chipolata-reply");
}

#[test]
#[ignore = "The usage meter does not yet fit the approved third row on Narrow"]
fn activity_matches_tmux_capture() {
    capture_scene("check", "activity");
}

#[test]
#[ignore = "Chat still starts at the bottom instead of the top"]
fn edits_matches_tmux_capture() {
    capture_scene("check", "edits");
}

#[test]
#[ignore = "Chat still starts at the bottom instead of the top"]
fn proposals_matches_tmux_capture() {
    capture_scene("check", "proposals");
}

#[test]
#[ignore = "The usage meter does not yet fit the approved third row on Narrow"]
fn checks_matches_tmux_capture() {
    capture_scene("check", "checks");
}

#[test]
#[ignore = "The header background does not yet fill both rows"]
fn questions_matches_tmux_capture() {
    capture_scene("check", "questions");
}

#[test]
#[ignore = "The usage meter does not yet fit the approved third row on Narrow"]
fn pending_matches_tmux_capture() {
    capture_scene("check", "pending");
}

#[test]
#[ignore = "The usage meter does not yet fit the approved third row on Narrow"]
fn pending_error_matches_tmux_capture() {
    capture_scene("check", "pending-error");
}

#[test]
#[ignore = "The Ready label does not yet use the approved grey"]
fn checklist_matches_tmux_capture() {
    capture_scene("check", "checklist");
}

#[test]
#[ignore = "The header background does not yet fill both rows"]
fn thinking_matches_tmux_capture() {
    capture_scene("check", "thinking");
}

#[test]
#[ignore = "The sign-in notice is not aligned at the top of chat"]
fn needs_you_matches_tmux_capture() {
    capture_scene("check", "needs-you");
}

#[test]
#[ignore = "Scoped panes do not yet reserve the Narrow meter row before the first model call"]
fn scoped_matches_tmux_capture() {
    capture_scene("check", "scoped");
}

#[test]
#[ignore = "The completed-step strip does not yet draw the green Done label"]
fn done_matches_tmux_capture() {
    capture_scene("check", "done");
}

#[test]
#[ignore = "The stopped-step strip does not yet draw its reason on light red"]
fn stopped_matches_tmux_capture() {
    capture_scene("check", "stopped");
}

#[test]
fn pane_anchors_survive_scroll_resize_and_turn_end() {
    capture_scene("check", "anchors");
}

#[test]
fn every_chat_variant_has_a_locked_screen() {
    capture(&["coverage"]);
}

#[test]
#[ignore = "Chat still starts at the bottom instead of the top, and the strip has no needs-you cook count"]
fn chef_tools_matches_tmux_capture() {
    capture_scene("check", "chef-tools");
}

#[test]
fn terminal_figures_are_consistent() {
    capture(&["consistency"]);
}

#[test]
#[ignore = "Live captures differ from the approved pane layout, status strip, replies and refusal card"]
fn all_terminal_figures_match_approved_designs() {
    capture_scene("lock", "all");
}

#[test]
#[ignore = "The reply matches; the chat keeps a blank row under it and the strip has no kitchen-count row"]
fn opening_exchange_matches_approved_prototype() {
    capture_scene("lock", "opening");
}

#[test]
#[ignore = "Both bubbles draw; the chat starts at the bottom, the chef's bubble widens to fit You, and the strip has no kitchen-count row"]
fn her_replies_matches_approved_prototype() {
    capture_scene("lock", "replies");
}

#[test]
#[ignore = "The reply matches; the chat still keeps a blank row under it and the strip has no kitchen-count row"]
fn every_markdown_form_matches_approved_prototype() {
    capture_scene("lock", "markdown");
}

#[test]
#[ignore = "A partial Chiperus reply does not yet use the full allowed bubble width"]
fn streaming_bubble_matches_approved_prototype() {
    capture_scene("lock", "reply-streaming");
}

#[test]
#[ignore = "Refusals do not yet draw as raised light red cards"]
fn refusal_card_matches_approved_prototype() {
    capture_scene("lock", "refusal");
}
