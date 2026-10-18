// [INPUT]: 依赖共享能力清单解析器与远程只读声明样例。
// [OUTPUT]: 验证默认关闭、显式只读及引擎服务不能远程开放。
// [POS]: 能力清单输入回归，与 TypeScript Schema 样例对应。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package capability

import "testing"

func TestRemoteReadDeclaration(t *testing.T) {
	for _, row := range []struct {
		name                     string
		agent                    bool
		remote                   any
		supplied, valid, enabled bool
	}{
		{"default", false, nil, false, true, false},
		{"read", false, true, true, true, true},
		{"off", false, false, true, true, false},
		{"engine", true, true, true, false, false},
		{"string", false, "true", true, false, false},
		{"null", false, nil, true, false, false},
	} {
		t.Run(row.name, func(t *testing.T) {
			server := map[string]any{"name": "reader", "url": "http://127.0.0.1:1234/mcp", "tools": []any{"read"}, "agent": row.agent}
			if row.supplied {
				server["remote_read"] = row.remote
			}
			manifest, err := Parse(map[string]any{"schema_version": float64(1), "kind": "capability", "id": "reader", "version": "1", "provides": map[string]any{"mcp": []any{server}}})
			if (err == nil) != row.valid {
				t.Fatalf("unexpected validation: %v", err)
			}
			if err == nil && manifest.Provides.MCP[0].RemoteRead != row.enabled {
				t.Fatalf("unexpected policy: %+v", manifest)
			}
		})
	}
}
