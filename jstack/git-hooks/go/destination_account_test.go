package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
)

const destinationAccountLine = "destination-account: "

// A cook controls its environment, so the gate's account must come from the
// OS, never from HOME, USER or LOGNAME (CHP-7).
func TestDestinationAccountIgnoresEnvironment(t *testing.T) {
	if os.Getenv("JSTACK_TEST_DESTINATION_ACCOUNT") == "1" {
		a, err := installedDestinationAccount()
		if err != nil {
			fmt.Println(destinationAccountLine + err.Error())
			os.Exit(1)
		}
		b, _ := json.Marshal(a)
		fmt.Println(destinationAccountLine + string(b))
		os.Exit(0)
	}
	if os.Getuid() == 0 {
		t.Skip("root is the account the cook names")
	}
	want, err := installedDestinationAccount()
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), exe, "-test.run=^TestDestinationAccountIgnoresEnvironment$")
	cmd.Env = []string{"JSTACK_TEST_DESTINATION_ACCOUNT=1", "PATH=/usr/bin:/bin",
		"HOME=/var/root", "USER=root", "LOGNAME=root"}
	out, err := cmd.CombinedOutput()
	_, line, found := strings.Cut(string(out), destinationAccountLine)
	var got destinationAccount
	if err != nil || !found || json.Unmarshal([]byte(strings.TrimSpace(line)), &got) != nil {
		t.Fatalf("the gate found no account with another account's environment: %v\n%s", err, out)
	}
	if got != want {
		t.Fatalf("the environment changed the gate's account: got %+v, want %+v", got, want)
	}
}
