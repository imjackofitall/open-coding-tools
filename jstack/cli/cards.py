"""Cards: one markdown file per card, .plans/<area>/cards/<ID>.md in the kitchen.

The format, the lock and the agent's side of the rules. fixtures/README.md is the format's spec;
the display's TypeScript library (dashboard/core/cards/) reads and writes the same bytes.
Python 3 stdlib only.
"""
import datetime
import json
import os
import re
import time
from pathlib import Path

STATUSES = ("idea", "shaping", "ready", "doing", "review", "done")
CARD_KEYS = ("id", "title", "area", "status", "owner", "agent", "size", "created", "updated",
             "acceptance", "suggestions", "log")
ITEM_KEYS = ("id", "text", "how", "command", "claim", "verified")
CLAIM_KEYS = ("result", "evidence", "by", "at", "note")
VERDICT_KEYS = ("result", "by", "at", "note")
SUGGESTION_KEYS = ("id", "by", "at", "text", "state")
LOG_KEYS = ("at", "by", "text")
LISTS = {"acceptance": ITEM_KEYS, "suggestions": SUGGESTION_KEYS, "log": LOG_KEYS}
MAPS = {"claim": CLAIM_KEYS, "verified": VERDICT_KEYS}
ID = re.compile(r"[A-Z][A-Z0-9]*-[0-9]+")
PLAIN = re.compile(r"[A-Za-z][A-Za-z0-9 _.,/@+()'?!-]*")
WORDS = {"null", "true", "false", "yes", "no", "on", "off", "y", "n"}
LOCK_WAIT, LOCK_STALE = 2.0, 30.0


class CardError(Exception):
    """A card that cannot be read, or a change the rules refuse. `code` names it; `fix` is the next command."""

    def __init__(self, code, message, fix="", refused=False):
        super().__init__(message)
        self.code, self.message, self.fix, self.refused = code, message, fix, refused


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- the format -------------------------------------------------------------------------------------

def _scalar_out(v):
    if v is None:
        return "null"
    if PLAIN.fullmatch(v) and not v.endswith(" ") and v.lower() not in WORDS:
        return v
    return json.dumps(v, ensure_ascii=False)


def _scalar_in(s):
    if s in ("", "null", "~"):
        return None
    if s == "[]":
        return []
    if s.startswith('"'):
        return json.loads(s)
    if s.startswith("'") and s.endswith("'") and len(s) > 1:
        return s[1:-1].replace("''", "'")
    return s


def _map_out(d, keys, ind):
    out = []
    for k in keys:
        v = d.get(k)
        if k in LISTS:
            if not v:
                out.append(f"{ind}{k}: []")
                continue
            out.append(f"{ind}{k}:")
            for item in v:
                lines = _map_out(item, LISTS[k], ind + "    ")
                out.append(f"{ind}  - " + lines[0][len(ind) + 4:])
                out.extend(lines[1:])
        elif k in MAPS and v is not None:
            out.append(f"{ind}{k}:")
            out.extend(_map_out(v, MAPS[k], ind + "  "))
        else:
            out.append(f"{ind}{k}: {_scalar_out(v)}")
    return out


def dumps(card):
    """The card's file text. Keys in the seam's order, two-space indent, every value a string or null."""
    front = "\n".join(_map_out(card, CARD_KEYS, ""))
    return f"---\n{front}\n---\n\n{card.get('body', '')}"


def _indent(line):
    return len(line) - len(line.lstrip(" "))


def _parse_front(lines):
    lines = [l.rstrip() for l in lines if l.strip() and not l.lstrip().startswith("#")]
    i = 0

    def mapping(ind):
        nonlocal i
        out = {}
        while i < len(lines) and _indent(lines[i]) == ind and not lines[i][ind:].startswith("- "):
            key, sep, rest = lines[i][ind:].partition(":")
            if not sep:
                raise ValueError(f"no colon in {lines[i].strip()!r}")
            i += 1
            rest = rest.strip()
            if rest:
                out[key] = _scalar_in(rest)
            elif i < len(lines) and (_indent(lines[i]) > ind or lines[i][ind:].startswith("- ")):
                out[key] = sequence(_indent(lines[i])) if lines[i].lstrip().startswith("- ") else mapping(_indent(lines[i]))
            else:
                out[key] = None
        return out

    def sequence(ind):
        nonlocal i
        out = []
        while i < len(lines) and _indent(lines[i]) == ind and lines[i][ind:].startswith("- "):
            lines[i] = " " * (ind + 2) + lines[i][ind + 2:]
            out.append(mapping(ind + 2))
        return out

    card = mapping(0)
    if i != len(lines):
        raise ValueError(f"cannot read {lines[i].strip()!r}")
    return card


def loads(text):
    """Parse a card file into a dict (front matter keys plus `body`). Raises ValueError on a bad card."""
    if not text.startswith("---\n"):
        raise ValueError("no front matter: the file must start with ---")
    end = text.find("\n---\n", 3)
    if end < 0:
        raise ValueError("the front matter has no closing ---")
    card = _parse_front(text[4:end].split("\n"))
    body = text[end + 5:]
    card["body"] = body[1:] if body.startswith("\n") else body
    validate(card)
    return card

def validate(card):
    for k in card:
        if k not in CARD_KEYS and k != "body":
            raise ValueError(f"unknown key {k}")
    for k in CARD_KEYS:
        if k in LISTS:
            if card.get(k) is None:
                card[k] = []
            if not isinstance(card[k], list):
                raise ValueError(f"{k} must be a list")
            for item in card[k]:
                if not isinstance(item, dict) or set(item) - set(LISTS[k]):
                    raise ValueError(f"a {k} entry has unknown keys")
        elif card.get(k) is not None and not isinstance(card[k], str):
            raise ValueError(f"{k} must be text")
    if not card.get("id") or not ID.fullmatch(card["id"]):
        raise ValueError(f"bad id {card.get('id')!r}")
    if card.get("status") not in STATUSES:
        raise ValueError(f"bad status {card.get('status')!r}")
    for item in card["acceptance"]:
        if item.get("how") not in ("command", "look"):
            raise ValueError(f"acceptance {item.get('id')}: how must be command or look")
        for k in MAPS:
            v = item.get(k)
            if v is not None and (not isinstance(v, dict) or v.get("result") not in ("pass", "fail")):
                raise ValueError(f"acceptance {item.get('id')}: {k} needs a result of pass or fail")


# --- finding and locking ----------------------------------------------------------------------------

def find(kitchen, card_id):
    """The card's path, or a CardError naming the fix."""
    if not ID.fullmatch(card_id):
        raise CardError("bad-id", f"{card_id} is not a card id (like PS-12)", "jstack.py card list")
    hits = sorted(Path(kitchen).glob(f".plans/*/cards/{card_id}.md"))
    if not hits:
        raise CardError("no-card", f"no card {card_id} under .plans/*/cards/", "jstack.py card list")
    return hits[0]


def all_cards(kitchen):
    """Every card file in the kitchen, by area then number."""
    def key(p):
        prefix, _, n = p.stem.rpartition("-")
        return (p.parent.parent.name, prefix, int(n))
    return sorted((p for p in Path(kitchen).glob(".plans/*/cards/*.md") if ID.fullmatch(p.stem)), key=key)


class _Lock:
    """<card>.md.lock, made with O_EXCL so Node's open(..., 'wx') and this agree. Older than 30 s is stale."""

    def __init__(self, path):
        self.path = Path(f"{path}.lock")

    def __enter__(self):
        deadline = time.monotonic() + LOCK_WAIT
        while True:
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
                os.write(fd, f"{os.getpid()} {now()}\n".encode())
                os.close(fd)
                return self
            except FileExistsError:
                try:
                    if time.time() - self.path.stat().st_mtime > LOCK_STALE:
                        self.path.unlink()
                        continue
                except FileNotFoundError:
                    continue
                if time.monotonic() > deadline:
                    raise CardError("card-locked", f"{self.path.name} is held by another writer", "", refused=True)
                time.sleep(0.05)

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)


def _load(path, text):
    try:
        return loads(text)
    except ValueError as e:
        raise CardError("bad-card", f"{path}: {e}", f"git diff -- {path}") from None


def read(path):
    return _load(path, Path(path).read_text(encoding="utf-8"))


def change(path, apply):
    """Under the lock: read the card, apply(card) to change it, and save it. Returns the saved card.

    A writer that skips the lock (a human's editor) can still save between the read and the rename,
    so the save happens only if the file still holds what apply saw; otherwise re-read and apply once
    more. A second change underneath refuses with card-changed and writes nothing."""
    with _Lock(path):
        for _ in range(2):
            before = Path(path).read_text(encoding="utf-8")
            card = _load(path, before)
            apply(card)
            card["updated"] = now()
            tmp = Path(f"{path}.{os.getpid()}.tmp")
            tmp.write_text(dumps(card), encoding="utf-8")
            if Path(path).read_text(encoding="utf-8") == before:
                os.replace(tmp, path)
                return card
            tmp.unlink()
    raise CardError("card-changed", f"{Path(path).name} changed twice while saving", "", refused=True)


# --- the agent's side of the rules ------------------------------------------------------------------

def one_line(text, what):
    if not text or not text.strip() or "\n" in text or "\r" in text:
        raise CardError("bad-text", f"{what} must be one line of text", "")
    return text.strip()


def log(card, by, text):
    card["log"].append({"at": now(), "by": by, "text": text})


def take(card, agent):
    if card["status"] != "ready":
        raise CardError("not-ready", f"{card['id']} is {card['status']}; agents take only ready cards",
                        "jstack.py card list --ready", refused=True)
    card["agent"], card["status"] = one_line(agent, "the agent's name"), "doing"
    log(card, card["agent"], "took the card")


def _item(card, item_id):
    for item in card["acceptance"]:
        if item.get("id") == item_id:
            return item
    raise CardError("no-item", f"{card['id']} has no acceptance item {item_id}", f"jstack.py card show {card['id']}")


def _working(card, agent):
    """The card's agent, when the card is taken and (if `agent` is given) it is theirs."""
    if card["status"] not in ("doing", "review") or not card.get("agent"):
        raise CardError("not-taken", f"{card['id']} is {card['status']}; take it first",
                        f"jstack.py card take {card['id']} --agent {agent or '<name>'}", refused=True)
    if agent and agent != card["agent"]:
        raise CardError("not-yours", f"{card['id']} is {card['agent']}'s card", "jstack.py card list --ready",
                        refused=True)
    return card["agent"]


def claim(card, item_id, result, evidence, note, agent=None):
    by = _working(card, agent)
    item = _item(card, item_id)
    if (item.get("verified") or {}).get("result") == "pass":
        raise CardError("verified", f"{item_id} is already verified pass by {item['verified'].get('by')}",
                        f"jstack.py card show {card['id']}", refused=True)
    item["claim"] = {"result": result, "evidence": one_line(evidence, "evidence"), "by": by, "at": now(),
                     "note": one_line(note, "the note")}
    log(card, by, f"claimed {item_id}: {result}")


def _by(card, agent, verb):
    by = agent or card.get("agent")
    if not by:
        raise CardError("no-agent", f"{card['id']} has no agent; say who you are",
                        f"jstack.py card {verb} {card['id']} --agent <name> <text>")
    return one_line(by, "the agent's name")


def suggest(card, text, agent=None):
    by = _by(card, agent, "suggest")
    n = max((int(s["id"][1:]) for s in card["suggestions"] if re.fullmatch(r"s[0-9]+", s.get("id") or "")), default=0)
    sid = f"s{n + 1}"
    card["suggestions"].append({"id": sid, "by": by, "at": now(), "text": one_line(text, "a suggestion"),
                                "state": "open"})
    log(card, by, f"suggested {sid}")
    return sid


def review(card, agent=None):
    by = _working(card, agent)
    if card["status"] != "doing":
        raise CardError("not-doing", f"{card['id']} is {card['status']}, not doing",
                        f"jstack.py card show {card['id']}", refused=True)
    missing = [i["id"] for i in card["acceptance"] if not i.get("claim")]
    if missing:
        raise CardError("unclaimed", f"{card['id']} has no claim yet for {', '.join(missing)}",
                        f"jstack.py card claim {card['id']} {missing[0]} --result pass --evidence <ref> --note <line>",
                        refused=True)
    card["status"] = "review"
    log(card, by, "ready for review")


def note(card, text, agent=None):
    log(card, _by(card, agent, "log"), one_line(text, "a log line"))
