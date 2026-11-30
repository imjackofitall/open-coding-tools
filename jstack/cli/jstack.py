#!/usr/bin/env python3
"""jstack sync and jstack check: copy jstack's shared parts into a kitchen and
keep the copies honest.

Kitchens copy jstack rather than link it (docs/jstack/adopting.md). sync
copies the shared parts into <kitchen>/kitchen/ and the kitchen display's
into <kitchen>/dashboard/, and records a sha256 per copied file in
kitchen/jstack.lock. check refuses a copy
whose hash no longer matches, because a change to a shared part lands in
jstack first. sync refuses too rather than overwrite a local edit.

Usable as a library: sync(src, kitchen) and check(kitchen) return the
envelope described in CONTRACT.md. Python 3 stdlib only.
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

PARTS = ("worker.md", "hooks", "trail", "executive-chef", "cli")
# The display's shared parts, copied to <kitchen>/dashboard/. The kitchen's own files there
# (dash.config.ts, adapters/, modules/<kitchen>/) are never in this list, so sync never writes them.
DASH_PARTS = tuple("dashboard/" + p for p in (
    "core", "app", "bin", "modules", "package.json", "tsconfig.json", "next.config.ts",
    "proxy.ts", "vitest.config.ts", "VERSION"))
SKIP = {"__pycache__", ".DS_Store", "node_modules", ".next"}
LOCK = "jstack.lock"
DONE, ISSUES, COULD_NOT_RUN, REFUSED = 0, 1, 2, 3
SELF = shlex.quote(os.path.abspath(__file__))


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


def sync(src, kitchen, allow_uncommitted=False):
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

    vfile = src / "VERSION"
    version = vfile.read_text().strip() if vfile.is_file() else \
        "sha256:" + hashlib.sha256(json.dumps(new, sort_keys=True).encode()).hexdigest()[:12]
    lock = {"version": version, "from": os.path.relpath(src, kitchen), "files": new}
    base.mkdir(exist_ok=True)
    tmp = base / (LOCK + ".tmp")
    tmp.write_text(json.dumps(lock, indent=2, sort_keys=True) + "\n")
    os.replace(tmp, base / LOCK)
    data = {"version": version, "added": added, "changed": changed, "removed": removed,
            "unchanged": len(new) - len(added) - len(changed)}
    return _envelope("sync", DONE, data, [], sources)


def _print_text(env):
    d = env["data"] or {}
    if env["verb"] == "sync" and env["ok"]:
        for kind in ("added", "changed", "removed"):
            for rel in d[kind]:
                print(f"{kind:8} {_dest(rel)}")
        print(f"jstack {d['version']}: {len(d['added'])} added, {len(d['changed'])} changed, "
              f"{len(d['removed'])} removed, {d['unchanged']} unchanged")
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
    for p in (s, c):
        p.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    env = sync(a.src, a.kitchen, a.allow_uncommitted) if a.verb == "sync" else check(a.kitchen)
    if a.json:
        print(json.dumps(env, indent=2))
    else:
        _print_text(env)
    return env["exit"]


if __name__ == "__main__":
    sys.exit(main())
