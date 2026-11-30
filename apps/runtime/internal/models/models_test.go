/**
 * [INPUT]: 依赖同步自 agent 的模型能力表。
 * [OUTPUT]: 验证显式思考档位优先、缺省能力回退客户端五档。
 * [POS]: models 的思考能力契约回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package models

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

type effortCatalog struct {
	tlsCatalog
	model AgentModel
}

func (c effortCatalog) Models() []AgentModel { return []AgentModel{c.model} }

func TestDeploymentThinkingEfforts(t *testing.T) {
	for _, tc := range []struct {
		name, declaration, efforts, control string
		want                                engine.Thinking
	}{
		{"legacy", "", "", "", engine.Thinking{Enabled: true, Effort: "high"}},
		{"subset", `,"thinking_efforts":["low","max"]`, `["low","max"]`, "", engine.Thinking{Enabled: true, Effort: "low"}},
		{"omit", `,"thinking_efforts":[]`, "[]", "standard", engine.Thinking{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var model AgentModel
			if err := json.Unmarshal([]byte(`{"id":"deployment","model":"private-vllm@deployment","protocol":"openai_chat_completions"`+tc.declaration+"}"), &model); err != nil {
				t.Fatal(err)
			}
			r := NewRegistry(nil, effortCatalog{tlsCatalog{"https://example.test"}, model})
			config, err := r.RuntimeConfig(model.ID, &engine.Thinking{Enabled: true, Effort: "high"})
			if err != nil || config == nil || *config.Thinking != tc.want || config.ThinkingControl != tc.control {
				t.Fatalf("config = %+v, error = %v", config, err)
			}
			for _, value := range []any{model, config} {
				wire, err := json.Marshal(value)
				if err != nil {
					t.Fatal(err)
				}
				var fields map[string]json.RawMessage
				if err := json.Unmarshal(wire, &fields); err != nil {
					t.Fatal(err)
				}
				if got := string(fields["thinking_efforts"]); got != tc.efforts {
					t.Fatalf("wire efforts = %q, want %q", got, tc.efforts)
				}
			}
		})
	}
}

func TestThinkingCapabilitiesPreferAgentDeclaration(t *testing.T) {
	five := []string{"minimal", "low", "medium", "high", "xhigh"}
	tests := []struct {
		name       string
		protocol   string
		model      string
		want       []string
		canDisable bool
	}{
		{name: "DeepSeek declaration", protocol: "anthropic", model: "deepseek-v4-flash", want: five, canDisable: true},
		{name: "Kimi declaration", protocol: "anthropic", model: "kimi-k3", want: []string{"low", "high", "max"}, canDisable: false},
		{name: "missing declaration", protocol: "anthropic", model: "kimi-k2.5", want: five, canDisable: true},
		{name: "Responses declaration", protocol: "openai_responses", model: "kimi-k3", want: []string{"low", "high", "max"}, canDisable: false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ThinkingCapabilities(tc.protocol, tc.model, "")
			if got.CanDisable != tc.canDisable || !slices.Equal(got.Efforts, tc.want) {
				t.Fatalf("capabilities = %+v, want disable=%v efforts=%v", got, tc.canDisable, tc.want)
			}
		})
	}
}

func TestIsChatRequiresTextKindAndChatProtocol(t *testing.T) {
	tests := []struct {
		kind, protocol string
		want           bool
	}{
		{"", "anthropic", true},
		{"text", "openai_responses", true},
		{"text", "image_generation", false},
		{"text", "video_generation", false},
		{"image", "image_generation", false},
		// 类型不是文本就不能对话，哪怕协议是对话协议
		{"image", "anthropic", false},
		{"video", "openai_chat_completions", false},
		{"something_new", "anthropic", false},
	}
	for _, tc := range tests {
		m := AgentModel{Kind: tc.kind, Protocol: tc.protocol}
		if got := m.IsChat(); got != tc.want {
			t.Fatalf("IsChat(kind=%q, protocol=%q) = %v, want %v", tc.kind, tc.protocol, got, tc.want)
		}
	}
}
