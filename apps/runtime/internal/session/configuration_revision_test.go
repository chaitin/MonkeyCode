// [INPUT]: 依赖真实会话存储和配置串行入口。
// [OUTPUT]: 验证并发相同版本只有一次写入，等待中取消不产生配置副作用。
// [POS]: 配置锁与版本条件的竞态回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestConcurrentConfigurationRevisionHasOneWinner(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	info, err := disk.Create(&store.SessionInfo{ID: "session", Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	info, err = disk.Live(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	s := newLiveSession(info, PhaseReady)
	m := &Manager{deps: Deps{Store: disk}, sessions: map[string]*LiveSession{info.ID: s}}
	var calls atomic.Int32
	var wait sync.WaitGroup
	errorsOut := make(chan error, 2)
	for range 2 {
		wait.Add(1)
		go func() {
			defer wait.Done()
			revision := uint64(0)
			errorsOut <- m.configureSession(context.Background(), s, true, &revision, func() error {
				calls.Add(1)
				_, err := disk.SetState(info.ID, store.StatePatch{"mode": "plan"}, false)
				return err
			})
		}()
	}
	wait.Wait()
	close(errorsOut)
	failed := 0
	for err := range errorsOut {
		if err != nil {
			failed++
		}
	}
	if calls.Load() != 1 || failed != 1 {
		t.Fatalf("writes=%d conflicts=%d", calls.Load(), failed)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := m.configureSession(ctx, s, true, nil, func() error { calls.Add(1); return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled request: %v", err)
	}
	if calls.Load() != 1 {
		t.Fatal("cancelled request changed configuration")
	}
}
