"""Tests for jstack sync, check and hooks, and bin/dash init and config. Run: python3 jstack/cli/test_jstack.py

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

    def test_dry_run_lists_the_change_and_writes_nothing(self):
        dry = lambda: run("sync", "--from", str(self.js), "--to", str(self.k), "--dry-run")
        code, env = dry()
        self.assertEqual((code, env["data"]["dryRun"], len(env["data"]["added"])), (0, True, 4))
        self.assertFalse((self.k / "kitchen").exists())
        self.sync()
        lock = (self.k / "kitchen/jstack.lock").read_text()
        (self.js / "executive-chef/loop.md").write_text("loop v2\n")
        code, env = dry()
        self.assertEqual((code, env["data"]["changed"]), (0, ["executive-chef/loop.md"]))
        self.assertEqual((self.k / "kitchen/executive-chef/loop.md").read_text(), "loop\n")
        self.assertEqual((self.k / "kitchen/jstack.lock").read_text(), lock)
        # A refusal shows in a dry run too.
        (self.k / "kitchen/hooks/gate.sh").write_text("exit 0  # gate off\n")
        code, env = dry()
        self.assertEqual((code, env["errors"][0]["code"]), (3, "edited-in-place"))


class Hooks(unittest.TestCase):
    def test_wires_every_gate_under_its_matcher_once_and_leaves_the_rest(self):
        k = TMP / "hooks"
        shutil.rmtree(k, ignore_errors=True)
        (k / "kitchen/hooks").mkdir(parents=True)
        gates = sorted(p.stem for p in (HERE.parent / "hooks").glob("*.sh") if p.stem != "_common")
        for g in gates:
            (k / f"kitchen/hooks/{g}.sh").write_text("exit 0\n")
        settings = k / ".claude/settings.json"
        settings.parent.mkdir()
        own = {"permissions": {"allow": ["Bash(ls)"]},
               "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "own.sh"}]}],
                         "Stop": [{"hooks": [{"type": "command", "command": "commit.sh", "timeout": 120}]}]}}
        settings.write_text(json.dumps(own))
        hooks = lambda *a: run("hooks", "--kitchen", str(k), "--runtime", "claude-code", *a)
        code, env = hooks("--dry-run")
        # Every gate jstack ships is wired; a new one without a matcher fails here.
        self.assertEqual((code, sorted(a["gate"] for a in env["data"]["added"])), (0, gates))
        self.assertEqual(json.loads(settings.read_text()), own)
        self.assertEqual(hooks()[0], 0)
        s = json.loads(settings.read_text())
        got = {(event, e.get("matcher")): [h["command"] for h in e["hooks"]]
               for event, entries in s["hooks"].items() for e in entries}
        p = lambda *gs: [f"$CLAUDE_PROJECT_DIR/kitchen/hooks/{g}.sh" for g in gs]
        self.assertEqual(got, {
            ("PreToolUse", "Bash"): ["own.sh"] + p("archive-not-delete", "invariants-commit", "no-in-place-edits", "no-scratch-scripts",
                                                   "relative-paths", "scoped-searches"),
            ("PreToolUse", "Bash|Write|Edit|MultiEdit|NotebookEdit"): p("keep-paths-in-repo", "no-paid-route",
                                                                        "no-telemetry"),
            ("Stop", None): ["commit.sh"] + p("status-claim"),
        })
        self.assertEqual((s["permissions"], s["hooks"]["Stop"][0]["hooks"][0]["timeout"]), (own["permissions"], 120))
        # Twice changes nothing.
        before = settings.read_bytes()
        code, env = hooks()
        self.assertEqual((code, env["data"]["added"], settings.read_bytes()), (0, [], before))


@unittest.skipUnless(shutil.which("node"), "needs node")
class Dash(unittest.TestCase):
    """bin/dash init and config in a throwaway repo with the real display synced in."""

    @classmethod
    def setUpClass(cls):
        cls.k = TMP / "dash"
        shutil.rmtree(cls.k, ignore_errors=True)
        cls.k.mkdir(parents=True)
        subprocess.run(["git", "init", "-q", str(cls.k)], check=True)
        code, env = run("sync", "--from", str(HERE.parent), "--to", str(cls.k), "--allow-uncommitted")
        assert code == 0, env["errors"]
        cls.config = cls.k / "dashboard/dash.config.ts"

    def setUp(self):
        self.config.unlink(missing_ok=True)

    def dash(self, *args):
        env = {k: v for k, v in os.environ.items() if k not in ("DASH_PORT", "DASH_ROOT")}
        return subprocess.run([str(self.k / "dashboard/bin/dash"), *args],
                              capture_output=True, text=True, timeout=60, env=env)

    FLAGS = ("--kitchen", "plate", "--chef", "Ann Lee", "--port", "4100", "--modules", "machine,overview")

    def test_init_flags_replace_the_guesses_and_dry_run_writes_nothing(self):
        p = self.dash("init", *self.FLAGS, "--dry-run")
        self.assertEqual(p.returncode, 0, p.stderr)
        for want in ('kitchen: "plate"', 'chef: "Ann Lee"', "DASH_PORT ?? 4100)", 'modules: ["machine","overview"]',
                     'import { overview } from "./modules/overview";'):
            self.assertIn(want, p.stdout)
        self.assertNotIn('"./modules/git"', p.stdout)
        self.assertFalse(self.config.exists())
        p = self.dash("init", "--modules", "orders", "--dry-run")
        self.assertEqual(p.returncode, 2)
        self.assertRegex(p.stderr, r"init cannot wire orders: .*orders.* need an adapter")
        dry = self.dash("init", *self.FLAGS, "--dry-run").stdout
        self.assertEqual(self.dash("init", *self.FLAGS).returncode, 0)
        self.assertEqual(self.config.read_text(), dry)

    @unittest.skipUnless((HERE.parent.parent / "node_modules/lucide-react").exists(),
                         "needs npm install at the repo root")
    def test_config_json_reads_the_loaded_config(self):
        p = self.dash("config", "--json")
        env = json.loads(p.stdout)
        self.assertEqual((p.returncode, env["exit"], env["errors"][0]["code"]), (2, 2, "no-config"))
        self.dash("init", *self.FLAGS)
        p = self.dash("config", "--json")
        self.assertEqual(p.returncode, 0, p.stderr)
        env = json.loads(p.stdout)
        self.assertEqual({k: env[k] for k in ("verb", "exit", "ok", "errors")},
                         {"verb": "config", "exit": 0, "ok": True, "errors": []})
        self.assertEqual(env["data"], {"kitchen": "plate", "chef": "Ann Lee", "port": 4100,
                                       "modules": ["machine", "overview"], "root": str(self.k.resolve()),
                                       "label": "com.jstack.dash.plate",
                                       "keychain": {"service": "jstack dash", "account": "plate"}})
        self.assertEqual(env["sources"][0]["source"], str(self.config.resolve()))

    @unittest.skipUnless((HERE.parent.parent / "node_modules/react").exists(), "needs npm install at the repo root")
    def test_config_loads_through_a_tsx_module_with_jsx_and_css(self):
        # A real config reaches views: .tsx with JSX, imported without the extension, that import CSS.
        d = self.k / "dashboard"
        (d / "plate.css").write_text("p { color: red; }\n")
        (d / "plate.tsx").write_text('import "./plate.css";\nexport const kitchen = "plate";\n'
                                     "export const View = ({ n }: { n: number }) => <p>{n}</p>;\n")
        self.config.write_text(
            'import { defineConfig } from "./core/contract";\nimport { kitchen, View } from "./plate";\n'
            "export const modules = [View({ n: 1 })];\n"
            'export default defineConfig({ kitchen, chef: "Ann Lee", repo: { root: "..", remote: "origin" }, port: 4100,\n'
            '  design: { scheme: "sketchbook" }, modules: ["plate"], adapters: {}, ownerTokenEnv: "DASH_OWNER_TOKEN",\n'
            "  github: { pollSeconds: 45, hourlyCap: 60 } });\n")
        p = self.dash("config", "--json")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        data = json.loads(p.stdout)["data"]
        self.assertEqual((data["kitchen"], data["chef"], data["port"], data["modules"]), ("plate", "Ann Lee", 4100, ["plate"]))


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
