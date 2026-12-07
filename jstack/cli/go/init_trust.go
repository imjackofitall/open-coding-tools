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
const initRemovalMarker = "jstack-removal-pending"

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
	CookRuntime  string `json:"cookRuntime,omitempty"`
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
	return initReadGrantFile(dir, filepath.Base(initRecord(c, dir)))
}

func initReadGrantFile(dir, name string) (initSignedGrant, error) {
	var signed initSignedGrant
	root, err := os.OpenRoot(dir)
	if err != nil {
		return signed, err
	}
	defer root.Close()
	b, err := initReadSmall(root, name)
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
	return initReadMarkerAt(git, initMarker)
}

func initReadMarkerAt(git *os.Root, name string) (string, error) {
	f, err := git.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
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
	if err != nil {
		return signed.Grant, err
	}
	_, err = initVerifyGrant(c, signed, owner, program)
	return signed.Grant, err
}

func initVerifyGrant(c initCheckout, signed initSignedGrant, owner uint32, program string) (ed25519.PublicKey, error) {
	g := signed.Grant
	if g.Root != c.Root || g.Common != c.Common || g.Device != c.Device || g.Inode != c.Inode || g.Owner != owner || !initImageID.MatchString(g.Image) || !initAgentID.MatchString(g.CookAgent) || !initModelID.MatchString(g.Model) || !initCookRuntime(g.CookRuntime) {
		return nil, errors.New("approval does not match this checkout and owner")
	}
	if g.Program != program {
		return nil, errors.New("jstack changed; the owner must renew approval")
	}
	repo, err := initBoundGit(c)
	if err != nil {
		return nil, err
	}
	defer repo.Close()
	key, err := initReadOwnerKey(repo)
	if err != nil || !ed25519.Verify(key, initGrantPayload(g), signed.Signature) {
		return nil, errors.New("checkout grant is not signed by the owner")
	}
	id, err := initReadMarker(repo)
	if err != nil || id != g.Installation {
		return nil, errors.New("checkout approval was replaced or revoked")
	}
	return key, nil
}

func initCookRuntime(runtime string) bool {
	return runtime == "" || runtime == "omp" || runtime == "chipolata"
}

// A fresh installation ID for an approval. The marker that holds it in the Git directory is never part of an archive
// or clone.
func initNewInstallation() (string, error) {
	var nonce [32]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(nonce[:]), nil
}

func initApprove(c initCheckout, dir, id, image, cookAgent, model, cookRuntime string, owner uint32, program string, sign func(ed25519.PublicKey, []byte) ([]byte, error)) error {
	if c.Worktree != c.Root || !initInstallationID.MatchString(id) || !initImageID.MatchString(image) || !initAgentID.MatchString(cookAgent) || !initModelID.MatchString(model) || !initCookRuntime(cookRuntime) {
		return errors.New("approval requires the main checkout, a local sha256 image ID, a Nodeterm cook profile and an exact provider/model")
	}
	lock, err := initCheckoutLock(c, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer lock.Close()
	repo, err := initBoundGit(c)
	if err != nil {
		return err
	}
	defer repo.Close()
	if _, err := repo.Lstat(initMarker); !errors.Is(err, os.ErrNotExist) {
		return errors.New("remove the previous approval first")
	}
	if _, err := repo.Lstat(initRemovalMarker); !errors.Is(err, os.ErrNotExist) {
		return errors.New("finish the previous jstack init --remove before approving again")
	}
	key, err := initReadOwnerKey(repo)
	if err != nil {
		return err
	}
	g := initGrant{c.Root, c.Common, c.Device, c.Inode, owner, id, image, program, cookAgent, model, cookRuntime}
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
	lock, err := initCheckoutLock(c, syscall.LOCK_EX)
	if err != nil {
		return err
	}
	defer lock.Close()
	path := initRecord(c, dir)
	signed, err := initReadSignedGrant(c, dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	g := signed.Grant
	if g.Root != c.Root || g.Common != c.Common || g.Device != c.Device || g.Inode != c.Inode {
		return errors.New("the checkout grant record is invalid")
	}
	repo, err := initBoundGit(c)
	if err != nil {
		return err
	}
	defer repo.Close()
	if id, err := initReadMarker(repo); err == nil && id == g.Installation {
		if err := repo.Rename(initMarker, initRemovalMarker); err != nil {
			return err
		}
	}
	if _, err := initRemovalRestore(c, repo, g.Installation, false); err != nil {
		return err
	}
	return os.Remove(path)
}

// Past a removal's commit point, the rename of the installation marker: restores what the adoption journal names, then
// removes the removal marker. It checks no authority, so a removal stopped after its commit point finishes from here.
// With leave, a path edited since adoption is left as it is and named in the answer, as the chef's signed removal does.
func initRemovalRestore(c initCheckout, repo *os.Root, installation string, leave bool) ([]string, error) {
	if id, err := initReadMarkerAt(repo, initRemovalMarker); err == nil && id == installation {
		j, err := initOpenAdoption(c, id)
		if err != nil {
			return nil, err
		}
		defer j.close()
		if err := initCheckPrepUndone(j.checkout, id); err != nil {
			return nil, err
		}
		left, err := j.restore(leave)
		if err != nil {
			return nil, err
		}
		if leave {
			// The journal is gone now, so the paths left are kept for the operation's reply.
			if err := durableWrite(filepath.Join(c.Common, "jstack"), "removal-left-"+installation+".json", left, false); err != nil {
				return nil, err
			}
		}
		return left, repo.Remove(initRemovalMarker)
	} else if _, err := repo.Lstat(initAdoptionFile); !errors.Is(err, os.ErrNotExist) {
		return nil, errors.New("cannot restore adoption changes without the matching installation marker")
	}
	return nil, nil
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

func initAdoptionCheckout(dir string) (initCheckout, error) {
	c, err := initIdentity(dir)
	if err != nil {
		return c, err
	}
	actual, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return c, err
	}
	if actual != c.Root {
		return c, errors.New("adopt jstack at the approved main checkout root, not in a subdirectory or station")
	}
	return c, nil
}

// Admission and the writes share one lock with removal. A checkout-local
// native CLI can consume but never create a grant for the installed launcher.
func initOpenApprovedAdoption(dir string) (*adoptionJournal, error) {
	host, err := initHostPaths()
	if err != nil {
		return nil, err
	}
	if err := host.local(host.Executable, false); err != nil {
		return nil, fmt.Errorf("install your local jstack launcher at %s: %w", host.Executable, err)
	}
	if err := host.local(host.Grants, true); err != nil {
		return nil, err
	}
	c, err := initAdoptionCheckout(dir)
	if err != nil {
		return nil, err
	}
	owner, err := initOwner(c.Root)
	if err != nil || owner != host.Owner {
		return nil, errors.New("adopt jstack as the checkout owner")
	}
	// An older installed launcher can validate its old grant but cannot undo
	// this journal. Require the adoption-aware authority before any write.
	probe := exec.Command(host.Executable, "init", "--adoption-status")
	probe.Dir, probe.Env = c.Root, []string{}
	if out, err := probe.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("adoption approval required (use the current local launcher): %w (%s)", err, strings.TrimSpace(string(out)))
	}
	lock, err := initCheckoutLock(c, syscall.LOCK_EX)
	if err != nil {
		return nil, err
	}
	defer func() {
		if lock != nil {
			lock.Close()
		}
	}()
	program, err := initProgramID(host.Executable)
	if err != nil {
		return nil, err
	}
	grant, err := initReadGrant(c, host.Grants, owner, program)
	if err != nil {
		return nil, fmt.Errorf("checkout approval required for %s: %w", c.Root, err)
	}
	j, err := initOpenAdoption(c, grant.Installation)
	if err != nil {
		return nil, err
	}
	j.lock, lock = lock, nil
	return j, nil
}

func runInitCLI(args []string) int {
	const usage = "usage: jstack init --status | --cook-profile | --image sha256:IMAGE_ID --cook-agent AGENT_ID --model PROVIDER/MODEL --owner ACCOUNT [--cook-runtime omp|chipolata] | --remove\n" +
		"       in a bound kitchen: jstack init --image sha256:IMAGE_ID --cook-agent AGENT_ID --model PROVIDER/MODEL --owner ACCOUNT --operation ID [--json]\n" +
		"                           jstack init --remove --operation ID (--owner ACCOUNT | --signed FILE) [--json]"
	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Println(usage)
		fmt.Println("  --adoption-status checks approval for Prep and native adoption writes")
		return 0
	}
	// In a bound kitchen --image and --remove are the chef's signed operations, which take these options too.
	var chef chefCLIArgs
	var rest []string
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--json":
			chef.asJSON = true
		case args[i] == "--operation" && i+1 < len(args):
			chef.operation, i = args[i+1], i+1
		case args[i] == "--signed" && i+1 < len(args):
			chef.signed, i = args[i+1], i+1
		default:
			rest = append(rest, args[i])
		}
	}
	args = rest
	if len(args) == 3 && args[0] == "--remove" && args[1] == "--owner" && initKeychainAccount.MatchString(args[2]) {
		chef.owner, args = args[2], args[:1]
	}
	signing := chef.operation != "" || chef.signed != "" || chef.owner != "" || chef.asJSON
	cookRuntime := ""
	if len(args) == 10 && args[8] == "--cook-runtime" && args[9] != "" && initCookRuntime(args[9]) {
		cookRuntime = args[9]
		args = args[:8]
	}
	approve := len(args) == 8 && args[0] == "--image" && initImageID.MatchString(args[1]) && args[2] == "--cook-agent" && initAgentID.MatchString(args[3]) && args[4] == "--model" && initModelID.MatchString(args[5]) && args[6] == "--owner" && initKeychainAccount.MatchString(args[7])
	profile := len(args) == 1 && args[0] == "--cook-profile"
	adoption := len(args) == 1 && args[0] == "--adoption-status"
	readOnly := len(args) == 1 && (args[0] == "--status" || adoption || profile)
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
	if approve || remove {
		bound, err := chefCLIBound(c.Common, "jstack init")
		if err != nil {
			return refuse(err)
		}
		if bound {
			chef.verb = "init remove"
			if approve {
				chef.verb, chef.owner = "init image", args[7]
				chef.opts = []chefCLIOpt{{"image", args[1]}, {"cook-agent", args[3]}, {"model", args[5]}}
			}
			return chefInitCLI(host, c, owner, chef, cookRuntime)
		}
	}
	if signing {
		fmt.Fprintln(os.Stderr, usage+"\njstack init: --operation, --signed, --json and --remove --owner sign jstack init in a bound kitchen only")
		return 2
	}
	if adoption {
		at, err := filepath.EvalSymlinks(cwd)
		if err != nil || at != c.Root {
			return refuse(errors.New("adopt jstack at the approved main checkout root, not in a subdirectory or station"))
		}
	}
	if readOnly {
		// Prep publishes its receipt before rechecking status. That recheck
		// cannot pass between removal scanning receipts and revoking the grant.
		lock, err := initCheckoutLock(c, syscall.LOCK_SH)
		if err != nil {
			return refuse(err)
		}
		defer lock.Close()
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
			displayRuntime := cookRuntime
			if displayRuntime == "" {
				displayRuntime = "omp"
			}
			fmt.Fprintf(os.Stderr, "Approve local jstack for %s\nImage: %s\nCook profile: %s\nModel: %s\nCook runtime: %s\n", c.Root, args[1], args[3], args[5], displayRuntime)
			id, idErr := initNewInstallation()
			if idErr != nil {
				return refuse(idErr)
			}
			err = initApprove(c, dir, id, args[1], args[3], args[5], cookRuntime, owner, digest, func(key ed25519.PublicKey, grant []byte) ([]byte, error) {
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
			if err == nil && args[0] == "--status" && grant.CookRuntime == "chipolata" {
				fmt.Println("chipolata")
			}
		}
	}
	if err != nil {
		return refuse(err)
	}
	return 0
}
