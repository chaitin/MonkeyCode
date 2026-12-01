package kb

import (
	"fmt"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// Personal grant management is reserved for the owner, never content editors.
func (s *Service) registerPersonalGrants(r chi.Router) {
	r.Get("/kb/permissions/list", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		id := r.URL.Query().Get("kb_id")
		tx, err := s.store.Pool.BeginTx(r.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		defer tx.Rollback(r.Context())
		item, err := s.CRUD.OwnedPublishedOrDraft(r.Context(), tx, id, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out := resource.Object{}
		grants := []resource.Object{}
		if item != nil {
			grants, err = resource.Grants(r.Context(), tx, "kb", id)
			if err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
			out["revision"] = item["revision"]
		}
		pending, err := resource.PendingShares(r.Context(), tx, user.ID, "kb", id, grants)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out["grants"], out["pending_shares"] = grants, pending
		resource.ETag(w, out)
		w.Header().Set("Cache-Control", "private, no-store")
		resource.JSON(r.Context(), w, 200, out)
	})
	r.Put("/kb/permissions/update", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			KbID   string            `json:"kb_id"`
			Grants []resource.Object `json:"grants"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if input.Grants == nil {
			resource.Fail(r.Context(), w, resource.Invalid("grants 必须为数组，清空授权请传空数组"))
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		tx, err := s.store.Pool.Begin(r.Context())
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		defer rollback(r.Context(), tx, input.KbID)
		if err = resource.LockReviewOwner(r.Context(), tx, user.ID); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		item, err := resource.DecodeObject(newRepository(tx).LockResource(r.Context(), input.KbID))
		if err == nil && (item.String("ownership_type") != "user" || item.String("owner_user_id") != user.ID) {
			err = resource.NotFound
		}
		if err == nil && r.Header.Get("If-Match") == "" {
			err = &resource.Error{Status: 428, Code: "precondition_required", Message: "修改授权需要 If-Match"}
		}
		if err == nil && r.Header.Get("If-Match") != fmt.Sprintf(`"%v"`, item["revision"]) {
			err = resource.Conflict
		}
		var pending resource.Object
		if err == nil {
			pending, err = resource.ReviewKbGrants(r.Context(), tx, input.KbID, user.ID, input.Grants)
		}
		if err == nil {
			err = s.CRUD.TouchShared(r.Context(), tx, input.KbID)
		}
		if err == nil {
			err = resource.Audit(r.Context(), tx, user.ID, "kb", input.KbID, "grants")
		}
		var updated resource.Object
		if err == nil {
			updated, err = s.CRUD.Get(r.Context(), tx, input.KbID)
		}
		if err == nil {
			err = tx.Commit(r.Context())
		}
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if pending != nil {
			status := resource.ShareResponseStatus(pending)
			if status == http.StatusOK {
				resource.ETag(w, updated)
				pending["grants"] = updated["grants"]
				pending["revision"] = updated["revision"]
			}
			resource.JSON(r.Context(), w, status, pending)
			return
		}
		resource.ETag(w, updated)
		resource.JSON(r.Context(), w, 200, resource.Object{"grants": updated["grants"], "revision": updated["revision"]})
	})
}
