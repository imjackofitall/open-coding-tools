package main

import (
	"encoding/json"
	"errors"
	"testing"
)

// An action's request under a key a lookup fenced is refused and records nothing; one that arrives first records
// its operation, which a later lookup reports open, and a repeat returns that same record.
func TestChefBeginRefusesAFencedKeyAndRecordsAnUnfencedOne(t *testing.T) {
	code := initCheckout{Common: t.TempDir()}
	planned := chefRecordFile{ID: "op-1:planned", Operation: "op-1", Route: "trail", Actor: "executive-chef", Digest: "d", Reply: json.RawMessage(`{}`)}
	if err := chefWrite(code, planned); err != nil {
		t.Fatal(err)
	}
	state := func(op string) string {
		answer, err := chefLookup(code, op)
		if err != nil {
			t.Fatal(err)
		}
		return answer.(map[string]any)["state"].(string)
	}
	if got := state("op-1"); got != "planned" {
		t.Fatalf("lookup before the request answered %s", got)
	}
	var refused chefRefusal
	if _, err := chefBegin(code, "op-1", "open_cook", "a"); !errors.As(err, &refused) || refused.Code != "fenced" {
		t.Fatalf("a fenced request was not refused as fenced: %v", err)
	}
	if record, _ := chefRead(code, "op-1"); record != nil {
		t.Fatal("a fenced request wrote its operation record")
	}

	first, err := chefBegin(code, "op-2", "open_cook", "a")
	if err != nil {
		t.Fatal(err)
	}
	if got := state("op-2"); got != "open" {
		t.Fatalf("lookup after the request answered %s", got)
	}
	again, err := chefBegin(code, "op-2", "open_cook", "a")
	if err != nil || again.ID != first.ID || again.Digest != first.Digest || again.Reply != nil {
		t.Fatalf("a repeat did not return the first record: %v", err)
	}
	if _, err := chefBegin(code, "op-2", "open_cook", "b"); !errors.As(err, &refused) || refused.Code != "operation-conflict" {
		t.Fatalf("other input under the same ID was not a conflict: %v", err)
	}
}
