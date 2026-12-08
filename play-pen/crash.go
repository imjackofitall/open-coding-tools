package main

import (
	"os"
	"syscall"
)

// Crash tests run the real program to a named point and kill it there, as a power cut or kill -9 would.
// PLAY_PEN_CRASH_AT names one point; the process kills itself there with no chance to clean up.
// Unset, it costs one environment lookup per point.
const crashAt = "PLAY_PEN_CRASH_AT"

func crashPoint(name string) {
	if at := os.Getenv(crashAt); at != "" && at == name {
		syscall.Kill(os.Getpid(), syscall.SIGKILL)
		select {}
	}
}

// The guardian starts with a scrubbed environment, so it needs the crash point passed on to reach it.
func crashEnv() []string {
	if at, ok := os.LookupEnv(crashAt); ok {
		return []string{crashAt + "=" + at}
	}
	return nil
}
