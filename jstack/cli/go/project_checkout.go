package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var projectNamespace = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

const projectReadTimeout = 8 * time.Second

type projectCheckout struct {
	Code   string `json:"code"`
	Issuer string `json:"issuer"`
}

type projectCheckouts struct {
	Selected  projectCheckout   `json:"selected"`
	Installed []projectCheckout `json:"installed"`
}

func runProjectRequest(args []string, verb string) int {
	if len(args) != 2 || !initInstallationID.MatchString(args[0]) {
		fmt.Fprintln(os.Stderr, "jstack: supply the installed checkout registration ID and project namespace")
		return 2
	}
	host, err := initInstalled()
	if err == nil {
		ctx, stop := context.WithTimeout(context.Background(), projectReadTimeout)
		defer stop()
		err = execInstalledProject(ctx, host, verb, args[0], args[1], os.Stdin, os.Stdout)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "jstack project %s: %v\n", verb, err)
		return 3
	}
	return 0
}

func execInstalledProject(ctx context.Context, host initHost, verb, id, project string, input *os.File, output io.Writer) error {
	if !projectNamespace.MatchString(project) || project == "menus" {
		return fmt.Errorf("use a canonical project namespace")
	}
	routes, err := installedProjectCheckouts(host, id)
	if err != nil {
		return err
	}
	arg, err := json.Marshal(routes)
	if err != nil {
		return err
	}
	if verb == "publish" {
		code, err := initIdentity(routes.Selected.Code)
		if err != nil {
			return err
		}
		approval, err := initCheckoutLock(code, syscall.LOCK_SH|syscall.LOCK_NB)
		if err != nil {
			return err
		}
		defer approval.Close()
		fresh, err := installedProjectCheckouts(host, id)
		if err != nil || fresh.Selected != routes.Selected {
			return fmt.Errorf("the installed code approval changed before publication")
		}
		arg, err := json.Marshal(fresh)
		if err != nil {
			return err
		}
		return (projectPublisher{host, project, string(arg)}).publish(ctx, code, input, output)
	}
	cmd, err := installedProjectCommand(ctx, host, verb, project, string(arg))
	if err != nil {
		return err
	}
	// Inherit the descriptor. Copying from a pipe in the parent defeats cancellation on held-open input.
	cmd.Stdin, cmd.Stdout = input, output
	return cmd.Run()
}

func installedProjectCommand(ctx context.Context, host initHost, args ...string) (*exec.Cmd, error) {
	runtime := filepath.Join(filepath.Dir(host.Executable), "bun")
	adapter := filepath.Join(filepath.Dir(host.Executable), "jstack-project-read.js")
	for _, program := range []string{runtime, adapter} {
		if err := host.local(program, false); err != nil {
			return nil, err
		}
	}
	cmd := exec.CommandContext(ctx, runtime, append([]string{"--config=/dev/null", "--no-install", "--no-env-file", adapter}, args...)...)
	cmd.Dir = host.Home
	cmd.Env = []string{"HOME=" + host.Home, "PATH=/usr/bin:/bin", "LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_TERMINAL_PROMPT=0"}
	return cmd, nil
}

func runProjectDestination(args []string) int {
	if len(args) != 1 {
		return 2
	}
	host, err := initInstalled()
	if err == nil {
		err = classifyInstalledProject(host, args[0], os.Stdout)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack project registration:", err)
		return 3
	}
	return 0
}

func classifyInstalledProject(host initHost, root string, output io.Writer) error {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return fmt.Errorf("expected an absolute project checkout")
	}
	ctx, cancel := context.WithTimeout(context.Background(), projectReadTimeout)
	defer cancel()
	cmd, err := installedProjectCommand(ctx, host, "destination", root, filepath.Dir(host.Grants))
	if err != nil {
		return err
	}
	cmd.Stdout = output
	return cmd.Run()
}

func runLegacyLandingDestination(args []string) int {
	if len(args) != 2 || !filepath.IsAbs(args[0]) || filepath.Clean(args[0]) != args[0] || args[1] == "" {
		return 2
	}
	host, err := initInstalled()
	if err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), projectReadTimeout)
		defer cancel()
		cmd, commandErr := installedProjectCommand(ctx, host, "legacy-destination", args[0], args[1], filepath.Dir(host.Grants))
		err = commandErr
		if err == nil {
			cmd.Stdout = os.Stdout
			err = cmd.Run()
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "jstack legacy landing destination:", err)
		return 3
	}
	return 0
}

func runProjectDisplay(args []string) int {
	host, err := initInstalled()
	if err == nil {
		err = startInstalledProjectDisplay(host, args)
	}
	fmt.Fprintln(os.Stderr, "jstack project display:", err)
	return 3
}

func startInstalledProjectDisplay(host initHost, args []string) error {
	if len(args) != 3 || !initInstallationID.MatchString(args[0]) || !projectNamespace.MatchString(args[1]) || args[1] == "menus" {
		return fmt.Errorf("supply the installed checkout registration ID, project namespace and port")
	}
	port, err := strconv.Atoi(args[2])
	if err != nil || port < 0 || port > 65535 {
		return fmt.Errorf("use a loopback display port between 0 and 65535")
	}
	if _, err := installedProjectCheckouts(host, args[0]); err != nil {
		return err
	}
	cmd, err := installedProjectCommand(context.Background(), host, "serve", args[0], args[1], strconv.Itoa(port), host.Executable)
	if err != nil {
		return err
	}
	if err := os.Chdir(cmd.Dir); err != nil {
		return err
	}
	return syscall.Exec(cmd.Path, cmd.Args, cmd.Env)
}

// These are locators, not reader credentials or project authorisations.
func installedProjectCheckouts(host initHost, id string) (projectCheckouts, error) {
	if err := host.local(host.Grants, true); err != nil {
		return projectCheckouts{}, err
	}
	program, err := initProgramID(host.Executable)
	if err != nil {
		return projectCheckouts{}, err
	}
	rows, err := os.ReadDir(host.Grants)
	if err != nil {
		return projectCheckouts{}, err
	}
	var routes projectCheckouts
	for _, row := range rows {
		name, found := strings.CutSuffix(row.Name(), ".json")
		if !found || !initInstallationID.MatchString(name) {
			continue
		}
		checkout, err := installedProjectCheckout(host, program, row.Name())
		if err != nil {
			if name == id {
				return projectCheckouts{}, fmt.Errorf("invalid installed checkout %s: %w", id, err)
			}
			continue
		}
		routes.Installed = append(routes.Installed, checkout)
		if name == id {
			routes.Selected = checkout
		}
	}
	if routes.Selected.Code == "" {
		return projectCheckouts{}, fmt.Errorf("no current installation for checkout %s", id)
	}
	return routes, nil
}

func installedProjectCheckout(host initHost, program, name string) (projectCheckout, error) {
	signed, err := initReadGrantFile(host.Grants, name)
	if err != nil {
		return projectCheckout{}, err
	}
	code := signed.Grant.Root
	if !filepath.IsAbs(code) || filepath.Base(initRecord(initCheckout{Root: code}, host.Grants)) != name {
		return projectCheckout{}, fmt.Errorf("installation record does not match its checkout ID")
	}
	checkout, err := initIdentity(code)
	if err != nil {
		return projectCheckout{}, err
	}
	if checkout.Root != code || checkout.Worktree != code {
		return projectCheckout{}, fmt.Errorf("registration must name the canonical main checkout")
	}
	key, err := initVerifyGrant(checkout, signed, host.Owner, program)
	if err != nil {
		return projectCheckout{}, err
	}
	return projectCheckout{Code: code, Issuer: hex.EncodeToString(key)}, nil
}
