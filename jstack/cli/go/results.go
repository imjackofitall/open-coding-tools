package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const resultsHead = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="20"><title>Results</title><style>
body{font:15px/1.55 -apple-system,system-ui,sans-serif;margin:0;padding:1.25rem 1.5rem;color:#e8e6df;background:#1b2130}
h1{font-size:1.4rem;margin:0 0 1rem}article{border:1px solid #3a4152;border-radius:10px;padding:1rem 1.1rem;margin:0 0 1rem;background:#212838}
h2{font-size:1.05rem;margin:0 0 .4rem}p{margin:.2rem 0 .7rem;color:#c9c6bd}img{max-width:100%;border-radius:6px;border:1px solid #3a4152}
code{font:13px ui-monospace,Menlo,monospace;background:#2c3447;padding:.05em .35em;border-radius:4px}</style><h1>Results, newest first</h1>`

var resultsAddCommand = copyCommand{
	"add a result to the display's Results page, newest first: a title, a few words and a screenshot",
	[]copyOption{
		{"title", "LINE", "what was done, one line", false},
		{"text", "TEXT", "the words: what changed, how it was checked, what is still wrong", false},
		{"image", "FILE", "a screenshot: png, jpg, gif or webp", true},
	},
}

var (
	resultTypes  = map[string]string{"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}
	resultUnsafe = regexp.MustCompile(`[^\w.-]`)
	resultEsc    = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;")
	resultCode   = regexp.MustCompile("`([^`]+)`")
)

type resultEntry struct {
	At    string  `json:"at"`
	Title string  `json:"title"`
	Text  string  `json:"text"`
	Image *string `json:"image"`
}

type resultAdded struct {
	resultEntry
	Log string `json:"log"`
}

func resultsDir(root string) string { return filepath.Join(root, ".scratch", "results") }

func writeResult(root, title, text string, image *string, at time.Time) (*resultAdded, error) {
	if strings.TrimSpace(title) == "" || strings.TrimSpace(text) == "" {
		return nil, fmt.Errorf("a result needs a title and words")
	}
	dir := resultsDir(root)
	var name *string
	if image != nil {
		info, err := os.Stat(*image)
		ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(*image)), ".")
		if err != nil || !info.Mode().IsRegular() || resultTypes[ext] == "" {
			return nil, fmt.Errorf("%s is not a png, jpg, gif or webp file", *image)
		}
		filename := at.Format("20060102150405") + "0000-" + resultUnsafe.ReplaceAllString(filepath.Base(*image), "-")
		name = &filename
		in, err := os.Open(*image)
		if err != nil {
			return nil, err
		}
		defer in.Close()
		if err := os.MkdirAll(dir, 0o777); err != nil {
			return nil, err
		}
		out, err := os.OpenFile(filepath.Join(dir, filename), os.O_WRONLY|os.O_CREATE|os.O_TRUNC, info.Mode().Perm())
		if err != nil {
			return nil, err
		}
		_, copyErr := io.Copy(out, in)
		closeErr := out.Close()
		if copyErr != nil {
			return nil, copyErr
		}
		if closeErr != nil {
			return nil, closeErr
		}
	} else if err := os.MkdirAll(dir, 0o777); err != nil {
		return nil, err
	}
	entry := resultEntry{at.Format("2006-01-02T15:04:05+00:00"), title, text, name}
	log := filepath.Join(dir, "results.jsonl")
	data, err := jsonBytes(entry, "")
	if err != nil {
		return nil, err
	}
	f, err := os.OpenFile(log, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o666)
	if err != nil {
		return nil, err
	}
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return nil, err
	}
	if closeErr != nil {
		return nil, closeErr
	}
	return &resultAdded{entry, log}, nil
}

func resultsMainRoot(cwd string) (string, error) {
	common, err := exec.Command("git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
	if err != nil {
		return "", fmt.Errorf("%s is not in a git checkout", cwd)
	}
	return filepath.EvalSymlinks(filepath.Dir(strings.TrimSpace(string(common))))
}

func resultsAdd(args []string) int {
	const verb = "results add"
	values, code := parseCLI(verb, resultsAddCommand, args)
	if values == nil {
		return code
	}
	cwd, err := os.Getwd()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	root, err := resultsMainRoot(cwd)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	var image *string
	if file, ok := values["image"]; ok {
		image = &file
	}
	added, err := writeResult(root, values["title"], values["text"], image, time.Now().UTC())
	var env envelope
	if err != nil {
		fix := copySelf() + " results add --title <line> --text <words> --image <shot.png>"
		env = respond(verb, 2, nil, []problem{{"bad-result", err.Error(), fix}}, nil)
	} else {
		env = respond(verb, 0, added, nil, nil)
	}
	if _, jsonOut := values["json"]; jsonOut {
		if err := copyWriteJSON(os.Stdout, env); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
	} else if env.Ok {
		fmt.Printf("added \"%s\" to the display's Results page (%s)\n", added.Title, added.Log)
	} else {
		p := env.Errors[0]
		fmt.Fprintf(os.Stderr, "%s: %s\n  fix: %s\n", p.Code, p.Message, p.Fix)
	}
	return env.Exit
}

func readResultsPage(dir string) (string, error) {
	log, err := os.ReadFile(filepath.Join(dir, "results.jsonl"))
	if err != nil && !os.IsNotExist(err) {
		return "", err
	}
	var entries []resultEntry
	for line := range strings.SplitSeq(string(log), "\n") {
		if line == "" {
			continue
		}
		var entry resultEntry
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			return "", err
		}
		entries = append(entries, entry)
	}
	var out strings.Builder
	out.WriteString(resultsHead)
	out.WriteByte('\n')
	if len(entries) == 0 {
		out.WriteString("<p>Nothing yet: <code>jstack results add</code> puts a result here.</p>\n")
	}
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		title := resultEsc.Replace(e.Title)
		fmt.Fprintf(&out, "<article><h2>%s</h2><p>%s</p>", resultCode.ReplaceAllString(title, "<code>$1</code>"), resultCode.ReplaceAllString(resultEsc.Replace(e.Text), "<code>$1</code>"))
		if e.Image != nil && *e.Image != "" {
			fmt.Fprintf(&out, "<img src=\"/results/%s\" alt=\"%s\">", resultEsc.Replace(*e.Image), title)
		}
		out.WriteString("</article>\n")
	}
	return out.String(), nil
}

func resultsHandler(root string) http.HandlerFunc {
	dir := resultsDir(root)
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if r.URL.Path == "/results" || r.URL.Path == "/results/" {
			page, err := readResultsPage(dir)
			if err != nil {
				http.Error(w, "Internal server error", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			io.WriteString(w, page)
			return
		}
		if name, ok := strings.CutPrefix(r.URL.Path, "/results/"); ok && name != "" && !resultUnsafe.MatchString(name) {
			ext := strings.ToLower(name[strings.LastIndex(name, ".")+1:])
			if kind := resultTypes[ext]; kind != "" {
				if scoped, err := os.OpenRoot(dir); err == nil {
					defer scoped.Close()
					if body, err := scoped.ReadFile(name); err == nil {
						w.Header().Set("Content-Type", kind)
						w.Header().Set("Cache-Control", "no-cache")
						w.Write(body)
						return
					}
				}
			}
		}
		w.Header()["Content-Type"] = nil
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, "Not found")
	}
}

func runResults(args []string) int {
	if len(args) != 0 && args[0] == "add" {
		return resultsAdd(args[1:])
	}
	const usage = "usage: jstack results {add,serve} ...\n  serve --kitchen DIR --listen LOOPBACK:PORT"
	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Println(usage)
		return 0
	}
	if len(args) == 5 && args[0] == "serve" && args[1] == "--kitchen" && args[2] != "" && args[3] == "--listen" {
		host, _, err := net.SplitHostPort(args[4])
		if err != nil || !net.ParseIP(host).IsLoopback() {
			fmt.Fprintln(os.Stderr, "jstack results serve: --listen must be a loopback IP and port")
			return 2
		}
		listener, err := net.Listen("tcp", args[4])
		if err == nil {
			defer listener.Close()
			fmt.Println(listener.Addr())
			server := &http.Server{Handler: resultsHandler(args[2]), ReadHeaderTimeout: 5 * time.Second}
			err = server.Serve(listener)
		}
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	fmt.Fprintln(os.Stderr, usage)
	return 2
}
