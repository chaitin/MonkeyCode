// [INPUT]: 依赖真实交互存储、临时目录和可控持久化故障。
// [OUTPUT]: 验证答案转义预算、唯一首答、版本隔离与磁盘失败边界。
// [POS]: 审批受理的存储回归；先写入，再允许业务副作用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
)

func TestInteractionAnswerBudgetCountsPersistedEscapes(t *testing.T) {
	exact := json.RawMessage(`"` + strings.Repeat("a", InteractionAnswerMaxBytes-2) + `"`)
	if err := ValidateInteractionResponse(exact); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []json.RawMessage{
		json.RawMessage(`"` + strings.Repeat("a", InteractionAnswerMaxBytes-1) + `"`),
		json.RawMessage(`"` + strings.Repeat("<", 22_000) + `"`),
		json.RawMessage(`"` + strings.Repeat("\u2028", 22_000) + `"`),
	} {
		if err := ValidateInteractionResponse(raw); !errors.Is(err, ErrInteractionAnswerTooLarge) {
			t.Fatalf("oversized answer accepted: %v", err)
		}
	}
}

func TestInteractionClaimHasOneDurableWinner(t *testing.T) {
	root := t.TempDir()
	store := NewInteractions(root)
	entry, err := store.Begin("session", "request", "permission")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	winners := make(chan string, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id := uuid.NewString()
			_, claimed, err := store.Claim("session", entry.Version, "request", id, json.RawMessage(`{"approved":true,"remember":false}`))
			if err != nil && !errors.Is(err, ErrInteractionResolved) {
				t.Error(err)
			}
			if claimed {
				winners <- id
			}
		}()
	}
	wg.Wait()
	close(winners)
	var ids []string
	for id := range winners {
		ids = append(ids, id)
	}
	if len(ids) != 1 {
		t.Fatalf("winners: %v", ids)
	}
	loaded, err := NewInteractions(root).Get("session", entry.Version)
	if err != nil || loaded.AnswerID != ids[0] || loaded.State != "answering" {
		t.Fatalf("not durable: %+v %v", loaded, err)
	}
	if _, claimed, err := store.Claim("session", entry.Version, "request", ids[0], loaded.Response); err != nil || claimed {
		t.Fatalf("same answer replayed: %v %v", claimed, err)
	}
	if _, _, err := store.Claim("session", entry.Version, "request", ids[0], json.RawMessage(`{"approved":false}`)); !errors.Is(err, ErrInteractionConflict) {
		t.Fatalf("changed answer: %v", err)
	}
	if _, err := store.Finish("session", entry.Version, ids[0], "resolved"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Finish("session", entry.Version, ids[0], "outcome_unknown"); err != nil {
		t.Fatal(err)
	}
	result, _ := store.Get("session", entry.Version)
	if result.State != "resolved" {
		t.Fatal("late finish downgraded the accepted result")
	}
}

func TestInteractionVersionsAndCancellationAreIndependent(t *testing.T) {
	store := NewInteractions(t.TempDir())
	first, err := store.Begin("session", "same-request", "question")
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.Begin("session", "same-request", "question")
	if err != nil || first.Version == second.Version {
		t.Fatal("new interaction reused an old version")
	}
	if err := store.Cancel("session", first.Version); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.Claim("session", first.Version, "same-request", uuid.NewString(), json.RawMessage(`{"cancelled":true}`)); !errors.Is(err, ErrInteractionResolved) {
		t.Fatal(err)
	}
	if _, claimed, err := store.Claim("session", second.Version, "same-request", uuid.NewString(), json.RawMessage(`{"cancelled":true}`)); err != nil || !claimed {
		t.Fatalf("new version rejected: %v %v", claimed, err)
	}
	if _, err := store.Get("../other", first.Version); err == nil {
		t.Fatal("invalid session path accepted")
	}
}

func TestInteractionWriteFailureKeepsTheRequestUnanswered(t *testing.T) {
	store := NewInteractions(t.TempDir())
	entry, err := store.Begin("session", "request", "permission")
	if err != nil {
		t.Fatal(err)
	}
	store.write = func(string, []byte) error { return errors.New("disk full") }
	if _, claimed, err := store.Claim("session", entry.Version, "request", uuid.NewString(), json.RawMessage(`{"approved":true}`)); err == nil || claimed {
		t.Fatal("failed commit claimed the answer")
	}
	current, err := store.Get("session", entry.Version)
	if err != nil || current.State != "pending" || current.AnswerID != "" {
		t.Fatalf("pending request changed: %+v %v", current, err)
	}
	path, _ := store.path("session", entry.Version)
	if err := os.WriteFile(path, []byte("broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get("session", entry.Version); err == nil {
		t.Fatal("corrupt answer was treated as absent")
	}
}
