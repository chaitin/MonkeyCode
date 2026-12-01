package model

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/database"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

// Personal writes share the surrounding transaction with the approval decision.
func (s *Service) applyPersonal(ctx context.Context, tx pgx.Tx, actor, id string, create bool, input UserInput) (Model, error) {
	p := *s.repository.(*Postgres)
	p.writeTx = tx
	p.createID = id
	svc := *s
	svc.repository = &p
	ctx = database.WithSnapshot(ctx, tx)
	if create {
		return svc.CreateUser(ctx, actor, input)
	}
	return svc.UpdateUser(ctx, id, actor, input)
}
func (s *Service) PublishDraft(ctx context.Context, tx pgx.Tx, a resource.Approval, d resource.Object) error {
	b, e := json.Marshal(d)
	if e != nil {
		return e
	}
	var in UserInput
	if e = json.Unmarshal(b, &in); e != nil {
		return e
	}
	_, e = s.applyPersonal(ctx, tx, a.RequesterID, a.ResourceID, a.Action == "create", in)
	return e
}
func (s *Service) submitPersonal(ctx context.Context, p *Postgres, actor, id string, body json.RawMessage) (Model, resource.Object, error) {
	var m Model
	tx, e := p.pool.Begin(ctx)
	if e != nil {
		return m, nil, e
	}
	defer tx.Rollback(ctx)
	save, e := resource.BeginContentSave(ctx, tx, actor, "model", id)
	if e != nil {
		return m, nil, e
	}
	id, create := save.ID, save.Create
	old := resource.Object{}
	var existing Model
	if !create {
		if e = p.LockOwned(ctx, tx, id, actor); e != nil {
			return m, nil, e
		}
		existing, e = s.GetUser(database.WithSnapshot(ctx, tx), id, actor)
		if e != nil {
			return m, nil, e
		}
		old, e = resource.AsObject(existing)
		if e != nil {
			return m, nil, e
		}
		old["api_key"] = existing.APIKey
		old["tag_ids"] = tagIDs(existing.Tags)
	}
	in, e := mergeModelInput(old, save.Draft, body)
	if e != nil {
		return m, nil, e
	}
	if save.Review {
		item, e := userModelFromInput(in)
		if e != nil {
			return m, nil, e
		}
		if create && item.APIKey == "" {
			return m, nil, resource.Invalid("模型密钥不能为空")
		}
		d, e := resource.AsObject(in)
		if e != nil {
			return m, nil, e
		}
		// omitempty on UserInput is for requests; a saved snapshot must retain cleared fields.
		if in.TagIDs != nil {
			d["tag_ids"] = in.TagIDs
		}
		d["image_config"], d["video_config"] = in.ImageConfig, in.VideoConfig
		action := "update"
		if create {
			action = "create"
		}
		view, e := resource.AsObject(item)
		if e != nil {
			return m, nil, e
		}
		view["api_key"] = item.APIKey
		if in.TagIDs != nil {
			view["tag_ids"] = in.TagIDs
		}
		o, e := resource.QueueDraft(ctx, tx, actor, "model", id, action, resource.ReviewSummary(old, view), d)
		if e != nil {
			return m, nil, e
		}
		return m, o, tx.Commit(ctx)
	}
	m, e = s.applyPersonal(ctx, tx, actor, id, create, in)
	if e != nil {
		return m, nil, e
	}
	if e = resource.ClearDraft(ctx, tx, actor, "model", id); e != nil {
		return m, nil, e
	}
	return m, nil, tx.Commit(ctx)
}
