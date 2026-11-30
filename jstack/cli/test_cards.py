"""Tests for the card verbs (jstack.py card ...) and cards.py. Run: python3 jstack/cli/test_cards.py

Each test copies fixtures/kitchen/ (the cards the TypeScript library's tests also read) into a temp dir.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import cards  # noqa: E402

FIXTURES = HERE / "fixtures" / "kitchen"
CARDS = ".plans/studio/cards"


class Kitchen(unittest.TestCase):
    def setUp(self):
        self.k = Path(tempfile.mkdtemp(prefix="cards-"))
        shutil.copytree(FIXTURES, self.k, dirs_exist_ok=True)
        self.addCleanup(shutil.rmtree, self.k, True)

    def path(self, card_id):
        return self.k / CARDS / f"{card_id}.md"

    def text(self, card_id):
        return self.path(card_id).read_text(encoding="utf-8")

    def run_cli(self, *args):
        p = subprocess.run([sys.executable, str(HERE / "jstack.py"), "card", *args, "--kitchen", str(self.k), "--json"],
                           capture_output=True, text=True, timeout=30)
        env = json.loads(p.stdout)
        self.assertEqual(env["exit"], p.returncode, env)
        return p.returncode, env


class Format(unittest.TestCase):
    def test_fixtures_read_and_write_back_byte_for_byte(self):
        for f in sorted((FIXTURES / CARDS).glob("*.md")):
            text = f.read_text(encoding="utf-8")
            self.assertEqual(cards.dumps(cards.loads(text)), text, f.name)

    def test_values_that_yaml_would_misread_are_quoted(self):
        card = cards.loads((FIXTURES / CARDS / "PS-13.md").read_text(encoding="utf-8"))
        for title in ("null", "Yes", "12", "a: b", "ends in space ", "# hash", "-dash", "line\nbreak", ""):
            card["title"] = title
            self.assertEqual(cards.loads(cards.dumps(card))["title"], title)
            self.assertIn('title: "', cards.dumps(card))

    def test_a_bad_card_names_what_is_wrong(self):
        for text, why in (("no front matter", "front matter"), ("---\nid: PS-1\nstatus: idea\n", "closing"),
                          ("---\nid: PS-1\nstatus: started\n---\n", "status"),
                          ("---\nid: PS-1\nstatus: idea\ncolour: red\n---\n", "colour")):
            with self.assertRaisesRegex(ValueError, why):
                cards.loads(text)


class Verbs(Kitchen):
    def test_list_shows_every_card_and_ready_only_the_ready_ones(self):
        code, env = self.run_cli("list")
        self.assertEqual((code, [c["id"] for c in env["data"]["cards"]]), (0, ["PS-12", "PS-13"]))
        self.assertEqual(env["data"]["cards"][0]["acceptance"], {"items": 2, "claimed": 1, "verified": 0})
        code, env = self.run_cli("list", "--ready")
        self.assertEqual([c["id"] for c in env["data"]["cards"]], ["PS-13"])

    def test_list_names_a_broken_card_and_still_lists_the_rest(self):
        self.path("PS-12").write_text("---\nid: PS-12\n")
        code, env = self.run_cli("list")
        self.assertEqual((code, env["errors"][0]["code"], [c["id"] for c in env["data"]["cards"]]),
                         (1, "bad-card", ["PS-13"]))

    def test_show_gives_the_whole_card_with_its_body(self):
        code, env = self.run_cli("show", "PS-13")
        self.assertEqual((code, env["data"]["status"], env["data"]["path"]), (0, "ready", f"{CARDS}/PS-13.md"))
        self.assertTrue(env["data"]["body"].startswith("When a cook takes a card"))
        code, env = self.run_cli("show", "PS-99")
        self.assertEqual((code, env["errors"][0]["code"], env["data"]), (2, "no-card", None))

    def test_a_ready_card_goes_from_take_to_review_and_human_words_never_change(self):
        before = cards.loads(self.text("PS-13"))
        self.assertEqual(self.run_cli("take", "PS-13", "--agent", "cook-1")[0], 0)
        self.assertEqual(self.run_cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "shots/held.png",
                                      "--note", "The name shows under the title")[0], 0)
        self.assertEqual(self.run_cli("suggest", "PS-13", "Show", "the", "agent's", "face", "too")[0], 0)
        self.assertEqual(self.run_cli("log", "PS-13", "Checked in Safari as well")[0], 0)
        code, env = self.run_cli("review", "PS-13")
        self.assertEqual((code, env["data"]["status"], env["data"]["did"]), (0, "review", "ready for review"))

        after = cards.loads(self.text("PS-13"))
        self.assertEqual((after["agent"], after["status"]), ("cook-1", "review"))
        self.assertEqual(after["acceptance"][0]["claim"]["by"], "cook-1")
        self.assertIsNone(after["acceptance"][0]["verified"])
        self.assertEqual(after["suggestions"], [{**after["suggestions"][0], "id": "s1", "by": "cook-1",
                                                 "text": "Show the agent's face too", "state": "open"}])
        self.assertEqual([l["text"] for l in after["log"][2:]],
                         ["took the card", "claimed a1: pass", "suggested s1", "Checked in Safari as well",
                          "ready for review"])
        self.assertEqual((after["body"], after["title"], after["acceptance"][0]["text"]),
                         (before["body"], before["title"], before["acceptance"][0]["text"]))
        self.assertEqual(self.text("PS-13"), cards.dumps(after))

    def test_an_agent_takes_only_a_ready_card_and_nothing_changes_when_refused(self):
        text = self.text("PS-12")
        code, env = self.run_cli("take", "PS-12", "--agent", "cook-1")
        self.assertEqual((code, env["errors"][0]["code"]), (3, "not-ready"))
        self.assertIn("card list --ready", env["errors"][0]["fix"])
        self.assertEqual(self.text("PS-12"), text)

    def test_claims_need_the_card_taken_by_you_and_an_item_not_yet_passed(self):
        code, env = self.run_cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "x", "--note", "y")
        self.assertEqual((code, env["errors"][0]["code"]), (3, "not-taken"))
        self.run_cli("take", "PS-13", "--agent", "cook-1")
        code, env = self.run_cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "x", "--note", "y",
                                 "--agent", "cook-2")
        self.assertEqual((code, env["errors"][0]["code"]), (3, "not-yours"))
        code, env = self.run_cli("claim", "PS-13", "a9", "--result", "pass", "--evidence", "x", "--note", "y")
        self.assertEqual((code, env["errors"][0]["code"]), (2, "no-item"))
        code, env = self.run_cli("claim", "PS-13", "a1", "--result", "pass", "--evidence", "x", "--note", "two\nlines")
        self.assertEqual((code, env["errors"][0]["code"]), (2, "bad-text"))
        card = cards.loads(self.text("PS-13"))
        card["acceptance"][0]["verified"] = {"result": "pass", "by": "Ben", "at": cards.now(), "note": "Seen"}
        self.path("PS-13").write_text(cards.dumps(card), encoding="utf-8")
        code, env = self.run_cli("claim", "PS-13", "a1", "--result", "fail", "--evidence", "x", "--note", "y")
        self.assertEqual((code, env["errors"][0]["code"]), (3, "verified"))

    def test_review_needs_a_claim_on_every_item(self):
        self.run_cli("take", "PS-13", "--agent", "cook-1")
        code, env = self.run_cli("review", "PS-13")
        self.assertEqual((code, env["errors"][0]["code"]), (3, "unclaimed"))
        self.assertIn("card claim PS-13 a1", env["errors"][0]["fix"])
        self.assertEqual(cards.loads(self.text("PS-13"))["status"], "doing")

    def test_suggesting_on_an_untaken_card_needs_a_name(self):
        code, env = self.run_cli("suggest", "PS-13", "Split it")
        self.assertEqual((code, env["errors"][0]["code"]), (2, "no-agent"))
        code, env = self.run_cli("suggest", "PS-13", "Split it", "--agent", "cook-4")
        self.assertEqual((code, cards.loads(self.text("PS-13"))["status"]), (0, "ready"))


class Writes(Kitchen):
    def test_concurrent_writes_lose_nothing(self):
        procs = [subprocess.Popen([sys.executable, str(HERE / "jstack.py"), "card", "log", "PS-12", f"line {n}",
                                   "--kitchen", str(self.k), "--json"], stdout=subprocess.PIPE)
                 for n in range(8)]
        codes = [p.wait(timeout=30) for p in procs]
        for p in procs:
            p.stdout.close()
        self.assertEqual(codes, [0] * 8)
        texts = [l["text"] for l in cards.loads(self.text("PS-12"))["log"]]
        self.assertEqual(sorted(texts[-8:]), [f"line {n}" for n in range(8)])
        self.assertFalse(self.path("PS-12").with_name("PS-12.md.lock").exists())

    def test_a_change_underneath_is_reapplied_once_then_refused(self):
        path, calls = self.path("PS-12"), []

        def human_edits_then_log(card):
            calls.append(1)
            if len(calls) == 1:  # a human's editor saves between our read and our save
                path.write_text(self.text("PS-12").replace("Board: open it fast", "Board: open it faster"))
            cards.note(card, "after the edit")
        card = cards.change(path, human_edits_then_log)
        self.assertEqual((len(calls), card["title"], card["log"][-1]["text"]),
                         (2, "Board: open it faster", "after the edit"))

        def always_edited(card):
            path.write_text(self.text("PS-12") + "more\n")
        with self.assertRaises(cards.CardError) as e:
            cards.change(path, always_edited)
        self.assertEqual(e.exception.code, "card-changed")
        self.assertTrue(self.text("PS-12").endswith("more\nmore\n"))
        self.assertEqual(list(path.parent.glob("*.tmp")), [])

    def test_a_held_lock_refuses_and_a_left_behind_one_is_cleared(self):
        lock = self.path("PS-12").with_name("PS-12.md.lock")
        lock.write_text("4242\n")
        old_wait, cards.LOCK_WAIT = cards.LOCK_WAIT, 0.1
        self.addCleanup(setattr, cards, "LOCK_WAIT", old_wait)
        with self.assertRaises(cards.CardError) as e:
            cards.change(self.path("PS-12"), lambda c: cards.note(c, "x"))
        self.assertEqual((e.exception.code, e.exception.refused), ("card-locked", True))
        stale = time.time() - 60
        os.utime(lock, (stale, stale))
        cards.change(self.path("PS-12"), lambda c: cards.note(c, "x"))
        self.assertFalse(lock.exists())


if __name__ == "__main__":
    unittest.main()
