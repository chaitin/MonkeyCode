// [INPUT]: 依赖资源库、本机 MCP 配置与远程连接器目录。
// [OUTPUT]: 验证 MCP 资源保留原始地址与本机配置中的显式 insecure，其他服务默认省略开关。
// [POS]: 会话资源到引擎的配置回归，不启动真实连接器。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestMCPConfigurationPreservesUpstreamAddresses(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), false)
	if _, err := local.SetMcp([]store.MCPServer{
		{Name: "local-command", Transport: "stdio", Command: "fixture"},
		{Name: "private-http", Transport: "streamable-http", URL: "https://fixture.invalid/mcp", TLSInsecureSkipVerify: true},
	}); err != nil {
		t.Fatal(err)
	}
	library := NewLibrary(profile, local, nil, func(string) {})
	connector := map[string]any{
		"id": reportedConnector, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
		"tools":       []any{map[string]any{"name": "lookup"}},
	}
	config := library.Configuration(1, "fixture", nil, nil, []map[string]any{connector}, 0)
	if len(config.MCPConfig.Servers) != 3 {
		t.Fatalf("missing MCP servers: %d", len(config.MCPConfig.Servers))
	}
	for _, server := range config.MCPConfig.Servers {
		wire, err := json.Marshal(server)
		if err != nil {
			t.Fatal(err)
		}
		var decoded map[string]any
		if err := json.Unmarshal(wire, &decoded); err != nil {
			t.Fatal(err)
		}
		if server.Transport != "stdio" && server.URL != "https://fixture.invalid/mcp" && server.URL != "https://gateway.invalid/mcp" {
			t.Fatalf("MCP %s changed upstream URL: %s", server.Name, server.URL)
		}
		value, present := decoded["tls_insecure_skip_verify"]
		want := server.URL == "https://fixture.invalid/mcp"
		if present != want || (want && value != true) {
			t.Fatalf("MCP %s lost its explicit TLS policy", server.Name)
		}
		for _, key := range []string{"tls_ca_certificates", "tls_ca_allow_name_mismatch"} {
			if _, ok := decoded[key]; ok {
				t.Fatalf("MCP config added TLS field %s", key)
			}
		}
	}
}
