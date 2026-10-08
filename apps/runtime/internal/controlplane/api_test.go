package controlplane

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestFetchRetriesOnceWithAReplacementTokenAfter401(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "Bearer new" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	token := "old"
	api := New(server.URL, func(context.Context) (string, error) { return token, nil })
	rejected := 0
	api.Rejected = func(_ context.Context, bad string) (string, error) {
		rejected++
		if bad != "old" {
			t.Fatalf("rejected token %q", bad)
		}
		token = "new"
		return "new", nil
	}
	response, err := api.Fetch(context.Background(), "/api/v1/models", RequestOptions{})
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if requests.Load() != 2 || rejected != 1 {
		t.Fatalf("requests %d, rejected %d", requests.Load(), rejected)
	}
	// 换不到新的：401 原样报出，不再重发
	token = "old"
	api.Rejected = func(context.Context, string) (string, error) { return "", nil }
	_, err = api.Fetch(context.Background(), "/api/v1/models", RequestOptions{})
	var apiErr *Error
	if err == nil || !asError(err, &apiErr) || apiErr.Status != 401 {
		t.Fatalf("expected a 401 error, got %v", err)
	}
	if requests.Load() != 3 {
		t.Fatalf("requests %d", requests.Load())
	}
}

func asError(err error, target **Error) bool {
	e, ok := err.(*Error)
	if ok {
		*target = e
	}
	return ok
}
