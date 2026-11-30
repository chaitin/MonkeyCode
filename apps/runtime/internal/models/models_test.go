/**
 * [INPUT]: 依赖同步自 agent 的模型能力表。
 * [OUTPUT]: 验证服务端默认档、关闭、失效偏好与缺少声明时的引擎回退。
 * [POS]: models 的思考能力契约回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package models

import (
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
	const id = "deployment"
	model := AgentModel{ID: id, Model: "private-vllm@deployment", Protocol: "openai_chat_completions"}
	registry := func() *Registry { return NewRegistry(nil, effortCatalog{tlsCatalog{"https://example.test"}, model}) }
	check := func(value *engine.Thinking, want engine.Thinking) {
		t.Helper()
		cfg, err := registry().RuntimeConfig(id, value)
		if err != nil || cfg == nil || *cfg.Thinking != want {
			t.Fatalf("config=%+v error=%v want=%+v", cfg, err, want)
		}
	}
	check(nil, engine.Thinking{Enabled: true, Effort: "medium"})
	model.Reasoning = &ReasoningConfig{[]string{"low", "high"}, "high"}
	check(nil, engine.Thinking{Enabled: true, Effort: "high"})
	check(&engine.Thinking{}, engine.Thinking{})
	stale := engine.Thinking{Enabled: true, Effort: "max"}
	check(registry().SavedThinking(id, &stale), engine.Thinking{Enabled: true, Effort: "high"})
	if _, err := registry().RuntimeConfig(id, &stale); err == nil {
		t.Fatal("显式请求必须拒绝未声明档位")
	}
	model.Reasoning = &ReasoningConfig{[]string{}, "none"}
	check(nil, engine.Thinking{})
	model.Reasoning = nil
	enabled := false
	model.SupportsReasoning = &enabled
	check(nil, engine.Thinking{})
	if _, err := registry().RuntimeConfig(id, &stale); err == nil {
		t.Fatal("已关闭推理的模型不应接受显式档位")
	}
	enabled = true
	check(registry().SavedThinking(id, &stale), engine.Thinking{Enabled: true, Effort: "medium"})
}

func TestDeclaredEffortsRespectNativeThinkingControl(t *testing.T) {
	for _, tc := range []struct{ model, protocol string }{
		{"kimi-k3", "anthropic"}, {"qwen3.8-2.4t-a95b", "openai_chat_completions"},
	} {
		model := AgentModel{ID: "deployment", Model: tc.model, Protocol: tc.protocol, Reasoning: &ReasoningConfig{[]string{"low", "high"}, "high"}}
		registry := NewRegistry(nil, effortCatalog{tlsCatalog{"https://example.test"}, model})
		on, err := registry.RuntimeConfig(model.ID, nil)
		if err != nil || !on.Thinking.Enabled || on.Thinking.Effort != "high" || !slices.Equal(*on.ThinkingEfforts, model.Reasoning.SupportedEfforts) {
			t.Fatalf("%s native config=%+v err=%v", tc.model, on, err)
		}
		if off, err := registry.RuntimeConfig(model.ID, &engine.Thinking{}); err == nil || off != nil {
			t.Fatalf("%s accepted explicit off", tc.model)
		}
		if saved := registry.SavedThinking(model.ID, &engine.Thinking{}); saved != nil {
			t.Fatalf("%s restored unavailable off", tc.model)
		}
		model.Reasoning.DefaultEffort = "none"
		if off, err := registry.RuntimeConfig(model.ID, nil); err == nil || off != nil {
			t.Fatalf("%s accepted unavailable default", tc.model)
		}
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
