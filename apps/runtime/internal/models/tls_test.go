// [INPUT]: 依赖服务端模型目录与模型配置转换。
// [OUTPUT]: 验证业务配置保留网关地址且默认不关闭引擎 TLS 校验。
// [POS]: 模型直连配置的默认策略回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package models

import (
	"encoding/json"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

type tlsCatalog struct{ base string }

func (c tlsCatalog) Models() []AgentModel {
	return []AgentModel{{ID: "model", Model: "test", Protocol: "openai_chat_completions"}}
}
func (c tlsCatalog) Gateway() *Gateway         { return &Gateway{BaseURL: c.base} }
func (c tlsCatalog) Key() *identity.GatewayKey { return &identity.GatewayKey{APIKey: "test"} }
func (c tlsCatalog) UserID() string            { return "user" }

func TestModelPreservesUpstreamConfiguration(t *testing.T) {
	for _, base := range []string{"https://server.test/v1", "https://third-party.test/v1"} {
		config, err := NewRegistry(nil, tlsCatalog{base}).RuntimeConfig("model", nil)
		if err != nil || config == nil {
			t.Fatalf("model config: %v", err)
		}
		data, err := json.Marshal(config)
		if err != nil {
			t.Fatal(err)
		}
		var wire map[string]any
		if err := json.Unmarshal(data, &wire); err != nil {
			t.Fatal(err)
		}
		if wire["base_url"] != base {
			t.Fatal("model config changed the gateway address")
		}
		for _, key := range []string{"tls_ca_certificates", "tls_ca_allow_name_mismatch", "tls_insecure_skip_verify"} {
			if _, ok := wire[key]; ok {
				t.Fatalf("model config added TLS field %s", key)
			}
		}
	}
}
