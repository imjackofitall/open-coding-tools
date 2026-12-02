package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	section = "## The respect between chefs"
	page    = "docs/chefs/index.md"
	// ECMAScript whitespace differs from Unicode White_Space (notably BOM and NEL).
	white = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)

var (
	paragraph  = regexp.MustCompile("\n[" + white + "]*\n")
	link       = regexp.MustCompile(`\]\((https?://[^)` + white + `]+)\)`)
	inline     = regexp.MustCompile(`"([^"]+)"`)
	invisible  = regexp.MustCompile(`(?is)<(?:script\b.*?</script>|style\b.*?</style>)`)
	tag        = regexp.MustCompile(`<[^>]+>`)
	numeric    = regexp.MustCompile(`&#[xX]?[0-9a-fA-F]+;`)
	named      = regexp.MustCompile(`&[a-zA-Z]+;`)
	spaces     = regexp.MustCompile("[" + white + "]+")
	typography = strings.NewReplacer("‘", "'", "’", "'", "“", `"`, "”", `"`)
	entities   = map[string]string{
		"amp": "&", "quot": `"`, "apos": "'", "nbsp": " ", "lsquo": "'", "rsquo": "'",
		"ldquo": `"`, "rdquo": `"`, "hellip": "…", "mdash": "—", "ndash": "–",
	}
)

type quote struct {
	text    string
	sources []string
}

func blockQuote(text string) string {
	var b strings.Builder
	start := 0
	var prev rune
	for i, r := range text {
		if r == '>' && (i == 0 || strings.ContainsRune("\r\n\u2028\u2029", prev)) {
			b.WriteString(text[start:i])
			start = i + 1
			if next, n := utf8.DecodeRuneInString(text[start:]); strings.ContainsRune(white, next) {
				start += n
			}
		}
		prev = r
	}
	b.WriteString(text[start:])
	out := b.String()
	if unquoted, ok := strings.CutPrefix(strings.TrimLeft(out, white), `"`); ok {
		out = unquoted
	}
	if unquoted, ok := strings.CutSuffix(strings.TrimRight(out, white), `"`); ok {
		out = unquoted
	}
	return out
}

func quotesIn(markdown string) ([]quote, error) {
	_, text, ok := strings.Cut(markdown, section)
	if !ok {
		return nil, fmt.Errorf("no %q section in %s", section, page)
	}
	text, _, _ = strings.Cut(text, "\n## ")
	var quotes []quote
	var sources []string
	for _, para := range paragraph.Split(text, -1) {
		para = strings.Trim(para, white)
		if links := link.FindAllStringSubmatch(para, -1); len(links) > 0 {
			sources = make([]string, len(links))
			for i, match := range links {
				sources[i] = match[1]
			}
		}
		if strings.HasPrefix(para, ">") {
			quotes = append(quotes, quote{blockQuote(para), sources})
			continue
		}
		for _, match := range inline.FindAllStringSubmatch(para, -1) {
			quotes = append(quotes, quote{match[1], sources})
		}
	}
	if len(quotes) == 0 {
		return nil, errors.New("no quotes found under The respect between chefs")
	}
	return quotes, nil
}

func sourceURLs(quotes []quote) []string {
	seen := make(map[string]bool)
	var urls []string
	for _, q := range quotes {
		for _, url := range q.sources {
			if !seen[url] {
				seen[url] = true
				urls = append(urls, url)
			}
		}
	}
	return urls
}

func words(text string) (string, error) {
	text = tag.ReplaceAllString(invisible.ReplaceAllString(text, " "), " ")
	var invalid string
	text = numeric.ReplaceAllStringFunc(text, func(entity string) string {
		if invalid != "" {
			return entity
		}
		digits, base := entity[2:len(entity)-1], 10
		if digits[0] == 'x' || digits[0] == 'X' {
			digits, base = digits[1:], 16
		} else if end := strings.IndexFunc(digits, func(r rune) bool { return r > '9' }); end >= 0 {
			digits = digits[:end]
		}
		if digits == "" {
			invalid = "NaN"
			return entity
		}
		n, err := strconv.ParseUint(digits, base, 64)
		if err != nil || n > utf8.MaxRune {
			invalid = strconv.FormatUint(n, 10)
			return entity
		}
		return string(rune(n))
	})
	if invalid != "" {
		return "", fmt.Errorf("Invalid code point %s", invalid)
	}
	text = named.ReplaceAllStringFunc(text, func(entity string) string {
		if value, ok := entities[strings.ToLower(entity[1:len(entity)-1])]; ok {
			return value
		}
		return entity
	})
	return spaces.ReplaceAllString(typography.Replace(text), " "), nil
}

func capturePages(data []byte, urls []string) (map[string]string, error) {
	var saved map[string]json.RawMessage
	if err := json.Unmarshal(data, &saved); err != nil || saved == nil {
		if _, syntax := err.(*json.SyntaxError); syntax {
			return nil, fmt.Errorf("invalid replay capture JSON: %w", err)
		}
		return nil, errors.New("replay capture must be a JSON object mapping source URLs to HTML")
	}
	pages := make(map[string]string, len(urls))
	for _, url := range urls {
		var html *string
		if err := json.Unmarshal(saved[url], &html); err != nil || html == nil {
			return nil, fmt.Errorf("%s: missing or invalid replay capture; nothing is checked", url)
		}
		pages[url] = *html
	}
	// Validate all the captures before comparing or emitting any quote results.
	for _, url := range urls {
		text, err := words(pages[url])
		if err != nil {
			return nil, err
		}
		pages[url] = text
	}
	return pages, nil
}

func preview(text string) string {
	if len(text) <= 60 {
		return text
	}
	// The legacy display cuts at 57 UTF-16 units, even inside a surrogate pair.
	units, cut, suffix := 0, -1, "..."
	for i, r := range text {
		n := 1
		if r > 0xffff {
			n = 2
		}
		if cut < 0 && units+n > 57 {
			cut = i
			if units < 57 {
				suffix = "�..."
			}
		}
		units += n
		if units > 60 {
			return text[:cut] + suffix
		}
	}
	return text
}

func compare(quotes []quote, pages map[string]string, w io.Writer) (int, error) {
	var output strings.Builder
	bad := 0
	for _, q := range quotes {
		said, err := words(q.text)
		if err != nil {
			return 1, err
		}
		said = strings.Trim(said, white)
		if len(q.sources) == 0 {
			bad++
			fmt.Fprintf(&output, "no source named: \"%s\"\n", said)
			continue
		}
		display := preview(said)
		for _, url := range q.sources {
			status := "ok  "
			if !strings.Contains(pages[url], said) {
				status = "FAIL"
				bad++
			}
			fmt.Fprintf(&output, "%s \"%s\" in %s\n", status, display, url)
		}
	}
	exit := 0
	if bad == 0 {
		fmt.Fprintf(&output, "ok: %d quotes match their named sources word for word\n", len(quotes))
	} else {
		fmt.Fprintf(&output, "%d quote and source pairs do not match\n", bad)
		exit = 1
	}
	if _, err := io.WriteString(w, output.String()); err != nil {
		return 1, err
	}
	return exit, nil
}

func run(args []string) (int, error) {
	var capture string
	markdown := page
	switch {
	case len(args) >= 2 && len(args) <= 3 && args[0] == "--replay" && args[1] != "":
		capture = args[1]
		if len(args) == 3 {
			markdown = args[2]
		}
	case len(args) >= 1 && len(args) <= 2 && args[0] == "--sources":
		if len(args) == 2 {
			markdown = args[1]
		}
	default:
		return 1, errors.New("usage: quotes --replay captures.json [chefs.md] | --sources [chefs.md]")
	}
	text, err := os.ReadFile(markdown)
	if err != nil {
		return 1, err
	}
	quotes, err := quotesIn(strings.ToValidUTF8(string(text), "�"))
	if err != nil {
		return 1, err
	}
	urls := sourceURLs(quotes)
	if capture == "" {
		for _, url := range urls {
			fmt.Fprintln(os.Stdout, url)
		}
		return 0, nil
	}
	var data []byte
	if capture == "-" {
		data, err = io.ReadAll(os.Stdin)
	} else {
		data, err = os.ReadFile(capture)
	}
	if err != nil {
		return 1, err
	}
	pages, err := capturePages(data, urls)
	if err != nil {
		return 1, err
	}
	return compare(quotes, pages, os.Stdout)
}

func main() {
	code, err := run(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	os.Exit(code)
}
