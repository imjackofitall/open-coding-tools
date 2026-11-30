"""Tests for the decision trail. Run from the repo root:

  python3 -m unittest jstack/trail/test_trail.py
"""
import json
import os
import shutil
import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "trail.py")
ROOT = os.path.dirname(os.path.dirname(HERE))
SCRATCH = os.path.join(ROOT, ".scratch", "test", "j5-trail")


def run(*args):
    return subprocess.run([sys.executable, SCRIPT, *args], capture_output=True, text=True, check=True).stdout


def append(path, decision, **kw):
    fields = {"phase": "cook", "why": "w", "evidence": "e", "result": "ok", **kw}
    args = ["append", path, "--decision", decision]
    for k, v in fields.items():
        args += ["--" + k, v]
    run(*args)


class TrailTest(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(SCRATCH, ignore_errors=True)
        os.makedirs(SCRATCH)
        self.path = os.path.join(SCRATCH, "order.tsv")

    def rows(self):
        return json.loads(run("show", self.path, "--json"))

    def test_missing_file_gets_header_once(self):
        append(self.path, "one")
        append(self.path, "two")
        with open(self.path) as f:
            lines = f.read().splitlines()
        self.assertEqual(lines[0], "ts\tphase\tdecision\twhy\tevidence\tresult")
        self.assertEqual(lines.count(lines[0]), 1)
        self.assertEqual([r["decision"] for r in self.rows()], ["one", "two"])

    def test_tab_newline_and_backslash_round_trip(self):
        tricky = "a\tb\nc\r\\n d\\"
        append(self.path, tricky, why="line1\nline2")
        with open(self.path) as f:
            self.assertEqual(len(f.read().splitlines()), 2)
        (row,) = self.rows()
        self.assertEqual(row["decision"], tricky)
        self.assertEqual(row["why"], "line1\nline2")

    def test_concurrent_appends_lose_no_row(self):
        n = 40
        with ThreadPoolExecutor(max_workers=n) as pool:
            list(pool.map(lambda i: append(self.path, f"d{i}"), range(n)))
        rows = self.rows()
        self.assertEqual(sorted(r["decision"] for r in rows), sorted(f"d{i}" for i in range(n)))
        self.assertTrue(all(len(r) == 6 for r in rows))
        with open(self.path) as f:
            self.assertEqual(f.read().count("ts\tphase"), 1)


if __name__ == "__main__":
    unittest.main()
