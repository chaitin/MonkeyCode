// [INPUT]: 依赖真实 TLS、设备隧道和票据接口。
// [OUTPUT]: 验证续期延续长连接、旧票据宽限、权限收窄与到期回收。
// [POS]: 控制端访问生命周期回归，不用单次 HTTP 成功代替长连接语义。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestTicketRenewalPreservesExistingACPAndNarrowingClosesIt(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	control := dial(t, cfg)
	servePeer(t, control)
	waitOnline(t, f, cfg.Hello.MachineID)
	status, _ := f.request(t, "POST", "/_test/control", f.admin, map[string]any{"action": "ticket_ttl", "ttl_ms": 250})
	if status != 204 {
		t.Fatal(status)
	}
	path := "/api/v1/endpoints/" + cfg.Hello.MachineID + "/connections"
	status, body := f.request(t, "POST", path, f.controller, map[string]any{"scopes": []string{"session:read", "files:read"}})
	if status != 200 {
		t.Fatalf("%d %s", status, body)
	}
	var first struct {
		ID      string `json:"connection_id"`
		Token   string `json:"ticket"`
		Base    string `json:"http_base"`
		Expires string `json:"expires_at"`
	}
	if json.Unmarshal(body, &first) != nil {
		t.Fatal("ticket json")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "wss"+strings.TrimPrefix(first.Base, "https")+"acp", &websocket.DialOptions{HTTPClient: f.http.Client(), Subprotocols: []string{"monkeyai.v1", "monkeyai.token." + first.Token}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	_, _ = f.request(t, "POST", "/_test/control", f.admin, map[string]any{"action": "ticket_ttl", "ttl_ms": 1500})
	status, body = f.request(t, "POST", path, f.controller, map[string]any{"connection_id": first.ID})
	if status != 200 {
		t.Fatalf("renew %d %s", status, body)
	}
	var second struct {
		ID      string `json:"connection_id"`
		Token   string `json:"ticket"`
		Version int    `json:"ticket_version"`
	}
	_ = json.Unmarshal(body, &second)
	if second.ID != first.ID || second.Token == first.Token || second.Version != 2 {
		t.Fatal("incorrect ticket rotation")
	}
	expires, err := time.Parse(time.RFC3339Nano, first.Expires)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(time.Until(expires) + 30*time.Millisecond)
	if err := ws.Write(ctx, websocket.MessageText, []byte(`{"id":2}`)); err != nil {
		t.Fatalf("renewal closed ACP: %v", err)
	}
	if _, _, err := ws.Read(ctx); err != nil {
		t.Fatal(err)
	}
	// 收窄权限立即失效旧票据，并关闭已经按旧权限建立的业务流。
	status, body = f.request(t, "POST", path, f.controller, map[string]any{"connection_id": first.ID, "scopes": []string{"files:read"}})
	if status != 200 {
		t.Fatalf("narrow %d %s", status, body)
	}
	if _, _, err := ws.Read(ctx); err == nil {
		t.Fatal("old ACP survived scope narrowing")
	}
	status, _ = f.request(t, "POST", path, f.controller, map[string]any{"connection_id": first.ID, "scopes": []string{"session:read"}})
	if status != 403 {
		t.Fatalf("renew widened scope: %d", status)
	}
}

func TestFixtureRejectsPrivateProxyPathsAndIncompatibleProtocols(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	control := dial(t, cfg)
	servePeer(t, control)
	waitOnline(t, f, cfg.Hello.MachineID)
	base := "/api/v1/endpoints/" + cfg.Hello.MachineID
	status, _ := f.request(t, "POST", base+"/connections", f.controller, map[string]any{"supported_protocols": map[string][]int{"acp": {99}, "runtime_api": {1}}})
	if status != 409 {
		t.Fatal(status)
	}
	status, body := f.request(t, "POST", base+"/connections", f.controller, map[string]any{"scopes": []string{"session:read"}})
	if status != 200 {
		t.Fatal(status, string(body))
	}
	var issued struct {
		Token string `json:"ticket"`
	}
	_ = json.Unmarshal(body, &issued)
	for _, path := range []string{"/_control/heartbeat", "/files/../_control/heartbeat", "/files/..%2f_control/heartbeat", "/files/a%5cb"} {
		status, _ := f.request(t, "GET", base+"/proxy"+path, issued.Token, nil)
		if status != 400 && status != 404 {
			t.Errorf("private path accepted: %s %d", path, status)
		}
	}
	status, _ = f.request(t, "POST", base+"/connections", f.controller, map[string]any{"scopes": []string{}})
	if status != 400 {
		t.Fatal(status)
	}
}
