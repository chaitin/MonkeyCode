package resource

import (
	"context"
	"errors"
	"net/url"
	"slices"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/jackc/pgx/v5"
)

// Catalogs receive only small, owner-scoped display records, never draft payloads.
type ClientDrafts map[string]Object

func ReadClientDrafts(ctx context.Context, q Queryer, owner, kind string) (ClientDrafts, error) {
	rows, err := DecodeObjects(sqlc.New(q).ClientCatalogDrafts(ctx, sqlc.ClientCatalogDraftsParams{OwnerID: owner, ResourceType: kind}))
	if err != nil {
		return nil, err
	}
	out := ClientDrafts{}
	for _, r := range rows {
		out[r.String("id")] = r
	}
	return out, nil
}
func (d ClientDrafts) CreateIDs(f CatalogFilter, tags []string) []string {
	var ids []string
	if f.Owner == "team" || f.Owner == "shared" {
		return ids
	}
	f.Owner = "all"
	for id, r := range d {
		if r.String("action") != "create" || !f.Matches("user", "", "", r.String("name"), r.String("description")) {
			continue
		}
		if len(tags) > 0 && !slices.ContainsFunc(Strings(r["tag_ids"]), func(id string) bool { return slices.Contains(tags, id) }) {
			continue
		}
		ids = append(ids, id)
	}
	slices.Sort(ids)
	return ids
}
func markDraft(out Object, action, status, reason, approval string) {
	out["review_status"] = status
	out["approval_id"] = approval
	out["has_effective_content"] = action != "create"
	if status == "pending" {
		out["pending_action"] = action
	}
	if status == "rejected" {
		out["reason"] = reason
	}
}
func (d ClientDrafts) Mark(out Object) {
	if r := d[out.String("id")]; r != nil {
		markDraft(out, r.String("action"), r.String("status"), r.String("reason"), r.String("approval_id"))
	}
}
func (d ClientDrafts) Placeholder(id string) Object {
	r := d[id]
	o := Object{"id": id, "ownership_type": "user", "user": r["user"], "name": r["name"], "description": r["description"], "enabled": false, "available": false}
	d.Mark(o)
	return o
}

type EditDraft struct {
	Payload                          Object
	Action, Status, Reason, Approval string
}

// Merge only the selected create IDs; updates annotate a published row, never replace it.
func (d ClientDrafts) Merge(live []Object, selected []string) []Object {
	seen := map[string]bool{}
	for _, o := range live {
		seen[o.String("id")] = true
		d.Mark(o)
	}
	for _, id := range selected {
		if !seen[id] && d[id].String("action") == "create" {
			live = append(live, d.Placeholder(id))
			seen[id] = true
		}
	}
	return live
}

func ReadEditDraft(ctx context.Context, q Queryer, owner, kind, id string) (*EditDraft, error) {
	r, err := sqlc.New(q).ClientEditDraft(ctx, sqlc.ClientEditDraftParams{OwnerID: owner, ResourceType: kind, ResourceID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	p, err := DecodeObject(r.Payload, nil)
	if err != nil {
		return nil, err
	}
	return &EditDraft{p, r.Action, r.Status, r.Reason, r.ApprovalID}, nil
}

// Start from editable published fields, then overlay the submitted fields (including explicit empty values).
func (d *EditDraft) Attach(out Object, fields []string) Object {
	// Select by presence before projecting; a null, empty string or empty array is an edit.
	merged := Object{}
	for _, k := range fields {
		if v, ok := d.Payload[k]; ok {
			merged[k] = v
		} else if v, ok := out[k]; ok {
			merged[k] = v
		}
	}
	edit := SafeDraft(merged)
	// Do not return credentials embedded in URL queries, nor a truncated URL that a
	// client might write back. Omitting a redacted field retains the original value.
	privateURL := func(raw string) bool {
		u, err := url.Parse(raw)
		return err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != ""
	}
	for _, key := range []string{"url", "base_url"} {
		if v, ok := merged[key].(string); ok {
			if privateURL(v) {
				delete(edit, key)
				edit[key+"_redacted"] = true
			} else {
				edit[key] = v
			}
		}
	}
	if raw, ok := merged["oauth_config"]; ok {
		if raw == nil {
			edit["oauth_config"] = nil
		} else if cfg, err := AsObject(raw); err == nil {
			for _, k := range []string{"authorization_url", "token_url", "registration_url"} {
				if privateURL(cfg.String(k)) {
					delete(edit, "oauth_config")
					edit["oauth_config_redacted"] = true
					break
				}
			}
		}
	}
	if slices.Contains(fields, "tag_ids") {
		if _, ok := edit["tag_ids"]; !ok {
			var ids = []string{}
			if tags, ok := out["tags"].([]Object); ok {
				for _, t := range tags {
					ids = append(ids, t.String("id"))
				}
			} else if tags, ok := out["tags"].([]any); ok {
				for _, tag := range tags {
					if t, ok := tag.(map[string]any); ok {
						ids = append(ids, Object(t).String("id"))
					}
				}
			}
			edit["tag_ids"] = ids
		}
	}
	if d.Payload.String("api_key") != "" || out.Bool("api_key_configured") {
		edit["api_key_configured"] = true
	}
	if v, ok := d.Payload["oauth_client_secret"]; ok {
		edit["oauth_client_secret_configured"] = v != nil && v != ""
	} else if v, ok := out["oauth_client_secret_configured"]; ok {
		edit["oauth_client_secret_configured"] = v
	}
	for _, k := range []string{"avatar", "icon"} {
		if v, ok := d.Payload["_"+k+"_key"].(string); ok {
			edit[k+"_configured"] = v != ""
		}
	}
	out["draft"] = edit
	markDraft(out, d.Action, d.Status, d.Reason, d.Approval)
	return edit
}

// Do not change GetUser/GetAccessible: execution and ownership checks must continue to require a published resource.
func (c *CRUD) ClientEdit(ctx context.Context, id, owner string, load func(Queryer) (Object, error)) (Object, error) {
	tx, err := c.Store.Pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	d, err := ReadEditDraft(ctx, tx, owner, c.Def.Kind, id)
	if err != nil {
		return nil, err
	}
	var out Object
	if d != nil && d.Action == "create" {
		out = Object{"id": id, "name": d.Payload["name"], "ownership_type": "user", "enabled": false}
	} else {
		out, err = load(tx)
		if err != nil {
			return nil, err
		}
	}
	if d != nil {
		edit := d.Attach(out, c.Def.UserFields)
		if c.Def.EditDraft != nil {
			if err := c.Def.EditDraft(ctx, d.Payload, edit); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}
