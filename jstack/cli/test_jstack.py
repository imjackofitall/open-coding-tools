"""Tests for jstack sync and check. Run: python3 jstack/cli/test_jstack.py

Uses a small fixture jstack in .scratch/test/j7/; RealDisplay syncs the real
one into a throwaway repo there.
"""
import json
import os
import shutil
import subprocess
import sys
import time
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

    def test_uncommitted_jstack_is_refused_and_nothing_copied(self):
        git = lambda *a: subprocess.run(["git", "-C", str(self.js), *a], check=True, capture_output=True)
        git("init", "-q")
        git("add", ".")
        git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "jstack")
        (self.js / "hooks/gate.sh").write_text("exit 1\n")
        code, env = self.sync()
        self.assertEqual((code, env["errors"][0]["code"]), (3, "jstack-uncommitted"))
        self.assertIn("hooks/gate.sh", env["errors"][0]["message"])
        self.assertFalse((self.k / "kitchen").exists())
        # A change outside the shared parts does not block.
        (self.js / "hooks/gate.sh").write_text("exit 0\n")
        (self.js / "README.md").write_text("edited\n")
        self.assertEqual(self.sync()[0], 0)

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

    def test_display_lands_in_dashboard_and_kitchen_files_are_never_touched(self):
        for rel, text in {"dashboard/core/contract.ts": "core\n", "dashboard/modules/machine/index.ts": "m\n",
                          "dashboard/package.json": "{}\n", "dashboard/dash.config.ts": "jstack's sample\n",
                          "dashboard/fixtures/kitchen/x.ts": "sample\n", "dashboard/README.md": "readme\n",
                          "dashboard/node_modules/next/x.js": "dep\n"}.items():
            (self.js / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.js / rel).write_text(text)
        own = {"dashboard/dash.config.ts": "the kitchen's config\n",
               "dashboard/adapters/plans.ts": "the kitchen's adapter\n",
               "dashboard/modules/studio/index.ts": "the kitchen's module\n"}
        for rel, text in own.items():
            (self.k / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.k / rel).write_text(text)
        code, env = self.sync()
        self.assertEqual(code, 0, env)
        self.assertIn("dashboard/core/contract.ts", env["data"]["added"])
        self.assertEqual((self.k / "dashboard/modules/machine/index.ts").read_text(), "m\n")
        for rel in ("dashboard/fixtures", "dashboard/README.md", "dashboard/node_modules", "kitchen/dashboard"):
            self.assertFalse((self.k / rel).exists(), rel)
        self.assertEqual(self.check()[0], 0)
        # A new jstack version changes the core; the kitchen's files stay as they were.
        (self.js / "dashboard/core/contract.ts").write_text("core v2\n")
        code, env = self.sync()
        self.assertEqual((code, env["data"]["changed"]), (0, ["dashboard/core/contract.ts"]))
        for rel, text in own.items():
            self.assertEqual((self.k / rel).read_text(), text, rel)
        # A copied display file edited in place fails check, named by its kitchen path.
        (self.k / "dashboard/core/contract.ts").write_text("hand edit\n")
        code, env = self.check()
        self.assertEqual((code, env["data"]["drifted"]), (3, ["dashboard/core/contract.ts"]))


ROOT = HERE.parent.parent
TSC = ROOT / "node_modules/.bin/tsc"


@unittest.skipUnless(TSC.exists(), "needs npm install at the repo root for tsc")
class RealDisplay(unittest.TestCase):
    """The real jstack synced into a throwaway repo, then `dash init` there."""

    def test_sync_check_then_init_writes_a_config_that_type_checks(self):
        k = TMP / "real"
        shutil.rmtree(k, ignore_errors=True)
        k.mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(k)], check=True)
        # jstack's own test runs on whatever is being changed in it now.
        code, env = run("sync", "--from", str(HERE.parent), "--to", str(k), "--allow-uncommitted")
        self.assertEqual(code, 0, env["errors"])
        self.assertEqual(run("check", "--kitchen", str(k))[0], 0)
        self.assertFalse((k / "dashboard/dash.config.ts").exists())
        dash = k / "dashboard/bin/dash"
        p = subprocess.run([str(dash), "init"], capture_output=True, text=True, timeout=30)
        self.assertEqual(p.returncode, 0, p.stderr)
        config = (k / "dashboard/dash.config.ts").read_text()
        self.assertIn('kitchen: "real"', config)
        self.assertIn('root: process.env.DASH_ROOT ?? ".."', config)
        self.assertIn('"machine"', config)
        # A second init leaves the kitchen's config alone.
        (k / "dashboard/dash.config.ts").write_text(config + "// edited\n")
        subprocess.run([str(dash), "init"], capture_output=True, timeout=30)
        self.assertTrue((k / "dashboard/dash.config.ts").read_text().endswith("// edited\n"))
        # dash stop ends a server that ignores SIGTERM, as Next does while a page holds its event stream.
        # The server is a grandchild in its own session, like the one dash start leaves behind.
        pidfile = k / ".scratch/dash/dash.pid"
        pidfile.parent.mkdir(parents=True)
        subprocess.run([sys.executable, "-c",
                        "import os, signal, time\n"
                        "if os.fork() == 0:\n"
                        "    os.setsid(); signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
                        f"    open({str(pidfile)!r} + '.tmp', 'w').write(str(os.getpid()))\n"
                        f"    os.replace({str(pidfile)!r} + '.tmp', {str(pidfile)!r}); time.sleep(60)\n"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        for _ in range(50):
            if pidfile.exists():
                break
            time.sleep(0.1)
        pid = int(pidfile.read_text())
        p = subprocess.run([str(dash), "stop"], capture_output=True, text=True, timeout=30)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertRaises(ProcessLookupError, os.kill, pid, 0)
        # Type-check the config and everything it imports; node_modules resolve from the repo root.
        (k / "dashboard/tsconfig.check.json").write_text(json.dumps(
            {"extends": "./tsconfig.json", "compilerOptions": {"types": ["node"]}, "include": ["dash.config.ts", "core/**/*.d.ts"]}))
        p = subprocess.run([str(TSC), "--noEmit", "-p", str(k / "dashboard/tsconfig.check.json")],
                           capture_output=True, text=True, timeout=120)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)


if __name__ == "__main__":
    unittest.main()
