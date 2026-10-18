// [INPUT]: 依赖并发关闭、取消等待与可恢复的清理失败。
// [OUTPUT]: 验证回收只执行一次，失败可重试且等待取消不会放弃资源。
// [POS]: 平台生命周期故障回归，保护活动终端配额的释放依据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
)

func TestCloseWaitCancellationDoesNotDuplicateCleanup(t *testing.T) {
	var closer closeTracker
	var calls atomic.Int32
	finish := make(chan struct{})
	cleanup := func() error { calls.Add(1); <-finish; return nil }
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := closer.wait(ctx, cleanup); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := closer.wait(context.Background(), cleanup); err != nil {
				t.Error(err)
			}
		}()
	}
	close(finish)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("cleanup executed %d times", calls.Load())
	}
}

func TestCloseCanRetryUnconfirmedCleanup(t *testing.T) {
	var closer closeTracker
	calls := 0
	cleanup := func() error {
		calls++
		if calls == 1 {
			return ErrCleanup
		}
		return nil
	}
	if err := closer.wait(context.Background(), cleanup); !errors.Is(err, ErrCleanup) {
		t.Fatal(err)
	}
	if err := closer.wait(context.Background(), cleanup); err != nil {
		t.Fatal(err)
	}
	if err := closer.wait(context.Background(), cleanup); err != nil || calls != 2 {
		t.Fatalf("finished cleanup repeated: %d %v", calls, err)
	}
}
