// [INPUT]: 依赖真实设备 RPC、本机连接角色和隔离控制面 HTTP 服务。
// [OUTPUT]: 验证别名写入仅由宿主发起，旧账号和其他服务器目标无法触发修改。
// [POS]: 设备别名从宿主到控制面的权限与身份回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

func TestDeviceRenameRequiresCapabilityAndCurrentAccount(t *testing.T) {
	userID, serverID, machineID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var writes atomic.Int32
	var serverURL string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/.well-known/oauth-authorization-server" {
			_ = json.NewEncoder(w).Encode(map[string]any{"issuer": serverURL, "monkeyai_runtime": map[string]any{"server_id": serverID, "bridge_url": strings.Replace(serverURL, "http", "ws", 1) + "/bridge", "files_origin": "http://files.example.test", "runtime_api": []int{1}, "tunnel_versions": []int{1}, "features": map[string]bool{"device_binding": true, "runtime_relay": true}, "access_signing_keys": []map[string]string{{"kid": "test", "algorithm": "Ed25519", "public_key": base64.RawURLEncoding.EncodeToString(public)}}}})
			return
		}
		if r.Method != http.MethodPatch || r.URL.Path != "/api/v1/endpoints/"+machineID {
			t.Errorf("unexpected device request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		writes.Add(1)
		var body struct{ Alias string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"machine_id": machineID, "alias": body.Alias, "display_name": body.Alias})
	}))
	defer backend.Close()
	serverURL = backend.URL
	api := controlplane.New(serverURL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{opts: Options{UserID: userID}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerDeviceService()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	input := func() map[string]any {
		return map[string]any{"serverId": serverID, "userId": userID, "machineId": machineID, "alias": "工作电脑"}
	}
	if reply := wire.call(t, "_monkeyai/devices/rename", input()); reply.Error == nil {
		t.Fatal("ordinary client renamed a device")
	}
	a.clients.SetCapability(conn, true)
	for _, field := range []string{"serverId", "userId"} {
		p := input()
		p[field] = uuid.NewString()
		reply := wire.call(t, "_monkeyai/devices/rename", p)
		if reply.Error == nil {
			t.Fatal("stale device identity accepted", field)
		}
	}
	if writes.Load() != 0 {
		t.Fatal("unauthorized request reached control plane")
	}
	if reply := wire.call(t, "_monkeyai/devices/rename", input()); reply.Error != nil {
		t.Fatalf("rename failed: %#v", reply.Error)
	}
	if writes.Load() != 1 {
		t.Fatal("rename did not persist exactly once")
	}
}
