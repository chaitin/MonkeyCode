package resource

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
	"github.com/jackc/pgx/v5"
	"strings"
)

func subjectKey(g Object) string {
	if g.Bool("all_users") || g.String("group_id") == rootgroup.ID {
		return "all"
	}
	if u := g.String("user_id"); u != "" {
		return "u:" + strings.ToLower(u)
	}
	return "g:" + strings.ToLower(g.String("group_id"))
}

// Both the incremental share API and the full KB permission form use the same
// expansion rule. Omitting the level preserves an existing grant.
func shareChange(previous, requested string) (level string, expands bool) {
	if requested == "" {
		requested = previous
		if requested == "" {
			requested = "read_only"
		}
	}
	return requested, previous == "" || previous == "read_only" && requested == "read_write"
}
func splitGrants(before, after []Object) (keep, expand []Object) {
	keep = []Object{}
	old := map[string]Object{}
	for _, g := range before {
		old[subjectKey(g)] = g
	}
	for _, g := range after {
		o := old[subjectKey(g)]
		if _, increases := shareChange(o.String("access_level"), g.String("access_level")); increases {
			expand = append(expand, g)
			if o != nil {
				keep = append(keep, o)
			}
		} else {
			keep = append(keep, g)
		}
	}
	return
}

// Authorize reductions immediately; submit only newly added recipients or upgrades.
func ReviewKbGrants(ctx context.Context, tx pgx.Tx, id, actor string, requested []Object) (Object, error) {
	before, err := Grants(ctx, tx, "kb", id)
	if err != nil {
		return nil, err
	}
	probe, err := tx.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer probe.Rollback(ctx)
	if err = SaveKbGrants(ctx, probe, id, actor, requested, true); err != nil {
		return nil, err
	}
	after, err := Grants(ctx, probe, "kb", id)
	if err != nil {
		return nil, err
	}
	if err = probe.Rollback(ctx); err != nil {
		return nil, err
	}
	keep, expand := splitGrants(before, after)
	resource := ShareResource{"kb", id}
	old := map[string]Object{}
	next := map[string]Object{}
	for _, g := range before {
		old[subjectKey(g)] = g
	}
	for _, g := range after {
		next[subjectKey(g)] = g
	}
	var results []ShareResult
	entry := func(g Object) shareItem {
		typ, subject := "user", g.String("user_id")
		if subject == "" {
			typ, subject = "group", g.String("group_id")
			if g.Bool("all_users") {
				subject = rootgroup.ID
			}
		}
		return shareItem{resource, typ, subject, g.String("access_level")}
	}
	for _, g := range before {
		if next[subjectKey(g)] == nil {
			results = append(results, shareResult(entry(g), "revoked", ""))
		}
	}
	for _, g := range after {
		if _, increases := shareChange(old[subjectKey(g)].String("access_level"), g.String("access_level")); !increases {
			results = append(results, shareResult(entry(g), "effective", ""))
		}
	}
	// This PUT is a full replacement for this KB. The new delta below is the
	// sole outstanding intent, even for recipients not present in active grants.
	if err = withdrawItems(ctx, tx, actor, ShareResource{"kb", id}, nil, nil, true, true, "已被新的授权设置替代"); err != nil {
		return nil, err
	}
	if len(expand) == 0 {
		if e := SaveKbGrants(ctx, tx, id, actor, requested, true); e != nil {
			return nil, e
		}
		return resultsResponse(results, true)
	}
	mode, err := MemberMode(ctx, tx, actor, "kb", "share")
	if err != nil && !errors.Is(err, policyDenied) {
		return nil, err
	}
	denied := errors.Is(err, policyDenied)
	if mode == "allow" {
		if e := SaveKbGrants(ctx, tx, id, actor, requested, true); e != nil {
			return nil, e
		}
		for _, g := range expand {
			results = append(results, shareResult(entry(g), "effective", ""))
		}
		return resultsResponse(results, true)
	}
	if err = SaveKbGrants(ctx, tx, id, actor, keep, true); err != nil {
		return nil, err
	}
	items := make([]shareItem, 0, len(expand))
	for _, g := range expand {
		if denied {
			results = append(results, shareResult(entry(g), "denied", ""))
		} else {
			items = append(items, entry(g))
		}
	}
	if denied {
		return resultsResponse(results, true)
	}
	req, err := queueShareItems(ctx, tx, actor, "permissions", items)
	if err != nil {
		return nil, err
	}
	for _, i := range items {
		results = append(results, shareResult(i, "pending", req))
	}
	return resultsResponse(results, true)
}
