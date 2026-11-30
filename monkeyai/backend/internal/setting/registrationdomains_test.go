package setting

import (
	"context"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

type domainTestStore struct {
	*memoryStore
	domains  []string
	disabled bool
	writes   int
}

func (s *domainTestStore) PatchRegistrationDomains(_ context.Context, d []string, _ string) error {
	if s.disabled {
		return errRegistrationDisabled
	}
	s.writes++
	s.domains = d
	return nil
}
func TestRegistrationDomainPatch(t *testing.T) {
	store := &domainTestStore{memoryStore: &memoryStore{}}
	router := chi.NewRouter()
	NewService(store).RegisterAdmin(router)
	patch := func(body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("PATCH", "/settings/authentication", strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("状态码 %d，期望 %d: %s", w.Code, want, w.Body.String())
		}
		return w.Body.String()
	}
	const key = "email_code_auto_registration_domains"
	data := func(v any) string { b, _ := json.Marshal(map[string]any{key: v}); return string(b) }
	patch(data([]string{" example.COM ", "example.com"}), 200)
	if !slices.Equal(store.domains, []string{"example.com"}) {
		t.Fatal(store.domains)
	}
	if !strings.Contains(patch(data([]string{"ok.com", "bad@domain.com"}), 400), `"line":2`) {
		t.Fatal("未标出错误的条目")
	}
	for _, body := range []string{"{}", data(nil), data("example.com"), data([]string{}) + "{}", `{"email_code_auto_registration_domains":[],"password_enabled":false}`} {
		patch(body, 400)
	}
	if store.writes != 1 {
		t.Fatal("无效请求修改了名单")
	}
	store.disabled = true
	patch(data([]string{}), 409)
	if store.writes != 1 {
		t.Fatal("关闭后不应写入")
	}
	store.disabled = false
	patch(data([]string{}), 200)
	if store.domains == nil || len(store.domains) != 0 {
		t.Fatal("无法清空")
	}
}
func TestRegistrationDomainsVisibility(t *testing.T) {
	svc := NewService(&memoryStore{records: map[string]Record{"authentication": {Key: "authentication", Value: json.RawMessage(`{"email_code_auto_registration_domains":["private.example"],"oauth_connections":[{"client_secret":"private-token"}]}`)}}})
	cfg, err := svc.AgentConfig(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	public := string(cfg.Settings["authentication"])
	if strings.Contains(public, "private") || strings.Contains(public, "registration_domains") {
		t.Fatal(public)
	}
	rows, err := svc.AdminList(t.Context())
	if err != nil || len(rows) != 1 || !strings.Contains(string(rows[0].Value), "private.example") || strings.Contains(string(rows[0].Value), "private-token") {
		t.Fatal(rows, err)
	}
}
