package setting

import (
	"context"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"net/http/httptest"
	"strings"
	"testing"
)

type clientPolicyStore struct {
	memoryStore
	calls int
}

func (m *clientPolicyStore) PatchClientAccess(_ context.Context, id string, enabled bool, _ string) (json.RawMessage, error) {
	m.calls++
	return json.Marshal(map[string]any{clientAccessKey: map[string]bool{id: enabled}, "oauth_connections": []any{map[string]string{"client_secret": "test-secret"}}})
}
func TestClientLoginPolicyHTTP(t *testing.T) {
	store := &clientPolicyStore{}
	s := NewService(store)
	r := chi.NewRouter()
	s.RegisterAdmin(r)
	request := func(method, body string, want int) map[string]bool {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(method, "/settings/client_access_policy", strings.NewReader(body)))
		if w.Code != want || strings.Contains(w.Body.String(), "test-secret") {
			t.Fatal(w.Code, w.Body.String())
		}
		if want != 200 {
			return nil
		}
		var v struct{ Clients map[string]bool }
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil || len(v.Clients) != 4 {
			t.Fatal(v, err)
		}
		return v.Clients
	}
	for _, v := range request("GET", "", 200) {
		if !v {
			t.Fatal("缺省应允许")
		}
	}
	for _, bad := range []string{`{}`, `{"client_id":"unknown","enabled":false}`, `{"client_id":"monkeyai-web","enabled":null}`, `{"client_id":"monkeyai-web","enabled":false,"unexpected":true}`} {
		request("PATCH", bad, 400)
	}
	p := request("PATCH", `{"client_id":"monkeyai-mobile","enabled":false}`, 200)
	if store.calls != 1 || p["monkeyai-mobile"] || !p["monkeyai-web"] {
		t.Fatal(p, store.calls)
	}
}
