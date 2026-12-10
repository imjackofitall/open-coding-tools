package main

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestPlayPenMenusReadsCommittedMembership(t *testing.T) {
	k := newSTCKitchen(t, false)
	f := k.f
	folder := filepath.Join(f.plans.Root, ".plans", f.ns, "menus")
	published := filepath.Join(folder, "MRH001-cards.md")
	writeSkillFixture(t, published, `---
key: MRH001
title: Cards for the review harness
cards:
  - {"id":"PIL-1","title":"Published card","slices":[],"snapshot":{}}
---
`)
	writeSkillFixture(t, filepath.Join(folder, "PEX001-patch-export.md"), `---
key: PEX001
title: Share patches as files
cards:
  - id: PIL-2
    title: Export a patch as a file
    slices:
      - id: PIL-2-S1
        title: Write the patch as SysEx
        phase: Export
---
`)
	for _, id := range []string{"MC001", "MC002"} {
		writeSkillFixture(t, filepath.Join(folder, id+"-duplicate.md"), "---\nkey: "+id+"\ntitle: Conflicting menu\ncards: [{ id: PIL-3, title: Ambiguous card, slices: [] }]\n---\n")
	}
	chefTestGit(t, "-C", f.plans.Root, "add", ".plans")
	chefTestGit(t, "-C", f.plans.Root, "commit", "-qm", "committed menus")
	writeSkillFixture(t, published, "---\nkey: MRH001\ntitle: Dirty title\ncards: [{ id: PIL-4, title: Dirty card, slices: [] }]\n---\n")

	menus, err := playPenMenus(f.place.ctx, k.host, f.place.code)
	if err != nil {
		t.Fatal(err)
	}
	got, err := json.Marshal(menus)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"PIL-1":{"id":"MRH001","title":"Cards for the review harness"},"PIL-2":{"id":"PEX001","title":"Share patches as files"}}`
	if string(got) != want {
		t.Fatalf("menus = %s, want %s", got, want)
	}
}
