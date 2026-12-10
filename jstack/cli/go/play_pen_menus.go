package main

import (
	"context"
	"encoding/json"
	"fmt"
	"path"
	"path/filepath"
	"strings"
)

type playPenMenu struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

func playPenMenus(ctx context.Context, host initHost, code initCheckout) (map[string]playPenMenu, error) {
	b, err := bindingRead(code)
	if err != nil {
		return nil, err
	}
	result := map[string]playPenMenu{}
	if b == nil || b.State != bindingLive {
		return result, nil
	}
	bound := b.Binding
	if err := bindingCheck(ctx, code, filepath.Dir(host.Grants), bound, bound.Scope); err != nil {
		return nil, err
	}
	plans, err := initIdentity(bound.PlansRoot)
	if err != nil {
		return nil, err
	}
	if plans.Root != bound.PlansRoot || plans.Worktree != plans.Root || codeIdentity(plans) != bound.PlansIdentity {
		return nil, fmt.Errorf("the bound Plans checkout changed")
	}
	dest := chefDestination{Plans: plans, Ref: bound.PlansBranch, Namespace: ".plans/" + bound.Namespace}
	tip, err := chefTip(ctx, dest)
	if err != nil {
		return nil, err
	}
	files, err := stcMenuFiles(ctx, plans, dest.Namespace, tip)
	if err != nil {
		return nil, err
	}

	// Like the Board, exclude every menu involved in a duplicate claim rather than awarding it to the first file.
	menus := make([]playPenMenu, len(files))
	conflicts := make([]bool, len(files))
	owners := map[[2]string]int{}
	for i, file := range files {
		m, err := stcMenuRead(ctx, host, plans, tip, file)
		if err != nil {
			return nil, err
		}
		menu := &menus[i]
		if err := json.Unmarshal(m.Front["key"], &menu.ID); err != nil || menu.ID != stcMenuFn.FindStringSubmatch(path.Base(file))[1] {
			return nil, fmt.Errorf("%s: menu key must match its file name", file)
		}
		if raw, ok := m.Front["title"]; ok {
			err := json.Unmarshal(raw, &menu.Title)
			menu.Title = strings.TrimSpace(menu.Title)
			if err != nil || menu.Title == "" {
				return nil, fmt.Errorf("%s: menu title must be non-empty text", file)
			}
		} else {
			// Legacy menus put the title in a heading. Use the documented key rather than reading display text.
			menu.Title = menu.ID
		}
		claim := func(kind, id string) {
			key := [2]string{kind, id}
			if owner, found := owners[key]; found {
				conflicts[owner], conflicts[i] = true, true
			} else {
				owners[key] = i
			}
		}
		claim("menu", menu.ID)
		for _, raw := range m.Cards {
			var card struct {
				ID     string `json:"id"`
				Slices []struct {
					ID string `json:"id"`
				} `json:"slices"`
			}
			if err := json.Unmarshal(raw, &card); err != nil || !chefCard.MatchString(card.ID) {
				return nil, fmt.Errorf("%s: invalid menu card entry", file)
			}
			claim("card", card.ID)
			for _, slice := range card.Slices {
				if slice.ID == "" {
					return nil, fmt.Errorf("%s: missing menu slice ID for %s", file, card.ID)
				}
				claim("slice", slice.ID)
			}
		}
	}
	for key, owner := range owners {
		if key[0] == "card" && !conflicts[owner] {
			result[key[1]] = menus[owner]
		}
	}
	return result, nil
}
