package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var projectPublishMenu = regexp.MustCompile(`^[A-Z][A-Z0-9]*[0-9]-spec-card\.md$`)

// The installed caller has already verified the original plans checkout and
// signed publish action. The base and index tree are fixed for this commit.
func checkProjectOrders(ctx context.Context, plans initCheckout, project, base, tree string, readYAML func(string) (any, error)) error {
	if !projectNamespace.MatchString(project) || project == "menus" || readYAML == nil ||
		!initCommitID.MatchString(base) || !initCommitID.MatchString(tree) || len(base) != len(tree) {
		return fmt.Errorf("invalid managed Orders scope or staged tree")
	}
	prefix := ".plans/" + project + "/"
	delta, err := initLandingRefRead(ctx, plans, "diff-tree", "--no-commit-id", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", base, tree, "--")
	if err != nil {
		return err
	}
	meta, paths, ok := strings.Cut(delta, "\x00")
	path, end, single := strings.Cut(paths, "\x00")
	columns := strings.Fields(meta)
	rel, inScope := strings.CutPrefix(path, prefix)
	kind, name, leaf := strings.Cut(rel, "/")
	if !ok || !single || end != "" || len(columns) != 5 || columns[1] != "100644" || columns[4] != "A" ||
		!inScope || !leaf || !((kind == "cards" && strings.HasSuffix(name, ".md") && initCardID.MatchString(strings.TrimSuffix(name, ".md"))) ||
		(kind == "menus" && projectPublishMenu.MatchString(name))) {
		return fmt.Errorf("managed publish must stage exactly one new card or linked menu in %s", prefix)
	}
	data, err := checkProjectRecords(ctx, plans, prefix, tree, nil, readYAML)
	if err != nil {
		return err
	}
	if data.Areas != 1 || data.Cards == 0 {
		return fmt.Errorf("managed Orders requires a staged area and card in %s", prefix)
	}
	return nil
}

// Every record under prefix at tree, each checked whole by the Orders rules, as the Plans writer checks a call. With
// no areas, prefix is one area; otherwise each folder areas names is an area of its own.
func checkProjectRecords(ctx context.Context, plans initCheckout, prefix, tree string, areas map[string]bool, readYAML func(string) (any, error)) (ordersCheckData, error) {
	var data ordersCheckData
	entries, err := initLandingRefRead(ctx, plans, "ls-tree", "-r", "-z", "--full-tree", tree, "--", prefix)
	if err != nil {
		return data, err
	}
	if !strings.HasSuffix(entries, "\x00") {
		return data, fmt.Errorf("no staged records in %s", prefix)
	}
	snapshot, err := os.MkdirTemp("", "jstack-orders-*.noindex")
	if err != nil {
		return data, err
	}
	defer os.RemoveAll(snapshot)
	if err := copyProjectOrders(ctx, plans, snapshot, prefix, entries, areas); err != nil {
		return data, err
	}
	k, err := (ordersKitchen{root: snapshot, self: "jstack orders", readYAML: readYAML}).read()
	if err != nil {
		return data, err
	}
	data, breaches := k.check()
	if len(breaches) > 0 {
		return data, fmt.Errorf("managed Orders: %s", breaches[0].Message)
	}
	return data, nil
}

// Copies the Orders records under prefix into snapshot. In the pilot layout a namespace is one area, with cards/ and
// README.md directly inside; with areas, each folder it names is an area of its own, copied as one.
func copyProjectOrders(ctx context.Context, plans initCheckout, snapshot, prefix, entries string, areas map[string]bool) error {
	cmd := initLandingRefGit(ctx, plans, "cat-file", "--batch")
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer out.Close()
	if err := cmd.Start(); err != nil {
		return err
	}
	defer func() {
		if cmd.ProcessState == nil {
			in.Close()
			out.Close()
			cmd.Wait()
		}
	}()
	reader := bufio.NewReader(out)
	for entry := range strings.SplitSeq(strings.TrimSuffix(entries, "\x00"), "\x00") {
		meta, path, ok := strings.Cut(entry, "\t")
		rel, inScope := strings.CutPrefix(path, prefix)
		cols := strings.Fields(meta)
		if !ok || !inScope || !fs.ValidPath(rel) || len(cols) != 3 || cols[0] != "100644" || cols[1] != "blob" || !initCommitID.MatchString(cols[2]) {
			return fmt.Errorf("managed Orders expects regular tracked records: %q", path)
		}
		place := path
		if areas != nil {
			area, inner, ok := strings.Cut(rel, "/")
			if !ok || !areas[area] {
				continue
			}
			place, rel = ".plans/"+area+"/"+inner, inner
		}
		kind, leaf, nested := strings.Cut(rel, "/")
		if rel != "README.md" && !(nested && (kind == "cards" || kind == "plans") && !strings.Contains(leaf, "/") && strings.HasSuffix(leaf, ".md")) {
			continue
		}
		if _, err := fmt.Fprintln(in, cols[2]); err != nil {
			return err
		}
		header, err := reader.ReadString('\n')
		if err != nil {
			return err
		}
		fields := strings.Fields(header)
		if len(fields) != 3 || fields[0] != cols[2] || fields[1] != "blob" {
			return fmt.Errorf("managed Orders could not read staged record: %q", path)
		}
		size, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil || size < 0 {
			return fmt.Errorf("managed Orders received an invalid staged record size: %q", path)
		}
		file := filepath.Join(snapshot, place)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			return err
		}
		f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		_, copyErr := io.CopyN(f, reader, size)
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		if sep, err := reader.ReadByte(); sep != '\n' || err != nil {
			return fmt.Errorf("managed Orders received an incomplete staged record: %q", path)
		}
	}
	if err := in.Close(); err != nil {
		return err
	}
	return cmd.Wait()
}

// Produce a tree from the approved base and replacement bytes without touching
// the real index or consulting checkout filters.
func prepareProjectTree(ctx context.Context, plans initCheckout, base, path, text string) (tree, blob string, err error) {
	dir, err := os.MkdirTemp("", "jstack-plans-*.noindex")
	if err != nil {
		return "", "", err
	}
	defer os.RemoveAll(dir)
	index := "GIT_INDEX_FILE=" + filepath.Join(dir, "index")
	run := func(args ...string) (string, error) {
		cmd := initLandingRefGit(ctx, plans, args...)
		cmd.Env = append(cmd.Env, index)
		out, err := cmd.Output()
		return strings.TrimSpace(string(out)), err
	}
	if _, err := run("read-tree", base); err != nil {
		return "", "", err
	}
	hash := initLandingRefGit(ctx, plans, "hash-object", "-w", "--stdin")
	hash.Stdin = strings.NewReader(text)
	out, err := hash.Output()
	if err != nil {
		return "", "", err
	}
	blob = strings.TrimSpace(string(out))
	if !initCommitID.MatchString(blob) || len(blob) != len(base) {
		return "", "", fmt.Errorf("Git did not return an exact plans blob ID")
	}
	if _, err := run("update-index", "--add", "--cacheinfo", "100644", blob, path); err != nil {
		return "", "", err
	}
	tree, err = run("write-tree")
	return tree, blob, err
}
