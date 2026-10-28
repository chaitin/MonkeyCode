// [INPUT]: 依赖真实 HTTP 服务、前置条件信号和可取消请求。
// [OUTPUT]: 验证业务等待不阻塞握手；等待和后续认证均受 Stop 取消，不发出业务请求。
// [POS]: 控制面启动依赖回归；不把正常权限拒绝转成自动重试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestRequestsWaitForReadinessWithoutBlockingOriginalClient(t *testing.T) {
	var requests, tokens atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()
	original := New(server.URL, func(context.Context) (string, error) { tokens.Add(1); return "test-token", nil })
	defer original.Stop()
	ready := make(chan struct{})
	api := original.AfterReady(ready)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer cancel()
	if _, err := api.Fetch(ctx, "/api/v1/api-keys", RequestOptions{Method: "POST"}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("readiness did not respect the caller deadline", err)
	}
	if requests.Load() != 0 || tokens.Load() != 0 {
		t.Fatal("sent a request or acquired a token before readiness")
	}
	if err := original.Request(t.Context(), "/handshake", "GET", nil, nil); err != nil {
		t.Fatal("original client blocked its own prerequisite", err)
	}
	close(ready)
	if err := api.Request(t.Context(), "/api/v1/api-keys", "POST", nil, nil); err != nil || requests.Load() != 2 {
		t.Fatal("request did not resume after readiness", err)
	}
}

func TestStopCancelsReadinessWait(t *testing.T) {
	original := New("http://unused.invalid", func(context.Context) (string, error) {
		t.Error("token acquired before readiness")
		return "", nil
	})
	defer original.Stop()
	api := original.AfterReady(make(chan struct{}))
	completed := make(chan error, 1)
	go func() { _, err := api.Fetch(t.Context(), "/api/v1/models", RequestOptions{}); completed <- err }()
	original.Stop()
	select {
	case err := <-completed:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("stopped client left a request waiting for readiness")
	}
}

func TestReadinessThenStopCancelsToken(t *testing.T) {
	entered := make(chan struct{})
	original := New("http://unused.invalid", func(ctx context.Context) (string, error) {
		close(entered)
		<-ctx.Done()
		return "", ctx.Err()
	})
	defer original.Stop()
	ready := make(chan struct{})
	api := original.AfterReady(ready)
	close(ready)
	completed := make(chan error, 1)
	go func() { _, err := api.Fetch(t.Context(), "/api/v1/models", RequestOptions{}); completed <- err }()
	waitLifecycleSignal(t, entered)
	original.Stop()
	waitLifecycleFailure(t, completed)
}

func TestReadinessDoesNotRetryPermissionFailures(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"code":"permission_denied"}}`))
	}))
	defer server.Close()
	ready := make(chan struct{})
	close(ready)
	api := New(server.URL, func(context.Context) (string, error) { return "test-token", nil }).AfterReady(ready)
	defer api.Stop()
	err := api.Request(t.Context(), "/api/v1/api-keys", "POST", nil, nil)
	if !IsStatus(err, http.StatusForbidden) || requests.Load() != 1 {
		t.Fatal("ordinary 403 must remain a permission failure", err, requests.Load())
	}
}
