/**
 * [INPUT]: 依赖同步自 agent 的模型能力表。
 * [OUTPUT]: 验证显式思考档位优先、缺省能力回退客户端五档。
 * [POS]: models 的思考能力契约回归测试。
 */
package models

import (
	"slices"
	"testing"
)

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
