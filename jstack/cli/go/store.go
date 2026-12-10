package main

// Evidence kept out of the plans (specifications/jstack/plans.md, "What the plans keep"; R-PLANS-17). Up to 64 KiB of
// text is written inline. Anything larger or not text belongs in the private review store, named by its SHA-256, and
// a stored item is handed out only when its bytes match that digest.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"unicode/utf8"
)

const inlineLimit = 64 << 10

// Refuses, from level 3, a writer call whose actions carry a text over 64 KiB or one that is not text.
func inlineEvidence(actions []json.RawMessage) error {
	if jstackLevel < 3 {
		return nil
	}
	var check func(v any) error
	check = func(v any) error {
		switch v := v.(type) {
		case string:
			if len(v) > inlineLimit {
				return refuse("evidence-too-large", fmt.Sprintf("Inline evidence of %d bytes is over the 64 KiB the plans keep", len(v)),
					"Keep it in the private review store and name it by its ID, size and SHA-256.")
			}
			for _, r := range v {
				if r < 0x20 && r != '\t' && r != '\n' && r != '\r' || r == 0x7f {
					return refuse("evidence-not-text", fmt.Sprintf("Inline evidence holds the byte %U, so it is not text", r),
						"Keep it in the private review store and name it by its ID, size and SHA-256.")
				}
			}
		case []any:
			for _, x := range v {
				if err := check(x); err != nil {
					return err
				}
			}
		case map[string]any:
			for _, x := range v {
				if err := check(x); err != nil {
					return err
				}
			}
		}
		return nil
	}
	for _, a := range actions {
		var v any
		if !utf8.Valid(a) {
			return refuse("evidence-not-text", "Inline evidence is not UTF-8, so it is not text", "Keep it in the private review store and name it by its ID, size and SHA-256.")
		}
		if json.Unmarshal(a, &v) == nil {
			if err := check(v); err != nil {
				return err
			}
		}
	}
	return nil
}

// The sealed diff a hand-in stored, only when its bytes match the SHA-256 the hand-in recorded.
func storedDiff(h map[string]any, handin string) ([]byte, error) {
	patch, err := os.ReadFile(filepath.Join(filepath.Dir(handin), "candidate.patch"))
	if err != nil {
		return nil, chefRefusal{"store-missing", "The sealed diff of " + fmt.Sprint(h["candidate"]) + " is not in the review store", "Seal the candidate again from its station."}
	}
	if got := contentDigest(patch); got != h["diff_sha256"] {
		return nil, chefRefusal{"store-mismatch", fmt.Sprintf("The sealed diff of %v has SHA-256 %s, not the %v its hand-in recorded", h["candidate"], got, h["diff_sha256"]),
			"Seal the candidate again from its station; the stored copy was changed."}
	}
	return patch, nil
}
