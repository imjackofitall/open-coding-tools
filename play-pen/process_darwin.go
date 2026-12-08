package main

/*
#include <libproc.h>
#include <errno.h>
#include <stdlib.h>
#include <sys/acl.h>
#include <sys/mount.h>
#include <sys/proc.h>

static int no_granting_acl(const char *path) {
	acl_t acl = acl_get_link_np(path, ACL_TYPE_EXTENDED);
	if (!acl) return errno == ENOENT;
	acl_entry_t entry;
	int selector = ACL_FIRST_ENTRY;
	int safe = 1;
	while (acl_get_entry(acl, selector, &entry) == 0) {
		acl_tag_t tag;
		if (acl_get_tag_type(entry, &tag) != 0 || tag != ACL_EXTENDED_DENY) {
			safe = 0;
			break;
		}
		selector = ACL_NEXT_ENTRY;
	}
	int end = errno;
	acl_free(acl);
	return safe && end == EINVAL;
}

static int filesystem_has(const char *path, unsigned int required) {
	struct statfs info;
	return statfs(path, &info) == 0 &&
		(info.f_flags & (required | MNT_IGNORE_OWNERSHIP)) == required;
}
*/
import "C"

import (
	"fmt"
	"os"
	"syscall"
	"unsafe"
)

func trustedACL(path string) bool {
	p := C.CString(path)
	defer C.free(unsafe.Pointer(p))
	return C.no_granting_acl(p) != 0
}

func filesystemHas(path string, flags C.uint) bool {
	p := C.CString(path)
	defer C.free(unsafe.Pointer(p))
	return C.filesystem_has(p, flags) != 0
}

func localFilesystem(path string) bool {
	return filesystemHas(path, C.MNT_LOCAL)
}

func systemVolume(path string) bool {
	return filesystemHas(path, C.MNT_LOCAL | C.MNT_ROOTFS | C.MNT_RDONLY)
}

type processIdentity struct {
	Boot      string `json:"boot"`
	PID       int    `json:"pid"`
	Started   uint64 `json:"startSeconds"`
	StartUsec uint64 `json:"startMicroseconds"`
}

func bootIdentity() (string, error) {
	boot, err := syscall.Sysctl("kern.bootsessionuuid")
	if err != nil || boot == "" {
		return "", fmt.Errorf("cannot establish the Darwin boot session: %v", err)
	}
	return boot, nil
}

func observeAnchor(boot string, pid int) (processIdentity, bool) {
	p, ok := processInfo(pid)
	if !ok || int(p.pbi_pgid) != pid || p.pbi_flags&C.PROC_FLAG_SLEADER == 0 {
		return processIdentity{}, false
	}
	return processIdentity{boot, pid, uint64(p.pbi_start_tvsec), uint64(p.pbi_start_tvusec)}, true
}

// Requirement: PEN-9 Match the direct broker and guardian before corroborating a dispatch.
// Relied on: PEN-9 TestPEN_9BrokerWitnessRequiresDirectChildInGuardianGroup
func observeBroker(anchor processIdentity, pid int) *processIdentity {
	p, ok := processInfo(pid)
	if !ok || int(p.pbi_ppid) != anchor.PID || int(p.pbi_pgid) != anchor.PID {
		return nil
	}
	return &processIdentity{anchor.Boot, pid, uint64(p.pbi_start_tvsec), uint64(p.pbi_start_tvusec)}
}

func processInfo(pid int) (C.struct_proc_bsdinfo, bool) {
	var p C.struct_proc_bsdinfo
	ok := pid > 1 && int(C.proc_pidinfo(C.int(pid), C.PROC_PIDTBSDINFO, 0, unsafe.Pointer(&p), C.int(unsafe.Sizeof(p)))) == int(unsafe.Sizeof(p)) &&
		int(p.pbi_pid) == pid && p.pbi_status != C.SZOMB
	return p, ok
}

func aloneInGroup() bool {
	pid := C.pid_t(os.Getpid())
	var members [2]C.int
	count := C.proc_listpgrppids(pid, unsafe.Pointer(&members[0]), C.int(unsafe.Sizeof(members)))
	return count == 1 && members[0] == C.int(pid)
}
