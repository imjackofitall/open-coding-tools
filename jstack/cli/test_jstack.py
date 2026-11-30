"""Tests for jstack sync and check. Run: python3 jstack/cli/test_jstack.py

Uses a small fixture jstack, not the real one, in .scratch/test/j7/.
"""
import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
TMP = HERE.parent.parent / ".scratch" / "test" / "j7"


def run(*args):
    p = subprocess.run([sys.executable, str(HERE / "jstack.py"), *args, "--json"],
                       capture_output=True, text=True, timeout=30)
    env = json.loads(p.stdout)
    assert env["exit"] == p.returncode, (env, p.returncode)
    return p.returncode, env


class SyncCheck(unittest.TestCase):
    def setUp(self):
        shutil.rmtree(TMP, ignore_errors=True)
        self.js, self.k = TMP / "jstack", TMP / "kitchen"
        for rel, text in {"worker.md": "rules\n", "hooks/gate.sh": "exit 0\n",
                          "executive-chef/loop.md": "loop\n", "cli/jstack.py": "pass\n",
                          "README.md": "not a part\n"}.items():
            (self.js / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.js / rel).write_text(text)
        (self.js / "hooks/gate.sh").chmod(0o755)
        self.k.mkdir()

    def sync(self):
        return run("sync", "--from", str(self.js), "--to", str(self.k))

    def check(self):
        return run("check", "--kitchen", str(self.k))

    def test_sync_then_check_passes(self):
        code, env = self.sync()
        self.assertEqual(code, 0, env)
        self.assertEqual(env["data"]["added"],
                         ["cli/jstack.py", "executive-chef/loop.md", "hooks/gate.sh", "worker.md"])
        self.assertFalse((self.k / "kitchen/README.md").exists())
        self.assertTrue((self.k / "kitchen/hooks/gate.sh").stat().st_mode & 0o100)
        code, env = self.check()
        self.assertEqual((code, env["errors"]), (0, []))

    def test_edit_in_place_is_refused_and_never_overwritten(self):
        self.sync()
        edited = self.k / "kitchen/hooks/gate.sh"
        edited.write_text("exit 0  # gate off\n")
        code, env = self.check()
        self.assertEqual(code, 3)
        self.assertEqual(env["data"]["drifted"], ["kitchen/hooks/gate.sh"])
        self.assertTrue(env["errors"][0]["fix"].startswith("cp "))
        # A sync must not wipe the edit either.
        code, env = self.sync()
        self.assertEqual(code, 3)
        self.assertEqual(edited.read_text(), "exit 0  # gate off\n")
        # A deleted shared file is refused too.
        edited.unlink()
        self.assertEqual(self.check()[0], 3)

    def test_second_sync_lists_exactly_the_changed_file(self):
        self.sync()
        own = self.k / "kitchen/executive-chef/kitchen-playbook.md"
        own.write_text("the kitchen's own\n")
        (self.js / "executive-chef/loop.md").write_text("loop v2\n")
        code, env = self.sync()
        self.assertEqual(code, 0, env)
        d = env["data"]
        self.assertEqual((d["added"], d["changed"], d["removed"]), ([], ["executive-chef/loop.md"], []))
        self.assertEqual((self.k / "kitchen/executive-chef/loop.md").read_text(), "loop v2\n")
        self.assertTrue(own.exists())
        self.assertEqual(self.check()[0], 0)


if __name__ == "__main__":
    unittest.main()
