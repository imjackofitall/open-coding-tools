package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

const initMarker = "jstack-installation"

var initImageID = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
var initInstallationID = regexp.MustCompile(`^[0-9a-f]{64}$`)
var initAgentID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`)
var initModelID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

// The grant is bound to this exact Git installation, not to a branch or a clone.
type initGrant struct {
	Root         string `json:"root"`
	Common       string `json:"common"`
	Device       uint64 `json:"device"`
	Inode        uint64 `json:"inode"`
	Owner        uint32 `json:"owner"`
	Installation string `json:"installation"`
	Image        string `json:"image"`
	Program      string `json:"program"`
	CookAgent    string `json:"cookAgent"`
	Model        string `json:"model"`
}

type initSignedGrant struct {
	Grant     initGrant `json:"grant"`
	Signature []byte    `json:"signature"`
}

func initGrantPayload(g initGrant) []byte {
	// A domain prefix keeps a checkout grant distinct from a signed card change.
	b, _ := json.Marshal(g)
	return append([]byte("jstack-init-grant-v1\x00"), b...)
}

func initReadOwnerKey(git *os.Root) (ed25519.PublicKey, error) {
	b, err := initReadSmall(git, "jstack/owner.pub")
	if err != nil {
		return nil, errors.New("no owner key in this checkout; provision the dashboard owner key first")
	}
	key, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil, errors.New("invalid checkout owner public key")
	}
	return ed25519.PublicKey(key), nil
}

func initReadSignedGrant(c initCheckout, dir string) (initSignedGrant, error) {
	var signed initSignedGrant
	root, err := os.OpenRoot(dir)
	if err != nil {
		return signed, err
	}
	defer root.Close()
	b, err := initReadSmall(root, filepath.Base(initRecord(c, dir)))
	if err != nil {
		return signed, err
	}
	err = json.Unmarshal(b, &signed)
	return signed, err
}

func initRecord(c initCheckout, dir string) string {
	return filepath.Join(dir, fmt.Sprintf("%x.json", sha256.Sum256([]byte(c.Root))))
}

func initOwner(path string) (uint32, error) {
	st, err := os.Stat(path)
	if err != nil {
		return 0, err
	}
	return st.Sys().(*syscall.Stat_t).Uid, nil
}

func initBoundGit(c initCheckout) (*os.Root, error) {
	root, err := os.OpenRoot(c.Common)
	if err != nil {
		return nil, err
	}
	st, err := root.Stat(".")
	if err == nil {
		id := st.Sys().(*syscall.Stat_t)
		if uint64(id.Dev) == c.Device && uint64(id.Ino) == c.Inode {
			return root, nil
		}
		err = errors.New("the Git directory changed while checking approval")
	}
	root.Close()
	return nil, err
}

func initReadMarker(git *os.Root) (string, error) {
	f, err := git.OpenFile(initMarker, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() != 65 {
		return "", errors.New("invalid checkout installation marker")
	}
	b, err := io.ReadAll(io.LimitReader(f, 65))
	id := strings.TrimSuffix(string(b), "\n")
	if err != nil || !initInstallationID.MatchString(id) {
		return "", errors.New("invalid checkout installation marker")
	}
	return id, nil
}

func initReadGrant(c initCheckout, dir string, owner uint32, program string) (initGrant, error) {
	signed, err := initReadSignedGrant(c, dir)
	g := signed.Grant
	if err != nil {
		return g, err
	}
	if g.Root != c.Root || g.Common != c.Common || g.Device != c.Device || g.Inode != c.Inode || g.Owner != owner || !initImageID.MatchString(g.Image) || !initAgentID.MatchString(g.CookAgent) || !initModelID.MatchString(g.Model) {
		return g, errors.New("approval does not match this checkout and owner")
	}
	if g.Program != program {
		return g, errors.New("jstack changed; the owner must renew approval")
	}
	repo, err := initBoundGit(c)
	if err != nil {
		return g, err
	}
	defer repo.Close()
	key, err := initReadOwnerKey(repo)
	if err != nil || !ed25519.Verify(key, initGrantPayload(g), signed.Signature) {
		return g, errors.New("checkout grant is not signed by the owner")
	}
	id, err := initReadMarker(repo)
	if err != nil || id != g.Installation {
		return g, errors.New("checkout approval was replaced or revoked")
	}
	return g, nil
}

func initApprove(c initCheckout, dir, image, cookAgent, model string, owner uint32, program string, sign func(ed25519.PublicKey, []byte) ([]byte, error)) error {
	if c.Worktree != c.Root || !initImageID.MatchString(image) || !initAgentID.MatchString(cookAgent) || !initModelID.MatchString(model) {
		return errors.New("approval requires the main checkout, a local sha256 image ID, a Nodeterm cook profile and an exact provider/model")
	}
	repo, err := initBoundGit(c)
	if err != nil {
		return err
	}
	defer repo.Close()
	if _, err := repo.Lstat(initMarker); !errors.Is(err, os.ErrNotExist) {
		return errors.New("remove the previous approval first")
	}
	key, err := initReadOwnerKey(repo)
	if err != nil {
		return err
	}
	// The marker in the Git directory is never part of an archive or clone.
	var nonce [32]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return err
	}
	id := hex.EncodeToString(nonce[:])
	g := initGrant{c.Root, c.Common, c.Device, c.Inode, owner, id, image, program, cookAgent, model}
	payload := initGrantPayload(g)
	sig, err := sign(key, payload)
	if err != nil {
		return err
	}
	if !ed25519.Verify(key, payload, sig) {
		return errors.New("owner did not sign this checkout grant")
	}
	marker, err := repo.OpenFile(initMarker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return fmt.Errorf("create installation marker (remove the previous approval first): %w", err)
	}
	published := false
	defer func() {
		if !published {
			_ = repo.Remove(initMarker)
		}
	}()
	_, writeErr := fmt.Fprintln(marker, id)
	if err := errors.Join(marker.Chmod(0644), writeErr, marker.Close()); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".init-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err := errors.Join(json.NewEncoder(file).Encode(initSignedGrant{g, sig}), file.Close()); err != nil {
		return err
	}
	// Publish once, without overwriting a concurrently created approval.
	if err := os.Link(file.Name(), initRecord(c, dir)); err != nil {
		return err
	}
	published = true
	return nil
}

func initRevoke(c initCheckout, dir string) error {
	path := initRecord(c, dir)
	signed, err := initReadSignedGrant(c, dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	g := signed.Grant
	if g.Root != c.Root {
		return errors.New("the checkout grant record is invalid")
	}
	repo, err := initBoundGit(c)
	if err != nil {
		return err
	}
	defer repo.Close()
	if err := os.Remove(path); err != nil {
		return err
	}
	if id, err := initReadMarker(repo); err == nil && id == g.Installation {
		return repo.Remove(initMarker)
	}
	return nil
}

func initProgramID(exe string) (string, error) {
	f, err := os.Open(exe)
	if err != nil {
		return "", err
	}
	defer f.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// Installers can check an existing approval, but cannot create one or select their own authority.
func initRequireCheckout(dir string) error {
	host, err := initHostPaths()
	if err != nil {
		return err
	}
	if err := host.local(host.Executable, false); err != nil {
		return fmt.Errorf("install your local jstack launcher at %s: %w", host.Executable, err)
	}
	cmd := exec.Command(host.Executable, "init", "--status")
	cmd.Dir, cmd.Env = dir, []string{}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("checkout approval required for %s: %w (%s)", dir, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func runInitCLI(args []string) int {
	const usage = "usage: jstack init --status | --cook-profile | --image sha256:IMAGE_ID --cook-agent AGENT_ID --model PROVIDER/MODEL --owner ACCOUNT | --remove"
	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Println(usage)
		return 0
	}
	approve := len(args) == 8 && args[0] == "--image" && initImageID.MatchString(args[1]) && args[2] == "--cook-agent" && initAgentID.MatchString(args[3]) && args[4] == "--model" && initModelID.MatchString(args[5]) && args[6] == "--owner" && initKeychainAccount.MatchString(args[7])
	profile := len(args) == 1 && args[0] == "--cook-profile"
	readOnly := len(args) == 1 && (args[0] == "--status" || profile)
	remove := len(args) == 1 && args[0] == "--remove"
	if !(approve || readOnly || remove) {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
	refuse := func(err error) int {
		fmt.Fprintln(os.Stderr, "jstack init:", err)
		return 3
	}
	host, err := initInstalled()
	if err != nil {
		return refuse(err)
	}
	dir := host.Grants
	if err := host.local(dir, true); err != nil {
		return refuse(err)
	}
	cwd, err := os.Getwd()
	if err != nil {
		return refuse(err)
	}
	c, err := initIdentity(cwd)
	if err != nil {
		return refuse(err)
	}
	owner, err := initOwner(c.Root)
	if err != nil || owner != host.Owner {
		return refuse(errors.New("launch or change approval only as the checkout owner"))
	}
	if !readOnly && c.Worktree != c.Root {
		return refuse(errors.New("change approval from the main checkout, not a station"))
	}
	switch {
	case remove:
		err = initRevoke(c, dir)
	default:
		digest, digestErr := initProgramID(host.Executable)
		if digestErr != nil {
			return refuse(digestErr)
		}
		if approve {
			if err := host.local(host.OMP, false); err != nil {
				return refuse(fmt.Errorf("install the local omp gateway: %w", err))
			}
			fmt.Fprintf(os.Stderr, "Approve local jstack for %s\nImage: %s\nCook profile: %s\nModel: %s\n", c.Root, args[1], args[3], args[5])
			err = initApprove(c, dir, args[1], args[3], args[5], owner, digest, func(key ed25519.PublicKey, grant []byte) ([]byte, error) {
				return host.ownerSign(args[7], key, grant)
			})
		} else {
			var grant initGrant
			grant, err = initReadGrant(c, dir, owner, digest)
			if errors.Is(err, os.ErrNotExist) {
				err = errors.New("jstack is not enabled here; the owner must approve this checkout")
			}
			if err == nil && profile {
				err = host.cookProfile(grant.CookAgent)
				if err == nil {
					fmt.Println(grant.CookAgent)
				}
			}
		}
	}
	if err != nil {
		return refuse(err)
	}
	return 0
}
