/**
 * [INPUT]: 依赖 ConfigSync、可控的资源同步屏障与本机控制面 HTTP 替身。
 * [OUTPUT]: 验证目录刷新共享与独立取消。退出时中止等待设备证明的目录读取，并用当前账号撤销已保存的密钥。
 * [POS]: 配置刷新等待的生命周期回归；覆盖新建会话资源重试的截止时间边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	gosync "sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

type blockedCatalogRefresh struct {
	started chan context.Context
	release chan struct{}
	once    gosync.Once
	calls   atomic.Int32
}

func TestLogoutRevokesKnownKeyWhileCatalogAwaitsDeviceProof(t *testing.T) {
	var deleted atomic.Int32
	reading := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/api/auth/v1/branding" {
			close(reading)
			<-r.Context().Done()
			return
		}
		if r.Method == http.MethodDelete && r.URL.Path == "/api/v1/api-keys/old-key" && r.Header.Get("Authorization") == "Bearer owner" {
			deleted.Add(1)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusForbidden)
	}))
	t.Cleanup(server.Close)
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "owner", nil }).AfterReady(make(chan struct{}))
	keys := &staticKeys{key: &identity.GatewayKey{ID: "old-key"}}
	config := New(Options{API: api, Keys: keys})
	done := config.RequestRefresh(t.Context())
	loggedOut := make(chan struct{})
	go func() {
		defer close(loggedOut)
		select {
		case <-reading:
			config.RevokeKey(t.Context())
		case <-t.Context().Done():
		}
	}()
	t.Cleanup(func() { config.Stop(); <-loggedOut })
	select {
	case <-loggedOut:
	case <-time.After(2 * time.Second):
		t.Fatal("logout waited for device proof")
	}
	<-done
	if keys.Key() != nil || deleted.Load() != 1 {
		t.Fatal("logout did not revoke the saved account key")
	}
}

func (r *blockedCatalogRefresh) RefreshAll(ctx context.Context) error {
	r.calls.Add(1)
	r.started <- ctx
	<-r.release
	return nil
}

func (r *blockedCatalogRefresh) Stop() { r.once.Do(func() { close(r.release) }) }

func blockedConfigRefresh(t *testing.T) (*ConfigSync, *blockedCatalogRefresh) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	t.Cleanup(server.Close)
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "fixture", nil })
	resources := &blockedCatalogRefresh{started: make(chan context.Context, 2), release: make(chan struct{})}
	c := New(Options{API: api, Resources: resources})
	t.Cleanup(func() {
		c.mu.Lock()
		done := c.running
		c.mu.Unlock()
		c.Stop()
		if done != nil {
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Error("shared refresh did not stop")
			}
		}
	})
	return c, resources
}

func TestConfigRefreshCancellationKeepsSharedRefresh(t *testing.T) {
	for _, owner := range []bool{true, false} {
		t.Run(map[bool]string{true: "owner", false: "waiter"}[owner], func(t *testing.T) {
			c, resources := blockedConfigRefresh(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			first := context.Background()
			if owner {
				first = ctx
			}
			leader := make(chan error, 1)
			go func() { leader <- c.Refresh(first) }()
			var shared context.Context
			select {
			case shared = <-resources.started:
			case <-time.After(3 * time.Second):
				t.Fatal("shared refresh did not start")
			}
			waiting := leader
			if !owner {
				waiting = make(chan error, 1)
				go func() { waiting <- c.Refresh(ctx) }()
			}
			cancel()
			select {
			case err := <-waiting:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancelled refresh wait returned %v", err)
				}
			case <-time.After(time.Second):
				t.Fatal("cancelled caller remained blocked by the shared refresh")
			}
			if shared.Err() != nil || resources.calls.Load() != 1 {
				t.Fatalf("caller cancellation must not cancel or duplicate shared work: err=%v calls=%d", shared.Err(), resources.calls.Load())
			}
			resources.Stop()
			if !owner {
				select {
				case err := <-leader:
					if err != nil {
						t.Fatal(err)
					}
				case <-time.After(3 * time.Second):
					t.Fatal("uncancelled caller did not receive the shared result")
				}
			}
		})
	}
}

func TestConfigRefreshRejectsCancelledCallerBeforeWork(t *testing.T) {
	c, resources := blockedConfigRefresh(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	result := make(chan error, 1)
	go func() { result <- c.Refresh(ctx) }()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) || resources.calls.Load() != 0 {
			t.Fatalf("cancelled caller must not start refresh: err=%v calls=%d", err, resources.calls.Load())
		}
	case <-time.After(time.Second):
		t.Fatal("cancelled caller started a blocking refresh")
	}
}
