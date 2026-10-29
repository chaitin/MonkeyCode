// [INPUT]: 依赖真实 stdio 写入路径、假引擎管道与模型/MCP 配置。
// [OUTPUT]: 验证创建、恢复和资源热更新保留 HTTPS 地址、请求头及显式 TLS 参数。
// [POS]: 引擎直连接口回归；默认开关省略，原始配置不被修改。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func TestDirectNetworkConfigurationOverStdio(t *testing.T) {
	for _, test := range []struct {
		name, method     string
		resume, insecure bool
	}{
		{"create", "session/create", false, true},
		{"resume", "session/create", true, true},
		{"update", "session/resources/update", false, true},
		{"strict-update", "session/resources/update", false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			e, connection, requests, _ := fakeEngine(t)
			e.info.Capabilities = append(e.info.Capabilities, "sessionResources")
			model := &ModelConfig{Name: "fixture", Type: "openai-chat", BaseURL: "https://model.invalid/v1", TLSInsecureSkipVerify: test.insecure, Headers: map[string]string{"X-Model": "fixture"}}
			resources := &ResourceConfig{Revision: 1, Rules: []ResourceRef{}, Skills: []ResourceRef{}, Experts: []ResourceRef{}, MCPConfig: MCPConfig{Servers: []MCPServer{
				{Name: "private", Transport: "streamable-http", URL: "https://mcp.invalid/mcp", TLSInsecureSkipVerify: test.insecure, Headers: map[string]string{"X-MCP": "fixture"}},
				{Name: "strict", Transport: "sse", URL: "https://strict.invalid/sse"},
			}}}
			before, _ := json.Marshal(resources)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			done := make(chan error, 1)
			go func() {
				if test.method == "session/resources/update" {
					done <- e.UpdateResources(ctx, "fixture", resources)
					return
				}
				params := CreateSessionParams{ModelConfig: model, ResourceConfig: resources}
				if test.resume {
					params.Resume = "fixture"
				}
				_, err := e.CreateSession(ctx, params)
				done <- err
			}()
			request := readEngineRequest(t, requests)
			connection.handleLine([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"session_id":"fixture"}}`, request.ID)))
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			if request.Method != test.method {
				t.Fatalf("unexpected RPC method %s", request.Method)
			}
			var params map[string]json.RawMessage
			if err := json.Unmarshal(request.Params, &params); err != nil {
				t.Fatal(err)
			}
			if test.resume && string(params["resume"]) != `"fixture"` {
				t.Fatal("resume lost its session identity")
			}
			var wire struct {
				MCP struct {
					Servers []map[string]any `json:"servers"`
				} `json:"mcp_config"`
			}
			if err := json.Unmarshal(params["resource_config"], &wire); err != nil {
				t.Fatal(err)
			}
			if len(wire.MCP.Servers) != 2 {
				t.Fatal("MCP configuration lost servers")
			}
			for index, server := range wire.MCP.Servers {
				if server["url"] != resources.MCPConfig.Servers[index].URL {
					t.Fatal("MCP address was rewritten")
				}
				value, present := server["tls_insecure_skip_verify"]
				want := index == 0 && test.insecure
				if present != want || (want && value != true) {
					t.Fatalf("MCP TLS policy changed: %v", server)
				}
			}
			if wire.MCP.Servers[0]["headers"].(map[string]any)["X-MCP"] != "fixture" {
				t.Fatal("MCP request headers changed")
			}
			if test.method == "session/create" {
				var sent map[string]any
				if err := json.Unmarshal(params["model_config"], &sent); err != nil {
					t.Fatal(err)
				}
				if sent["base_url"] != model.BaseURL || sent["tls_insecure_skip_verify"] != true || sent["headers"].(map[string]any)["X-Model"] != "fixture" {
					t.Fatal("model address, headers or TLS policy changed")
				}
			}
			after, _ := json.Marshal(resources)
			if !bytes.Equal(before, after) {
				t.Fatal("RPC mutated resource configuration")
			}
		})
	}
}
