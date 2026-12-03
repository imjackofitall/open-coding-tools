package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var ordersGitLocal = []string{"GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX"}

type ordersGitReply struct {
	out, stderr string
	ok          bool
}

func ordersGit(root, stdin string, args ...string) ordersGitReply {
	cmd := exec.Command("git", append([]string{"-C", root}, args...)...)
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	for _, key := range ordersGitLocal {
		if _, set := os.LookupEnv(key); set {
			cmd.Env = slices.DeleteFunc(os.Environ(), func(entry string) bool {
				name, _, _ := strings.Cut(entry, "=")
				return slices.Contains(ordersGitLocal, name)
			})
			break
		}
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil && stderr.Len() == 0 {
		return ordersGitReply{string(out), err.Error(), false}
	}
	return ordersGitReply{string(out), stderr.String(), err == nil}
}

func ordersGitRoot(root string) bool {
	git := ordersGit(root, "", "rev-parse", "--show-toplevel")
	if !git.ok {
		return false
	}
	a, err := filepath.EvalSymlinks(root)
	if err != nil {
		return false
	}
	b, err := filepath.EvalSymlinks(ordersTrim(git.out))
	return err == nil && a == b
}

func (k ordersKitchen) cardRepo() (repo string, git bool, err error) {
	if ordersExists(filepath.Join(k.dir, ".git")) && ordersGitRoot(k.dir) {
		return k.dir, true, nil
	}
	if !ordersGitRoot(k.root) {
		return k.root, false, nil
	}
	if ordersGit(k.root, "", "check-ignore", "-q", "--", ".plans/").ok {
		tracked := ordersGit(k.root, "", "ls-files", "--", ":(glob).plans/*/cards/*.md")
		if !tracked.ok || tracked.out == "" {
			init := ordersGit(k.dir, "", "init", "-q", "--template=")
			if !init.ok {
				return "", false, fmt.Errorf("cannot initialise private card Git history in .plans: %s", ordersTrim(init.stderr))
			}
			return k.dir, true, nil
		}
	}
	return k.root, true, nil
}

func ordersCardKey(repo string) ([]byte, error) {
	common := ordersGit(repo, "", "rev-parse", "--path-format=absolute", "--git-common-dir")
	if !common.ok {
		return nil, fmt.Errorf("no card key in null")
	}
	dir := filepath.Join(ordersTrim(common.out), "jstack")
	file := filepath.Join(dir, "card.key")
	value, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		var key [32]byte
		_, _ = rand.Read(key[:])
		f, openErr := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if openErr == nil {
			_, err := f.WriteString(hex.EncodeToString(key[:]) + "\n")
			if closeErr := f.Close(); err == nil {
				err = closeErr
			}
			return key[:], err
		}
		if !os.IsExist(openErr) {
			return nil, openErr
		}
		value, err = os.ReadFile(file)
	}
	if err != nil {
		return nil, err
	}
	field := ordersTrim(string(value))
	key, err := hex.DecodeString(field)
	if err != nil || len(key) != 32 || strings.ToLower(field) != field {
		return nil, fmt.Errorf("no card key in %s", dir)
	}
	return key, nil
}

func (k ordersKitchen) commitNewCard(card ordersNewData) error {
	repo, git, err := k.cardRepo()
	if err != nil || !git {
		return err
	}
	path, err := filepath.Rel(repo, filepath.Join(k.root, card.Path))
	if err != nil {
		return err
	}
	path = filepath.ToSlash(path)
	tracked := ordersGit(repo, "", "ls-files", "--error-unmatch", "--", path).ok
	if !tracked && ordersGit(repo, "", "check-ignore", "-q", "--", path).ok {
		if repo != k.root {
			return fmt.Errorf("private card Git history cannot track %s", path)
		}
		return nil
	}
	key, err := ordersCardKey(repo)
	if err != nil {
		return err
	}
	next := ordersTrim(ordersGit(repo, "", "hash-object", "--", path).out)
	old := strings.Repeat("0", len(next))
	if head := ordersGit(repo, "", "rev-parse", "--verify", "-q", "HEAD:"+path); head.ok {
		old = ordersTrim(head.out)
	}
	mac := hmac.New(sha256.New, key)
	fmt.Fprintf(mac, "card-write\x00%s\x00%s\x00%s", path, old, next)
	message := fmt.Sprintf("card: %s created\n\nCard-Write: %s %s %x %s\n", card.ID, old, next, mac.Sum(nil), path)
	var args []string
	if repo != k.root {
		for _, prop := range []string{"user.name", "user.email"} {
			if config := ordersGit(k.root, "", "config", "--get", prop); config.ok {
				args = append(args, "-c", prop+"="+ordersTrimRight(config.out))
			}
		}
	}
	args = append(args, "commit", "-q", "--only", "-F", "-", "--", path)
	for tries := 0; ; tries++ {
		if !tracked {
			ordersGit(repo, "", "add", "--", path)
		}
		reply := ordersGit(repo, message, args...)
		if reply.ok {
			return nil
		}
		why := ordersTrim(reply.stderr + reply.out)
		if strings.Contains(why, "index.lock") && tries < 30 {
			time.Sleep(100 * time.Millisecond)
			continue
		}
		if !tracked {
			ordersGit(repo, "", "rm", "-q", "--cached", "--", path)
		}
		return fmt.Errorf("git refused to commit %s: %s", path, why)
	}
}
