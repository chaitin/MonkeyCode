// [INPUT]: 依赖并发请求、签名租约和受控交换回调。
// [OUTPUT]: 验证同连接串行、跨连接独立、取消回收以及过期断言拒绝。
// [POS]: 生产授权入口的并发回归；保证正常并行文件请求不会互相触发旧序号错误。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestExchangeSerializesOneConnectionWithoutBlockingOthers(t *testing.T) {
	f := fixture(t)
	encoded := f.assertion(t, f.auth)
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(unblock)
	var calls atomic.Int32
	exchange := func(_ context.Context, request LeaseRequest) (string, error) {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
		return Sign(f.update(request), f.key)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	results := make(chan error, 3)
	go func() { _, err := f.manager.Authorize(ctx, encoded, SessionRead, exchange); results <- err }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("first exchange did not start")
	}
	go func() { _, err := f.manager.Authorize(ctx, encoded, SessionRead, exchange); results <- err }()
	other := f.auth.clone()
	other.ConnectionID = uuid.NewString()
	otherAssertion := f.assertion(t, other)
	otherEntered := make(chan struct{})
	go func() {
		_, err := f.manager.Authorize(ctx, otherAssertion, SessionRead, func(_ context.Context, request LeaseRequest) (string, error) {
			close(otherEntered)
			return Sign(f.update(request), f.key)
		})
		results <- err
	}()
	select {
	case <-otherEntered:
	case <-ctx.Done():
		t.Fatal("one stalled connection blocked another")
	}
	if calls.Load() != 1 {
		t.Fatal("same connection exchanges overlapped")
	}
	unblock()
	for range 3 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if calls.Load() != 2 {
		t.Fatal("queued exchange did not complete")
	}
}

func TestParallelNewAccessAndRenewalDoNotInvalidateEachOther(t *testing.T) {
	f := fixture(t)
	f.apply(t, f.update(f.prepare(t)))
	encoded := f.assertion(t, f.auth)
	exchange := func(_ context.Context, request LeaseRequest) (string, error) { return Sign(f.update(request), f.key) }
	var done sync.WaitGroup
	results := make(chan error, 32)
	for i := 0; i < 32; i++ {
		done.Add(1)
		go func(i int) {
			defer done.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if i%2 == 0 {
				results <- f.manager.Refresh(ctx, f.auth.ConnectionID, exchange)
			} else {
				_, err := f.manager.Authorize(ctx, encoded, SessionRead, exchange)
				results <- err
			}
		}(i)
	}
	done.Wait()
	close(results)
	for err := range results {
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestCancelledExchangeCannotAdoptLateLeaseAndReturnsItsSlot(t *testing.T) {
	f := fixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	_, err := f.manager.Authorize(ctx, f.assertion(t, f.auth), SessionRead, func(_ context.Context, request LeaseRequest) (string, error) {
		cancel()
		return Sign(f.update(request), f.key)
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	f.manager.mu.Lock()
	pending, active := len(f.manager.pending), f.manager.activeCount()
	f.manager.mu.Unlock()
	if pending != 0 || active != 0 || len(f.manager.exchanges) != 0 {
		t.Fatal("cancelled exchange retained authority or request slots")
	}
}

func TestNewAccessRejectsExpiredAssertionUsingOnlySignedServerTime(t *testing.T) {
	f := fixture(t)
	assertion := Assertion{Type: AssertionType, Issuer: f.verifier.issuer, Audience: Audience, KeyID: "test-key", Auth: f.auth, ExpiresAt: f.clock.now().Add(time.Second).UTC().Format(time.RFC3339Nano)}
	request, err := f.manager.Prepare(f.signed(t, assertion))
	if err != nil {
		t.Fatal(err)
	}
	f.clock.advance(2 * time.Second)
	if _, err := f.manager.Apply(request.Nonce, f.signed(t, f.update(request))); !errors.Is(err, ErrLease) {
		t.Fatal("expired assertion obtained fresh access", err)
	}
}
