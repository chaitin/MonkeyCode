package kb

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type concurrencyConfig struct {
	Learning int `json:"learning_concurrency"`
	Image    int `json:"image_concurrency"`
}

func (c concurrencyConfig) validate() error {
	if c.Learning < 1 || c.Learning > 20 || c.Image < 1 || c.Image > 20 {
		return resource.Invalid("学习任务和图片识别并发数必须为1至20的整数")
	}
	return nil
}

func readConcurrency(ctx context.Context, q *sqlc.Queries) (concurrencyConfig, error) {
	config := concurrencyConfig{Learning: 1, Image: 1}
	raw, err := q.GetKnowledgeConcurrency(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		// Preserve the image limit configured before the dedicated settings tab.
		raw, err = q.GetKnowledgeModel(ctx, "vision")
		if errors.Is(err, pgx.ErrNoRows) {
			return config, nil
		}
		if err != nil {
			return config, err
		}
		_, object, err := knowledgeModel(raw)
		if err != nil {
			return config, err
		}
		config.Image = knowledgeVisionConcurrency(object)
		return config, nil
	}
	if err != nil {
		return config, err
	}
	if err = json.Unmarshal(raw, &config); err != nil {
		return config, err
	}
	return config, config.validate()
}

func (s *Service) registerConcurrencyConfig(r chi.Router) {
	r.Get("/kb-concurrency", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		config, err := readConcurrency(r.Context(), sqlc.New(s.store.Pool))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, config)
	})
	r.Put("/kb-concurrency", func(w http.ResponseWriter, r *http.Request) {
		var config concurrencyConfig
		if err := resource.Decode(w, r, &config); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if err := config.validate(); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		raw, err := json.Marshal(config)
		if err == nil {
			user, _ := identity.UserFromContext(r.Context())
			var actor *string
			if user.ID != "" {
				actor = &user.ID
			}
			err = sqlc.New(s.store.Pool).SaveKnowledgeConcurrency(r.Context(), sqlc.SaveKnowledgeConcurrencyParams{Value: raw, Actor: actor})
		}
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, config)
	})
}
