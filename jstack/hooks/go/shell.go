package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	fdDup        = rx(`[0-9]*>&[0-9-]+`)
	commandSplit = strings.NewReplacer("||", "\n", "&&", "\n", ";", "\n", "|", "\n", "&", "\n", "$(", "\n", "`", "\n", "(", " ", ")", " ")
	commandStrip = strings.NewReplacer("&>", ">", ">|", ">", "\"", "", "'", "")
	branchSplit  = strings.NewReplacer("||", "\n", "&&", "\n", ";", "\n")
	searchSplit  = strings.NewReplacer("||", "\n", "&&", "\n", ";", "\n", "|", "\n")
)

func segments(cmd string) string {
	return commandSplit.Replace(commandStrip.Replace(fdDup.ReplaceAllString(cmd, " ")))
}

func words(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool { return r == ' ' || r == '\t' })
}

func command(w []string) (string, []string) {
	for i := 0; i < len(w); {
		switch w[i] {
		case "{", "!", "then", "do", "else", "if", "while", "until":
			i++
		case "sudo", "command", "builtin", "exec", "nohup", "time", "nice", "env", "xargs", "bash", "sh", "zsh", "dash":
			i++
		options:
			for i < len(w) {
				switch w[i] {
				case "-I", "-n", "-P", "-L", "-d", "-E", "-s", "-u", "-g":
					i += 2
				default:
					if strings.HasPrefix(w[i], "-") || strings.Contains(w[i], "=") {
						i++
					} else {
						break options
					}
				}
			}
		default:
			if !strings.Contains(w[i], "=") {
				return strings.TrimPrefix(bare(w[i]), `\`), w[i+1:]
			}
			i++
		}
	}
	return "", nil
}

func unknown(e event, gate string) string {
	if e.readOnly() || e.fileTool() {
		return ""
	}
	return "Blocked: " + gate + " does not know the tool '" + e.tool + "', so it refuses it."
}

func (e event) disposable(p string) bool {
	if p == "" || strings.ContainsAny(p[:1], "~$") {
		return false
	}
	rel, ok := strings.CutPrefix(abs(e.cwd, p), e.root+"/")
	if !ok || strings.Contains("/"+rel+"/", "/../") {
		return false
	}
	scratch := false
	for part := range strings.SplitSeq(rel, "/") {
		if part == "" || part == "." {
			continue
		}
		if scratch || part == "target" || part == "build" || part == "node_modules" {
			return true
		}
		scratch = part == ".scratch"
	}
	return false
}

func deleteReason(cmd, target string) string {
	return "Blocked: " + cmd + " deletes " + target + " for good.\n" +
		"Move it aside with the kitchen's `archive <path>` verb instead (psstack: `ps archive <path>`), so it can be brought back. Deleting is only fine under target/, build/, node_modules/ or inside .scratch/."
}

func archive(e event) string {
	if e.lower != "bash" {
		return unknown(e, "archive-not-delete")
	}
	if e.cmd == "" {
		return ""
	}
	for seg := range strings.SplitSeq(segments(e.cmd), "\n") {
		bin, w := command(words(seg))
		args := w[:0]
		for i := 0; i < len(w); i++ {
			a := w[i]
			if strings.HasSuffix(a, ">") || strings.HasSuffix(a, "<") {
				i++
			} else if !strings.ContainsAny(a, "<>") {
				args = append(args, a)
			}
		}
		switch bin {
		case "cd":
			if len(args) != 0 && args[0] != "-" {
				e.cwd = abs(e.cwd, args[0])
			}
		case "rm":
			rec, opts := false, true
			targets := args[:0]
			for _, a := range args {
				if opts && strings.HasPrefix(a, "-") {
					switch {
					case a == "--":
						opts = false
					case a == "--recursive", !strings.HasPrefix(a, "--") && strings.ContainsAny(a, "rR"):
						rec = true
					}
				} else {
					targets = append(targets, a)
				}
			}
			if !rec {
				continue
			}
			if len(targets) == 0 {
				return deleteReason("rm -r", "whatever it is handed")
			}
			for _, p := range targets {
				if !e.disposable(p) {
					return deleteReason("rm -r", p)
				}
			}
		case "rmdir":
			for _, a := range args {
				if strings.HasPrefix(a, "-") {
					continue
				}
				p := abs(e.cwd, a)
				info, err := os.Stat(p)
				if err != nil || !info.IsDir() {
					continue
				}
				d, err := os.Open(p)
				if err != nil {
					continue
				}
				names, _ := d.Readdirnames(1)
				d.Close()
				if len(names) != 0 && strings.TrimRight(names[0], "\n") != "" && !e.disposable(a) {
					return deleteReason("rmdir on a non-empty dir", a)
				}
			}
		case "find":
			del, inRoots, prev := false, true, ""
			var roots []string
			for _, a := range args {
				if inRoots {
					switch a {
					case "-H", "-L", "-P":
						continue
					}
					if strings.HasPrefix(a, "-") || a == "!" || a == `\` {
						inRoots = false
					} else {
						roots = append(roots, a)
						continue
					}
				}
				if a == "-delete" {
					del = true
				}
				switch prev {
				case "-exec", "-execdir", "-ok", "-okdir":
					del = del || bare(a) == "rm"
				}
				prev = a
			}
			if !del {
				continue
			}
			if len(roots) == 0 {
				roots = []string{"."}
			}
			for _, p := range roots {
				if !e.disposable(p) {
					return deleteReason("find with -delete or -exec rm", "what it finds under "+p)
				}
			}
		case "git":
			j := 0
		gitOptions:
			for j < len(args) {
				switch args[j] {
				case "-C", "-c", "--git-dir", "--work-tree", "--namespace":
					j += 2
				default:
					if strings.HasPrefix(args[j], "-") {
						j++
					} else {
						break gitOptions
					}
				}
			}
			if j >= len(args) || args[j] != "clean" {
				continue
			}
			dry := false
			paths := args[:0]
			for i := j + 1; i < len(args); i++ {
				a := args[i]
				switch {
				case a == "--dry-run":
					dry = true
				case a == "-e" || a == "--exclude":
					i++
				case strings.HasPrefix(a, "--"):
				case strings.HasPrefix(a, "-"):
					dry = dry || strings.Contains(a, "n")
				default:
					paths = append(paths, a)
				}
			}
			if dry {
				continue
			}
			if len(paths) == 0 {
				return deleteReason("git clean", "every untracked file")
			}
			for _, p := range paths {
				if !e.disposable(p) {
					return deleteReason("git clean", p)
				}
			}
		}
	}
	return ""
}

var redirect = rx(`>[[:space:]]*[^[:space:]<>]+`)

func (e event) tracked(p string) bool {
	if p == "" || strings.ContainsAny(p[:1], "$&") || strings.HasPrefix(p, "/dev/") {
		return false
	}
	p = abs(e.cwd, p)
	if !regular(p) {
		return false
	}
	return exec.Command("git", "-C", filepath.Dir(p), "ls-files", "--error-unmatch", "--", bare(p)).Run() == nil
}

func inPlace(e event) string {
	if e.lower != "bash" {
		return unknown(e, "no-in-place-edits")
	}
	if e.cmd == "" {
		return ""
	}
	const route = "\nChange the file with the Edit tool (or Write for a whole new file), so the change is visible, fails loudly when the text is not there, and is tracked by the harness."
	for seg := range strings.SplitSeq(segments(e.cmd), "\n") {
		for _, m := range redirect.FindAllString(seg, -1) {
			target := strings.TrimLeft(m, ">"+space)
			if e.tracked(target) {
				return "Blocked: the redirect onto " + target + " overwrites a tracked file from the shell." + route
			}
		}
		bin, args := command(words(seg))
		switch bin {
		case "cd":
			if len(args) > 0 && args[0] != "-" {
				e.cwd = abs(e.cwd, args[0])
			}
		case "sed", "gsed", "perl", "ruby":
			for _, a := range args {
				short := strings.HasPrefix(a, "-") && !strings.HasPrefix(a, "--") && strings.Contains(a, "i")
				if bin == "perl" || bin == "ruby" {
					short = short && !strings.ContainsAny(a[1:2], "MmIr")
				}
				if short || (bin == "sed" || bin == "gsed") && strings.HasPrefix(a, "--in-place") {
					return "Blocked: " + bin + " " + a + " edits files in place." + route
				}
			}
		case "tee":
			for _, a := range args {
				if !strings.HasPrefix(a, "-") && !strings.Contains(a, ">") && e.tracked(a) {
					return "Blocked: tee onto " + a + " overwrites a tracked file from the shell." + route
				}
			}
		}
	}
	return ""
}

const interp = `(node|nodejs|bun|deno|tsx|ts-node|python[0-9.]*|ruby|perl|php|lua|osascript)`
const scratchPath = `(^|[[:space:]"'=(])(\$\{?TMPDIR\}?|\$\{?CLAUDE_JOB_DIR\}?|/tmp/|/private/tmp/|/private/var/folders/|/var/folders/|[^[:space:]"']*/\.claude/jobs/)`

var (
	scratchInterp  = rx(`(^|[[:space:]])` + interp + `([[:space:]]|$)`)
	scratchScript  = rx(scratchPath + `[^[:space:]"']*\.(js|mjs|cjs|ts|mts|cts|py|rb|pl|sh|bash|zsh|php|lua)([[:space:]"'` + "`" + `;|&)]|$)`)
	scratchHeredoc = rx(`(^|[[:space:]|(])` + interp + `([[:space:]]+-)?[^|;&<]*<<-?[[:space:]]*['"]?[A-Za-z_]`)
)

func scratchScripts(e event) string {
	if e.lower != "bash" || e.cmd == "" {
		return ""
	}
	for seg := range strings.SplitSeq(branchSplit.Replace(e.cmd), "\n") {
		if scratchInterp.MatchString(seg) && scratchScript.MatchString(seg) {
			return "Blocked: don't run one-off scripts out of scratch space.\nThis is the second half of the write-a-throwaway-script workaround: the script leaves nothing reviewable and usually means a tool call is being routed around. Use Read/Grep/Glob to inspect files and Edit/Write to change them. If the work genuinely needs a script, put it in the project's own tools/ or scripts/ dir so it can be read and reused."
		}
	}
	if hit(scratchHeredoc, e.cmd) != "" {
		return "Blocked: don't pipe a heredoc program into an interpreter.\nThat is the same throwaway-script workaround with the file left out. Use the tool that does the job: Read/Grep/Glob to inspect, Edit/Write to change. If the work genuinely needs a script, put it in the project's tools/ or scripts/ dir."
	}
	return ""
}

func relative(e event) string {
	if e.lower != "bash" || e.cmd == "" {
		return ""
	}
	stripped := strings.NewReplacer("$CLAUDE_PROJECT_DIR", "", "CLAUDE_PROJECT_DIR=", "").Replace(e.cmd)
	re, err := regexp.CompilePOSIX(e.root + `/[^[:space:]"'` + "`" + `;|&)]*`)
	if err != nil {
		return ""
	}
	if p := hit(re, stripped); p != "" {
		return "Blocked: use the repo-relative path, not the absolute one.\nUse: " + strings.TrimPrefix(p, e.root+"/") + "\nRun from the repo root and name the path from there. An absolute path is also one the permission analyser cannot check against the read block, so it costs an approval prompt."
	}
	return ""
}

var recursive = rx(`(^|[[:space:]])-[a-zA-Z]*[rR][a-zA-Z]*([[:space:]]|$)`)

func scoped(e event) string {
	if e.lower != "bash" || e.cmd == "" {
		return ""
	}
	const reason = "Blocked: scope the search. Root it at src/, apps/, packages/, docs/, tests/ or a named file, and name the extensions (--include=*.ts). Never / or ~ or .. (outside the repo), and never a bare . or the repo root, which looks able to reach .env files and drags in .next build output."
	for seg := range strings.SplitSeq(searchSplit.Replace(e.cmd), "\n") {
		seg = strings.TrimLeft(seg, space)
		w := words(seg)
		if len(w) == 0 {
			continue
		}
		skipPattern := true
		switch bare(w[0]) {
		case "find":
			skipPattern = false
		case "grep", "egrep", "fgrep", "rg", "ag", "ack":
			if !recursive.MatchString(seg) {
				continue
			}
		default:
			continue
		}
		prev := ""
		for _, a := range w[1:] {
			redirect := strings.HasSuffix(prev, ">")
			prev = a
			if redirect || strings.HasPrefix(a, "-") {
				continue
			}
			if skipPattern {
				skipPattern = false
				continue
			}
			switch {
			case strings.HasPrefix(a, "/dev/"), strings.HasPrefix(a, "/proc/"), strings.HasPrefix(a, "/sys/"), strings.Contains(a, "://"), strings.ContainsAny(a, "?="):
			case strings.HasPrefix(a, "/"):
				if a != e.root && !strings.HasPrefix(a, e.root+"/") {
					return reason + " (searching " + a + ")"
				}
			case a == "~", strings.HasPrefix(a, "~/"), strings.HasPrefix(a, "$HOME"), strings.HasPrefix(a, "${HOME}"), a == "..", strings.HasPrefix(a, "../"):
				return reason + " (searching " + a + ")"
			case a == "." || a == "./":
				return reason + " (rooted at the repo root)"
			}
		}
	}
	return ""
}
