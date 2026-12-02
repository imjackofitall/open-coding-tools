package main

import (
	"os"
	"runtime"
)

func main() { os.Exit(entry(os.Args[1:], runtime.GOOS == "darwin")) }
