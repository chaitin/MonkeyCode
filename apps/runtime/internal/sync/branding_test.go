package sync

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
)

func TestBrandingUpdatesIndependentlyAndRetainsLastValidIdentity(t *testing.T) {
	var state atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if state.Load() == 2 {
			http.Error(w, "private failure", 503)
			return
		}
		name := "旧名字"
		if state.Load() == 1 {
			name = "新名字"
		}
		_ = json.NewEncoder(w).Encode(controlplane.Branding{ProductName: name, WorkspaceName: "团队"})
	}))
	defer server.Close()
	api := controlplane.New(server.URL, nil)
	c := New(Options{API: api})
	defer c.Stop()
	changes := 0
	c.OnChanged = func() { changes++ }
	c.RefreshBranding(context.Background())
	if got := c.Branding(); got == nil || got.ProductName != "旧名字" || changes != 1 {
		t.Fatalf("initial identity: %+v changes=%d", got, changes)
	}
	copy := c.Branding()
	copy.ProductName = "mutated"
	c.RefreshBranding(context.Background())
	if c.Branding().ProductName != "旧名字" || changes != 1 {
		t.Fatal("same branding changed or caller mutated the cache")
	}
	state.Store(1)
	c.RefreshBranding(context.Background())
	if c.Branding().ProductName != "新名字" || changes != 2 {
		t.Fatal("branding change was tied to model catalog version")
	}
	state.Store(2)
	c.RefreshBranding(context.Background())
	if c.Branding().ProductName != "新名字" || changes != 2 {
		t.Fatal("failed refresh erased valid identity")
	}
	other := New(Options{API: api})
	if other.Branding() != nil {
		t.Fatal("identity leaked across runtimes")
	}
}

func TestBrandingInflightRequestJoinsAndStopsWithRuntime(t *testing.T) {
	started := make(chan struct{}, 1)
	var calls, changes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		started <- struct{}{}
		<-r.Context().Done()
	}))
	defer server.Close()
	c := New(Options{API: controlplane.New(server.URL, nil)})
	defer c.Stop()
	c.OnChanged = func() { changes.Add(1) }
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); c.RefreshBranding(ctx) }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("branding request not started")
	}
	joined, stop := context.WithCancel(ctx)
	stop()
	c.RefreshBranding(joined)
	if calls.Load() != 1 {
		t.Fatal("concurrent refresh started duplicate HTTP request")
	}
	c.Stop()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("shutdown did not cancel branding request")
	}
	if c.Branding() != nil || changes.Load() != 0 {
		t.Fatal("shutdown published a stale identity")
	}
}
