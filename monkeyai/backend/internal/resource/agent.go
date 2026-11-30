package resource

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func owned(o Object, actor string) bool {
	return actor != "" && o.String("ownership_type") == "user" && o.String("owner_user_id") == actor
}

// Check ownership before staging an upload. A first draft has an ID but no published row yet.
func (c *CRUD) RequireOwnerOrCreateDraft(ctx context.Context, id, actor string) error {
	q := c.Store.Pool
	item, err := DecodeObject(c.Def.Repository(q).GetResource(ctx, id))
	if err == nil {
		if !owned(item, actor) {
			return NotFound
		}
		return nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	action, err := draftAction(ctx, q, c.Def.Kind, id, actor)
	if err != nil {
		return err
	}
	if action != "create" {
		return NotFound
	}
	return nil
}

func (c *CRUD) GetUser(ctx context.Context, q Queryer, id, actor string) (Object, error) {
	o, err := DecodeObject(c.Def.Repository(q).GetResource(ctx, id))
	if err != nil {
		return nil, err
	}
	if !owned(o, actor) {
		return nil, NotFound
	}
	o, err = c.decorate(ctx, q, o)
	if err != nil {
		return nil, err
	}
	if c.Def.UserDecorate != nil {
		c.Def.UserDecorate(o)
	}
	return o, nil
}

func (c *CRUD) SaveUser(ctx context.Context, actor, id, match string, in Object) (Object, error) {
	if actor == "" || len(c.Def.UserFields) == 0 {
		return nil, NotFound
	}
	input := Object{}
	for _, key := range c.Def.UserFields {
		if value, ok := in[key]; ok {
			input[key] = value
		}
	}
	return c.save(ctx, actor, id, match, input, true)
}

func (c *CRUD) DeleteUser(ctx context.Context, actor, id, match string) error {
	return c.delete(ctx, actor, id, match, true)
}

func (c *CRUD) LockOwned(ctx context.Context, tx pgx.Tx, id, actor string) error {
	o, err := DecodeObject(c.Def.Repository(tx).LockResource(ctx, id))
	if err != nil {
		return err
	}
	if !owned(o, actor) {
		return NotFound
	}
	return nil
}

func (c *CRUD) TouchShared(ctx context.Context, tx pgx.Tx, id string) error {
	repo := c.Def.Repository(tx)
	before, err := DecodeObject(repo.LockResource(ctx, id))
	if err != nil {
		return err
	}
	if err = repo.TouchResource(ctx, id); err != nil {
		return err
	}
	// A grant-only change increments revision once without changing content. Only
	// advance a draft based on that exact revision, never revive a stale edit.
	revision := before.Int("revision")
	return sqlc.New(tx).AdvanceDraftMatch(ctx, sqlc.AdvanceDraftMatchParams{ResourceType: c.Def.Kind, ResourceID: id, PreviousMatch: fmt.Sprintf(`"%d"`, revision), NextMatch: fmt.Sprintf(`"%d"`, revision+1)})
}

func (c *CRUD) RegisterAgent(router chi.Router) {
	path := c.Def.Path
	router.Get(path+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		item, err := c.GetUser(r.Context(), c.Store.Pool, chi.URLParam(r, "id"), user.ID)
		if err != nil {
			Fail(r.Context(), w, err)
			return
		}
		ETag(w, item)
		JSON(r.Context(), w, http.StatusOK, item)
	})
	save := func(w http.ResponseWriter, r *http.Request) {
		var input Object
		if err := Decode(w, r, &input); err != nil {
			Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		item, err := c.SaveUser(r.Context(), user.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match"), input)
		if err != nil {
			Fail(r.Context(), w, err)
			return
		}
		status := http.StatusOK
		if r.Method == http.MethodPost {
			status = http.StatusCreated
		}
		ETag(w, item)
		JSON(r.Context(), w, status, item)
	}
	router.Post(path, save)
	router.Put(path+"/{id}", save)
	router.Delete(path+"/{id}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		if err := c.DeleteUser(r.Context(), user.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match")); err != nil {
			Fail(r.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
