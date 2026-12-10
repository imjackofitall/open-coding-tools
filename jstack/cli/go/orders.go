package main

import (
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

const ordersUsage = `jstack orders <verb> [--kitchen DIR] [--json]
  check  every breach of the cards and plan files, each with its fix
  list   the open cards by lane, the open plans and the parked areas
  stale  doing and review cards untouched for --days (3)
  new    a new card from front matter on stdin`

var (
	ordersVerbs     = []string{"check", "list", "stale", "new"}
	ordersFrontLine = regexp.MustCompile(`^([A-Za-z_][A-Za-z0-9_-]*):[ \t]*(.*)$`)
	ordersPlanName  = regexp.MustCompile(`^([A-Z]+[0-9]+) - (.+)\.md$`)
	ordersTime      = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$`)
	ordersLink      = strings.NewReplacer(`\`, `\\`, `[`, `\[`, `]`, `\]`)
)

type ordersFailure struct {
	exit    int
	problem problem
}

func (f *ordersFailure) Error() string { return f.problem.Message }

func ordersFail(exit int, code, message, fix string) *ordersFailure {
	return &ordersFailure{exit, problem{Code: code, Message: message, Fix: fix}}
}

func ordersStamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

func ordersCount(n int, word string) string {
	if n != 1 {
		word += "s"
	}
	return fmt.Sprintf("%d %s", n, word)
}

func ordersExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

type ordersKitchen struct {
	root, dir, self, here, lib string
	arg                        *string
	readYAML                   func(string) (any, error)
	areas                      []ordersArea
}

func (k ordersKitchen) rel(path string) string {
	rel, _ := filepath.Rel(k.root, path)
	return filepath.ToSlash(rel)
}

func (k ordersKitchen) command(verb string) string {
	cmd := k.self + " " + verb
	if k.arg != nil {
		cmd += " --kitchen " + shellQuote(*k.arg)
	}
	return cmd
}

type ordersEntry struct {
	path, why string
	card      *ordersCard
}

type ordersPlan struct {
	path  string
	front map[string]string
}

type ordersArea struct {
	name, dir, prefix, status, title   string
	readmePresent, readmeValid, parked bool
	cards                              []ordersEntry
	plans                              []ordersPlan
}

// Area and plan metadata use top-level lines, not the card YAML dialect.
func ordersFront(path string) (map[string]string, error) {
	text, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	first, body, _ := strings.Cut(string(text), "\n")
	if ordersTrim(first) != "---" {
		return nil, nil
	}
	front := make(map[string]string)
	for line := range strings.SplitSeq(body, "\n") {
		if ordersTrim(line) == "---" {
			return front, nil
		}
		if m := ordersFrontLine.FindStringSubmatch(line); m != nil {
			value := ordersTrimRight(m[2])
			if len(value) > 1 && (value[0] == '\'' || value[0] == '"') && value[len(value)-1] == value[0] {
				value = value[1 : len(value)-1]
			}
			front[m[1]] = value
		}
	}
	return nil, nil
}

func ordersMarkdown(dir string) ([]string, error) {
	if !ordersExists(dir) {
		return nil, nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var files []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".md") {
			files = append(files, filepath.Join(dir, e.Name()))
		}
	}
	return files, nil
}

func (e ordersEntry) number() float64 {
	id := strings.TrimSuffix(filepath.Base(e.path), ".md")
	if e.card != nil {
		id = e.card.id
	}
	return ordersIDNumber(id)
}

func ordersIDNumber(id string) float64 {
	n := ordersNumber(id[strings.LastIndexByte(id, '-')+1:])
	if math.IsNaN(n) {
		return 0
	}
	return n
}

func ordersReadKitchen(cwd, entry, self string, arg *string) (ordersKitchen, error) {
	k := ordersKitchen{root: cwd, self: self, here: filepath.Dir(entry), arg: arg}
	for _, rel := range []string{"../dashboard/core/cards", "../../dashboard/core/cards"} {
		if lib := filepath.Join(k.here, rel); ordersExists(filepath.Join(lib, "index.ts")) {
			k.lib = lib
			break
		}
	}
	if arg != nil {
		if filepath.IsAbs(*arg) {
			k.root = filepath.Clean(*arg)
		} else {
			k.root = filepath.Join(cwd, *arg)
		}
	} else {
		for d := k.root; ; d = filepath.Dir(d) {
			if ordersExists(filepath.Join(d, ".plans")) {
				k.root = d
				break
			}
			if d == filepath.Dir(d) {
				break
			}
		}
	}
	return k.read()
}

func (k ordersKitchen) read() (ordersKitchen, error) {
	k.dir = filepath.Join(k.root, ".plans")
	dir, err := os.Stat(k.dir)
	if os.IsNotExist(err) || (err == nil && !dir.IsDir()) {
		return k, ordersFail(2, "no-plans", k.root+" has no .plans/ folder", "run it from the kitchen's root, or pass --kitchen <the kitchen's root>")
	}
	if err != nil {
		return k, err
	}
	entries, err := os.ReadDir(k.dir)
	if err != nil {
		return k, err
	}
	for _, entry := range entries {
		a := ordersArea{name: entry.Name(), dir: filepath.Join(k.dir, entry.Name())}
		info, err := os.Stat(a.dir)
		if err != nil {
			return k, err
		}
		cards, plans := filepath.Join(a.dir, "cards"), filepath.Join(a.dir, "plans")
		if !info.IsDir() || (!ordersExists(cards) && !ordersExists(plans)) {
			continue
		}
		readme, err := ordersFront(filepath.Join(a.dir, "README.md"))
		if err != nil && !os.IsNotExist(err) {
			return k, err
		}
		a.readmePresent, a.readmeValid = err == nil, readme != nil
		a.prefix, a.status, a.title = readme["prefix"], readme["status"], readme["title"]
		if a.title == "" {
			a.title = a.name
		}
		switch strings.ToLower(a.status) {
		case "deferred", "parked", "done", "archived":
			a.parked = true
		}
		files, err := ordersMarkdown(cards)
		if err != nil {
			return k, err
		}
		for _, file := range files {
			text, err := os.ReadFile(file)
			if err != nil {
				return k, err
			}
			card, why, err := k.parseCard(string(text), file)
			if err != nil {
				return k, err
			}
			a.cards = append(a.cards, ordersEntry{file, why, card})
		}
		slices.SortStableFunc(a.cards, func(a, b ordersEntry) int {
			n, m := a.number(), b.number()
			if n < m {
				return -1
			}
			if n > m {
				return 1
			}
			return 0
		})
		files, err = ordersMarkdown(plans)
		if err != nil {
			return k, err
		}
		for _, file := range files {
			front, err := ordersFront(file)
			if err != nil {
				return k, err
			}
			a.plans = append(a.plans, ordersPlan{file, front})
		}
		k.areas = append(k.areas, a)
	}
	return k, nil
}

type ordersCheckData struct {
	Areas    int `json:"areas"`
	Cards    int `json:"cards"`
	Plans    int `json:"plans"`
	Breaches int `json:"breaches"`
}

func (k ordersKitchen) check() (ordersCheckData, []problem) {
	d := ordersCheckData{Areas: len(k.areas)}
	var problems []problem
	seen := make(map[string]string)
	breach := func(code, rel, message, fix string) {
		problems = append(problems, problem{Code: code, Message: rel + ": " + message, Fix: fix})
	}
	unique := func(id, rel string) {
		if other, ok := seen[id]; ok {
			breach("duplicate-id", rel, id+" is also the id of "+other, "give one of them the area's next free id; ids are never reused")
		} else {
			seen[id] = rel
		}
	}
	for _, a := range k.areas {
		d.Cards += len(a.cards)
		d.Plans += len(a.plans)
		readme := k.rel(filepath.Join(a.dir, "README.md"))
		switch {
		case !a.readmePresent:
			breach("no-area-readme", readme, "the area "+a.name+" has cards or plans but no README", "write "+readme+", opening with front matter: title, prefix and status")
		case !a.readmeValid:
			breach("bad-readme", readme, "the front matter does not open and close with a --- line", "open "+readme+" with front matter between --- lines: title, prefix and status")
		case a.prefix == "":
			breach("no-prefix", readme, "the front matter has no prefix, the area's id prefix (like STU)", "add prefix: <LETTERS> to the front matter of "+readme)
		}
		var last float64
		for _, e := range a.cards {
			if e.card != nil && strings.HasPrefix(e.card.id, a.prefix+"-") {
				last = max(last, ordersIDNumber(e.card.id))
			}
		}
		for _, e := range a.cards {
			rel := k.rel(e.path)
			if e.card == nil {
				breach("bad-card", rel, e.why, "fix "+rel+": the card format is in dashboard/core/cards/card.ts")
				continue
			}
			c := e.card
			unique(c.id, rel)
			if c.area != a.name {
				breach("area-mismatch", rel, "area is "+c.area+" but the card is in "+a.name+"/", "set area: "+a.name+" in "+rel)
			}
			if a.prefix != "" && !strings.HasPrefix(c.id, a.prefix+"-") {
				next := a.prefix + "-" + ordersNumberText(last+1)
				breach("wrong-prefix", rel, c.id+" does not start with the area's prefix, "+a.prefix+"-", "set id: "+next+" in "+rel+", then git mv "+shellQuote(rel)+" "+shellQuote(k.rel(filepath.Dir(e.path))+"/"+next+".md"))
			}
			if !ordersTime.MatchString(c.created) || !ordersTime.MatchString(c.updated) || c.updated < c.created {
				breach("bad-time", rel, "created and updated are UTC times like 2026-11-30T12:00:00Z, updated not before created", "set created: and updated: in "+rel)
			}
			if why := c.moveIssue(); why != "" {
				code, back := "not-ready", "idea"
				if c.status == "done" {
					code, back = "done-unverified", "review"
				}
				breach(code, rel, c.id+" is "+c.status+", but "+why, "a human finishes "+c.id+" on the board, or moves it back to "+back)
			}
			if (c.status == "doing" || c.status == "review") && c.agent == "" {
				breach("no-agent", rel, c.id+" is "+c.status+" but no agent has it", "a human moves "+c.id+" back to ready, so an agent can take it")
			}
			workers := map[string]bool{c.agent: c.agent != ""}
			for _, i := range c.acceptance {
				if i.claimBy != "" {
					workers[i.claimBy] = true
				}
			}
			for _, i := range c.acceptance {
				if workers[i.verifiedBy] {
					breach("self-verified", rel, i.id+" was verified by "+i.verifiedBy+", who did the work; agents never verify", "a human, not "+i.verifiedBy+", verifies "+i.id+" on the board")
				}
			}
			// A worker's move to ready or done stands until a human, anyone not a worker, later moves or archives the
			// card: the remedy the breach names.
			for n, l := range c.log {
				if (l.text == "moved to ready" || l.text == "moved to done") && workers[l.by] && !slices.ContainsFunc(c.log[n+1:], func(h ordersLog) bool {
					return !workers[h.by] && (h.text == "archived" || strings.HasPrefix(h.text, "moved to "))
				}) {
					breach("agent-moved", rel, l.by+", who did the work, moved "+c.id+" to "+strings.TrimPrefix(l.text, "moved to ")+" at "+l.at+"; only a human does", "a human moves or archives "+c.id+" on the board")
				}
			}
		}
		for _, p := range a.plans {
			rel, dir := k.rel(p.path), k.rel(filepath.Dir(p.path))
			mv := "git mv " + shellQuote(rel) + " "
			name := ordersPlanName.FindStringSubmatch(filepath.Base(p.path))
			if name == nil {
				breach("bad-plan-name", rel, "a plan's file is named '<ID> - <title>.md', like 'STU002 - Routing matrix.md'", mv+shellQuote(dir+"/<ID> - <title>.md"))
			}
			if p.front == nil {
				breach("bad-plan", rel, "the front matter does not open and close with a --- line", "open "+rel+" with front matter between --- lines: id, title and status")
				continue
			}
			var missing []string
			for _, key := range []string{"id", "title", "status"} {
				if p.front[key] == "" {
					missing = append(missing, key)
				}
			}
			if len(missing) != 0 {
				gaps := strings.Join(missing, ", ")
				breach("bad-plan", rel, "the front matter has no "+gaps, "add "+gaps+" to the front matter of "+rel)
			}
			if id := p.front["id"]; id != "" {
				unique(id, rel)
				if name != nil && id != name[1] {
					breach("plan-id-mismatch", rel, "the file says "+name[1]+" but the front matter says "+id, mv+shellQuote(dir+"/"+id+" - "+name[2]+".md"))
				}
				if a.prefix != "" {
					ok, _ := regexp.MatchString("^"+a.prefix+"[0-9]+$", id)
					if !ok {
						breach("wrong-prefix", rel, id+" is not the area's prefix, "+a.prefix+", and a number", "give it the area's next free id in its front matter and file name")
					}
				}
			}
		}
	}
	d.Breaches = len(problems)
	return d, problems
}

func (k ordersKitchen) list() string {
	var b strings.Builder
	done := 0
	for _, lane := range [][2]string{{"review", "Review"}, {"doing", "Doing"}, {"ready", "Ready"}, {"idea", "Ideas"}} {
		started := false
		for _, a := range k.areas {
			if a.parked {
				continue
			}
			for _, e := range a.cards {
				c := e.card
				if c == nil {
					continue
				}
				if lane[0] == "review" && c.status == "done" {
					done++
				}
				if c.status != lane[0] {
					continue
				}
				if !started {
					fmt.Fprintf(&b, "## %s\n\n", lane[1])
					started = true
				}
				fmt.Fprintf(&b, "- `%s` [%s](%s/cards/%s.md) · %s", c.id, ordersLink.Replace(c.title), a.name, c.id, c.owner)
				if c.estimate != "" {
					fmt.Fprintf(&b, " · %s%%", c.estimate)
				}
				if len(c.acceptance) != 0 {
					pass := 0
					for _, i := range c.acceptance {
						if i.verifiedResult == "pass" {
							pass++
						}
					}
					fmt.Fprintf(&b, " · %d/%d verified", pass, len(c.acceptance))
				}
				if c.agent != "" {
					fmt.Fprintf(&b, " · agent %s", c.agent)
				}
				if c.openSuggestions != 0 {
					fmt.Fprintf(&b, " · %s open", ordersCount(c.openSuggestions, "suggestion"))
				}
				b.WriteByte('\n')
			}
		}
		if started {
			b.WriteByte('\n')
		}
	}
	plans := false
	for _, a := range k.areas {
		if a.parked {
			continue
		}
		for _, p := range a.plans {
			id, title, status := p.front["id"], p.front["title"], p.front["status"]
			if id == "" || strings.EqualFold(status, "done") {
				continue
			}
			if !plans {
				b.WriteString("## Plans\n\n")
				plans = true
			}
			if title == "" {
				title = id
			}
			if status == "" {
				status = "no status"
			}
			fmt.Fprintf(&b, "- `%s` [%s](<%s/plans/%s>) · %s\n", id, ordersLink.Replace(title), a.name, filepath.Base(p.path), status)
		}
	}
	if plans {
		b.WriteByte('\n')
	}
	if done != 0 {
		fmt.Fprintf(&b, "## Done\n\n%s, kept in their areas.\n\n", ordersCount(done, "card"))
	}
	parked := false
	for _, a := range k.areas {
		if !a.parked {
			continue
		}
		if !parked {
			b.WriteString("## Parked\n\n")
			parked = true
		}
		var counts []string
		if len(a.cards) != 0 {
			counts = append(counts, ordersCount(len(a.cards), "card"))
		}
		if len(a.plans) != 0 {
			counts = append(counts, ordersCount(len(a.plans), "plan"))
		}
		fmt.Fprintf(&b, "- [%s](%s/README.md) · %s · %s\n", ordersLink.Replace(a.title), a.name, a.status, strings.Join(counts, ", "))
	}
	if parked {
		b.WriteByte('\n')
	}
	if b.Len() == 0 {
		return "No cards or plans yet. Make a card with `jstack orders new`.\n"
	}
	return b.String()[:b.Len()-1]
}

type ordersStaleRow struct {
	ID         string  `json:"id"`
	Status     string  `json:"status"`
	Agent      *string `json:"agent"`
	AgentModel string  `json:"agentModel,omitempty"`
	Owner      string  `json:"owner"`
	Updated    string  `json:"updated"`
	Days       int     `json:"days"`
	Path       string  `json:"path"`
}

type ordersStaleData struct {
	Days  any              `json:"days"`
	Stale []ordersStaleRow `json:"stale"`
}

func (k ordersKitchen) stale(days float64, now time.Time) (ordersStaleData, []problem) {
	d := ordersStaleData{Days: days, Stale: []ordersStaleRow{}}
	if math.IsInf(days, 0) {
		d.Days = nil
	}
	var errors []problem
	for _, a := range k.areas {
		if a.parked {
			continue
		}
		for _, e := range a.cards {
			c := e.card
			if c == nil || (c.status != "doing" && c.status != "review") {
				continue
			}
			updated, ok := ordersDate(c.updated)
			age := float64(now.UnixMilli()-updated.UnixMilli()) / 86400000
			if !ok || age <= days {
				continue
			}
			elapsed := int(math.Floor(age))
			var agent *string
			if c.agent != "" {
				agent = &c.agent
			}
			d.Stale = append(d.Stale, ordersStaleRow{c.id, c.status, agent, c.agentModel, c.owner, c.updated, elapsed, ".plans/" + a.name + "/cards/" + c.id + ".md"})
			p := problem{Code: "stale", Message: c.id + " has waited " + ordersCount(elapsed, "day") + " for review", Fix: "tell " + c.owner + ": " + c.id + " waits for them to verify it on the board"}
			if c.status == "doing" {
				by := c.agent
				if by == "" {
					by = "its agent"
				}
				p.Message = c.id + " has been in doing for " + ordersCount(elapsed, "day") + " with no change"
				p.Fix = by + " logs on " + c.id + " where it stands, or tells " + c.owner + " it has stopped"
			}
			errors = append(errors, p)
		}
	}
	return d, errors
}

func ordersDate(value string) (time.Time, bool) {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02", time.RFC1123, time.RFC1123Z, time.RFC822, time.RFC822Z} {
		if t, err := time.Parse(layout, value); err == nil {
			return t, true
		}
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02 15:04:05", "2006-01-02 15:04", "1/2/2006"} {
		if t, err := time.ParseInLocation(layout, value, time.Local); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func runOrders(args []string) int {
	if len(args) == 0 || slices.Contains([]string{"--help", "-h"}, args[0]) || (slices.Contains(ordersVerbs, args[0]) && (slices.Contains(args, "--help") || slices.Contains(args, "-h"))) {
		fmt.Println(ordersUsage)
		return 0
	}
	verb := args[0]
	asJSON := slices.Contains(args, "--json")
	var kitchen *string
	days := float64(3)
	var data any
	var problems []problem
	var sources []source
	var summary string
	exit := 0
	cwd, err := os.Getwd()
	entry := filepath.Join(filepath.Dir(frameworkPath("cli", "jstack.ts")), "..", "orders", "orders.ts")
	self := copySelf() + " orders"
	if err == nil {
		asJSON = false
		for i := 1; i < len(args); i++ {
			flag := args[i]
			switch {
			case flag == "--json":
				asJSON = true
			case flag == "--kitchen" && i+1 < len(args):
				i++
				kitchen = &args[i]
			case flag == "--days" && verb == "stale" && i+1 < len(args) && ordersNumber(args[i+1]) >= 0:
				i++
				days = ordersNumber(args[i])
			default:
				err = ordersFail(2, "bad-args", flag+" is not an option of "+verb, self+" --help")
			}
			if err != nil {
				break
			}
		}
		if err == nil && !slices.Contains(ordersVerbs, verb) {
			message := verb + " is not a verb"
			if verb == "" {
				message = "no verb given"
			}
			err = ordersFail(2, "bad-args", message, self+" --help")
		}
		if err != nil {
			asJSON = slices.Contains(args, "--json")
		}
	}
	if err == nil {
		var k ordersKitchen
		k, err = ordersReadKitchen(cwd, entry, self, kitchen)
		// A bound kitchen's old board left with its cutover, so a new card there is refused for the binding, never
		// sent looking for a .plans/ folder.
		if f, ok := err.(*ordersFailure); ok && verb == "new" && f.problem.Code == "no-plans" && k.root != "" {
			if common := gitCommonDirOf(k.root); common != "" {
				if r, ok := legacyRouteRefusal(common, "orders new", newCardReplacement).(refusal); ok {
					err = ordersFail(3, r.Code, r.Message, r.Fix)
				}
			}
		}
		if err == nil {
			now := time.Now()
			sources = []source{{Source: k.dir, ReadAt: ordersStamp(now)}}
			switch verb {
			case "check":
				d, issues := k.check()
				data, problems = d, issues
				counts := ordersCount(d.Cards, "card") + " and " + ordersCount(d.Plans, "plan")
				if d.Breaches > 0 {
					exit = 1
					kind := "breaches"
					if d.Breaches == 1 {
						kind = "breach"
					}
					summary = fmt.Sprintf("%d %s in %s", d.Breaches, kind, counts)
				} else {
					summary = "ok: " + counts + " in " + ordersCount(d.Areas, "area")
				}
			case "list":
				text := k.list()
				data = struct {
					List string `json:"list"`
				}{text}
				summary = strings.TrimRight(text, "\n")
			case "stale":
				d, issues := k.stale(days, now)
				data, problems = d, issues
				summary = "no stale cards"
				if len(issues) != 0 {
					exit = 1
					unit := "days"
					if days == 1 {
						unit = "day"
					}
					summary = ordersCount(len(issues), "card") + " untouched for more than " + ordersNumberText(days) + " " + unit
				}
			case "new":
				var text []byte
				text, err = io.ReadAll(os.Stdin)
				var release func()
				if err == nil {
					release, err = oldSourceWriter(k.root, "orders new", newCardReplacement)
					if r, ok := err.(refusal); ok {
						err = ordersFail(3, r.Code, r.Message, r.Fix)
					}
				}
				if err == nil {
					var d ordersNewData
					d, err = k.newCard(string(text))
					release()
					data, summary = d, d.ID+" "+d.Path
				}
			}
		}
	}
	if err != nil {
		data, exit = nil, 2
		if f, ok := err.(*ordersFailure); ok {
			exit, problems = f.exit, []problem{f.problem}
		} else {
			problems = []problem{{Code: "orders", Message: err.Error(), Fix: "fix the input and run it again"}}
		}
		summary = verb + ": could not run"
		if exit == 3 {
			summary = verb + ": refused"
		}
	}
	if asJSON {
		if err := writeJSON(respond(verb, exit, data, problems, sources), "  "); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
	} else {
		for _, p := range problems {
			fmt.Fprintf(os.Stderr, "%s\n  fix: %s\n", p.Message, p.Fix)
		}
		fmt.Println(summary)
	}
	return exit
}
