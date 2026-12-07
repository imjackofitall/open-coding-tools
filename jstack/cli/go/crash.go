package main

import (
	"os"
	"syscall"
)

// The shared crash test (specifications/jstack/api-contract.md, "Acceptance by level") kills the host at each named
// point of a write: JSTACK_CRASH_AT names one point, and the process kills itself there with no chance to clean up,
// as a power cut or kill -9 would. Unset, it costs one environment lookup per point.
func crashPoint(name string) {
	if at := os.Getenv("JSTACK_CRASH_AT"); at != "" && at == name {
		syscall.Kill(os.Getpid(), syscall.SIGKILL)
		select {}
	}
}
