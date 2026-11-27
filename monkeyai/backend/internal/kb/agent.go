package kb

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/httpapi"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func (s *Service) RegisterAgent(r chi.Router) {
	s.registerFileImports(r, false)
	s.registerPersonalGrants(r)
	if s.storage != nil {
		r.Get("/kb/{id}/avatar", func(w http.ResponseWriter, req *http.Request) { s.serveAvatar(w, req, false) })
	}
	r.Post("/kb/{id}/images/upload", func(w http.ResponseWriter, r *http.Request) { s.uploadContentImage(w, r, false) })

	r.Post("/kb/documents/restudy", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			KbID string   `json:"kb_id"`
			IDs  []string `json:"ids"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		result, err := s.restudyDocuments(r.Context(), strings.TrimSpace(input.KbID), input.IDs, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, result)
	})
	r.Get("/kb", func(w http.ResponseWriter, r *http.Request) {
		page, size, err := resource.PageParams(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		filter, err := resource.ParseCatalogFilter(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		tx, err := s.store.Pool.BeginTx(r.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		defer tx.Rollback(r.Context())
		drafts, err := resource.ReadClientDrafts(r.Context(), tx, user.ID, "kb")
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		payload, err := s.knowledgeBasePage(r.Context(), tx, user.ID, filter, resource.QueryTagIDs(r), page, size, drafts)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		err = httpapi.CachedJSON(w, r, payload)
		if err != nil {
			resource.Fail(r.Context(), w, err)
		}
	})

	r.Get("/kb/tags", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		items, err := s.listAccessible(r.Context(), user.ID, resource.CatalogFilter{})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out := make([]resource.Object, 0, len(items))
		for _, item := range items {
			if item.Bool("enabled") {
				out = append(out, publicKB(item))
			}
		}
		err = httpapi.CachedJSON(w, r, map[string]any{"tags": resource.CollectTags(out)})
		if err != nil {
			resource.Fail(r.Context(), w, err)
		}
	})

	r.Post("/kb", func(w http.ResponseWriter, r *http.Request) {
		input, avatar, err := parseKbForm(w, r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.saveAvatar(r.Context(), user.ID, "", "", input, avatar, true)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if resource.Pending(item) {
			resource.JSON(r.Context(), w, http.StatusAccepted, item)
			return
		}
		out := publicKBDetail(item, user.ID)
		resource.ETag(w, out)
		resource.JSON(r.Context(), w, http.StatusCreated, out)
	})

	r.Post("/kb/search", func(w http.ResponseWriter, r *http.Request) {
		var input SearchInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		response, err := s.SearchLearnedWithResponse(r.Context(), user.ID, input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, response)
	})

	r.Get("/kb/{id}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		id := strings.TrimSpace(chi.URLParam(r, "id"))
		out, err := s.CRUD.ClientEdit(r.Context(), id, user.ID, func(q resource.Queryer) (resource.Object, error) {
			item, err := s.getAccessible(r.Context(), q, id, user.ID)
			if err != nil {
				return nil, err
			}
			return publicKBDetail(item, user.ID), nil
		})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.ETag(w, out)
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any(out))
	})

	r.Put("/kb/{id}", func(w http.ResponseWriter, r *http.Request) {
		input, avatar, err := parseKbForm(w, r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.saveAvatar(r.Context(), user.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match"), input, avatar, true)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if resource.Pending(item) {
			resource.JSON(r.Context(), w, http.StatusAccepted, item)
			return
		}
		out := publicKBDetail(item, user.ID)
		resource.ETag(w, out)
		resource.JSON(r.Context(), w, http.StatusOK, out)
	})

	r.Delete("/kb/{id}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		if err := s.DeleteUserKB(r.Context(), user.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	r.Get("/kb/{id}/documents", func(w http.ResponseWriter, r *http.Request) {
		page, size, err := resource.PageParams(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		result, err := s.ListAccessibleDocuments(r.Context(), user.ID, chi.URLParam(r, "id"), DocumentListFilter{
			Query:      r.URL.Query().Get("q"),
			Status:     r.URL.Query().Get("status"),
			SourceType: r.URL.Query().Get("source_type"),
			Page:       page,
			PageSize:   size,
		})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents/delete", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input DocumentOperationInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.operateDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), "delete", input, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents/move", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input DocumentOperationInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.operateDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), "move", input, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents", func(w http.ResponseWriter, r *http.Request) {
		var input DocumentInput
		if err := decodeDocumentRequest(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		input.KbID = strings.TrimSpace(chi.URLParam(r, "id"))
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.CreateUserDocument(r.Context(), user.ID, input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, s.agentDocument(item))
	})

	r.Get("/kb/{id}/documents/{documentId}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.GetAccessibleDocumentInKB(r.Context(), user.ID, chi.URLParam(r, "id"), chi.URLParam(r, "documentId"))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, s.agentDocument(item))
	})

	r.Put("/kb/{id}/documents/{documentId}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		if _, err := s.GetAccessibleDocumentInKB(r.Context(), user.ID, chi.URLParam(r, "id"), chi.URLParam(r, "documentId")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var input DocumentInput
		if err := decodeDocumentRequest(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if match := r.Header.Get("If-Match"); match != "" {
			revision, err := strconv.ParseInt(strings.Trim(match, "\""), 10, 64)
			if err != nil || revision <= 0 {
				resource.Fail(r.Context(), w, resource.Invalid("文档版本无效"))
				return
			}
			input.ExpectedRevision = revision
		}
		item, err := s.UpdateUserDocument(r.Context(), user.ID, chi.URLParam(r, "documentId"), input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, s.agentDocument(item))
	})

}
