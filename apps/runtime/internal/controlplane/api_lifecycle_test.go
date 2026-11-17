// [INPUT]: 依赖 API、真实 HTTP 服务与认证/正文关闭的可控屏障。
// [OUTPUT]: 验证 Stop 取消认证、阻断 401 恢复并记录取消原因，保持重试和响应体生命周期。
// [POS]: 控制面认证与请求取消的并发回归测试；不以 sleep 协调执行顺序。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type lifecycleTransport func(*http.Request) (*http.Response, error)

func (f lifecycleTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type lifecycleCloseBarrier struct {
	io.ReadCloser
	entered chan struct{}
	resume  chan struct{}
}

func (b *lifecycleCloseBarrier) Close() error {
	err := b.ReadCloser.Close()
	close(b.entered)
	<-b.resume
	return err
}

func waitLifecycleSignal(t *testing.T, signal <-chan struct{}) {
	t.Helper()
	select {
	case <-signal:
	case <-time.After(3 * time.Second):
		t.Fatal("lifecycle barrier timed out")
	}
}

func waitLifecycleFailure(t *testing.T, done <-chan error) {
	t.Helper()
	select {
	case err := <-done:
		var failure *Error
		if !errors.As(err, &failure) || failure.Status != 0 || !strings.Contains(failure.Message, "network request failed") || !strings.Contains(failure.Detail, "reason=canceled") || strings.Contains(failure.Message+failure.Detail, "SECRET") {
			t.Fatalf("expected sanitized cancellation failure, got %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Fetch did not return after cancellation")
	}
}

func TestFetchStopDuringBlockedToken(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	entered := make(chan struct{})
	api := New(server.URL, func(ctx context.Context) (string, error) {
		close(entered)
		<-ctx.Done()
		return "", errors.New("SECRET token cancellation details")
	})
	defer api.Stop()
	done := make(chan error, 1)
	go func() {
		response, err := api.Fetch(context.Background(), "/api/v1/models", RequestOptions{})
		if response != nil {
			response.Body.Close()
		}
		done <- err
	}()
	waitLifecycleSignal(t, entered)
	api.Stop()
	waitLifecycleFailure(t, done)
	if requests.Load() != 0 {
		t.Fatalf("Stop during token sent %d HTTP requests", requests.Load())
	}
}

func TestFetchStopAfter401BeforeRejected(t *testing.T) {
	var requests, rejected atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":{"message":"SECRET server body"}}`)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "old", nil })
	defer api.Stop()
	api.Rejected = func(context.Context, string) (string, error) {
		rejected.Add(1)
		return "new", nil
	}
	entered, resume := make(chan struct{}), make(chan struct{})
	defer close(resume)
	api.client.Transport = lifecycleTransport(func(r *http.Request) (*http.Response, error) {
		response, err := http.DefaultTransport.RoundTrip(r)
		if err == nil {
			response.Body = &lifecycleCloseBarrier{ReadCloser: response.Body, entered: entered, resume: resume}
		}
		return response, err
	})
	done := make(chan error, 1)
	go func() {
		_, err := api.Fetch(context.Background(), "/api/v1/models", RequestOptions{})
		done <- err
	}()
	waitLifecycleSignal(t, entered)
	api.Stop()
	// 释放 Close 屏障后才允许 Fetch 进入恢复分支。
	resume <- struct{}{}
	waitLifecycleFailure(t, done)
	if requests.Load() != 1 || rejected.Load() != 0 {
		t.Fatalf("requests %d, rejected %d", requests.Load(), rejected.Load())
	}
}

func TestFetchStopDuringRejected(t *testing.T) {
	for _, callbackError := range []bool{false, true} {
		t.Run(map[bool]string{false: "replacement_token", true: "callback_error"}[callbackError], func(t *testing.T) {
			var requests, rejected atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = io.WriteString(w, `{"error":{"message":"SECRET server body"}}`)
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "old", nil })
			defer api.Stop()
			entered := make(chan struct{})
			api.Rejected = func(ctx context.Context, token string) (string, error) {
				rejected.Add(1)
				if token != "old" || ctx.Err() != nil {
					t.Errorf("invalid recovery context or token: %v", ctx.Err())
				}
				close(entered)
				<-ctx.Done()
				if callbackError {
					return "", errors.New("SECRET recovery cancellation details")
				}
				return "new", nil
			}
			done := make(chan error, 1)
			go func() {
				_, err := api.Fetch(context.Background(), "/api/v1/models", RequestOptions{})
				done <- err
			}()
			waitLifecycleSignal(t, entered)
			api.Stop()
			waitLifecycleFailure(t, done)
			if requests.Load() != 1 || rejected.Load() != 1 {
				t.Fatalf("requests %d, rejected %d", requests.Load(), rejected.Load())
			}
		})
	}
}

func TestFetchRenewalPreservesResponseLifecycle(t *testing.T) {
	for _, finish := range []string{"close", "stop", "timeout"} {
		t.Run(finish, func(t *testing.T) {
			var requests, rejected atomic.Int32
			var renewed atomic.Bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if r.Header.Get("Authorization") != "Bearer new" {
					w.WriteHeader(http.StatusUnauthorized)
					_, _ = io.WriteString(w, `{"error":{"message":"SECRET server body"}}`)
					return
				}
				_, _ = io.WriteString(w, "ok")
			}))
			defer server.Close()
			api := New(server.URL, func(ctx context.Context) (string, error) {
				if ctx.Err() != nil {
					t.Errorf("token context already canceled: %v", ctx.Err())
				}
				if renewed.Load() {
					return "new", nil
				}
				return "old", nil
			})
			defer api.Stop()
			contexts := make(chan context.Context, 2)
			api.client.Transport = lifecycleTransport(func(r *http.Request) (*http.Response, error) {
				contexts <- r.Context()
				return http.DefaultTransport.RoundTrip(r)
			})
			api.Rejected = func(ctx context.Context, token string) (string, error) {
				rejected.Add(1)
				if ctx.Err() != nil || token != "old" {
					t.Errorf("recovery canceled by 401 Body.Close: %v", ctx.Err())
				}
				renewed.Store(true)
				return "new", nil
			}
			timeout := 10 * time.Second
			if finish == "timeout" {
				timeout = time.Second
			}
			response, err := api.Fetch(context.Background(), "/api/v1/models", RequestOptions{Timeout: timeout})
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			firstCtx, responseCtx := <-contexts, <-contexts
			if firstCtx.Err() == nil || responseCtx.Err() != nil || requests.Load() != 2 || rejected.Load() != 1 {
				t.Fatalf("retry lifecycle: first %v, response %v, requests %d, rejected %d", firstCtx.Err(), responseCtx.Err(), requests.Load(), rejected.Load())
			}
			data, err := io.ReadAll(response.Body)
			if err != nil || string(data) != "ok" || responseCtx.Err() != nil {
				t.Fatalf("response canceled on Fetch return: %q, %v, %v", data, err, responseCtx.Err())
			}
			switch finish {
			case "close":
				response.Body.Close()
			case "stop":
				api.Stop()
			}
			waitLifecycleSignal(t, responseCtx.Done())
			if finish == "timeout" && !errors.Is(responseCtx.Err(), context.DeadlineExceeded) {
				t.Fatalf("expected request deadline, got %v", responseCtx.Err())
			}
		})
	}
}
