package kb

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func (s *Service) RegisterAdmin(r chi.Router) {
	s.registerModelConfig(r)
	s.registerConcurrencyConfig(r)
	s.CRUD.Register(r)
	r.Post("/kb", s.saveKb)
	r.Put("/kb/{id}", s.saveKb)
	if s.storage != nil {
		r.Get("/kb/{id}/avatar", func(w http.ResponseWriter, req *http.Request) { s.serveAvatar(w, req, true) })
	}

	// Admins may restart learning for both system and personal documents.
	r.Post("/kb/{id}/documents/restudy", func(w http.ResponseWriter, r *http.Request) {
		if _, err := s.Get(r.Context(), chi.URLParam(r, "id")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var input struct {
			IDs []string `json:"ids"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.RestudyDocuments(r.Context(), chi.URLParam(r, "id"), input.IDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, result)
	})

	// Other admin write routes keep personal knowledge bases read-only.
	r = r.With(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet && r.Method != http.MethodHead && chi.URLParam(r, "id") != "" {
				item, err := s.Get(r.Context(), chi.URLParam(r, "id"))
				if err == nil && item.String("ownership_type") != "system" {
					err = resource.Invalid("个人知识库在管理端仅支持读取")
				}
				if err != nil {
					resource.Fail(r.Context(), w, err)
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	})

	s.registerFileImports(r, true)
	r.Post("/kb/{id}/images/upload", func(w http.ResponseWriter, r *http.Request) { s.uploadContentImage(w, r, true) })

	r.Get("/kb/{id}/documents", func(w http.ResponseWriter, r *http.Request) {
		kbID := strings.TrimSpace(chi.URLParam(r, "id"))
		if _, err := s.Get(r.Context(), kbID); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		items, err := s.ListDocuments(r.Context(), kbID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, resource.Object{"items": publicDocumentTree(items)})
	})

	r.Post("/kb/{id}/documents/delete", func(w http.ResponseWriter, r *http.Request) {
		var input DocumentOperationInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.operateDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), "delete", input, "")
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents/move", func(w http.ResponseWriter, r *http.Request) {
		var input DocumentOperationInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.operateDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), "move", input, "")
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents", func(w http.ResponseWriter, r *http.Request) {
		kbID := strings.TrimSpace(chi.URLParam(r, "id"))
		if _, err := s.Get(r.Context(), kbID); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var input DocumentInput
		if err := decodeDocumentRequest(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		input.KbID = kbID
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.CreateDocument(r.Context(), user.ID, input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, publicDocument(item))
	})

	r.Get("/kb/{id}/documents/{documentId}", func(w http.ResponseWriter, r *http.Request) {
		item, err := s.documentInKB(r.Context(), chi.URLParam(r, "id"), chi.URLParam(r, "documentId"))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, publicDocument(item))
	})

	r.Put("/kb/{id}/documents/{documentId}", func(w http.ResponseWriter, r *http.Request) {
		if _, err := s.documentInKB(r.Context(), chi.URLParam(r, "id"), chi.URLParam(r, "documentId")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var input DocumentInput
		if err := decodeDocumentRequest(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		input.KbID = strings.TrimSpace(chi.URLParam(r, "id"))
		item, err := s.UpdateDocument(r.Context(), chi.URLParam(r, "documentId"), input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, publicDocument(item))
	})

	r.Get("/kb/{id}/documents/{documentId}/chunks", func(w http.ResponseWriter, r *http.Request) {
		if _, err := s.documentInKB(r.Context(), chi.URLParam(r, "id"), chi.URLParam(r, "documentId")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		items, err := s.ListChunks(r.Context(), chi.URLParam(r, "documentId"))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, resource.Object{"items": items})
	})

	r.Post("/kb/{id}/embedding-model/switch", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			ModelID          string          `json:"model_id"`
			EmbeddingModelID json.RawMessage `json:"embedding_model_id"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		modelID := input.ModelID
		if input.EmbeddingModelID != nil {
			if strings.TrimSpace(string(input.EmbeddingModelID)) == "null" {
				modelID = ""
			} else if err := json.Unmarshal(input.EmbeddingModelID, &modelID); err != nil {
				resource.Fail(r.Context(), w, resource.Invalid("embedding_model_id 必须为字符串或 null"))
				return
			}
		}
		item, err := s.SwitchEmbeddingModel(r.Context(), chi.URLParam(r, "id"), modelID, r.Header.Get("If-Match"))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, item)
	})

	r.Post("/kb/{id}/index/rebuild", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Operation string `json:"operation"`
			ModelID   string `json:"model_id"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		item, err := s.RebuildIndex(r.Context(), chi.URLParam(r, "id"), input.Operation, input.ModelID, r.Header.Get("If-Match"))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, item)
	})

	r.Post("/kb/search", func(w http.ResponseWriter, r *http.Request) {
		var input SearchInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		response, err := s.SearchWithResponse(r.Context(), user.ID, input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		for _, item := range response.Items {
			if meta, ok := item["image"].(resource.Object); ok {
				for _, key := range []string{"preview_url", "download_url"} {
					meta[key] = strings.Replace(meta.String(key), "/api/v1/", "/api/admin/v1/", 1)
				}
			}
		}
		resource.JSON(r.Context(), w, http.StatusOK, response)
	})
}

func (s *Service) documentInKB(ctx context.Context, kbID, documentID string) (resource.Object, error) {
	item, err := s.GetDocument(ctx, documentID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, resource.NotFound
		}
		return nil, err
	}
	if item.String("kb_id") != kbID {
		return nil, resource.NotFound
	}
	return item, nil
}
