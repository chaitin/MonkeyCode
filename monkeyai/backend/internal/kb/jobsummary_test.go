package kb

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"testing"
)

func TestIndexJobSummaryCountsCurrentFailedDocuments(t *testing.T) {
	pool, actor := kbTestPool(t)
	s, kbID, docID := seedLearningKB(t, pool, actor, OperationLearn, "failed")
	ctx := t.Context()
	if _, err := pool.Exec(ctx, `UPDATE knowledge_base_learning_jobs SET status='canceled' WHERE kb_id=$1`, kbID); err != nil {
		t.Fatal(err)
	}
	// Three historical attempts for one document must not appear as three failures.
	if _, err := pool.Exec(ctx, `INSERT INTO knowledge_base_learning_jobs(kb_id,document_id,operation,status)
SELECT $1::uuid,$2::uuid,'learn','failed' FROM generate_series(1,3)`, kbID, docID); err != nil {
		t.Fatal(err)
	}
	assertSummary := func(failed, pending, running int64) {
		t.Helper()
		item, err := s.Get(ctx, kbID)
		if err != nil {
			t.Fatal(err)
		}
		summary := item["index_job_summary"].(resource.Object)
		if objectInt64(summary["failed"]) != failed || objectInt64(summary["pending"]) != pending || objectInt64(summary["running"]) != running {
			t.Fatalf("summary=%v, want failed=%d pending=%d running=%d", summary, failed, pending, running)
		}
		var operationFailures int64
		for _, counts := range summary["by_operation"].(map[string]any) {
			operationFailures += objectInt64(counts.(map[string]any)["failed"])
		}
		if operationFailures != failed {
			t.Fatalf("operation failures=%d, total=%d", operationFailures, failed)
		}
	}
	assertSummary(1, 0, 0)
	var retryID string
	if err := pool.QueryRow(ctx, `INSERT INTO knowledge_base_learning_jobs(kb_id,document_id,operation,status)
VALUES($1,$2,'relearn','pending') RETURNING id::text`, kbID, docID).Scan(&retryID); err != nil {
		t.Fatal(err)
	}
	assertSummary(0, 1, 0)
	if _, err := pool.Exec(ctx, `UPDATE knowledge_base_learning_jobs SET status='running' WHERE id=$1`, retryID); err != nil {
		t.Fatal(err)
	}
	assertSummary(0, 0, 1)
	// Vector failure can leave a failed document with a succeeded job.
	if _, err := pool.Exec(ctx, `UPDATE knowledge_base_learning_jobs SET status='succeeded' WHERE id=$1`, retryID); err != nil {
		t.Fatal(err)
	}
	assertSummary(1, 0, 0)
	if _, err := pool.Exec(ctx, `UPDATE knowledge_base_documents SET status='learned' WHERE id=$1`, docID); err != nil {
		t.Fatal(err)
	}
	assertSummary(0, 0, 0)
	var history int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM knowledge_base_learning_jobs WHERE kb_id=$1 AND status='failed'`, kbID).Scan(&history); err != nil || history != 3 {
		t.Fatalf("history=%d err=%v", history, err)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM knowledge_base_documents WHERE id=$1`, docID); err != nil {
		t.Fatal(err)
	}
	assertSummary(0, 0, 0)
}
