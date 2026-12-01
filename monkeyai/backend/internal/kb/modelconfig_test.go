package kb

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestKnowledgeModelValidationAndSecrets(t *testing.T) {
	for _, kind := range []string{"embedding", "vision"} {
		in := knowledgeModelInput{Kind: kind, ModelID: " model ", BaseURL: "https://example.test/v1/", Protocol: "openai_chat_completions", MaxOutputTokens: 8192, Enabled: new(true)}
		if err := validateKnowledgeModel(&in); err != nil {
			t.Fatal(err)
		}
		if in.ModelID != "model" || in.BaseURL != "https://example.test/v1" {
			t.Fatal("not normalized")
		}
	}
	for _, in := range []knowledgeModelInput{
		{Kind: "other", ModelID: "m", BaseURL: "https://example.test"},
		{Kind: "embedding", ModelID: "m", BaseURL: "https://user:pass@example.test"},
		{Kind: "embedding", ModelID: "m", BaseURL: "https://example.test", APIKey: "key\nheader"},
		{Kind: "vision", ModelID: "m", BaseURL: "https://example.test", Protocol: "openai_embeddings", MaxOutputTokens: 8192},
	} {
		in.Enabled = new(true)
		if err := validateKnowledgeModel(&in); err == nil {
			t.Fatalf("invalid input accepted: %+v", in)
		}
	}
	m, obj, err := knowledgeModel([]byte(`{"kind":"vision","model_id":"v","api_key":"secret","enabled":true,"advanced_config":{"max_output_tokens":8192}}`))
	if err != nil || m.Kind != model.KindText || !m.AdvancedConfig.SupportsVision || m.APIKey != "secret" {
		t.Fatalf("decode: %+v %v", m, err)
	}
	out, _ := json.Marshal(publicKnowledgeModel(obj))
	if strings.Contains(string(out), "secret") || !strings.Contains(string(out), `"api_key_configured":true`) {
		t.Fatalf("secret leaked: %s", out)
	}
}

func TestKnowledgeModelRequiresEnabled(t *testing.T) {
	router := chi.NewRouter()
	new(Service).registerModelConfig(router)
	for _, kind := range []string{"embedding", "vision"} {
		for _, field := range []string{"", `,"enabled":null`} {
			body := `{"model_id":"m","base_url":"https://example.test","protocol":"openai_chat_completions","max_output_tokens":8192` + field + "}"
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequest("PUT", "/kb-models/"+kind, strings.NewReader(body)))
			if w.Code != 400 || !strings.Contains(w.Body.String(), "enabled") {
				t.Fatalf("%s %q: %d %s", kind, field, w.Code, w.Body.String())
			}
		}
	}
}

func TestKnowledgeModelConfigurationLifecycle(t *testing.T) {
	pool, actor := kbTestPool(t)
	client := model.NewService(nil).WithEmbeddingDimensionProbe(func(_ context.Context, m model.Model) (int, error) { return 3, nil })
	s := NewService(resource.NewStore(pool), client)
	book, err := s.CreateUserKB(t.Context(), actor, resource.Object{"name": "config"})
	if err != nil {
		t.Fatal(err)
	}
	in := knowledgeModelInput{ActorID: actor, Kind: "embedding", ModelID: "embed", BaseURL: "https://example.test/v1", APIKey: "secret", Enabled: new(true)}
	first, err := s.saveKnowledgeModel(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := first["revision"]; ok {
		t.Fatal("unexpected revision")
	}
	if _, ok := first["api_key"]; ok {
		t.Fatal("secret returned")
	}
	assertEmbeddingBinding(t, s, book.String("id"), first.String("id"), 3)
	in.ActorID = resource.ID()
	if _, err = pool.Exec(t.Context(), `INSERT INTO users(id,name,email,role) VALUES($1,'Admin B','admin-b@example.test','admin')`, in.ActorID); err != nil {
		t.Fatal(err)
	}
	in.APIKey = "rotated"
	if _, err = s.saveKnowledgeModel(t.Context(), in); err != nil {
		t.Fatalf("repeated save: %v", err)
	}
	in.APIKey = ""
	var owner, key string
	if err = pool.QueryRow(t.Context(), "SELECT owner_user_id::text, api_key FROM models WHERE id=$1", first.String("id")).Scan(&owner, &key); err != nil || owner != actor || key != "rotated" {
		t.Fatalf("key rotation failed to preserve ownership or persist key: %v", err)
	}
	in.ModelID = "replacement"
	next, err := s.saveKnowledgeModel(t.Context(), in)
	if err != nil {
		t.Fatal(err)
	}
	if next.String("id") != first.String("id") {
		t.Fatal("models record ID changed")
	}
	assertEmbeddingBinding(t, s, book.String("id"), next.String("id"), 3)
	var modelCount int
	if err = pool.QueryRow(t.Context(), "SELECT count(*) FROM models WHERE id=$1 AND kind='embedding'", first.String("id")).Scan(&modelCount); err != nil || modelCount != 1 {
		t.Fatalf("embedding not retained in models: %d %v", modelCount, err)
	}
	in.Enabled = new(false)
	if _, err = s.saveKnowledgeModel(t.Context(), in); err != nil {
		t.Fatal(err)
	}
	assertEmbeddingBinding(t, s, book.String("id"), next.String("id"), 0)
	v := knowledgeModelInput{Kind: "vision", ModelID: "vision", BaseURL: "https://example.test/v1", APIKey: "vision-secret", Protocol: "openai_chat_completions", MaxOutputTokens: 8192, Enabled: new(true)}
	if _, err = s.saveKnowledgeModel(t.Context(), v); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = pool.QueryRow(t.Context(), "SELECT count(*) FROM knowledge_base_models").Scan(&count); err != nil || count != 1 {
		t.Fatalf("count %d %v", count, err)
	}
	if _, err = pool.Exec(t.Context(), `INSERT INTO knowledge_base_models(kind,model_id,base_url,api_key,protocol) VALUES('vision','duplicate','https://example.test','x','openai_chat_completions')`); err == nil {
		t.Fatal("third configuration allowed")
	}
	router := chi.NewRouter()
	s.registerModelConfig(router)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest("GET", "/kb-models", nil))
	if response.Code != 200 || strings.Contains(response.Body.String(), "secret") {
		t.Fatalf("list leaked secret: %s", response.Body.String())
	}
}

func TestKnowledgeModelMigrationPreservesEmbedding(t *testing.T) {
	pool, actor := kbTestPool(t)
	ctx := t.Context()
	older, newer := resource.ID(), resource.ID()
	for i, id := range []string{older, newer} {
		_, err := pool.Exec(ctx, `INSERT INTO models(id,ownership_type,owner_user_id,model_id,display_name,protocol,base_url,api_key,advanced_config,kind,provider,embedding_config,created_at)
 VALUES($1,'system',$2,$3,'Embedding','openai_embeddings','https://example.test/v1','secret','{}','embedding','passthrough','{"dimension":3}',now()+$4*interval '1 second')`, id, actor, id, i)
		if err != nil {
			t.Fatal(err)
		}
	}
	s := NewService(resource.NewStore(pool), nil)
	book, err := s.CreateUserKB(ctx, actor, resource.Object{"name": "migration"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "UPDATE knowledge_bases SET embedding_model_id=$2,embedding_dimension=3 WHERE id=$1", book.String("id"), older); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, "DROP TABLE knowledge_base_models"); err != nil {
		t.Fatal(err)
	}
	migration, err := os.ReadFile("../../migrations/000065_kb_models.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, string(migration)); err != nil {
		t.Fatal(err)
	}
	var visionCount int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM knowledge_base_models").Scan(&visionCount); err != nil || visionCount != 0 {
		t.Fatalf("migration copied embedding into vision table: %d %v", visionCount, err)
	}
	configured, err := s.ConfiguredModel(ctx, "embedding")
	if err != nil || configured.ID != newer || configured.APIKey != "secret" {
		t.Fatalf("migration chose wrong model: %s %v", configured.ID, err)
	}
	assertEmbeddingBinding(t, s, book.String("id"), older, 3)
	if err = s.SyncEmbeddingModels(ctx); err != nil {
		t.Fatal(err)
	}
	assertEmbeddingBinding(t, s, book.String("id"), older, 3)
	var count int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM models WHERE id IN ($1,$2)", older, newer).Scan(&count); err != nil || count != 2 {
		t.Fatalf("legacy models lost: %d %v", count, err)
	}
}
