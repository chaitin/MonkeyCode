// [INPUT]: 依赖真实 HTTP 替身、账号云环境 API 与幂等请求。
// [OUTPUT]: 验证正式契约无计算预留字段的响应、开发稿额外字段兼容、路径、分页、DELETE 正文、原键重试、身份隔离和不可信回执拒绝。
// [POS]: 云电脑控制面契约回归；不创建真实云资源。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func environmentFixture(user string) Environment {
	e := Environment{ID: uuid.NewString(), UserID: user, Name: "项目 A", Generation: 2, ObservedGeneration: 2, Desired: "running", Phase: "running", RuntimeReady: true, Connectable: true, StorageRetained: true}
	e.MachineID = new(uuid.NewString())
	e.Spec.Resource.CPUMillis, e.Spec.Resource.MemoryBytes = 2000, 4<<30
	return e
}
func operationFixture(e Environment, desired string) EnvironmentOperation {
	return EnvironmentOperation{ID: uuid.NewString(), EnvironmentID: e.ID, Generation: 2, Desired: desired, Status: "pending", CreatedAt: "2026-11-05T00:00:00Z"}
}

func TestEnvironmentCurrentServerContract(t *testing.T) {
	// --- 独立 HTTP 夹具：按已合并服务端响应编写，避免客户端结构体掩盖字段错配。 ---
	const user = "11111111-1111-4111-8111-111111111111"
	const id = "22222222-2222-4222-8222-222222222222"
	const current = `{"id":"` + id + `","user_id":"` + user + `","name":"test",` +
		`"machine_id":null,"generation":1,"observed_generation":0,"desired":"running",` +
		`"phase":"pending","stale":true,"runtime_ready":false,"connectable":false,` +
		`"storage_retained":true,"workload_verified":false,"reason":"",` +
		`"spec":{"resource":{"cpu_millis":2000,"memory_bytes":4294967296}}}`
	const operation = `{"id":"33333333-3333-4333-8333-333333333333","environment_id":"` + id + `",` +
		`"generation":1,"desired":"running","status":"pending","reason":"",` +
		`"created_at":"2026-11-15T08:48:09Z","finished_at":null}`
	for _, legacyField := range []string{"", `,"compute_reserved":true`, `,"compute_reserved":false`} {
		t.Run("legacy="+legacyField, func(t *testing.T) {
			row := strings.TrimSuffix(current, "}") + legacyField + "}"
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.Method == http.MethodPost:
					var body map[string]any
					if json.NewDecoder(r.Body).Decode(&body) != nil || body["request_key"] != "original-key" {
						t.Error("recovery changed the original request")
					}
					w.WriteHeader(http.StatusAccepted)
					_, _ = w.Write([]byte(`{"environment":` + row + `,"operation":` + operation + `}`))
				case r.URL.Path == "/api/v1/environments/"+id:
					_, _ = w.Write([]byte(row))
				default:
					_, _ = w.Write([]byte(`{"items":[` + row + `],"page":1,"page_size":20}`))
				}
			}))
			defer server.Close()
			api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
			defer api.Stop()
			for range 2 {
				got, err := api.MutateEnvironment(t.Context(), user, "create", "", "test", "original-key", 0)
				if err != nil || got.Environment.ID != id || got.Environment.Connectable || got.Operation.Status != "pending" {
					t.Fatal("valid accepted creation or recovery was rejected", got, err)
				}
			}
			if got, err := api.GetEnvironment(t.Context(), user, id); err != nil || got.ID != id {
				t.Fatal("valid detail was rejected", got, err)
			}
			if got, err := api.ListEnvironments(t.Context(), user, 1, 20); err != nil || len(got.Items) != 1 || got.Items[0].ID != id {
				t.Fatal("valid list was rejected", got, err)
			}
		})
	}
}

func TestEnvironmentMutationsKeepExactKeysAndDeleteBody(t *testing.T) {
	user := uuid.NewString()
	e := environmentFixture(user)
	var requests []map[string]any
	action := "create"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer oauth" || r.Header.Get("Cache-Control") != "no-store" {
			t.Error("missing authorization or cache policy")
		}
		method, path, desired := http.MethodPost, "/api/v1/environments", "running"
		if action != "create" {
			path += "/" + e.ID
		}
		switch action {
		case "start":
			path += "/start"
		case "stop":
			path += "/stop"
			desired = "stopped"
		case "delete":
			method = http.MethodDelete
			desired = "deleted"
		}
		if r.Method != method || r.URL.Path != path {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("missing JSON body")
		}
		requests = append(requests, body)
		// 历史操作成功后，环境可能已经进入更晚的目标代次。
		current := e
		current.Generation, current.ObservedGeneration = 5, 5
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(EnvironmentReceipt{Environment: current, Operation: operationFixture(e, desired)})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	for _, value := range []string{"create", "start", "stop", "delete"} {
		action = value
		for range 2 {
			_, err := api.MutateEnvironment(t.Context(), user, action, e.ID, e.Name, "saved-request", 1)
			if err != nil {
				t.Fatal(action, err)
			}
		}
		want := map[string]any{"request_key": "saved-request", "generation": float64(1)}
		if action == "create" {
			delete(want, "generation")
			want["name"] = e.Name
		}
		if !reflect.DeepEqual(requests[len(requests)-1], want) || !reflect.DeepEqual(requests[len(requests)-2], want) {
			t.Fatalf("request was changed: %#v", requests)
		}
	}
	before := len(requests)
	for _, name := range []string{"", " spaced", strings.Repeat("中", 43), "a\n", "a\u0085"} {
		if _, err := api.MutateEnvironment(t.Context(), user, "create", "", name, "key", 0); !errors.Is(err, ErrEnvironmentInput) {
			t.Fatal(name, err)
		}
	}
	for _, key := range []string{"", "a/b", strings.Repeat("a", 129)} {
		if _, err := api.MutateEnvironment(t.Context(), user, "delete", e.ID, "", key, 1); !errors.Is(err, ErrEnvironmentInput) {
			t.Fatal(key, err)
		}
	}
	if len(requests) != before {
		t.Fatal("invalid input reached server")
	}
}

func TestEnvironmentReadsValidateOwnerPaginationAndReadiness(t *testing.T) {
	user := uuid.NewString()
	e := environmentFixture(user)
	mode := "valid"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("read mutated environment")
		}
		if mode == "redirect" {
			http.Redirect(w, r, "/unexpected", http.StatusTemporaryRedirect)
			return
		}
		if mode == "html" {
			_, _ = w.Write([]byte("<html>login</html>"))
			return
		}
		raw, _ := json.Marshal(e)
		var row map[string]any
		_ = json.Unmarshal(raw, &row)
		switch mode {
		case "owner":
			row["user_id"] = uuid.NewString()
		case "missing stale":
			delete(row, "stale")
		case "null ready":
			row["runtime_ready"] = nil
		case "stale ready":
			row["stale"] = true
		case "old generation":
			row["observed_generation"] = 1
		case "missing machine":
			row["machine_id"] = nil
		case "overflow":
			row["generation"] = uint64(1) << 54
		}
		if strings.HasSuffix(r.URL.Path, "/operations") {
			_ = json.NewEncoder(w).Encode(EnvironmentPage[EnvironmentOperation]{Items: []EnvironmentOperation{operationFixture(e, "running")}, Page: 2, PageSize: 20})
			return
		}
		if r.URL.Path == "/api/v1/environments/"+e.ID {
			_ = json.NewEncoder(w).Encode(row)
			return
		}
		if r.URL.RawQuery != "page=2&page_size=20" {
			t.Error("pagination was lost", r.URL.RawQuery)
		}
		page := 2
		if mode == "wrong page" {
			page = 1
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": []any{row}, "page": page, "page_size": 20})
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	if page, err := api.ListEnvironments(t.Context(), user, 2, 20); err != nil || len(page.Items) != 1 {
		t.Fatal(page, err)
	}
	if got, err := api.GetEnvironment(t.Context(), user, e.ID); err != nil || got.ID != e.ID {
		t.Fatal(got, err)
	}
	if got, err := api.EnvironmentOperations(t.Context(), e.ID, 2, 20); err != nil || len(got.Items) != 1 {
		t.Fatal(got, err)
	}
	for _, value := range []string{"owner", "missing stale", "null ready", "stale ready", "old generation", "missing machine", "overflow", "wrong page", "html", "redirect"} {
		mode = value
		if _, err := api.ListEnvironments(t.Context(), user, 2, 20); err == nil {
			t.Fatal("accepted invalid response", mode)
		}
	}
	if _, err := api.GetEnvironment(t.Context(), user, "../other"); !errors.Is(err, ErrEnvironmentInput) {
		t.Fatal(err)
	}
}

func TestEnvironmentFailureIsNotAutomaticallyRetried(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":{"code":"runtime_unavailable"}}`))
	}))
	defer server.Close()
	api := New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	_, err := api.MutateEnvironment(t.Context(), uuid.NewString(), "create", "", "test", "persisted-key", 0)
	var failure *Error
	if !errors.As(err, &failure) || failure.Code != "runtime_unavailable" || requests != 1 {
		t.Fatal(requests, err)
	}
}
