#!/usr/bin/env python3
"""jstack sync, check, hooks and card: copy jstack's shared parts into a kitchen,
keep the copies honest, wire the gates into an agent runtime, and work the board's cards.

Kitchens copy jstack rather than link it (docs/jstack/adopting.md). sync
copies the shared parts into <kitchen>/kitchen/ and the kitchen display's
into <kitchen>/dashboard/, and records a sha256 per copied file in
kitchen/jstack.lock. check refuses a copy
whose hash no longer matches, because a change to a shared part lands in
jstack first. sync refuses too rather than overwrite a local edit. hooks
merges the copied gates into <kitchen>/.claude/settings.json. card is the
agent's side of the board (cards.py): list, show, take, claim, suggest, review, log.

Usable as a library: sync(src, kitchen), check(kitchen), hooks(kitchen) and
card(verb, kitchen, args) return the envelope described in CONTRACT.md. Python 3 stdlib only.
"""
import argparse
import datetime
import hashlib
import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

import cards

PARTS = ("worker.md", "hooks", "trail", "executive-chef", "cli", "invariants")
# The display's shared parts, copied to <kitchen>/dashboard/. The kitchen's own files there
# (dash.config.ts, adapters/, modules/<kitchen>/) are never in this list, so sync never writes them.
DASH_PARTS = tuple("dashboard/" + p for p in (
    "core", "app", "bin", "modules", "package.json", "tsconfig.json", "next.config.ts",
    "proxy.ts", "vitest.config.ts", "VERSION"))
SKIP = {"__pycache__", ".DS_Store", "node_modules", ".next"}
LOCK = "jstack.lock"
DONE, ISSUES, COULD_NOT_RUN, REFUSED = 0, 1, 2, 3
SELF = shlex.quote(os.path.abspath(__file__))

# Each gate's Claude Code hook event and matcher, as its header comment and code describe it: the
# Bash-only gates on Bash; the gates that also read file writes on every write tool; status-claim on Stop.
# The test pins these and fails when jstack ships a gate that is not here.
WRITES = "Bash|Write|Edit|MultiEdit|NotebookEdit"
GATES = {
    "archive-not-delete": ("PreToolUse", "Bash"),
    "invariants-commit": ("PreToolUse", "Bash"),
    "keep-paths-in-repo": ("PreToolUse", WRITES),
    "no-in-place-edits": ("PreToolUse", "Bash"),
    "no-paid-route": ("PreToolUse", WRITES),
    "no-scratch-scripts": ("PreToolUse", "Bash"),
    "no-telemetry": ("PreToolUse", WRITES),
    "relative-paths": ("PreToolUse", "Bash"),
    "scoped-searches": ("PreToolUse", "Bash"),
    "status-claim": ("Stop", None),
}


def _now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _envelope(verb, code, data, errors, sources):
    return {"verb": verb, "exit": code, "ok": code == DONE, "data": data,
            "errors": errors, "sources": sources}


def _err(code, message, fix):
    return {"code": code, "message": message, "fix": fix}


def _files(src):
    """Every file in the shared parts, as {path relative to src: sha256}."""
    out = {}
    for part in PARTS + DASH_PARTS:
        p = src / part
        if p.is_file():
            out[part] = _sha(p)
        elif p.is_dir():
            for f in sorted(p.rglob("*")):
                rel = f.relative_to(src)
                if f.is_file() and not SKIP & set(rel.parts):
                    out[rel.as_posix()] = _sha(f)
    return out


def _dest(rel):
    """Where a lock entry lives, relative to the kitchen. Older locks hold only kitchen/ entries."""
    return rel if rel.startswith("dashboard/") else f"kitchen/{rel}"


def _read_lock(kitchen):
    return json.loads((kitchen / "kitchen" / LOCK).read_text())


def _sync_cmd(src, kitchen):
    return f"python3 {SELF} sync --from {shlex.quote(str(src))} --to {shlex.quote(str(kitchen))}"


def _edited(kitchen, rel, src):
    # The next step is to land the edit in jstack, then sync it back out.
    f = kitchen / _dest(rel)
    return _err("edited-in-place", f"{_dest(rel)} differs from {LOCK}; land the change in jstack first",
                f"cp {shlex.quote(str(f))} {shlex.quote(str(Path(src) / rel))}")


# Requirement: SYNC-1 A copy edited in place is refused, never overwritten
# check MUST exit 3 naming each copied file that differs from jstack.lock or is gone, and sync MUST
# refuse, writing nothing, rather than copy over a local edit. The fix lands the edit in jstack first.
# Scenario: WHEN a kitchen's copy of a gate is edited THEN check and sync refuse and the edit stays.
# Relied on: SYNC-1 test_edit_in_place_is_refused_and_never_overwritten
def check(kitchen):
    kitchen = Path(kitchen).resolve()
    lock_path = kitchen / "kitchen" / LOCK
    sources = [{"source": str(lock_path), "readAt": _now()}]
    try:
        lock = _read_lock(kitchen)
        lock["files"]
    except (OSError, ValueError, KeyError, TypeError) as e:
        fix = f"python3 {SELF} sync --from <jstack dir> --to {shlex.quote(str(kitchen))}"
        return _envelope("check", COULD_NOT_RUN, None,
                         [_err("no-lock", f"cannot read {lock_path}: {e}", fix)], sources)
    # sync stores where jstack was, relative to the kitchen, so the fix is exact.
    src = os.path.normpath(kitchen / lock["from"]) if lock.get("from") else "<jstack dir>"
    errors, drifted = [], []
    for rel, want in sorted(lock["files"].items()):
        f = kitchen / _dest(rel)
        if not f.is_file():
            errors.append(_err("deleted-in-place", f"{_dest(rel)} is in {LOCK} but missing",
                               _sync_cmd(src, kitchen)))
        elif _sha(f) != want:
            errors.append(_edited(kitchen, rel, src))
        else:
            continue
        drifted.append(_dest(rel))
    data = {"version": lock.get("version"), "files": len(lock["files"]), "drifted": drifted}
    return _envelope("check", REFUSED if errors else DONE, data, errors, sources)


# Requirement: SYNC-2 Only committed jstack is copied
# sync MUST refuse when jstack's shared parts have uncommitted changes, copying nothing.
# Scenario: WHEN a shared part has an uncommitted edit THEN sync refuses and the kitchen is untouched.
# Relied on: SYNC-2 test_uncommitted_jstack_is_refused_and_nothing_copied
#
# Requirement: SYNC-3 A dry run lists the change and writes nothing
# sync --dry-run SHALL list what it would add, change and remove, and any refusal, and MUST NOT write.
# Scenario: WHEN a dry run follows a change in jstack THEN it lists the change and the kitchen and lock stay as they were.
# Relied on: SYNC-3 test_dry_run_lists_the_change_and_writes_nothing
#
# Requirement: SYNC-4 The kitchen's own display files are never written
# sync MUST NOT write the kitchen's dash.config.ts, adapters/ or modules/<kitchen>/, on the first
# sync or any later one.
# Scenario: WHEN jstack's display core changes THEN sync updates it and the kitchen's own files stay as they were.
# Relied on: SYNC-4 test_display_lands_in_dashboard_and_kitchen_files_are_never_touched
def sync(src, kitchen, allow_uncommitted=False, dry_run=False):
    src, kitchen = Path(src).resolve(), Path(kitchen).resolve()
    sources = [{"source": str(src), "readAt": _now()}]
    if not kitchen.is_dir():
        return _envelope("sync", COULD_NOT_RUN, None,
                         [_err("no-kitchen", f"{kitchen} is not a directory", f"mkdir -p {shlex.quote(str(kitchen))}")],
                         sources)
    new = _files(src)
    if not new:
        return _envelope("sync", COULD_NOT_RUN, None,
                         [_err("no-jstack", f"{src} has none of {', '.join(PARTS)}",
                               _sync_cmd("<jstack dir>", kitchen))], sources)
    # The lock holds hashes, not a commit, so a copy of unfinished work would pass for jstack.
    # Outside git (a downloaded release) there is nothing to check.
    parts = [p for p in PARTS + DASH_PARTS if (src / p).exists()]
    dirty = subprocess.run(["git", "-C", str(src), "status", "--porcelain", "--untracked-files=all", "--", *parts],
                           capture_output=True, text=True)
    if dirty.returncode == 0 and dirty.stdout.strip() and not allow_uncommitted:
        return _envelope("sync", REFUSED, None,
                         [_err("jstack-uncommitted", f"{src} has uncommitted changes: " +
                               ", ".join(line[3:] for line in dirty.stdout.splitlines()),
                               f"git -C {shlex.quote(str(src))} status --short")], sources)
    base = kitchen / "kitchen"
    try:
        old = _read_lock(kitchen)["files"]
        sources.append({"source": str(base / LOCK), "readAt": _now()})
    except FileNotFoundError:
        old = {}

    # A target whose content is neither what jstack last shipped nor what it
    # ships now holds a local edit. Copying over it would lose that edit.
    errors = []
    for rel in sorted(set(old) | set(new)):
        f = kitchen / _dest(rel)
        if f.is_file() and _sha(f) not in {old.get(rel), new.get(rel)}:
            if rel in old:
                errors.append(_edited(kitchen, rel, src))
            else:
                errors.append(_err("kitchen-file-in-the-way",
                                   f"{_dest(rel)} is the kitchen's own file and jstack now ships one there",
                                   f"mv {shlex.quote(str(f))} {shlex.quote(str(f) + '.kitchen')}"))
    if errors:
        return _envelope("sync", REFUSED, None, errors, sources)

    added = sorted(r for r in new if r not in old)
    changed = sorted(r for r in new if r in old and new[r] != old[r])
    removed = sorted(r for r in old if r not in new)
    vfile = src / "VERSION"
    version = vfile.read_text().strip() if vfile.is_file() else \
        "sha256:" + hashlib.sha256(json.dumps(new, sort_keys=True).encode()).hexdigest()[:12]
    data = {"version": version, "added": added, "changed": changed, "removed": removed,
            "unchanged": len(new) - len(added) - len(changed), "dryRun": dry_run}
    if dry_run:
        return _envelope("sync", DONE, data, [], sources)
    for rel in new:
        f = kitchen / _dest(rel)
        if not f.is_file() or _sha(f) != new[rel]:
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_name(f.name + ".jstack-tmp")
            tmp.write_bytes((src / rel).read_bytes())
            os.chmod(tmp, (src / rel).stat().st_mode & 0o777)
            os.replace(tmp, f)
    for rel in removed:
        # Safe: the check above proved the copy is unedited jstack content.
        (kitchen / _dest(rel)).unlink(missing_ok=True)

    lock = {"version": version, "from": os.path.relpath(src, kitchen), "files": new}
    base.mkdir(exist_ok=True)
    tmp = base / (LOCK + ".tmp")
    tmp.write_text(json.dumps(lock, indent=2, sort_keys=True) + "\n")
    os.replace(tmp, base / LOCK)
    return _envelope("sync", DONE, data, [], sources)


# Requirement: SYNC-5 Every gate is wired once under its matcher, and nothing else moves
# hooks SHALL wire every gate jstack ships under its event and matcher, leave every other entry in
# settings.json alone, and change nothing on a second run.
# Scenario: WHEN hooks runs twice on a settings file with the kitchen's own hooks THEN each gate is there once and the rest is unchanged.
# Relied on: SYNC-5 test_wires_every_gate_under_its_matcher_once_and_leaves_the_rest
def hooks(kitchen, dry_run=False):
    """Merge the copied gates into <kitchen>/.claude/settings.json, leaving every other entry alone."""
    kitchen = Path(kitchen).resolve()
    gates_dir, path = kitchen / "kitchen" / "hooks", kitchen / ".claude" / "settings.json"
    sources = [{"source": str(gates_dir), "readAt": _now()}]
    gates = sorted(g for g in GATES if (gates_dir / f"{g}.sh").is_file())
    if not gates:
        return _envelope("hooks", COULD_NOT_RUN, None,
                         [_err("no-gates", f"{gates_dir} has none of jstack's gates",
                               f"python3 {SELF} sync --from <jstack dir> --to {shlex.quote(str(kitchen))}")], sources)
    try:
        settings = json.loads(path.read_text()) if path.exists() else {}
        if path.exists():
            sources.append({"source": str(path), "readAt": _now()})
        added, wired = [], []
        for gate in gates:
            event, matcher = GATES[gate]
            cmd = f"$CLAUDE_PROJECT_DIR/kitchen/hooks/{gate}.sh"
            entries = settings.setdefault("hooks", {}).setdefault(event, [])
            entry = next((e for e in entries if (e.get("matcher") or None) == matcher), None)
            if entry is None:
                entry = {"matcher": matcher, "hooks": []} if matcher else {"hooks": []}
                entries.append(entry)
            if any(h.get("command") == cmd for h in entry["hooks"]):
                wired.append(gate)
                continue
            entry["hooks"].append({"type": "command", "command": cmd})
            added.append({"gate": gate, "event": event, "matcher": matcher})
    except (OSError, ValueError, AttributeError, TypeError, KeyError) as e:
        return _envelope("hooks", COULD_NOT_RUN, None,
                         [_err("bad-settings", f"cannot merge into {path}: {e!r}",
                               f"python3 -m json.tool {shlex.quote(str(path))}")], sources)
    if added and not dry_run:
        path.parent.mkdir(exist_ok=True)
        tmp = path.with_name(path.name + ".jstack-tmp")
        tmp.write_text(json.dumps(settings, indent=2) + "\n")
        os.replace(tmp, path)
    data = {"runtime": "claude-code", "settings": str(path), "added": added, "wired": wired, "dryRun": dry_run}
    return _envelope("hooks", DONE, data, [], sources)


def _fix(fix, kitchen):
    """A cards.py fix as a command to run from here."""
    if not fix.startswith("jstack.py "):
        return fix
    return f"python3 {SELF} {fix[len('jstack.py '):]}" + ("" if kitchen == "." else f" --kitchen {shlex.quote(kitchen)}")


def _summary(c, rel):
    items = c["acceptance"]
    return {"id": c["id"], "title": c["title"], "area": c["area"], "status": c["status"], "owner": c["owner"],
            "agent": c["agent"], "size": c["size"], "updated": c["updated"], "path": rel,
            "acceptance": {"items": len(items), "claimed": sum(1 for i in items if i.get("claim")),
                           "verified": sum(1 for i in items if (i.get("verified") or {}).get("result") == "pass")}}


def card(verb, kitchen, a, argv=()):
    """The agent's side of a card. `a` holds the verb's arguments (argparse names)."""
    root = Path(kitchen).resolve()
    name = f"card {verb}"
    sources, errors = [], []
    rerun = f"python3 {SELF} " + shlex.join(argv)
    try:
        if verb == "list":
            rows = []
            for p in cards.all_cards(root):
                rel = str(p.relative_to(root))
                sources.append({"source": rel, "readAt": _now()})
                try:
                    c = cards.read(p)
                except cards.CardError as e:
                    errors.append(_err(e.code, e.message, f"git diff -- {shlex.quote(rel)}"))
                    continue
                if not a.ready or c["status"] == "ready":
                    rows.append(_summary(c, rel))
            return _envelope(name, ISSUES if errors else DONE, {"cards": rows}, errors, sources)
        path = cards.find(root, a.id)
        rel = str(path.relative_to(root))
        sources.append({"source": rel, "readAt": _now()})
        if verb == "show":
            c = cards.read(path)
            return _envelope(name, DONE, {**c, "path": rel}, [], sources)
        apply = {
            "take": lambda c: cards.take(c, a.agent),
            "claim": lambda c: cards.claim(c, a.item, a.result, a.evidence, a.note, a.agent),
            "suggest": lambda c: cards.suggest(c, " ".join(a.text), a.agent),
            "review": lambda c: cards.review(c, a.agent),
            "log": lambda c: cards.note(c, " ".join(a.text), a.agent),
        }[verb]
        c = cards.change(path, apply)
        return _envelope(name, DONE, {**_summary(c, rel), "did": c["log"][-1]["text"]}, [], sources)
    except cards.CardError as e:
        fix = _fix(e.fix, kitchen) if e.fix else (rerun if e.refused else f"python3 {SELF} card {verb} --help")
        return _envelope(name, REFUSED if e.refused else COULD_NOT_RUN, None, [_err(e.code, e.message, fix)], sources)
    except OSError as e:
        return _envelope(name, COULD_NOT_RUN, None, [_err("unreadable", str(e), rerun)], sources)


def _print_card(env):
    d = env["data"]
    if env["verb"] == "card list":
        for c in d["cards"]:
            a = c["acceptance"]
            who = f"  ({c['agent']})" if c["agent"] else ""
            print(f"{c['id']:<8} {c['status']:<8} {a['verified']}/{a['items']} verified  {c['title']}{who}")
        if not d["cards"]:
            print("no cards")
    elif env["verb"] == "card show":
        print(cards.dumps(d), end="")
    else:
        print(f"{d['id']} is {d['status']}: {d['did']}")


def _print_text(env):
    d = env["data"] or {}
    dry = " (dry run, nothing written)" if d.get("dryRun") else ""
    if env["verb"] == "sync" and env["ok"]:
        for kind in ("added", "changed", "removed"):
            for rel in d[kind]:
                print(f"{kind:8} {_dest(rel)}")
        print(f"jstack {d['version']}: {len(d['added'])} added, {len(d['changed'])} changed, "
              f"{len(d['removed'])} removed, {d['unchanged']} unchanged{dry}")
    elif env["verb"] == "hooks" and env["ok"]:
        for a in d["added"]:
            print(f"added    {a['event']} {a['matcher'] or '(every reply)'}: {a['gate']}")
        print(f"{d['settings']}: {len(d['added'])} gates added, {len(d['wired'])} already wired{dry}")
    elif env["verb"].startswith("card ") and env["data"]:
        _print_card(env)
    elif env["ok"]:
        print(f"jstack {d['version']}: {d['files']} copied files match {LOCK}")
    for e in env["errors"]:
        print(f"{e['code']}: {e['message']}\n  fix: {e['fix']}", file=sys.stderr)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="jstack")
    sub = ap.add_subparsers(dest="verb", required=True)
    s = sub.add_parser("sync", help="copy jstack's shared parts into <kitchen>/kitchen/ and <kitchen>/dashboard/")
    s.add_argument("--from", dest="src", required=True, metavar="JSTACK_DIR")
    s.add_argument("--to", dest="kitchen", required=True, metavar="KITCHEN_DIR")
    s.add_argument("--allow-uncommitted", action="store_true",
                   help="copy jstack's uncommitted changes too (jstack's own tests)")
    c = sub.add_parser("check", help="refuse copied files edited in place")
    c.add_argument("--kitchen", required=True, metavar="KITCHEN_DIR")
    h = sub.add_parser("hooks", help="wire the copied gates into <kitchen>/.claude/settings.json")
    h.add_argument("--kitchen", required=True, metavar="KITCHEN_DIR")
    h.add_argument("--runtime", required=True, choices=["claude-code"])
    k = sub.add_parser("card", help="the agent's side of the board's cards")
    cv = k.add_subparsers(dest="card_verb", required=True)
    kl = cv.add_parser("list", help="every card, by area")
    kl.add_argument("--ready", action="store_true", help="only cards a human has marked ready")
    ks = cv.add_parser("show", help="one card, as its file holds it")
    kt = cv.add_parser("take", help="take a ready card: it moves to doing")
    kt.add_argument("--agent", required=True, help="your name, as the card will show it")
    kc = cv.add_parser("claim", help="say an acceptance item passes or fails, with evidence")
    kc.add_argument("--result", required=True, choices=["pass", "fail"])
    kc.add_argument("--evidence", required=True, metavar="REF", help="a path, commit or url")
    kc.add_argument("--note", required=True, metavar="LINE")
    kg = cv.add_parser("suggest", help="propose a change for a human to accept or reject")
    kr = cv.add_parser("review", help="hand a doing card to a human: it moves to review")
    kg_log = cv.add_parser("log", help="add one line to the card's log")
    for p in (ks, kt, kc, kg, kr, kg_log):
        p.add_argument("id", metavar="CARD_ID")
    kc.add_argument("item", metavar="ACCEPTANCE_ID")
    for p in (kg, kg_log):
        p.add_argument("text", nargs="+")
    for p in (kc, kg, kr, kg_log):
        p.add_argument("--agent", help="your name; defaults to the card's agent")
    for p in (kl, ks, kt, kc, kg, kr, kg_log):
        p.add_argument("--kitchen", default=".", metavar="KITCHEN_DIR", help="the kitchen's root (default: here)")
        p.add_argument("--json", action="store_true")
    for p in (s, h):
        p.add_argument("--dry-run", action="store_true", help="say what would change and write nothing")
    for p in (s, c, h):
        p.add_argument("--json", action="store_true")
    argv = sys.argv[1:] if argv is None else argv
    a = ap.parse_args(argv)
    if a.verb == "card":
        env = card(a.card_verb, a.kitchen, a, argv)
    elif a.verb == "sync":
        env = sync(a.src, a.kitchen, a.allow_uncommitted, a.dry_run)
    elif a.verb == "hooks":
        env = hooks(a.kitchen, a.dry_run)
    else:
        env = check(a.kitchen)
    if a.json:
        print(json.dumps(env, indent=2))
    else:
        _print_text(env)
    return env["exit"]


if __name__ == "__main__":
    sys.exit(main())
