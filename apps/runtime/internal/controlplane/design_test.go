// [INPUT]: 依赖设计资源 config 的校验与 base 归一化。
// [OUTPUT]: 验证 base 形态、快照组合、签发拒绝分类、缓存撤销及切换身份期间的刷新隔离。
// [POS]: 设计资源控制面配置的边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestValidateDesignConfig(t *testing.T) {
	valid := &DesignConfig{
		SchemaVersion: 1,
		PublisherID:   "pub",
		Respub:        &DesignRespubAccess{BaseURL: "https://hub.example.com/api/design"},
		MonkeyAI: DesignLocalAccess{
			BaseURL:   "https://demo.example.com/api/v1/design-resources",
			Available: true,
			Snapshot:  &DesignSnapshotRef{PublisherID: "pub", ReleaseID: "rel", SchemaVersion: 1, DigestSchema: "design-content-v1"},
		},
	}
	if err := validateDesignConfig(valid); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
	noRespub := *valid
	noRespub.Respub = nil
	if err := validateDesignConfig(&noRespub); err != nil {
		t.Fatalf("config without respub rejected: %v", err)
	}
	for name, mutate := range map[string]func(*DesignConfig){
		"schema":                func(c *DesignConfig) { c.SchemaVersion = 2 },
		"base_with_query":       func(c *DesignConfig) { c.MonkeyAI.BaseURL = "https://demo.example.com/api?x=1" },
		"base_without_path":     func(c *DesignConfig) { c.MonkeyAI.BaseURL = "https://demo.example.com" },
		"base_userinfo":         func(c *DesignConfig) { c.MonkeyAI.BaseURL = "https://u:p@demo.example.com/api" },
		"respub_bad":            func(c *DesignConfig) { c.Respub = &DesignRespubAccess{BaseURL: "ftp://hub/api"} },
		"available_no_snapshot": func(c *DesignConfig) { c.MonkeyAI.Snapshot = nil },
		"digest_schema":         func(c *DesignConfig) { c.MonkeyAI.Snapshot.DigestSchema = "other" },
	} {
		config := *valid
		config.MonkeyAI = valid.MonkeyAI
		if valid.MonkeyAI.Snapshot != nil {
			snapshot := *valid.MonkeyAI.Snapshot
			config.MonkeyAI.Snapshot = &snapshot
		}
		mutate(&config)
		if err := validateDesignConfig(&config); err == nil {
			t.Errorf("%s should be rejected", name)
		}
	}
}

func TestNormalizeDesignBase(t *testing.T) {
	cases := map[string]string{
		"https://hub.example.com/api/design/": "https://hub.example.com/api/design",
		"http://127.0.0.1:8080/api/v1/x":      "http://127.0.0.1:8080/api/v1/x",
	}
	for input, want := range cases {
		got, err := normalizeDesignBase(input)
		if err != nil {
			t.Fatalf("%s: %v", input, err)
		}
		if got != want {
			t.Fatalf("%s: got %s want %s", input, got, want)
		}
	}
	for _, input := range []string{"", "/api/design", "https://hub.example.com", "https://hub.example.com/", "https://u@hub/api", "https://hub/api?x=1", "https://hub/api#f"} {
		if _, err := normalizeDesignBase(input); err == nil {
			t.Errorf("%s should be rejected", input)
		}
	}
}

func TestDesignResourcesTokenUsesFixedPathWithoutConfig(t *testing.T) {
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		switch r.URL.Path {
		case "/api/v1/design-resources/token":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["machine_id"] != "machine-1" || body["target"] != "respub" {
				t.Errorf("unexpected token body %v", body)
			}
			if r.Header.Get("Authorization") != "Bearer oauth" {
				t.Errorf("token request must carry OAuth, got %q", r.Header.Get("Authorization"))
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"token": "short", "expires_at": time.Now().Add(time.Minute).UTC().Format(time.RFC3339)})
		default:
			// 服务端没有设计资源接口：token 仍必须可用。
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.Log = func(string) {}
	design := NewDesignResources(api, "machine-1")

	token, err := design.Token(context.Background(), "respub", false)
	if err != nil {
		t.Fatal(err)
	}
	if token.Token != "short" {
		t.Fatalf("unexpected token %+v", token)
	}
	// 再次申请直接命中缓存，不再发请求
	if _, err := design.Token(context.Background(), "respub", false); err != nil {
		t.Fatal(err)
	}
	if len(paths) != 1 || paths[0] != "POST /api/v1/design-resources/token" {
		t.Fatalf("token must not depend on config, got %v", paths)
	}
}

func TestDesignResourcesTokenIgnoresConfigBase(t *testing.T) {
	var tokenHost string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/design-resources/config" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"schema_version": 1,
				"respub":         nil,
				"monkeyai": map[string]any{
					"base_url":  "http://elsewhere.invalid/api/v1/design-resources",
					"available": false,
					"snapshot":  nil,
				},
			})
			return
		}
		tokenHost = r.Host
		_ = json.NewEncoder(w).Encode(map[string]string{"token": "short", "expires_at": time.Now().Add(time.Minute).UTC().Format(time.RFC3339)})
	}))
	defer server.Close()

	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.Log = func(string) {}
	design := NewDesignResources(api, "machine-1")
	if _, err := design.Token(context.Background(), "monkeyai-media", false); err != nil {
		t.Fatal(err)
	}
	if want := strings.TrimPrefix(server.URL, "http://"); tokenHost != want {
		t.Fatalf("token must go to the current server, got %q want %q", tokenHost, want)
	}
}

func TestDesignResourcesLogsTokenFlowWithoutToken(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"token": "super-secret-token", "expires_at": time.Now().Add(time.Minute).UTC().Format(time.RFC3339)})
	}))
	defer server.Close()

	var lines []string
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.Log = func(line string) { lines = append(lines, line) }
	design := NewDesignResources(api, "machine-1")

	if _, err := design.Token(context.Background(), "respub", false); err != nil {
		t.Fatal(err)
	}
	if _, err := design.Token(context.Background(), "respub", false); err != nil {
		t.Fatal(err)
	}

	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "token respub request started (cache miss)") {
		t.Fatalf("missing request start log: %v", lines)
	}
	if !strings.Contains(joined, "token respub issued") {
		t.Fatalf("missing issued log: %v", lines)
	}
	if !strings.Contains(joined, "token respub cache hit") {
		t.Fatalf("missing cache hit log: %v", lines)
	}
	// 请求体要能对上服务端看到的字段；token 本身任何一行都不能出现。
	if !strings.Contains(joined, `token respub request body {"machine_id":"machine-1","target":"respub"}`) {
		t.Fatalf("missing request body log: %v", lines)
	}
	if strings.Contains(joined, "super-secret-token") || strings.Contains(joined, "oauth") {
		t.Fatalf("token flow log leaked credentials: %v", lines)
	}
}

func TestDesignResourcesLogsTokenFailureBody(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"code":"unavailable","message":"对应签发配置缺失","data":null}`))
	}))
	defer server.Close()

	var lines []string
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.Log = func(line string) { lines = append(lines, line) }
	design := NewDesignResources(api, "machine-1")

	if _, err := design.Token(context.Background(), "respub", false); !errors.Is(err, ErrDesignUnavailable) {
		t.Fatalf("expected ErrDesignUnavailable, got %v", err)
	}
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, `token respub response body {"code":"unavailable","message":"对应签发配置缺失","data":null}`) {
		t.Fatalf("missing raw response body: %v", lines)
	}
	if !strings.Contains(joined, "token respub request failed after") {
		t.Fatalf("missing failure line: %v", lines)
	}
}

func TestDesignResourcesRejectsUnknownTargetAndUnauthorized(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/design-resources/config" {
			_ = json.NewEncoder(w).Encode(map[string]any{"schema_version": 1, "respub": nil, "monkeyai": map[string]any{"base_url": "http://" + r.Host + "/api/v1/design-resources", "available": false, "snapshot": nil}})
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.Log = func(string) {}
	design := NewDesignResources(api, "machine-1")
	if _, err := design.Token(context.Background(), "other", false); err == nil {
		t.Fatal("unknown target must be rejected")
	}
	if _, err := design.Token(context.Background(), "respub", false); !errors.Is(err, ErrDesignUnauthorized) {
		t.Fatalf("expected ErrDesignUnauthorized, got %v", err)
	}
}

func TestDesignResourcesCachesUnsupportedServer(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	api.Log = func(string) {}
	design := NewDesignResources(api, "machine-1")
	for i := 0; i < 3; i++ {
		if _, err := design.Config(context.Background(), false); !errors.Is(err, ErrDesignUnsupported) {
			t.Fatalf("expected ErrDesignUnsupported, got %v", err)
		}
	}
	if calls != 1 {
		t.Fatalf("unsupported server must be probed once, got %d requests", calls)
	}
	// 重新登录（Reset）后允许再探一次，服务端可能升级了
	design.Reset()
	if _, err := design.Config(context.Background(), false); !errors.Is(err, ErrDesignUnsupported) {
		t.Fatalf("expected ErrDesignUnsupported after reset, got %v", err)
	}
	if calls != 2 {
		t.Fatalf("reset must allow one more probe, got %d requests", calls)
	}
}

func TestDesignTokenDenialEvictsCachedGrant(t *testing.T) {
	for _, tc := range []struct {
		status int
		reason error
	}{
		{http.StatusUnauthorized, ErrDesignUnauthorized}, {http.StatusForbidden, ErrDesignForbidden},
	} {
		t.Run(tc.reason.Error(), func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) != 1 {
					w.WriteHeader(tc.status)
					return
				}
				_ = json.NewEncoder(w).Encode(DesignToken{Token: "first", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339)})
			}))
			defer server.Close()
			design := NewDesignResources(New(server.URL, func(context.Context) (string, error) { return "oauth", nil }), "machine-1")
			if _, err := design.Token(context.Background(), "respub", false); err != nil {
				t.Fatal(err)
			}
			for _, refresh := range []bool{true, false} {
				if _, err := design.Token(context.Background(), "respub", refresh); !errors.Is(err, tc.reason) {
					t.Fatalf("refresh=%v: %v", refresh, err)
				}
			}
			if calls.Load() != 3 {
				t.Fatalf("got %d token requests", calls.Load())
			}
		})
	}
}

func TestDesignTokenResetSeparatesInFlightDenial(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(started)
			<-release
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(DesignToken{Token: "new", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339)})
	}))
	defer server.Close()
	defer close(release)
	design := NewDesignResources(New(server.URL, func(context.Context) (string, error) { return "oauth", nil }), "machine-1")
	done := make(chan error, 1)
	go func() { _, err := design.Token(context.Background(), "respub", false); done <- err }()
	<-started
	design.Reset()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if token, err := design.Token(ctx, "respub", false); err != nil || token.Token != "new" {
		t.Fatalf("new identity: %v, %v", token, err)
	}
	release <- struct{}{}
	if err := <-done; !errors.Is(err, ErrDesignForbidden) {
		t.Fatalf("old identity: %v", err)
	}
	if token, err := design.Token(ctx, "respub", false); err != nil || token.Token != "new" || calls.Load() != 2 {
		t.Fatalf("new identity cache: %v, %v, calls=%d", token, err, calls.Load())
	}
}
