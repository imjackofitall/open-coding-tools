package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

func refuseManagedPlans(root string, classify func(string) (destinationState, error)) error {
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	cwd, err = filepath.EvalSymlinks(cwd)
	if err != nil || cwd != root {
		return errors.New("cannot verify the original checkout for this staged commit")
	}
	state, err := classify(root)
	if err != nil {
		return err
	}
	if state == destinationProtectedPlans {
		return errors.New("this private plans checkout is protected; use the installed plans writer instead of a direct commit")
	}
	return nil
}

// Requirement: CHP-7 The commit gate finds the login account inside the cook's sandbox
// The gate SHALL classify a commit's destination with the owner's installed classifier wherever that can run. Only
// when it cannot, as in a Chipolata cook's sandbox, SHALL it take the answer Chipolata names in this variable, which
// the sandbox can read but never write. It MUST refuse an answer that is missing, unreadable, forged or for another
// station or allocation, and a caller who sets the variable outside Chipolata MUST NOT pick the destination.
// Relied on: CHP-7 TestDestinationAnswer
// Relied on: CHP-7 TestDestinationClassifierPrefersTheInstallation
// Relied on: CHP-7 replica_reads_the_destination_answer_and_cannot_change_it
const destinationAnswerEnv = "JSTACK_DESTINATION_ANSWER"

// The owner's classifier decides wherever it runs, so a caller who sets the answer variable cannot replace it.
func destinationClassifier(installed func(string) (destinationState, error)) func(string) (destinationState, error) {
	return func(root string) (destinationState, error) {
		state, err := installed(root)
		file, ok := os.LookupEnv(destinationAnswerEnv)
		if err == nil || !ok {
			return state, err
		}
		return answeredDestination(file)(root)
	}
}

// The gate inside a Chipolata cook's sandbox cannot reach the owner's launcher, so Chipolata classifies the station
// outside it. The answer counts only for this station and the allocation leased to it.
func answeredDestination(file string) func(string) (destinationState, error) {
	return func(root string) (destinationState, error) {
		data, err := os.ReadFile(file)
		if err != nil {
			return "", fmt.Errorf("cannot read Chipolata's destination answer: %w", err)
		}
		var answer struct{ Station, Allocation, State string }
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&answer); err != nil || decoder.More() {
			return "", errors.New("cannot read Chipolata's destination answer: it is not one answer")
		}
		gitDir := git("rev-parse", "--absolute-git-dir")
		if gitDir.err != nil {
			return "", errors.New("cannot find this station's lease")
		}
		data, err = os.ReadFile(filepath.Join(trim(gitDir.stdout), "jstack-lease.json"))
		if err != nil {
			return "", fmt.Errorf("cannot read this station's lease: %w", err)
		}
		var lease struct {
			Slice        string
			AllocationID string `json:"allocationId"`
		}
		if err := json.Unmarshal(data, &lease); err != nil {
			return "", fmt.Errorf("cannot read this station's lease: %w", err)
		}
		if filepath.Base(filepath.Dir(root)) != ".stations" || answer.Station != filepath.Base(root) ||
			lease.Slice != answer.Station || lease.AllocationID != answer.Allocation {
			return "", errors.New("Chipolata's destination answer is for another station or allocation")
		}
		switch state := destinationState(answer.State); state {
		case destinationUnmanaged, destinationProtectedCode, destinationProtectedPlans:
			return state, nil
		}
		return "", errors.New("Chipolata's destination answer names no destination")
	}
}

// Chipolata runs this outside the cook's sandbox, naming its owner's home, and hands the answer to the gate inside.
func printDestination(home, root string) int {
	uid := os.Getuid()
	if uid < 0 || uid != os.Geteuid() {
		fmt.Fprintln(os.Stderr, "git-gate __destination: cannot classify for another login account")
		return 3
	}
	state, err := destinationAccount{Home: home, UID: uint32(uid)}.hook(root)
	if err != nil {
		fmt.Fprintln(os.Stderr, "git-gate __destination:", err)
		return 3
	}
	fmt.Println(state)
	return 0
}
