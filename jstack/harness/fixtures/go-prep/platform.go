package main

import "os"

// The reference replay also omits display, Keychain and launchd work.
func main() { os.Exit(entry(os.Args[1:], false)) }
