// [INPUT]: 依赖真实配对 HTTP 服务、本机连接角色和既有 RPC 测试传输。
// [OUTPUT]: 验证配对方法只对本机能力连接开放，且非法配对码在到达控制面前就被拒绝。
// [POS]: 配对方法从宿主到控制面的权限与参数边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

func TestPairingRequiresCapability(t *testing.T) {
	pairingID := uuid.NewString()
	secret := strings.Repeat("a", 43)
	var requests atomic.Int32
	var serverURL string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/oauth/pairing" || r.Header.Get("Authorization") != "Bearer oauth" {
			t.Errorf("unexpected pairing request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"pairing_id": pairingID,
			"secret":     secret,
			"qr_payload": "monkeyai-mobile://pair/scan?v=1&server=" + url.QueryEscape(serverURL) + "&id=" + pairingID + "&secret=" + secret,
			"expires_in": 60,
		})
	}))
	defer backend.Close()
	serverURL = backend.URL

	api := controlplane.New(serverURL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{router: jsonrpc.NewRouter(), api: api, clients: session.NewRegistry(nil)}
	a.registerPairing()

	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	if reply := wire.call(t, "_monkeyai/pairing/create", map[string]any{}); reply.Error == nil {
		t.Fatal("普通连接不能发起配对")
	}
	if requests.Load() != 0 {
		t.Fatal("未授权请求到达了控制面")
	}

	a.clients.SetCapability(conn, true)
	if reply := wire.call(t, "_monkeyai/pairing/create", map[string]any{}); reply.Error != nil {
		t.Fatalf("创建配对失败: %#v", reply.Error)
	}
}

func TestPairingApproveRejectsMalformedCode(t *testing.T) {
	var requests atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"approved"}`))
	}))
	defer backend.Close()
	api := controlplane.New(backend.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{router: jsonrpc.NewRouter(), api: api, clients: session.NewRegistry(nil)}
	a.registerPairing()

	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	a.clients.SetCapability(conn, true)

	reply := wire.call(t, "_monkeyai/pairing/approve", map[string]any{
		"pairingId": uuid.NewString(),
		"userCode":  "not-a-code",
	})
	if reply.Error == nil {
		t.Fatal("非法配对码必须拒绝")
	}
	if requests.Load() != 0 {
		t.Fatal("非法参数不应发出请求")
	}
}
