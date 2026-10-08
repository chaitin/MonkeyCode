package store

import (
	"testing"
)

// 改状态只写真正变了的字段：会话记录与管理器里的实例共享同一个对象，会话 id、cwd 这类不变的字段不被重写，
// 管理器在锁外（调引擎前后）读它们就不会与状态写入竞争。用 go test -race 跑才有意义。
func TestStateWritesLeaveUnchangedFieldsAlone(t *testing.T) {
	store, err := NewStore(t.TempDir(), func(string, error) {})
	if err != nil {
		t.Fatal(err)
	}
	const id = "11111111-1111-4111-8111-111111111111"
	if _, err := store.Create(&SessionInfo{ID: id, Cwd: "/work", Mode: "auto", Status: "idle", CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	live, err := store.Live(id)
	if err != nil || live == nil {
		t.Fatalf("live: %v %v", live, err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 200; i++ {
			status := "running"
			if i%2 == 1 {
				status = "idle"
			}
			if _, err := store.SetState(id, StatePatch{"status": status, "lastError": "x"}, false); err != nil {
				t.Error(err)
				return
			}
		}
	}()
	reads := 0
	for {
		select {
		case <-done:
			if live.ID != id || live.Cwd != "/work" || reads == 0 {
				t.Fatalf("unexpected record after the writes: %+v (reads %d)", live, reads)
			}
			return
		default:
			// 锁外读不变的字段，就像管理器调引擎前后取会话 id 那样
			if live.ID != id || live.Cwd != "/work" {
				t.Fatalf("an unchanged field changed: %q %q", live.ID, live.Cwd)
			}
			reads++
		}
	}
}
