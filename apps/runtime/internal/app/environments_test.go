// [INPUT]: 依赖真实 ACP 连接、账号归属及控制面 HTTP 替身。
// [OUTPUT]: 验证跨账号零请求、远程方法拒绝、旧服务端兼容和未知结果分类。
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
	for _, method := range []string{"list", "get", "operations", "change"} {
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
