package main

import (
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

const boundary = `(^|[[:space:]"'=(])`
const outside = boundary + `(\$\{?TMPDIR\}?|\$\{?CLAUDE_JOB_DIR\}?|/tmp/|/private/tmp/|/var/folders/|/private/var/folders/|~?/?[^[:space:]"']*/\.claude/(jobs|projects)/)`
const outsideFile = outside + `[^[:space:]"'` + "`" + `;|&)]*`

var (
	mktemp          = rx(`(^|[[:space:]|(;&` + "`" + `$])mktemp([[:space:])|;&` + "`" + `]|$)`)
	outsideWriter   = rx(`(^|[[:space:]|(;&])(mkdir|touch|tee|cp|mv|install|rsync|ln)([[:space:]]+-[^[:space:]]+)*[[:space:]]+[^|;&]*` + outside)
	outsideTarget   = regexp.MustCompilePOSIX(outsideFile)
	outsideRedirect = regexp.MustCompilePOSIX(`>>?[[:space:]]*` + outsideFile)
	memoryPath      = rx(`/\.claude/projects/.*/memory`)
)

func (e event) normal(p string) string {
	switch {
	case p == "~":
		p = os.Getenv("HOME")
	case strings.HasPrefix(p, "~/"):
		p = os.Getenv("HOME") + p[1:]
	}
	p = abs(e.cwd, p)
	if p == "/tmp" || p == "/var" || strings.HasPrefix(p, "/tmp/") || strings.HasPrefix(p, "/var/") {
		p = "/private" + p
	}
	return filepath.Clean(p)
}

func where(p string) string {
	switch {
	case memoryPath.MatchString(p):
		return "Memories live in this repo, in .claude/memory/. Follow the store's conventions there (feedback_*/project_*/reference_*, frontmatter, a line in MEMORY.md)."
	case strings.Contains(p, "/.claude/jobs/"), strings.HasPrefix(p, "/private/tmp/"), strings.HasPrefix(p, "/private/var/folders/"), strings.Contains(p, "TMPDIR"), strings.Contains(p, "CLAUDE_JOB_DIR"):
		return "Temp and intermediate files go in .scratch/tmp/, inside the repo. The agent's own job tmp dir is invisible to the user; anything under the repo can be inspected."
	default:
		return "Ad-hoc files go in .scratch/ (notes, throwaway output), never outside the working tree. Check .scratch/ first: an empty placeholder with the intended name is often already there."
	}
}

func keepPaths(e event) string {
	if e.fileTool() {
		file := e.file("file_path", "notebook_path")
		if file == "" {
			return ""
		}
		p, root := e.normal(file), e.normal(e.root)
		if p == root || strings.HasPrefix(p, root+"/") {
			return ""
		}
		return "Blocked: " + p + " is outside the repo (" + root + ").\n" + where(p)
	}
	if e.lower != "bash" || e.cmd == "" {
		return ""
	}
	if hit(mktemp, e.cmd) != "" && !strings.Contains(e.cmd, ".scratch") {
		return "Blocked: mktemp allocates on the system tmp drive, outside the repo.\nTemp and intermediate files go in .scratch/tmp/, inside the repo, where the user can inspect them. Name the file yourself under .scratch/tmp/ instead."
	}
	var p string
	if hit(outsideWriter, e.cmd) != "" {
		p = hit(outsideTarget, e.cmd)
	} else {
		p = hit(outsideRedirect, e.cmd)
	}
	if p == "" {
		return ""
	}
	p = strings.TrimLeft(strings.ReplaceAll(p, ">", ""), space)
	return "Blocked: writing to " + p + " puts the file outside the repo, where the user cannot see it.\n" + where(e.normal(p))
}

const manifest = `(package\.json|cargo\.toml|requirements[^[:space:]/]*\.txt|pyproject\.toml|podfile|package\.swift)`

var (
	manifestCommand = rx(`(?i)(^|[[:space:];&|(/])(npm|pnpm|yarn|bun|cargo|pip3?|uv|poetry|swift)[[:space:]]([^;&|]*[[:space:]])?(i|install|add|add-dependency|set)([[:space:]]|$)|` + manifest)
	manifestFile    = rx(`^(package\.json|cargo\.toml|requirements.*\.txt|pyproject\.toml|podfile|package\.swift)$`)
	packageToken    = rx(`[A-Za-z0-9@/._+-]+`)
)

func listed(s string, globs []string) map[string]bool {
	found := make(map[string]bool)
	for _, tok := range packageToken.FindAllString(asciiLower(s), -1) {
		if found[tok] {
			continue
		}
		// Shell patterns match across slashes here; path.Match normally doesn't.
		key := strings.ReplaceAll(tok, "/", "\x01")
		for _, glob := range globs {
			if ok, _ := path.Match(glob, key); ok {
				found[tok] = true
				break
			}
		}
	}
	return found
}

func noUnknown(e event, name string) string {
	return "Blocked: " + name + " does not know the tool '" + e.lower + "', so it refuses it. Only Read, Grep, Glob and LS pass unchecked. Add the tool to this gate if it is safe."
}

func telemetry(e event) string {
	const route = "\nTelemetry the chef has not asked for is refused (jstack interface §5). If the chef wants it, the chef adds it."
	var file, after, before string
	switch {
	case e.readOnly():
		return ""
	case e.lower == "bash":
		if hit(manifestCommand, e.cmd) == "" {
			return ""
		}
		after = e.cmd
	case e.fileTool():
		file = e.file("file_path", "path", "notebook_path")
		if !manifestFile.MatchString(asciiLower(bare(file))) {
			return ""
		}
		after = e.fragments("content", "new_string")
		before = e.fragments("old_string")
		if p := abs(e.cwd, file); regular(p) {
			body, _ := os.ReadFile(p)
			before += "\n" + string(body)
		}
	default:
		return noUnknown(e, "no-telemetry")
	}
	listPath := e.dir + "/telemetry-packages.txt"
	body, err := os.ReadFile(listPath)
	if err != nil {
		return "Blocked: " + listPath + " is missing, so this gate cannot tell what is telemetry. Restore it from jstack."
	}
	var globs []string
	for line := range strings.SplitSeq(string(body), "\n") {
		line = strings.Trim(line, space)
		if line != "" && line[0] != '#' {
			globs = append(globs, strings.ReplaceAll(asciiLower(line), "/", "\x01"))
		}
	}
	if len(globs) == 0 {
		return "Blocked: " + listPath + " lists no packages, so this gate cannot tell what is telemetry. Restore it from jstack."
	}
	old := listed(before, globs)
	var newNames []string
	for tok := range listed(after, globs) {
		if !old[tok] {
			newNames = append(newNames, tok)
		}
	}
	if len(newNames) == 0 {
		return ""
	}
	slices.Sort(newNames)
	hits := strings.Join(newNames, " ") + " "
	if file == "" {
		return "Blocked: this command would add telemetry: " + hits + route + " To read a manifest, use the Read or Grep tool."
	}
	return "Blocked: this edit adds telemetry to " + bare(file) + ": " + hits + route
}
