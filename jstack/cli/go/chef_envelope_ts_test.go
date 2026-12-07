package main

import (
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// The kitchen display signs its envelopes in TypeScript (jstack/dashboard/core/cards/plans-client.ts): the broker must
// accept exactly those bytes, keys out of order and characters JSON escapes differently included.
func TestChefEnvelopeFromTheDisplay(t *testing.T) {
	// chefTestKitchen's owner.pub is the key of the all-zero seed the display signs with below.
	c, _ := chefTestKitchen(t)
	client, _ := filepath.Abs("../../dashboard/core/cards/plans-client.ts")
	script := `import { signEnvelope } from ` + "`" + client + "`" + `;
process.stdout.write(signEnvelope("00".repeat(32), { time: 1800000000, verb: "plans write", operation: "op-é", destination: "demo.0123456789abcdef",
  request: { "😁": 1, "\ufffd": 3, "😀": 2, mutations: [{ kind: "card", card: "PS-3", version: "abc", by: "Ben", actions: [{ do: "edit", field: "body", was: "a\u2028<b>", to: "c\u0001\"\\" }] }] } }));`
	out, err := exec.Command("bun", "--no-install", "--no-env-file", "-e", script).Output()
	if err != nil {
		t.Fatalf("bun: %v", err)
	}
	e, err := chefSigned(c, out, "plans write", time.Unix(1_800_000_000, 0))
	if err != nil {
		t.Fatalf("the broker refused the display's envelope: %v\n%s", err, out)
	}
	if e.Operation != "op-é" || e.Destination != "demo.0123456789abcdef" {
		t.Fatalf("envelope = %+v", e)
	}
}
