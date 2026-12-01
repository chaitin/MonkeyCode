package resource

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/go-chi/chi/v5"
	"net/http"
	"slices"
	"strings"
)

// This owner-only inventory is deliberately separate from catalogs used by runtime resolution.
func (s *Store) registerInventory(r chi.Router) {
	r.Get("/resources/mine", func(w http.ResponseWriter, r *http.Request) {
		u, _ := identity.UserFromContext(r.Context())
		kind := r.URL.Query().Get("resource_type")
		if !slices.Contains(memberpolicy.Kinds[:], kind) {
			Fail(r.Context(), w, Invalid("请选择资源类型"))
			return
		}
		page, size, err := PageParams(r)
		if err != nil {
			Fail(r.Context(), w, err)
			return
		}
		out, err := sqlc.New(s.Pool).MemberInventory(r.Context(), sqlc.MemberInventoryParams{Kind: kind, Owner: u.ID, PageSize: int32(size), PageOffset: int32((page - 1) * size)})
		if err != nil {
			Fail(r.Context(), w, err)
			return
		}
		JSON(r.Context(), w, 200, json.RawMessage(out))
	})
}
func (s *Store) registerShareList(r chi.Router, kinds map[string]Shareable) {
	r.Get("/resources/shares", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		user, _ := identity.UserFromContext(ctx)
		id := strings.ToLower(r.URL.Query().Get("resource_id"))
		kind := r.URL.Query().Get("resource_type")
		item := kinds[kind]
		if item == nil || !validUUID(id) {
			Fail(ctx, w, Invalid("请选择资源"))
			return
		}
		tx, e := s.Pool.Begin(ctx)
		if e != nil {
			Fail(ctx, w, e)
			return
		}
		defer tx.Rollback(ctx)
		if e = LockReviewOwner(ctx, tx, user.ID); e != nil {
			Fail(ctx, w, e)
			return
		}
		d, e := draftAction(ctx, tx, kind, id, user.ID)
		if e == nil && d != "create" {
			e = item.LockOwned(ctx, tx, id, user.ID)
		}
		if e != nil {
			Fail(ctx, w, e)
			return
		}
		grants, e := Grants(ctx, tx, kind, id)
		if e != nil {
			Fail(ctx, w, e)
			return
		}
		history, e := DecodeObjects(sqlc.New(tx).ShareHistory(ctx, sqlc.ShareHistoryParams{RequesterID: user.ID, Kind: kind, Resource: id}))
		if e != nil {
			Fail(ctx, w, e)
			return
		}
		if d == "create" {
			grants = []Object{}
		} // Approved recipients cannot use unpublished content.
		pending, e := PendingShares(ctx, tx, user.ID, kind, id, grants)
		if e != nil {
			Fail(ctx, w, e)
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		JSON(ctx, w, 200, Object{"grants": grants, "requests": history, "pending_shares": pending})
	})
}
func resourceName(ctx context.Context, q Queryer, kind, id string) string {
	name, err := sqlc.New(q).ReviewResourceName(ctx, sqlc.ReviewResourceNameParams{Kind: kind, ID: id})
	if err != nil {
		return id
	}
	return name
}

func PendingShares(ctx context.Context, q Queryer, actor, kind, id string, grants []Object) ([]Object, error) {
	rows, err := DecodeObjects(sqlc.New(q).ClientPendingShareTargets(ctx, sqlc.ClientPendingShareTargetsParams{RequesterID: actor, ResourceType: kind, ResourceID: id}))
	if err != nil {
		return nil, err
	}
	levels := map[string]any{}
	for _, g := range grants {
		for _, subject := range []string{"user", "group"} {
			if id := g.String(subject + "_id"); id != "" {
				levels[subject+":"+id] = g["access_level"]
			}
		}
	}
	for _, r := range rows {
		r["effective_access_level"] = levels[r.String("subject_type")+":"+r.String("subject_id")]
	}
	return rows, nil
}
