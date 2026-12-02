package kb

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestConcurrencyConfigBounds(t *testing.T) {
	for _, n := range []int{-1, 0, 1, 20, 21} {
		for _, config := range []concurrencyConfig{{n, 1}, {1, n}} {
			if (config.validate() == nil) != (n >= 1 && n <= 20) {
				t.Fatalf("invalid result: %+v", config)
			}
		}
	}
}

func TestConcurrencyConfigRejectsInvalidRequests(t *testing.T) {
	r := chi.NewRouter()
	new(Service).registerConcurrencyConfig(r)
	for _, body := range []string{`{}`, `{"learning_concurrency":1}`, `{"learning_concurrency":1.5,"image_concurrency":1}`, `{"learning_concurrency":21,"image_concurrency":1}`, `{"learning_concurrency":1,"image_concurrency":21}`, `{"learning_concurrency":null,"image_concurrency":1}`} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("PUT", "/kb-concurrency", strings.NewReader(body)))
		if w.Code != 400 {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
}

func TestConcurrencyConfigPersistenceAndAdmission(t *testing.T) {
	pool, actor := kbTestPool(t)
	s, _, _ := seedLearningKB(t, pool, actor, OperationLearn, "pending")
	q := sqlc.New(pool)
	config, err := readConcurrency(t.Context(), q)
	if err != nil || config != (concurrencyConfig{1, 1}) {
		t.Fatalf("default %+v %v", config, err)
	}
	for _, config := range []concurrencyConfig{{20, 20}, {1, 1}} {
		raw, _ := json.Marshal(config)
		if err := q.SaveKnowledgeConcurrency(t.Context(), sqlc.SaveKnowledgeConcurrencyParams{Value: raw, Actor: &actor}); err != nil {
			t.Fatal(err)
		}
		got, err := readConcurrency(t.Context(), q)
		if err != nil || got != config {
			t.Fatalf("saved %+v %v", got, err)
		}
		image, err := s.visionConcurrency(t.Context())
		if err != nil || image != config.Image {
			t.Fatalf("image %d %v", image, err)
		}
	}
	worker := resource.ID()
	if _, err = q.ClaimKbLearningJob(t.Context(), &worker); err != nil {
		t.Fatal(err)
	}
	// A second pending job must remain queued while the first lease is active.
	_, _, _ = seedLearningKB(t, pool, actor, OperationLearn, "pending")
	if worked, err := s.runLearningJob(t.Context()); err != nil || worked {
		t.Fatalf("limit ignored: %v %v", worked, err)
	}
}

func TestRestudyRetainsConcurrencyUntilOldExecutionExits(t *testing.T) {
	pool, actor := kbTestPool(t)
	s, _, docID := seedLearningKB(t, pool, actor, OperationLearn, "pending")
	// Use the document job path exercised by restudy.
	if _, err := pool.Exec(t.Context(), `UPDATE knowledge_base_learning_jobs SET document_id=$1`, docID); err != nil {
		t.Fatal(err)
	}
	started, release := make(chan struct{}), make(chan struct{})
	var unblock sync.Once
	defer unblock.Do(func() { close(release) })
	s.models = callbackEmbedder(func(ctx context.Context, _, _ string) (model.EmbeddingResult, error) {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
			return model.EmbeddingResult{}, ctx.Err()
		}
		return model.EmbeddingResult{Vector: []float64{1, 2, 3}}, nil
	})
	done := make(chan error, 1)
	go func() { _, err := s.runLearningJob(t.Context()); done <- err }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("job stopped before embedding: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("embedding did not start")
	}
	if _, err := s.RestudyDocument(t.Context(), docID); err != nil {
		t.Fatal(err)
	}
	// A different service models another instance: local semaphores are insufficient.
	other := NewService(resource.NewStore(pool), nil)
	if worked, err := other.runLearningJob(t.Context()); err != nil || worked {
		t.Fatalf("canceled execution lost its slot: %v %v", worked, err)
	}
	unblock.Do(func() { close(release) })
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("old execution did not finish")
	}
	active, err := sqlc.New(pool).CountRunningKnowledgeJobs(t.Context())
	if err != nil || active != 0 {
		t.Fatalf("slot leaked: %d %v", active, err)
	}
	other.models = callbackEmbedder(func(context.Context, string, string) (model.EmbeddingResult, error) {
		return model.EmbeddingResult{Vector: []float64{1, 2, 3}}, nil
	})
	if worked, err := other.runLearningJob(t.Context()); err != nil || !worked {
		t.Fatalf("replacement did not run: %v %v", worked, err)
	}
}
