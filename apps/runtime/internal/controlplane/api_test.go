/**
 * [INPUT]: 依赖控制面客户端与 HTTP 替身。
 * [OUTPUT]: 验证令牌刷新、错误字段和分页目录。整页首版草稿保留分页位置，已生效的修订仍可执行。
 * [POS]: 控制面传输契约验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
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

func TestErrorPreservesRecoveryFieldsWithoutServerMessages(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "37")
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":{"code":"cursor_mismatch","message":"secret-token","references":{"acked_turn":4,"state_seq":8,"password":"secret"}}}`))
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	defer api.Stop()
	_, err := api.Fetch(context.Background(), "/sessions", RequestOptions{})
	var failure *Error
	if !asError(err, &failure) || failure.Code != "cursor_mismatch" || failure.AckedTurn == nil || *failure.AckedTurn != 4 || failure.StateSeq == nil || *failure.StateSeq != 8 || failure.RetryAfter.Seconds() != 37 {
		t.Fatalf("recovery fields missing: %#v", err)
	}
	if strings.Contains(failure.Error(), "secret") {
		t.Fatal("server response leaked into error")
	}
}

// 失败请求写一行日志：带方法、路径、状态码、服务端 code 和压成一行、截到 200 字的 message；token 和查询参数不进日志，界面文案仍不带服务端消息。
func TestFetchLogsFailuresWithSanitizedServerMessageAndWithoutToken(t *testing.T) {
	long := strings.Repeat("长", 230)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":"model_error","message":"视频模型能力配置无效\n  第二行\t` + long + `"}}`))
	}))
	defer server.Close()
	var lines []string
	api := New(server.URL, func(context.Context) (string, error) { return "token-secret", nil })
	api.Log = func(line string) { lines = append(lines, line) }
	defer api.Stop()
	_, err := api.Fetch(context.Background(), "/api/v1/models?page=1", RequestOptions{Method: http.MethodPost, Body: []byte(`{"api_key":"body-secret"}`)})
	var failure *Error
	if !asError(err, &failure) || failure.Status != 400 || failure.Code != "model_error" {
		t.Fatalf("unexpected error: %#v", err)
	}
	if len(lines) != 1 {
		t.Fatalf("expected one log line, got %d: %q", len(lines), lines)
	}
	line := lines[0]
	for _, want := range []string{"control plane: POST ", "/api/v1/models: HTTP 400 model_error: 视频模型能力配置无效 第二行 "} {
		if !strings.Contains(line, want) {
			t.Fatalf("log line %q missing %q", line, want)
		}
	}
	for _, secret := range []string{"token-secret", "body-secret", "page=1", "\n", "\t"} {
		if strings.Contains(line, secret) {
			t.Fatalf("log line leaked %q: %q", secret, line)
		}
	}
	if !strings.HasSuffix(line, "…") || strings.Count(line, "长") != logDetailLimit-len([]rune("视频模型能力配置无效 第二行 ")) {
		t.Fatalf("detail not truncated to %d runes: %q", logDetailLimit, line)
	}
	if strings.Contains(failure.Error(), "视频") {
		t.Fatal("server message leaked into the user-facing error")
	}

	api.Stop()
	lines = nil
	if _, err := api.Fetch(context.Background(), "/api/v1/models", RequestOptions{}); err == nil || len(lines) != 1 || !strings.Contains(lines[0], "network request failed") {
		t.Fatalf("network failure not logged: %v %q", err, lines)
	}
}

// pagedCatalog 按 page 参数吐 100 行一页的目录；rows 是全部行，服务端按原样分页。
func pagedCatalog(t *testing.T, rows []map[string]any) (*API, *atomic.Int32) {
	t.Helper()
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		if page < 1 {
			page = 1
		}
		start := (page - 1) * 100
		end := start + 100
		if start > len(rows) {
			start = len(rows)
		}
		if end > len(rows) {
			end = len(rows)
		}
		etag := fmt.Sprintf(`"page-%d"`, page)
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", etag)
		_ = json.NewEncoder(w).Encode(map[string]any{"version": fmt.Sprintf("v%d", page), "page": page, "page_size": 100, "total_count": len(rows), "models": rows[start:end]})
	}))
	t.Cleanup(server.Close)
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	t.Cleanup(api.Stop)
	return api, &requests
}

func TestRefreshListToleratesRowsSkippedByValidate(t *testing.T) {
	rows := make([]map[string]any, 0, 101)
	for i := 0; i < 100; i++ {
		rows = append(rows, map[string]any{"id": fmt.Sprintf("text-%d", i), "kind": "text"})
	}
	// 第二页只有一行，而且是校验器不认识的类型：以前会被当成"目录在分页期间变了"
	rows = append(rows, map[string]any{"id": "video-1", "kind": "video"})
	api, requests := pagedCatalog(t, rows)
	validateCalls := 0
	validate := func(value Document) (Document, error) {
		validateCalls++
		kept := []any{}
		for _, row := range value["models"].([]any) {
			if row.(map[string]any)["kind"] == "text" {
				kept = append(kept, row)
			}
		}
		out := Document{}
		for k, v := range value {
			out[k] = v
		}
		out["models"] = kept
		return out, nil
	}
	var catalog Catalog
	changed, err := catalog.RefreshList(context.Background(), api, "/api/v1/models", "models", validate)
	if err != nil {
		t.Fatalf("refresh failed: %v", err)
	}
	// 第一页结构预检一次、合并后校验一次；预检的过滤结果不参与分页核对
	if !changed || validateCalls != 2 {
		t.Fatalf("changed %v, validate calls %d", changed, validateCalls)
	}
	if got := len(catalog.Current()["models"].([]any)); got != 100 {
		t.Fatalf("kept %d models, want the 100 recognised ones", got)
	}
	// 再刷一次：两页都 304，缓存的原始页照样过一致性校验
	changed, err = catalog.RefreshList(context.Background(), api, "/api/v1/models", "models", validate)
	if err != nil || changed {
		t.Fatalf("second refresh: changed %v, err %v", changed, err)
	}
	if requests.Load() != 4 {
		t.Fatalf("requests %d", requests.Load())
	}
	if got := len(catalog.Current()["models"].([]any)); got != 100 {
		t.Fatalf("after 304 kept %d models", got)
	}
}

func TestRefreshListSkipsUnpublishedBeforeValidation(t *testing.T) {
	rows := make([]map[string]any, 100)
	for i := range rows {
		rows[i] = map[string]any{"id": fmt.Sprint(i), "has_effective_content": false, "review_status": "pending"}
	}
	rows = append(rows, map[string]any{"id": "live", "has_effective_content": true, "review_status": "pending"})
	api, requests := pagedCatalog(t, rows)
	var catalog Catalog
	validate := func(doc Document) (Document, error) {
		for _, value := range doc["models"].([]any) {
			if value.(map[string]any)["id"] != "live" {
				t.Fatal("unpublished resource reached the executable directory")
			}
		}
		return doc, nil
	}
	for range 2 {
		if _, err := catalog.RefreshList(context.Background(), api, "/api/v1/models", "models", validate); err != nil {
			t.Fatal(err)
		}
		if len(catalog.Current()["models"].([]any)) != 1 {
			t.Fatal("missing effective revision from the second page")
		}
	}
	if requests.Load() != 4 {
		t.Fatalf("expected two complete refreshes, got %d requests", requests.Load())
	}
}

func TestRefreshListStillRejectsCatalogThatChangedBetweenPages(t *testing.T) {
	rows := make([]map[string]any, 0, 101)
	for i := 0; i < 101; i++ {
		rows = append(rows, map[string]any{"id": fmt.Sprintf("text-%d", i), "kind": "text"})
	}
	var served atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		served.Add(1)
		// 第一页按 101 条报总数，第二页时目录已经少了一条
		total := 101
		pageRows := rows[:100]
		if page == 2 {
			total = 100
			pageRows = rows[100:]
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"version": "v", "page": page, "page_size": 100, "total_count": total, "models": pageRows})
	}))
	t.Cleanup(server.Close)
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	t.Cleanup(api.Stop)
	var catalog Catalog
	identity := func(value Document) (Document, error) { return value, nil }
	_, err := catalog.RefreshList(context.Background(), api, "/api/v1/models", "models", identity)
	if err == nil || !strings.Contains(err.Error(), "Catalog changed during pagination") {
		t.Fatalf("expected a pagination error, got %v", err)
	}
	if catalog.Current() != nil || served.Load() != 2 {
		t.Fatalf("a torn catalog must not be published (served %d pages)", served.Load())
	}
}

func TestRefreshListRejectsPageWithFewerRawRowsThanAnnounced(t *testing.T) {
	rows := make([]map[string]any, 0, 100)
	for i := 0; i < 100; i++ {
		rows = append(rows, map[string]any{"id": fmt.Sprintf("text-%d", i), "kind": "text"})
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		// 总数、页号、页大小都一致，只是第二页少了服务端声明的那一行
		pageRows := rows
		if page == 2 {
			pageRows = []map[string]any{}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"version": "v", "page": page, "page_size": 100, "total_count": 101, "models": pageRows})
	}))
	t.Cleanup(server.Close)
	api := New(server.URL, func(context.Context) (string, error) { return "token", nil })
	t.Cleanup(api.Stop)
	var catalog Catalog
	_, err := catalog.RefreshList(context.Background(), api, "/api/v1/models", "models", func(value Document) (Document, error) { return value, nil })
	if err == nil || !strings.Contains(err.Error(), "Catalog changed during pagination") {
		t.Fatalf("expected a pagination error, got %v", err)
	}
	if catalog.Current() != nil {
		t.Fatal("a short page must not be published")
	}
}
