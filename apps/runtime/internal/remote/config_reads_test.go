// [INPUT]: 依赖真实 TLS/yamux 中转、配置文件与访问票据。
// [OUTPUT]: 验证大配置走数据通道、权限限制，以及错投控制通道时拒绝正文。
// [POS]: 配置代理端到端回归；使用 App 的真实配置读写路由。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestConfigurationReadThroughRealRelay(t *testing.T) {
	f := endpointSetupScopes(t, false, 60_000, []string{access.ResourcesManage})
	large := strings.Repeat("远程配置👋", 200_000)
	local := store.NewLocalConfig(f.profile, make([]byte, 32), false)
	if err := local.SetMyRules(large); err != nil {
		t.Fatal(err)
	}
	ticket := f.ticket(map[string]any{})
	if !slices.Contains(ticket.Scopes, access.ResourcesManage) || slices.Contains(ticket.Scopes, "device:manage") {
		t.Fatal("default ticket does not match granted business permissions")
	}
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"configHTTP": true}}})
	reply := rpc(t, ws, "_monkeyai/config/display/set", map[string]any{"tool_summaries": false})
	if reply["error"] != nil || !bytes.Contains(reply["result"], []byte(`"configRead"`)) || len(reply["result"]) > 1024 {
		t.Fatalf("config receipt: %.200s", reply["result"])
	}
	path := strings.TrimPrefix(ticket.Base, f.http.URL) + "read/config"
	code, data := f.request(http.MethodPost, path, ticket.Token, map[string]any{"method": "_monkeyai/config/get", "params": map[string]any{}})
	var response struct {
		Target device.Identity `json:"target"`
		Result struct {
			Rules   string `json:"rules"`
			Display struct {
				Summaries bool `json:"tool_summaries"`
			} `json:"display"`
		} `json:"result"`
	}
	if code != http.StatusOK || json.Unmarshal(data, &response) != nil || response.Target != f.id || response.Result.Rules != large || response.Result.Display.Summaries {
		t.Fatalf("config data: status %d bytes %d", code, len(data))
	}
	readonly := f.ticket(map[string]any{"scopes": []string{access.SessionRead}})
	path = strings.TrimPrefix(readonly.Base, f.http.URL) + "read/config"
	if code, _ := f.request(http.MethodPost, path, readonly.Token, map[string]any{"method": "_monkeyai/config/get", "params": map[string]any{}}); code != http.StatusForbidden {
		t.Fatalf("session permission read configuration: %d", code)
	}
	if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal("configuration body broke control connection")
	}
	// 即使中转错误选中控制通道，执行端也不能在该通道开始读取正文。
	f.control(map[string]any{"action": "data_via_control"})
	for _, route := range []string{"read/session", "read/config", "read/interaction", "write/resource"} {
		path := strings.TrimPrefix(ticket.Base, f.http.URL) + route
		if code, _ := f.request(http.MethodPost, path, ticket.Token, map[string]any{}); code != http.StatusNotFound {
			t.Fatalf("data route %s accepted on control channel: %d", route, code)
		}
	}
	if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal("misrouted body request broke ACP")
	}
	f.control(map[string]any{"action": "data_via_data"})
	path = strings.TrimPrefix(ticket.Base, f.http.URL) + "read/config"
	if code, _ := f.request(http.MethodPost, path, ticket.Token, map[string]any{"method": "_monkeyai/config/get", "params": map[string]any{}}); code != http.StatusOK {
		t.Fatalf("normal data channel stopped working: %d", code)
	}
}
