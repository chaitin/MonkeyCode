// [INPUT]: 依赖真实 ACP 连接、账号归属及控制面 HTTP 替身。
// [OUTPUT]: 验证跨账号零请求、镜像 ID 透传，以及旧服务端 404 和已启用空目录在 RPC 响应中的区别。
// [POS]: 云电脑账号代理的权限与恢复边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

func TestEnvironmentsAreAccountScopedAndNotRemoteMethods(t *testing.T) {
	requests := 0
	status := http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.WriteHeader(status)
		if status != 200 {
			_, _ = w.Write([]byte(`{"error":{"code":"not_found"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"items":[],"page":1,"page_size":20}`))
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	user := uuid.NewString()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerEnvironments()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	input := map[string]any{"serverUrl": server.URL, "userId": user, "page": 1, "page_size": 20}
	for _, field := range []string{"serverUrl", "userId"} {
		old := input[field]
		input[field] = "other"
		if reply := wire.call(t, "_monkeyai/environments/list", input); reply.Error == nil {
			t.Fatal("wrong account was accepted")
		}
		input[field] = old
	}
	if requests != 0 {
		t.Fatal("wrong account reached server")
	}
	if reply := wire.call(t, "_monkeyai/environments/list", input); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	status = http.StatusNotFound
	reply := wire.call(t, "_monkeyai/environments/list", input)
	var out struct {
		Error struct {
			Code      string
			Uncertain bool
		}
	}
	if json.Unmarshal(reply.Result, &out) != nil || out.Error.Code != "unsupported" {
		t.Fatalf("old server was not recognized: %s", reply.Result)
	}
	owner := map[string]any{"serverUrl": server.URL, "userId": user}
	for _, test := range []struct {
		status int
		data   string
	}{{http.StatusNotFound, "null"}, {http.StatusOK, "[]"}} {
		status = test.status
		reply := wire.call(t, "_monkeyai/environments/images", owner)
		var catalog struct {
			Data  json.RawMessage
			Error json.RawMessage
		}
		if reply.Error != nil || json.Unmarshal(reply.Result, &catalog) != nil || len(catalog.Error) != 0 || string(catalog.Data) != test.data {
			t.Fatalf("image catalog HTTP %d: want data %s, got %s (%v)", status, test.data, reply.Result, reply.Error)
		}
	}
	for _, method := range []string{"list", "get", "operations", "change", "specifications", "images", "hosts", "runtime"} {
		if _, allowed := remoteScope("_monkeyai/environments/"+method, nil); allowed {
			t.Fatal("remote execution can access account environments")
		}
	}
}

func TestEnvironmentResultSeparatesRejectionFromUnknownOutcome(t *testing.T) {
	for _, test := range []struct {
		err       error
		code      string
		uncertain bool
	}{
		{&controlplane.Error{Status: 409, Code: "generation_conflict"}, "generation_conflict", false},
		{&controlplane.Error{Status: 403, Code: "host_access_denied"}, "host_access_denied", false},
		{&controlplane.Error{Status: 402, Code: "insufficient_credits"}, "insufficient_credits", false},
		{&controlplane.Error{Status: 403}, "permission_denied", false},
		{&controlplane.Error{Status: 401}, "auth_required", false},
		{&controlplane.Error{Status: 408}, "unavailable", true},
		{&controlplane.Error{Status: 503, Code: "runtime_unavailable"}, "runtime_unavailable", true},
		{controlplane.ErrEnvironmentResponse, "invalid_environment_response", true},
		{context.DeadlineExceeded, "unavailable", true},
	} {
		out := environmentResult(nil, test.err, true).(map[string]any)["error"].(map[string]any)
		if out["code"] != test.code || out["uncertain"] != test.uncertain {
			t.Fatal(test, out)
		}
	}
}

func TestEnvironmentCreateRPCForwardsSelectionAndPreservesAdmissionError(t *testing.T) {
	user, specID, hostID, imageID := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/environments" {
			t.Errorf("unexpected route %s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if len(body) != 6 || body["image_id"] != imageID || body["specification_id"] != specID || body["specification_version"] != float64(7) || body["host_id"] != hostID || body["name"] != "项目" || body["request_key"] != "project-1" {
			t.Errorf("incorrect creation payload %#v", body)
		}
		w.WriteHeader(http.StatusPaymentRequired)
		_, _ = w.Write([]byte(`{"error":{"code":"insufficient_credits","message":"余额不足"}}`))
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerEnvironments()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	reply := wire.call(t, "_monkeyai/environments/change", map[string]any{"serverUrl": server.URL, "userId": user, "specification_id": specID, "specification_version": 7, "host_id": hostID, "image_id": imageID, "name": "项目", "request_key": "project-1", "action": "create"})
	var result struct {
		Error struct {
			Code      string
			Uncertain bool
		}
	}
	if reply.Error != nil || json.Unmarshal(reply.Result, &result) != nil || result.Error.Code != "insufficient_credits" || result.Error.Uncertain {
		t.Fatal(reply.Error, string(reply.Result))
	}
}
