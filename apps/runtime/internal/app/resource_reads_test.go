// [INPUT]: 依赖真实资源客户端、HTTP 控制面替身、ACP 和数据读取入口。
// [OUTPUT]: 验证资源正文与 ETag 保真、同一参数校验及写方法拒绝。
// [POS]: 资源数据通道回归；网络替身只提供资源，业务查询使用生产实现。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestResourceBodyHTTPKeepsETagAndRejectsCommands(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	id := uuid.NewString()
	body := strings.Repeat("正文👋", 300_000)
	var reads atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/rules/"+id || r.Header.Get("Authorization") != "Bearer resource-token" {
			t.Errorf("unexpected resource request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(400)
			return
		}
		w.Header().Set("ETag", `"7"`)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "name": "large", "content": body, "revision": 7, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}})
	}))
	t.Cleanup(backend.Close)
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "resource-token", nil })
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID})
	a.resourceClient = controlplane.NewResourceClient(api, a.opts.UserID)
	w := configHTTP(t, a, auth, "_monkeyai/resources/get", map[string]any{"kind": "rule", "id": id})
	var reply struct {
		Target device.Identity             `json:"target"`
		Result controlplane.ResourceDetail `json:"result"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &reply) != nil || reply.Target != auth.Authority().Identity() || reply.Result.ETag != `"7"` || reply.Result.Resource["content"] != body {
		t.Fatalf("resource read: %d, %d bytes", w.Code, w.Body.Len())
	}
	for _, method := range []string{"_monkeyai/resources/save", "_monkeyai/resources/delete", "_monkeyai/resources/skills/prepare", "_monkeyai/resources/skills/retry", "_monkeyai/config/mcp/test", "_monkeyai/config/sync"} {
		if denied := configHTTP(t, a, auth, method); denied.Code != http.StatusForbidden {
			t.Fatalf("command admitted: %s %d", method, denied.Code)
		}
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	bad := map[string]any{"kind": "rule", "id": 12}
	control := wire.call(t, "_monkeyai/resources/get", bad)
	badHTTP := configHTTP(t, a, auth, "_monkeyai/resources/get", bad)
	var dataError struct {
		Error *jsonrpc.Error `json:"error"`
	}
	if json.Unmarshal(badHTTP.Body.Bytes(), &dataError) != nil || control.Error == nil || dataError.Error == nil || control.Error.Code != dataError.Error.Code || control.Error.Message != dataError.Error.Message {
		t.Fatal("HTTP and ACP parameter checks differ")
	}
	if reads.Load() != 1 {
		t.Fatal("invalid methods or params reached the resource server")
	}
}

func TestResourceReadRegistrationAndWorkspaceReceipt(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.ResourcesManage)
	methods := []string{"_monkeyai/config/models/get", "_monkeyai/resources/get", "_monkeyai/resources/experts/details", "_monkeyai/resources/skills/content", "_monkeyai/resources/skills/tags", "_monkeyai/resources/experts/tags", "_monkeyai/resources/connectors/tags", "_monkeyai/resources/image", "_monkeyai/resources/skills/packages", "_monkeyai/resources/skills/manifest"}
	if len(a.resourceReaders) != len(methods) {
		t.Fatal("unexpected resource read methods")
	}
	for _, method := range methods {
		if a.resourceReaders[method] == nil {
			t.Fatal("missing resource read: " + method)
		}
	}
	if err := a.local.SetMyRules(strings.Repeat("x", 3<<20)); err != nil {
		t.Fatal(err)
	}
	if _, err := a.engine.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"configHTTP": true}}})
	response, _ := fileProjectionRPC(t, wire, "_monkeyai/config/workspace/set", map[string]any{"additional_directories": []string{t.TempDir()}})
	var receipt map[string]any
	if json.Unmarshal(response.Result, &receipt) != nil || len(response.Result) > 1024 || receipt["requiresRestart"] != true || receipt["_meta"] == nil {
		t.Fatal("workspace receipt lost its flag or included the configuration body")
	}
}
