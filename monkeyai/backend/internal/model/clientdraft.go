package model

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/database"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

var modelEditFields = []string{"model_id", "display_name", "protocol", "kind", "provider", "image_config", "video_config", "base_url", "advanced_config", "tag_ids"}

func mergeModelInput(live, staged resource.Object, body json.RawMessage) (UserInput, error) {
	var in UserInput
	changes, err := resource.DecodeObject(body, nil)
	if err != nil {
		return in, resource.Invalid("模型参数格式无效")
	}
	merged := resource.Object{}
	for _, src := range []resource.Object{live, staged, changes} {
		for _, k := range modelEditFields {
			if v, ok := src[k]; ok {
				merged[k] = v
			}
		}
	}
	// An omitted live key stays in the model store rather than being copied into a draft.
	for _, src := range []resource.Object{staged, changes} {
		// Blank credentials retain the latest secret, as in the original PUT contract.
		if v := src.String("api_key"); v != "" {
			merged["api_key"] = v
		} else if v := src["api_key"]; v != nil && v != "" {
			return in, resource.Invalid("模型密钥格式无效")
		}
	}
	b, err := json.Marshal(merged)
	if err != nil {
		return in, err
	}
	if err = json.Unmarshal(b, &in); err != nil {
		return in, resource.Invalid("模型参数格式无效")
	}
	var base AdvancedConfig
	for _, src := range []resource.Object{staged, live} {
		if v, ok := src["advanced_config"]; ok {
			b, err = json.Marshal(v)
			if err != nil {
				return in, err
			}
			if err = json.Unmarshal(b, &base); err != nil {
				return in, err
			}
			break
		}
	}
	in.AdvancedConfig.preserveReasoning(base)
	return in, nil
}

func (s *Service) clientModelEdit(ctx context.Context, id, owner string) (any, error) {
	var draft *resource.EditDraft
	if p, ok := s.repository.(*Postgres); ok {
		tx, err := p.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			return nil, err
		}
		defer tx.Rollback(ctx)
		ctx = database.WithSnapshot(ctx, tx)
		draft, err = resource.ReadEditDraft(ctx, tx, owner, "model", id)
		if err != nil {
			return nil, err
		}
	}
	out := resource.Object{"id": id, "ownership_type": "user", "enabled": false}
	if draft == nil || draft.Action != "create" {
		m, err := s.GetUser(ctx, id, owner)
		if err != nil {
			return nil, err
		}
		if draft == nil {
			return presentModel(m), nil
		}
		out, err = resource.AsObject(presentModel(m))
		if err != nil {
			return nil, err
		}
	} else {
		out["display_name"] = draft.Payload["display_name"]
	}
	draft.Attach(out, modelEditFields)
	return out, nil
}

func (s *Service) clientModelCatalog(ctx context.Context, owner string, filter resource.CatalogFilter, tags []string) ([]any, error) {
	var drafts resource.ClientDrafts
	if p, ok := s.repository.(*Postgres); ok {
		tx, err := p.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			return nil, err
		}
		defer tx.Rollback(ctx)
		ctx = database.WithSnapshot(ctx, tx)
		drafts, err = resource.ReadClientDrafts(ctx, tx, owner, "model")
		if err != nil {
			return nil, err
		}
	}
	items, err := s.AgentModels(ctx, owner)
	if err != nil {
		return nil, err
	}
	items = filterModelCatalog(filterModelTags(items, tags), filter, owner)
	type row struct {
		id, name string
		value    any
	}
	rows := make([]row, 0, len(items))
	for _, m := range items {
		var v any = m
		if drafts[m.ID] != nil {
			o, err := resource.AsObject(m)
			if err != nil {
				return nil, err
			}
			drafts.Mark(o)
			v = o
		}
		rows = append(rows, row{m.ID, m.DisplayName, v})
	}
	ids := drafts.CreateIDs(filter, tags)
	for _, id := range ids {
		o := drafts.Placeholder(id)
		o["display_name"] = o["name"]
		rows = append(rows, row{id, o.String("name"), o})
	}
	if len(ids) > 0 {
		slices.SortFunc(rows, func(a, b row) int {
			if n := strings.Compare(a.name, b.name); n != 0 {
				return n
			}
			return strings.Compare(a.id, b.id)
		})
	}
	out := make([]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.value)
	}
	return out, nil
}
