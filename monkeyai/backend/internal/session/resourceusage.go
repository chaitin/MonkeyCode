package session

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/session/sqlc"
	"github.com/jackc/pgx/v5"
)

type turnResource struct {
	Kind  string `json:"type"`
	ID    string `json:"id"`
	Count int32  `json:"use_count"`
}
type turnResourceKey struct{ kind, id string }

func saveResourceUsage(ctx context.Context, tx pgx.Tx, user, sid string, in turnInput) error {
	q := sqlc.New(tx)
	for _, u := range in.ResourceUsage {
		item, err := resource.DecodeObject(q.UsageCatalogItem(ctx, sqlc.UsageCatalogItemParams{Kind: u.Kind, ID: u.ID}))
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		kind := u.Kind
		if kind == "knowledge_base" {
			kind = "kb"
		}
		ok, err := resource.Accessible(ctx, tx, kind, item, user)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		if err = q.SaveActualUsage(ctx, sqlc.SaveActualUsageParams{SessionID: sid, TurnIndex: in.TurnIndex, Kind: u.Kind, ResourceID: u.ID, Uses: u.Count}); err != nil {
			return err
		}
	}
	return nil
}
