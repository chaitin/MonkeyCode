// [INPUT]: 依赖真实设备 RPC、本机连接角色和隔离控制面 HTTP 服务。
// [OUTPUT]: 验证设备改名与移除的宿主权限、账号归属、大小写不同的本机 ID及删除回执。
// [POS]: 设备列表从宿主到控制面的真实 RPC 与 HTTP 回归。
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

func TestDeviceDirectoryWritesRequireCapabilityAndCurrentAccount(t *testing.T) {
	userID, serverID, machineID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var writes atomic.Int32
	var deleteStatus atomic.Int32
	deleteStatus.Store(http.StatusNoContent)
	var serverURL string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/.well-known/oauth-authorization-server" {
			_ = json.NewEncoder(w).Encode(map[string]any{"issuer": serverURL, "monkeyai_runtime": map[string]any{"server_id": serverID, "bridge_url": strings.Replace(serverURL, "http", "ws", 1) + "/bridge", "files_origin": "http://files.example.test", "runtime_api": []int{1}, "tunnel_versions": []int{1}, "features": map[string]bool{"device_binding": true, "runtime_relay": true}, "access_signing_keys": []map[string]string{{"kid": "test", "algorithm": "Ed25519", "public_key": base64.RawURLEncoding.EncodeToString(public)}}}})
			return
		}
		if r.URL.Path != "/api/v1/endpoints/"+machineID || r.Header.Get("Authorization") != "Bearer oauth" {
			t.Errorf("unexpected device request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		writes.Add(1)
		if r.Method == http.MethodDelete {
			w.WriteHeader(int(deleteStatus.Load()))
			return
		}
		if r.Method != http.MethodPatch {
			t.Errorf("unexpected method: %s", r.Method)
		}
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
	a := &App{opts: Options{UserID: userID, MachineID: "ABCDEF01-0000-4000-8000-000000000001"}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerDeviceService()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	for _, action := range []string{"rename", "remove"} {
		method := "_monkeyai/devices/" + action
		input := map[string]any{"serverId": serverID, "userId": userID, "machineId": machineID}
		if action == "rename" {
			input["alias"] = "工作电脑"
		}
		before := writes.Load()
		a.clients.SetCapability(conn, false)
		if reply := wire.call(t, method, input); reply.Error == nil {
			t.Fatal("ordinary client changed a device", method)
		}
		a.clients.SetCapability(conn, true)
		for _, field := range []string{"serverId", "userId"} {
			id := input[field]
			input[field] = uuid.NewString()
			if reply := wire.call(t, method, input); reply.Error == nil {
				t.Fatal("stale identity accepted", method, field)
			}
			input[field] = id
		}
		if action == "remove" {
			for _, invalid := range []string{strings.ToLower(a.opts.MachineID), "../other"} {
				input["machineId"] = invalid
				if reply := wire.call(t, method, input); reply.Error == nil {
					t.Fatal("invalid removal target accepted", invalid)
				}
			}
			input["machineId"] = machineID
		}
		if writes.Load() != before {
			t.Fatal("invalid request reached control plane", method)
		}
		if reply := wire.call(t, method, input); reply.Error != nil || writes.Load() != before+1 {
			t.Fatalf("%s did not write exactly once: %#v", method, reply.Error)
		}
	}
	for _, status := range []int32{http.StatusOK, http.StatusForbidden, http.StatusNotFound} {
		deleteStatus.Store(status)
		input := map[string]any{"serverId": serverID, "userId": userID, "machineId": machineID}
		if reply := wire.call(t, "_monkeyai/devices/remove", input); reply.Error == nil {
			t.Fatal("invalid delete response accepted", status)
		}
	}
}
