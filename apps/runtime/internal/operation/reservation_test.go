// [INPUT]: 依赖持久操作服务、可控执行和观察连接取消。
// [OUTPUT]: 验证预算随执行结束释放，重复观察者不占用执行预算。
// [POS]: 大正文任务的预算所有权回归，观察端退出不能提前回收名额。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package operation

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestReservationOutlivesWaiterAndReleasesOnce(t *testing.T) {
	s, request := fixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	started, finish := make(chan struct{}), make(chan struct{})
	var releases, duplicateReleases atomic.Int32
	waiting := make(chan error, 1)
	go func() {
		_, err := s.ExecuteReserved(ctx, request, func(context.Context, *Attempt) (any, error) {
			close(started)
			<-finish
			return map[string]any{"ok": true}, nil
		}, func() { releases.Add(1) })
		waiting <- err
	}()
	<-started
	cancel()
	<-waiting
	if releases.Load() != 0 {
		t.Fatal("disconnected waiter released execution budget")
	}
	duplicate, stop := context.WithCancel(context.Background())
	defer stop()
	done := make(chan error, 1)
	go func() {
		_, err := s.ExecuteReserved(duplicate, request, func(context.Context, *Attempt) (any, error) { t.Error("duplicate executed"); return nil, nil }, func() { duplicateReleases.Add(1) })
		done <- err
	}()
	deadline := time.Now().Add(time.Second)
	for duplicateReleases.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if duplicateReleases.Load() != 1 || releases.Load() != 0 {
		t.Fatal("duplicate did not release only its own reservation")
	}
	close(finish)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(time.Second)
	for releases.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if releases.Load() != 1 {
		t.Fatal("execution reservation was not released exactly once")
	}
}
