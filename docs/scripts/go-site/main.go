package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

const defaultSite = "_site"

func build() error {
	if err := os.RemoveAll(defaultSite); err != nil {
		return err
	}
	cmd := exec.Command("bun", "run", "--no-install", "--no-env-file", "../node_modules/@11ty/eleventy/cmd.cjs")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

func main() {
	args := os.Args[1:]
	var err error
	switch {
	case len(args) == 1 && args[0] == "build":
		err = build()
	case len(args) == 1 && args[0] == "check":
		if err = build(); err == nil {
			err = check(defaultSite)
		}
	case len(args) >= 1 && len(args) <= 2 && args[0] == "check-site":
		site := defaultSite
		if len(args) == 2 && args[1] != "" {
			site = args[1]
		}
		err = check(site)
	default:
		fmt.Fprintln(os.Stderr, "usage (from docs/): docs-site build | check | check-site [site]")
		os.Exit(2)
	}
	if err != nil {
		if exit, ok := err.(*exec.ExitError); ok && exit.ExitCode() > 0 {
			os.Exit(exit.ExitCode())
		}
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// Check the generated site markup and Sketchbook diagram roles.
const space = `[\t\n\v\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]`
const remote = `(https?:)?//`

var (
	link      = regexp.MustCompile(`<(a|link|script|img|source|iframe)\b[^>]*?\b(href|src)="([^"]+)"`)
	figure    = regexp.MustCompile(`<figure class="diagram[^"]*"[^>]*>`)
	nodeClass = regexp.MustCompile(`class="pele-node ([^"]*)"`)
	cssURL    = regexp.MustCompile(`url\(` + space + `*["']?` + remote)
	cssImport = regexp.MustCompile(`@import` + space + `+["']?` + remote)
)

func resolves(site, page, ref string) bool {
	if i := strings.IndexAny(ref, "#?"); i >= 0 {
		ref = ref[:i]
	}
	if ref == "" {
		return true
	}
	dir := filepath.Dir(page)
	if strings.HasPrefix(ref, "/") {
		dir = site
	}
	target := filepath.Join(dir, ref)
	if !strings.HasSuffix(ref, "/") && exists(target) {
		return true
	}
	return exists(filepath.Join(target, "index.html"))
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func walk(dir, ext string, visit func(string) error) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() {
			err = walk(filepath.Join(dir, name), ext, visit)
		} else if strings.HasSuffix(name, ext) {
			err = visit(filepath.Join(dir, name))
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func check(site string) error {
	raw, err := os.ReadFile("colours.json")
	if err != nil {
		return err
	}
	var known map[string]json.RawMessage
	if err := json.Unmarshal(raw, &known); err != nil {
		return err
	}
	if known == nil {
		return errors.New("colours.json: expected an object")
	}
	for _, c := range []string{"blue", "teal", "orange", "purple", "pink", "tan", "breaks", "mayBreak", "bugPath", "repeats", "new"} {
		known[c] = nil
	}

	var diagnostics []string
	add := func(message string, args ...any) {
		diagnostics = append(diagnostics, fmt.Sprintf(message, args...))
	}
	pages, diagrams := 0, 0
	err = walk(site, ".html", func(page string) error {
		html, err := os.ReadFile(page)
		if err != nil {
			return err
		}
		pages++
		rel, _ := filepath.Rel(site, page)
		for _, match := range link.FindAllSubmatch(html, -1) {
			ref := string(match[3])
			if strings.HasPrefix(ref, "mailto:") || strings.HasPrefix(ref, "tel:") {
				continue
			}
			if strings.HasPrefix(ref, "//") || strings.HasPrefix(ref, "https://") || strings.HasPrefix(ref, "http://") {
				if string(match[1]) != "a" {
					add("%s: <%s %s> loads from another origin: %s", rel, match[1], match[2], ref)
				}
				continue
			}
			if !resolves(site, page, ref) {
				add("%s: broken %s %s=\"%s\"", rel, match[1], match[2], ref)
			}
		}
		if cssURL.Match(html) {
			add("%s: a CSS url() loads from another origin", rel)
		}
		for rest := html; ; {
			open := figure.FindIndex(rest)
			if open == nil {
				break
			}
			body, after, closed := bytes.Cut(rest[open[1]:], []byte("</figure>"))
			if !closed {
				break
			}
			rest = after
			diagrams++
			if !bytes.Contains(body, []byte("<svg")) {
				add("%s: a diagram figure has no SVG", rel)
			}
			if !bytes.Contains(body, []byte("<title id=")) {
				add("%s: a diagram has no accTitle", rel)
			}
			for _, class := range nodeClass.FindAllSubmatch(body, -1) {
				for c := range strings.SplitSeq(string(class[1]), " ") {
					if _, ok := known[c]; c != "" && !strings.HasPrefix(c, "pele-") && !ok {
						add("%s: diagram class \"%s\" is not in docs/colours.json", rel, c)
					}
				}
			}
		}
		twin := strings.TrimSuffix(page, ".html") + ".md"
		if !exists(twin) {
			add("%s: no Markdown twin at %s", rel, strings.TrimSuffix(rel, ".html")+".md")
		}
		return nil
	})
	if err != nil {
		return err
	}
	err = walk(filepath.Join(site, "assets"), ".css", func(css string) error {
		text, err := os.ReadFile(css)
		if err != nil {
			return err
		}
		if cssURL.Match(text) || cssImport.Match(text) {
			rel, _ := filepath.Rel(site, css)
			add("%s: loads from another origin", rel)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(diagnostics) != 0 {
		return errors.New(strings.Join(diagnostics, "\n"))
	}
	fmt.Printf("ok: %d pages, %d diagrams, every link resolves, nothing loads from another origin\n", pages, diagrams)
	return nil
}
