package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
)

type result struct {
	cmd, out, err string
	exit          int
	ms            int64
}

func (x result) status() any {
	if x.exit < 0 {
		return nil
	}
	return x.exit
}

type invocation struct {
	args             []string
	cwd, input, show string
	env              []string
}

func capture(cwd string, args ...string) result {
	return runCommand(context.Background(), invocation{args: args, cwd: cwd}, nil, nil)
}

// os/exec drains both streams while the command runs. A shared lock serialises log and event writes.
func runCommand(ctx context.Context, in invocation, started func(any), stream func(string, []byte, []string)) result {
	args := in.args
	name := args[0]
	if strings.ContainsRune(name, '/') {
		name = abs(in.cwd, name)
	}
	if started == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
	}
	cmd := exec.CommandContext(ctx, name, args[1:]...)
	cmd.Dir, cmd.Stdin = in.cwd, strings.NewReader(in.input)
	if len(in.env) != 0 {
		cmd.Env = append(os.Environ(), in.env...)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = nil // Cancel the group together, not the parent before its children.
	cmd.WaitDelay = 2 * time.Second
	if in.show == "" {
		in.show = quote(args...)
	}
	r := result{cmd: in.show}
	start := time.Now()
	var lock sync.Mutex
	out, stderr := &commandLines{stream: "out", mu: &lock, emit: stream}, &commandLines{stream: "err", mu: &lock, emit: stream}
	// Hold the lock until the command event has been delivered; output may arrive before Start returns.
	lock.Lock()
	cmd.Stdout, cmd.Stderr = out, stderr
	err := cmd.Start()
	if err != nil {
		r.exit, r.err = 127, err.Error()
		if started != nil {
			started(nil)
		}
		if stream != nil {
			stream("err", nil, []string{r.err})
		}
		lock.Unlock()
	} else {
		if started != nil {
			started(cmd.Process.Pid)
		}
		lock.Unlock()
		pid := cmd.Process.Pid
		// A child may be gone while grandchildren still hold the pipes open.
		cleaned := make(chan struct{})
		stop := context.AfterFunc(ctx, func() {
			defer close(cleaned)
			_ = syscall.Kill(-pid, syscall.SIGTERM)
			t := time.NewTicker(100 * time.Millisecond)
			defer t.Stop()
			for range 20 {
				<-t.C
				if syscall.Kill(-pid, 0) != nil {
					return
				}
			}
			_ = syscall.Kill(-pid, syscall.SIGKILL)
		})
		err = cmd.Wait()
		if !stop() {
			<-cleaned
		}
		out.finish()
		stderr.finish()
		r.out, r.err = out.buf.String(), stderr.buf.String()
		if err != nil {
			var e *exec.ExitError
			if errors.As(err, &e) {
				r.exit = e.ExitCode()
			} else {
				r.exit = 1
			}
		}
	}
	r.ms = time.Since(start).Milliseconds()
	return r
}

type commandLines struct {
	buf    bytes.Buffer
	stream string
	mu     *sync.Mutex
	emit   func(string, []byte, []string)
	past   int
}

func (w *commandLines) Write(b []byte) (int, error) {
	if w.emit == nil {
		return w.buf.Write(b)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	n, err := w.buf.Write(b)
	var lines []string
	s := w.buf.Bytes()
	for w.past < len(s) {
		i := bytes.IndexAny(s[w.past:], "\r\n")
		if i < 0 {
			break
		}
		i += w.past
		if s[i] == '\r' && i+1 == len(s) {
			break
		}
		lines = append(lines, string(s[w.past:i]))
		w.past = i + 1
		if s[i] == '\r' && s[w.past] == '\n' {
			w.past++
		}
	}
	w.emit(w.stream, b, lines)
	return n, err
}

func (w *commandLines) finish() {
	if w.emit == nil {
		return
	}
	s := strings.TrimSuffix(string(w.buf.Bytes()[w.past:]), "\r")
	if s != "" {
		w.emit(w.stream, nil, []string{s})
	}
}

func (r *run) log(file string, b []byte) {
	if r.logDir == "" {
		r.held[file] = append(r.held[file], b...)
		return
	}
	f, err := os.OpenFile(filepath.Join(r.logDir, file), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0666)
	check(err)
	_, err = f.Write(b)
	closeErr := f.Close()
	check(err)
	check(closeErr)
}

func (r *run) openLog(id string) {
	r.logDir = filepath.Join(prepDir(r.repo), "logs", id)
	mkdir(r.logDir)
	for file, b := range r.held {
		r.log(file, b)
	}
	r.held = nil
}

func (r *run) logged(file string, in invocation) result {
	if in.cwd == "" {
		in.cwd = r.repo
		if in.cwd == "" {
			in.cwd = r.oct
		}
	}
	if in.show == "" {
		in.show = quote(in.args...)
	}
	r.log(file, []byte("$ "+in.show+"\n"))
	var pipeErr error
	x := runCommand(r.ctx, in, func(pid any) { r.event("command", fields{"cmd": in.show, "pid": pid}) }, func(which string, b []byte, lines []string) {
		if len(b) != 0 {
			// Recover I/O errors in the drain goroutine and report from the main goroutine after both streams finish.
			func() {
				defer func() {
					if e := recover(); e != nil {
						if err, ok := e.(ioFailure); ok {
							pipeErr = err.error
						} else {
							panic(e)
						}
					}
				}()
				r.log(file, b)
				for _, line := range lines {
					r.event("line", fields{"stream": which, "text": line})
				}
			}()
		} else {
			for _, line := range lines {
				r.event("line", fields{"stream": which, "text": line})
			}
		}
	})
	check(pipeErr)
	r.log(file, []byte(fmt.Sprintf("[exit %s after %d ms]\n", text(x.status(), "signal"), x.ms)))
	r.event("result", fields{"cmd": x.cmd, "exit": x.status(), "ms": x.ms})
	return x
}

func (r *run) sh(args ...string) result { return r.invoke(invocation{args: args}) }
func (r *run) invoke(in invocation) result {
	x := r.logged(r.logFile(), in)
	r.ran = append(r.ran, fields{"cmd": x.cmd, "exit": x.status(), "ms": x.ms})
	if r.ctx.Err() != nil {
		panic(stopped{x.cmd})
	}
	return x
}

type failed struct {
	exit int
	data fields
}
type stopped struct{ cmd string }

func refusal(exit int, cmd string, message string, fix any) {
	panic(failed{exit, fields{"exit": exit, "cmd": cmd, "message": message, "fix": fix}})
}

func envelope(s string) fields {
	f := decode(s)
	if _, ok := f["exit"]; ok {
		return f
	}
	return nil
}

func must(x result) result {
	if x.exit == 0 {
		return x
	}
	e := envelope(x.out)
	var first fields
	if a := as[[]any](e["errors"]); len(a) > 0 {
		first = obj(a[0])
	}
	lines := strings.FieldsFunc(x.err+"\n"+x.out, func(r rune) bool { return r == '\n' || r == '\r' })
	var message, fix string
	for i, line := range lines {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "fix: ") {
			fix = strings.TrimSpace(line[5:])
			if i > 0 && !strings.HasPrefix(strings.TrimSpace(lines[i-1]), "fix:") {
				message = strings.TrimSpace(lines[i-1])
			}
		} else if message == "" {
			message = line
		}
	}
	if message == "" {
		message = fmt.Sprintf("exited %v", x.status())
	}
	panic(failed{1, fields{"exit": x.status(), "cmd": x.cmd, "code": first["code"], "message": text(first["message"], message), "fix": nullable(text(first["fix"], fix))}})
}

var moveFix = regexp.MustCompile(`^mv ((?:[\w@%+=:,./-]+|'[^']*'|"'")+) ((?:[\w@%+=:,./-]+|'[^']*'|"'")+)$`)
var shellWord = regexp.MustCompile(`[\w@%+=:,./-]+|'([^']*)'|"(')"`)
var portFix = regexp.MustCompile(`^lsof -nP -iTCP:(\d{1,5}) -sTCP:LISTEN$`)

func knownFix(f fields, repo string) []string {
	s := as[string](f["fix"])
	if f["code"] == "port-taken" || (f["code"] == nil && strings.HasPrefix(as[string](f["message"]), "something else answers on ")) {
		if m := portFix.FindStringSubmatch(s); m != nil {
			return []string{"lsof", "-nP", "-iTCP:" + m[1], "-sTCP:LISTEN"}
		}
	}
	if f["code"] != "kitchen-file-in-the-way" {
		return nil
	}
	m := moveFix.FindStringSubmatch(s)
	if m == nil {
		return nil
	}
	unquote := func(s string) string {
		var b strings.Builder
		for _, p := range shellWord.FindAllStringSubmatch(s, -1) {
			if strings.HasPrefix(p[0], "'") || strings.HasPrefix(p[0], "\"") {
				b.WriteString(p[1] + p[2])
			} else {
				b.WriteString(p[0])
			}
		}
		return b.String()
	}
	from, to := unquote(m[1]), unquote(m[2])
	if to != from+".kitchen" || strings.HasPrefix(from, "-") {
		return nil
	}
	p := abs(repo, from)
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return nil
	}
	rel, err := filepath.Rel(repo, real)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return nil
	}
	info, err := os.Stat(real)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	if _, err := os.Lstat(abs(repo, to)); !errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return []string{"mv", "-n", from, to}
}

var _ io.Writer = (*commandLines)(nil)
