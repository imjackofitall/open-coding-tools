package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// The Bun entry point loads the kitchen's TypeScript config and resolves its
// LaunchAgent. It passes only the selected settings, never the owner key.
type settings struct {
	Root    string `json:"root"`
	Port    int    `json:"port"`
	Bun     string `json:"bun"`
	Dash    string `json:"dash"`
	Service string `json:"service"`
}

type display struct {
	settings
	app, dir, pidFile, log, url string
}

func fail(message, fix string) int {
	fmt.Fprintf(os.Stderr, "%s\n  fix: %s\n", message, fix)
	return 2
}

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

func (d display) pid() int {
	data, err := os.ReadFile(d.pidFile)
	if err == nil {
		if pid, err := strconv.ParseInt(strings.TrimSpace(string(data)), 10, 32); err == nil && pid > 0 && alive(int(pid)) {
			return int(pid)
		}
	}
	return 0
}

var probe = http.Client{Timeout: time.Second}

func (d display) answers() bool {
	r, err := probe.Get(d.url)
	if err != nil {
		return false
	}
	r.Body.Close()
	return true
}

func (d display) start() int {
	if pid := d.pid(); pid != 0 {
		fmt.Printf("running, pid %d: %s\n", pid, d.url)
		return 0
	}
	build := filepath.Join(d.app, ".next")
	if _, err := os.Stat(filepath.Join(build, "BUILD_ID")); err != nil {
		return fail("no build in "+build, d.Dash+" install")
	}
	if d.answers() {
		return fail("something else answers on "+d.url, fmt.Sprintf("lsof -nP -iTCP:%d -sTCP:LISTEN", d.Port))
	}
	// The frozen install hoists Next to the workspace, or installs it in a standalone dashboard.
	var next string
	for dir := d.app; ; dir = filepath.Dir(dir) {
		p := filepath.Join(dir, "node_modules", "next", "dist", "bin", "next")
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() {
			next = p
			break
		}
		if dir == filepath.Dir(dir) {
			return fail("cannot find Next in node_modules from "+d.app, d.Dash+" install")
		}
	}
	if err := os.MkdirAll(d.dir, 0777); err != nil {
		return fail(err.Error(), "ls -ld "+d.Root)
	}
	log, err := os.OpenFile(d.log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0666)
	if err != nil {
		return fail(err.Error(), "ls -ld "+d.dir)
	}
	cmd := exec.Command(d.Bun, "--no-env-file", next, "start", "-H", "127.0.0.1", "-p", strconv.Itoa(d.Port))
	cmd.Dir = d.app
	cmd.Env = append(os.Environ(), "NEXT_TELEMETRY_DISABLED=1")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Stdout, cmd.Stderr = log, log
	err = cmd.Start()
	log.Close()
	if err != nil {
		return fail(err.Error(), "tail -40 "+d.log)
	}
	go cmd.Wait()
	pid := cmd.Process.Pid
	if err := os.WriteFile(d.pidFile, []byte(strconv.Itoa(pid)), 0666); err != nil {
		syscall.Kill(-pid, syscall.SIGKILL)
		return fail(err.Error(), "ls -ld "+d.dir)
	}
	for range 150 {
		if d.answers() {
			fmt.Printf("running, pid %d: %s\nlog: %s\n", pid, d.url, d.log)
			return 0
		}
		if !alive(pid) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	return fail("the display did not answer on "+d.url+"; see "+d.log, "tail -40 "+d.log)
}

func (d display) stop() int {
	pid := d.pid()
	if pid == 0 {
		fmt.Println("not running")
		return 0
	}
	fix := fmt.Sprintf("kill -9 -%d", pid)
	if err := syscall.Kill(-pid, syscall.SIGTERM); err != nil && !errors.Is(err, syscall.ESRCH) {
		return fail(err.Error(), fix)
	}
	for i := 0; i < 50 && alive(pid); i++ {
		time.Sleep(100 * time.Millisecond)
	}
	// An open event stream can keep Next's graceful shutdown waiting.
	if alive(pid) {
		if err := syscall.Kill(-pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
			return fail(err.Error(), fix)
		}
	}
	for i := 0; i < 20 && alive(pid); i++ {
		time.Sleep(100 * time.Millisecond)
	}
	if alive(pid) {
		return fail(fmt.Sprintf("pid %d is still running", pid), fix)
	}
	if err := os.Remove(d.pidFile); err != nil && !os.IsNotExist(err) {
		return fail(err.Error(), "ls -ld "+d.dir)
	}
	fmt.Printf("stopped pid %d\n", pid)
	return 0
}

func (d display) status() int {
	pid, up := d.pid(), d.answers()
	switch {
	case pid != 0:
		suffix := ""
		if !up {
			suffix = " (not answering)"
		}
		fmt.Printf("running, pid %d: %s%s\n", pid, d.url, suffix)
	case up:
		fmt.Println("not ours, but something answers on " + d.url)
	default:
		fmt.Println("stopped")
	}
	fmt.Printf("log: %s\nservice: %s\n", d.log, d.Service)
	if pid != 0 && up {
		return 0
	}
	return 1
}

func run(args []string) int {
	if len(args) != 1 || args[0] != "start" && args[0] != "stop" && args[0] != "status" {
		fmt.Fprintln(os.Stderr, "usage: dash-launcher start | stop | status (reads settings on stdin)")
		return 2
	}
	var s settings
	if err := json.NewDecoder(os.Stdin).Decode(&s); err != nil {
		return fail("cannot read launcher settings: "+err.Error(), "bin/dash config --json")
	}
	if s.Port < 1 || s.Port > 65535 || !filepath.IsAbs(s.Root) || !filepath.IsAbs(s.Bun) || s.Dash == "" {
		return fail("invalid launcher settings: need a valid port, absolute root and Bun paths, and a dash command", "bin/dash config --json")
	}
	app, err := os.Getwd()
	if err != nil {
		return fail(err.Error(), "cd to the dashboard folder and try again")
	}
	dir := filepath.Join(s.Root, ".scratch", "dash")
	d := display{s, app, dir, filepath.Join(dir, "dash.pid"), filepath.Join(dir, "dash.log"), fmt.Sprintf("http://127.0.0.1:%d/", s.Port)}
	switch args[0] {
	case "start":
		return d.start()
	case "stop":
		return d.stop()
	default:
		return d.status()
	}
}

func main() { os.Exit(run(os.Args[1:])) }
