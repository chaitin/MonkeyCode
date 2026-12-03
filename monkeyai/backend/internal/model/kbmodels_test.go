package model

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

type knowledgeLegacyRepository struct{ Repository }

func (knowledgeLegacyRepository) Get(context.Context, string) (Model, error) {
	return Model{ID: "legacy", Kind: KindEmbedding}, nil
}

func TestAdminRejectsLegacyEmbeddingConfiguration(t *testing.T) {
	router := chi.NewRouter()
	NewService(knowledgeLegacyRepository{}).RegisterAdmin(router)
	for _, test := range []struct{ method, path, body string }{
		{"POST", "/models", `{"kind":"embedding"}`},
		{"PUT", "/models/legacy", `{}`},
		{"DELETE", "/models/legacy", ``},
		{"PATCH", "/models/legacy/enabled", `{"enabled":true}`},
		{"POST", "/models/legacy/probe", `{"message":"test"}`},
	} {
		request := httptest.NewRequest(test.method, test.path, strings.NewReader(test.body))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != 400 {
			t.Fatalf("%s %s: %d", test.method, test.path, response.Code)
		}
	}
}
