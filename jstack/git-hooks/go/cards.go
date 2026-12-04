package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

var cardPath = regexp.MustCompile(`^\.plans/[^/]+/cards/`)
var cardFile = regexp.MustCompile(`^\.plans/[^/]+/cards/[A-Z][A-Z0-9]*-[1-9][0-9]*\.md$`)
var proofLine = regexp.MustCompile(`(?m)^(Card-Write|Card-Owner|Card-Chef): ([0-9a-f]+) ([0-9a-f]+) ([0-9a-f]+) ([^\r\n\x{2028}\x{2029}]+)\r?$`)
var chefLine = regexp.MustCompile(`(?m)^Card-By: ([^\r\n\x{2028}\x{2029}]+)\r?$`)
var hexKey = regexp.MustCompile(`^[0-9a-f]{64}$`)

func key(dir, name string) []byte {
	if dir == "" {
		return nil
	}
	raw, _ := os.ReadFile(filepath.Join(dir, name))
	text := trim(string(raw))
	if !hexKey.MatchString(text) {
		return nil
	}
	out, _ := hex.DecodeString(text)
	return out
}

func (r row) signedText(kind string) []byte {
	return []byte(kind + "\x00" + r.rel + "\x00" + r.old + "\x00" + r.next)
}

func (r row) hasMAC(kind string, key, seal []byte) bool {
	if len(key) != 32 || len(seal) != sha256.Size {
		return false
	}
	h := hmac.New(sha256.New, key)
	h.Write(r.signedText(kind))
	return hmac.Equal(h.Sum(nil), seal)
}

type cardInput struct{ Text, Rel string }
type parsedCard struct {
	OK   bool
	Card *card
	Why  string
}

func (g gate) readCards(input []cardInput) ([]parsedCard, error) {
	if len(input) == 0 {
		return nil, nil
	}
	data, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command("bun", "run", "--config=/dev/null", "--no-install", "--no-env-file",
		filepath.Join(g.top, "git-hooks/go/card-read.ts"), filepath.Join(g.core, "cards/card.ts"))
	cmd.Dir, cmd.Stdin = g.root, bytes.NewReader(data)
	r := capture(cmd)
	var reply struct {
		Error string
		Cards []parsedCard
	}
	if r.err != nil {
		if r.stderr != "" {
			return nil, fmt.Errorf("%s", strings.SplitN(r.stderr, "\n", 2)[0])
		}
		return nil, r.err
	}
	if err := json.Unmarshal([]byte(r.stdout), &reply); err != nil {
		return nil, err
	}
	if reply.Error != "" {
		return nil, fmt.Errorf("%s", reply.Error)
	}
	if len(reply.Cards) != len(input) {
		return nil, fmt.Errorf("card reader returned the wrong number of cards")
	}
	for _, p := range reply.Cards {
		if p.OK != (p.Card != nil) {
			return nil, fmt.Errorf("card reader returned an invalid card")
		}
	}
	return reply.Cards, nil
}

func (g gate) cards(message string, rows []row) []string {
	if !slices.ContainsFunc(rows, func(r row) bool { return cardPath.MatchString(r.rel) }) {
		return nil
	}
	if g.core == "" {
		return []string{fmt.Sprintf("this commit changes cards, and there is no card library beside %s to check them with. Run jstack sync.", g.top)}
	}
	seals := proofLine.FindAllStringSubmatch(message, -1)
	seal := func(kind string, r row) []byte {
		for _, s := range seals {
			if s[1] == kind && s[2] == r.old && s[3] == r.next && s[5] == r.rel {
				v, err := hex.DecodeString(s[4])
				if err == nil {
					return v
				}
				break // Only the first matching trailer counts.
			}
		}
		return nil
	}
	cmd := exec.Command("git", "-C", g.root, "rev-parse", "--path-format=absolute", "--git-common-dir")
	for _, entry := range os.Environ() {
		if name, _, _ := strings.Cut(entry, "="); !slices.Contains([]string{"GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX"}, name) {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	keyDir := ""
	if r := capture(cmd); r.err == nil {
		keyDir = filepath.Join(trim(r.stdout), "jstack")
	}
	write := key(keyDir, "card.key")
	merging := git("rev-parse", "-q", "--verify", "MERGE_HEAD").err == nil
	type change struct {
		row
		problem       string
		before, after int
	}
	var changes []change
	input := []cardInput{}
	for _, r := range rows {
		if !cardPath.MatchString(r.rel) || merging && trim(git("rev-parse", "-q", "--verify", "MERGE_HEAD:"+r.rel).stdout) == r.next {
			continue
		}
		c := change{row: r, before: -1}
		switch {
		case r.status == "D":
			c.problem = r.rel + " is deleted. A card is never deleted: the human moves it to done on the board."
		case !cardFile.MatchString(r.rel):
			c.problem = r.rel + " is not a card (<ID>.md). Nothing but cards lives in a cards/ folder."
		case !r.hasMAC("card-write", write, seal("Card-Write", r)):
			c.problem = fmt.Sprintf("%s was changed by hand. A card changes only through `jstack card` (an agent) or the display (the human), and each commits its own change. Drop this edit (git restore --staged --worktree -- %s) and make the change with jstack card.", r.rel, r.rel)
		default:
			text, err := blob(r.next)
			if err != nil {
				return []string{err.Error()}
			}
			c.after = len(input)
			input = append(input, cardInput{text, r.rel})
			if !zero.MatchString(r.old) {
				text, err := blob(r.old)
				if err != nil {
					return []string{err.Error()}
				}
				c.before = len(input)
				input = append(input, cardInput{text, r.rel})
			}
		}
		changes = append(changes, c)
	}
	parsed, err := g.readCards(input)
	if err != nil {
		return []string{fmt.Sprintf("the shared card library cannot load (%s), so the cards in this commit cannot be checked. Use Bun 1.4.5 and install the display's dependencies in %s.", err, filepath.Dir(g.core))}
	}
	pub := key(keyDir, "owner.pub")
	chef := key(keyDir, "chef.key")
	by := chefLine.FindStringSubmatch(message)
	var out []string
	for _, c := range changes {
		if c.problem != "" {
			out = append(out, c.problem)
			continue
		}
		now := parsed[c.after]
		if !now.OK {
			out = append(out, c.rel+" is not a card any more: "+now.Why)
			continue
		}
		var before *card
		if c.before >= 0 {
			before = parsed[c.before].Card
		}
		why := humanOnly(before, now.Card)
		if why == "" || pub != nil && ed25519.Verify(pub, c.signedText("card-owner"), seal("Card-Owner", c.row)) {
			continue
		}
		who := " (or the executive chef for him, through jstack card --chef)"
		if by != nil && trim(by[1]) != "" && c.hasMAC("card-chef", chef, seal("Card-Chef", c.row)) {
			why = ownerOnly(before, now.Card)
			if why == "" {
				continue
			}
			who = ""
		}
		missing := ""
		if pub == nil {
			missing = " This clone has no owner key yet: dash install makes one."
		}
		out = append(out, fmt.Sprintf("%s: %s, and only the human does that%s, on the board with the owner key (dash open asks for it once).%s", c.rel, why, who, missing))
	}
	return out
}

type estimate struct{ Range, Confidence, Why, By, At string }
type claim struct{ Result, Evidence, By, At, Note string }
type verdict struct{ Result, By, At, Note string }
type item struct {
	ID, Text, How, Command, Why string
	Claim                       *claim
	Verified                    *verdict
}
type suggestion struct{ ID, By, At, Kind, Text, How, Command, Why, State string }
type logEntry struct{ At, By, Text string }
type card struct {
	ID, Title, Area, Status, Owner, Agent, Priority, Created, Archived, Body string
	AgentModel, AgentRuntime, Kind, ApprovedAt                               string
	Estimate                                                                 *estimate
	Acceptance                                                               []item
	Suggestions                                                              []suggestion
	Log                                                                      []logEntry
}

func same[T comparable](a, b *T) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func ran(o item, i item, c *card) bool {
	return i.How == "command" && i.Verified != nil && i.Verified.Result == "pass" && o.Verified == nil && same(o.Claim, i.Claim) &&
		c.Agent != i.Verified.By && (i.Claim == nil || i.Claim.By != i.Verified.By)
}

func replaced(s suggestion, later []suggestion) bool {
	return s.State == "replaced" && slices.ContainsFunc(later, func(a suggestion) bool { return a.Kind == s.Kind && a.By == s.By })
}

func humanOnly(was, now *card) string {
	agents := func(e *estimate) bool { return e != nil && e.Confidence != "" }
	if was == nil {
		if now.Status != "idea" || now.Agent == "" {
			why := "it makes a new card in " + now.Status
			if now.Agent == "" {
				why += " with no agent proposing it"
			}
			return why
		}
		switch {
		case now.AgentModel != "":
			return "it sets a model before the card is taken"
		case now.AgentRuntime != "":
			return "it sets a runtime before the card is taken"
		case now.ApprovedAt != "":
			return "it approves the idea"
		case now.Priority != "":
			return "it makes a new card with a priority"
		case len(now.Acceptance) > 0:
			return "it makes a new card with acceptance items"
		case now.Archived != "":
			return "it makes a new card archived"
		case now.Estimate != nil && (!agents(now.Estimate) || now.Estimate.By != now.Agent):
			return "it makes a new card with a size its agent did not estimate"
		case slices.ContainsFunc(now.Suggestions, func(s suggestion) bool { return s.Kind != "check" || s.State != "open" || s.By != now.Agent }):
			return "it makes a new card with suggestions other than its agent's open checks"
		}
		return ""
	}
	if was.ApprovedAt != now.ApprovedAt {
		return "it changes whether the idea is approved"
	}
	for _, f := range [][3]string{
		{"id", was.ID, now.ID}, {"title", was.Title, now.Title}, {"area", was.Area, now.Area}, {"owner", was.Owner, now.Owner},
		{"kind", was.Kind, now.Kind}, {"priority", was.Priority, now.Priority}, {"created", was.Created, now.Created}, {"body", was.Body, now.Body},
	} {
		if f[1] != f[2] {
			return "it changes the " + f[0]
		}
	}
	if was.Archived != now.Archived {
		if now.Archived != "" {
			return "it archives the card"
		}
		return "it brings the card back from the archive"
	}
	if !same(was.Estimate, now.Estimate) && !(was.Status == "idea" && agents(now.Estimate) && (was.Estimate == nil || agents(was.Estimate))) {
		return "it changes the size"
	}
	took := was.Status == "ready" && now.Status == "doing" && now.Agent != ""
	if was.Status != now.Status && !took && !(was.Status == "doing" && now.Status == "review") {
		return fmt.Sprintf("it moves %s from %s to %s", now.ID, was.Status, now.Status)
	}
	if !took && was.Agent != now.Agent {
		return "it changes who has the card"
	}
	if !took && was.AgentModel != now.AgentModel {
		return "it changes the assigned model"
	}
	if was.AgentRuntime != now.AgentRuntime {
		return "it changes the recorded runtime"
	}
	if !slices.EqualFunc(was.Acceptance, now.Acceptance, func(a, b item) bool { return a.ID == b.ID }) {
		return "it adds or removes acceptance items"
	}
	for n, i := range now.Acceptance {
		o := was.Acceptance[n]
		if o.Text != i.Text || o.How != i.How || o.Command != i.Command || o.Why != i.Why {
			return "it changes the words of " + i.ID
		}
		if !same(o.Verified, i.Verified) && !(i.Verified == nil && !same(o.Claim, i.Claim)) && !ran(o, i, now) {
			return "it gives the verdict on " + i.ID
		}
	}
	if len(was.Suggestions) > len(now.Suggestions) {
		return "it decides or changes a suggestion"
	}
	added := now.Suggestions[len(was.Suggestions):]
	for n, s := range was.Suggestions {
		t := now.Suggestions[n]
		if s == t {
			continue
		}
		open := s.State == "open"
		s.State = "replaced"
		if !open || s != t || !replaced(s, added) {
			return "it decides or changes a suggestion"
		}
	}
	for n, s := range added {
		if s.State != "open" && !replaced(s, added[n+1:]) {
			return "it adds a suggestion already decided"
		}
	}
	if !slices.Equal(was.Log, now.Log[:min(len(was.Log), len(now.Log))]) {
		return "it rewrites the log"
	}
	return ""
}

func ownerOnly(was, now *card) string {
	for _, i := range now.Acceptance {
		if i.Verified == nil {
			continue
		}
		var o item
		if was != nil {
			if n := slices.IndexFunc(was.Acceptance, func(o item) bool { return o.ID == i.ID }); n >= 0 {
				o = was.Acceptance[n]
			}
		}
		if !same(o.Verified, i.Verified) && !ran(o, i, now) {
			return "it gives the verdict on " + i.ID
		}
	}
	return ""
}
