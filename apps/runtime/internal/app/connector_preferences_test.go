// [INPUT]: 依赖真实 ACP、账号目录同步、资源校验与本机偏好存储。
// [OUTPUT]: 验证会话控制权限不能修改设备资源默认值。验证凭证选择立即持久化、不启用连接器、无需上游发现，失效凭证及只读连接不能写入。
// [POS]: 默认凭证入口的跨层回归；目录由 HTTP 替身提供，写入走生产路由与文件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

func TestConnectorCredentialPreferencePersistsWithoutCreatingSession(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.SessionControl)
	connectorID, credentialID := "11111111-1111-4111-8111-111111111111", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	credential := map[string]any{"id": credentialID, "authorization_status": "authorized", "mcp_gateway": map[string]any{"url": "https://example.invalid/mcp"}}
	connector := map[string]any{"id": connectorID, "name": "Documents", "authorization_mode": "independent", "credentials": []any{credential}}
	var reads atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/connectors" {
			t.Errorf("unexpected upstream request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"version": credential["authorization_status"], "connectors": []any{connector}})
	}))
	t.Cleanup(backend.Close)
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "fixture", nil })
	source := configsync.NewResourceSync(configsync.ResourceOptions{ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID, API: api})
	t.Cleanup(source.Stop)
	a.configSync = configsync.New(configsync.Options{API: api, UserID: a.opts.UserID})
	a.library = session.NewLibrary(a.opts.ProfileDir, a.local, source, func(string) {})
	refresh := func() {
		source.Refresh(context.Background(), "connectors")
		if !source.Ready("connectors") || source.LastError() != "" {
			t.Fatalf("connector catalog not ready: %s", source.LastError())
		}
	}
	refresh()
	initial := a.local.ResourcePreferences()
	initial.Enabled[store.ConnectorEnabledKey(connectorID)] = false
	if _, err := a.local.SetResourcePreferences(initial); err != nil {
		t.Fatal(err)
	}
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	params := map[string]any{"connectorId": connectorID, "credentialId": credentialID}
	before := reads.Load()
	reply, _ := fileProjectionRPC(t, wire, "_monkeyai/preferences/connector-credential/set", params)
	var saved map[string]any
	if err := json.Unmarshal(reply.Result, &saved); err != nil || len(saved) != 3 || saved["connectorId"] != connectorID || saved["credentialId"] != credentialID || saved["viewRevision"].(float64) <= 0 {
		t.Fatalf("preference receipt must contain only IDs and a view revision: %s", reply.Result)
	}
	prefs := store.NewLocalConfig(a.opts.ProfileDir, nil, true).ResourcePreferences()
	if prefs.ConnectorBindings[connectorID] != credentialID || prefs.Enabled[store.ConnectorEnabledKey(connectorID)] || reads.Load() != before {
		t.Fatalf("credential was not persisted independently of activation: %+v, requests %d", prefs, reads.Load()-before)
	}
	for _, status := range []string{"revoked", "authorization_required"} {
		credential["authorization_status"] = status
		refresh()
		if reply := wire.call(t, "_monkeyai/preferences/connector-credential/set", params); reply.Error == nil {
			t.Fatalf("accepted %s credential", status)
		}
	}
	params["credentialId"] = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	if reply := wire.call(t, "_monkeyai/preferences/connector-credential/set", params); reply.Error == nil {
		t.Fatal("accepted a credential outside the connector")
	}
	if a.local.ResourcePreferences().ConnectorBindings[connectorID] != credentialID {
		t.Fatal("rejected selection changed the remembered credential")
	}
}

func TestConnectorCredentialPreferenceRequiresSessionControl(t *testing.T) {
	a, auth := configApp(t, access.SessionRead)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	if reply := wire.call(t, "_monkeyai/preferences/connector-credential/set", map[string]any{"connectorId": "x", "credentialId": "y"}); reply.Error == nil || reply.Error.Code != jsonrpc.CodeInvalidRequest || reply.Error.Data.(map[string]any)["reason"] != "permission_denied" {
		t.Fatalf("read-only connection accepted preference write: %+v", reply)
	}
}

func TestDeviceResourceChangeRequiresResourceManagement(t *testing.T) {
	a, auth := configApp(t, access.SessionRead, access.SessionControl)
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	reply := wire.call(t, "_monkeyai/resources/preferences/change", map[string]any{"change": map[string]any{"kind": "resource", "id": "rule/server/first", "enabled": true}})
	if reply.Error == nil || reply.Error.Code != jsonrpc.CodeInvalidRequest || reply.Error.Data.(map[string]any)["reason"] != "permission_denied" {
		t.Fatalf("session control changed device defaults: %+v", reply)
	}
	if a.local.ResourcePreferences().Enabled["rule/server/first"] {
		t.Fatal("denied request changed defaults")
	}
}
