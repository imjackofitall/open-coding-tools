package main

import "time"

// Verifies a signed envelope for verb against the chef's key in code's .git/jstack/owner.pub.
func chefSigned(code initCheckout, input []byte, verb string, now time.Time) (chefEnvelopeSigned, error) {
	git, err := initBoundGit(code)
	if err != nil {
		return chefEnvelopeSigned{}, err
	}
	defer git.Close()
	owner, err := initReadOwnerKey(git)
	if err != nil {
		return chefEnvelopeSigned{}, refuse("no-owner-key", err.Error(), "Provision the chef's key with jstack dash key in the kitchen's main checkout.")
	}
	return chefVerify(owner, input, verb, now)
}
