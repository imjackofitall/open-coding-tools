#!/usr/bin/env python3
"""The decision trail: one TSV per order, one row per decision.

Why it exists: the executive chef's step 6 asks for a row per decision, so a
later reader (the chef, the sous chef, the dashboard) can see what was decided,
why, on what evidence, and how it went. Several cooks append to the same file,
so every append takes an exclusive flock.

  trail.py append <file> --phase P --decision D --why W --evidence E --result R
  trail.py show <file> [--json]

Values are escaped so a row is always one line: backslash, tab, newline and
carriage return become \\\\, \\t, \\n and \\r. `show --json` undoes that.
"""
import argparse
import datetime
import fcntl
import json
import os
import sys

FIELDS = ["ts", "phase", "decision", "why", "evidence", "result"]
HEADER = "\t".join(FIELDS) + "\n"
ESC = {"\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r"}
UNESC = {"\\": "\\", "t": "\t", "n": "\n", "r": "\r"}


def escape(value):
    return "".join(ESC.get(c, c) for c in value)


def unescape(value):
    out, chars = [], iter(value)
    for c in chars:
        if c == "\\":
            nxt = next(chars, "")
            out.append(UNESC.get(nxt, "\\" + nxt))
        else:
            out.append(c)
    return "".join(out)


def append(path, values):
    ts = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    row = "\t".join(escape(v) for v in [ts] + values) + "\n"
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            # Checked under the lock, so only the first cook writes the header.
            head = HEADER if os.fstat(f.fileno()).st_size == 0 else ""
            f.write(head + row)
            f.flush()
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def read_rows(path):
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    if not lines or lines[0] + "\n" != HEADER:
        sys.exit(f"trail: {path} has no trail header")
    return [dict(zip(FIELDS, map(unescape, line.split("\t")))) for line in lines[1:] if line]


def main(argv=None):
    p = argparse.ArgumentParser(prog="trail.py", description="The decision trail.")
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("append", help="append one decision row")
    a.add_argument("file")
    for name in FIELDS[1:]:
        a.add_argument("--" + name, required=True)
    s = sub.add_parser("show", help="print the trail")
    s.add_argument("file")
    s.add_argument("--json", action="store_true", help="rows as JSON, values unescaped")
    args = p.parse_args(argv)

    if args.cmd == "append":
        append(args.file, [getattr(args, n) for n in FIELDS[1:]])
    elif args.json:
        json.dump(read_rows(args.file), sys.stdout, indent=2, ensure_ascii=False)
        print()
    else:
        read_rows(args.file)  # refuse a file that is not a trail
        with open(args.file, encoding="utf-8") as f:
            sys.stdout.write(f.read())


if __name__ == "__main__":
    main()
