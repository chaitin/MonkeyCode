// [INPUT]: 依赖真实资源库、本机 MCP 与账号连接器目录替身。
// [OUTPUT]: 验证派生服务名之外的展示名称与用途传递，解析结果缺少元数据时按 ID 补齐。
// [POS]: MCP 工具发现元数据的运行时回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestConfigurationIncludesConnectorDiscoveryMetadata(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), false)
	if _, err := local.SetMcp([]store.MCPServer{{Name: "本机客户系统", Transport: "stdio", Command: "fixture", Description: "本机客户资料"}}); err != nil {
		t.Fatal(err)
	}
	catalog := map[string]any{"id": reportedConnector, "name": "致用", "description": "CRM 客户和商机管理"}
	library := NewLibrary(profile, local, &connectorSource{ready: true, connectors: []map[string]any{catalog}}, func(string) {})
	resolved := map[string]any{
		"id": reportedConnector, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
		"tools":       []any{map[string]any{"name": "lookup"}},
	}
	for _, hasResolvedMetadata := range []bool{false, true} {
		if hasResolvedMetadata {
			resolved["name"], resolved["description"] = "销售平台", "查询业务机会"
		}
		config := library.Configuration(1, "fixture-key", nil, nil, []map[string]any{resolved}, 0)
		if len(config.MCPConfig.Servers) != 2 {
			t.Fatalf("expected local and remote servers: %+v", config.MCPConfig.Servers)
		}
		for _, server := range config.MCPConfig.Servers {
			if server.Connector == nil {
				if server.Name == "本机客户系统" || server.DisplayName != "本机客户系统" || server.Description != "本机客户资料" {
					t.Fatalf("local display identity was lost: %+v", server)
				}
				continue
			}
			wantName, wantDescription := "致用", "CRM 客户和商机管理"
			if hasResolvedMetadata {
				wantName, wantDescription = "销售平台", "查询业务机会"
			}
			if server.DisplayName != wantName || server.Description != wantDescription || server.Name != "coqwcog" {
				t.Fatalf("remote discovery metadata was lost: %+v", server)
			}
		}
	}
}
