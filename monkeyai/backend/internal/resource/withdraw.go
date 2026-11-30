package resource

import (
	"context"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/jackc/pgx/v5"
	"slices"
)

func withdrawItems(ctx context.Context, tx pgx.Tx, actor string, r ShareResource, users, groups []string, whole, pendingOnly bool, reason string) error {
	q := sqlc.New(tx)
	ids, e := q.WithdrawShareItems(ctx, sqlc.WithdrawShareItemsParams{Owner: actor, Kind: r.Type, Resource: r.ID, UserIds: users, GroupIds: groups, WholeResource: whole, PendingOnly: pendingOnly})
	if e != nil || len(ids) == 0 {
		return e
	}
	slices.Sort(ids)
	return q.CloseEmptyShareRequests(ctx, sqlc.CloseEmptyShareRequestsParams{Ids: slices.Compact(ids), Reason: reason})
}
func RemoveResourceReviews(ctx context.Context, tx pgx.Tx, actor, kind, id string) error {
	if e := clearDraft(ctx, tx, actor, kind, id, "资源已删除"); e != nil {
		return e
	}
	return withdrawItems(ctx, tx, actor, ShareResource{kind, id}, nil, nil, true, false, "资源已删除")
}
