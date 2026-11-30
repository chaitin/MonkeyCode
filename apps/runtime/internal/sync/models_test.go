// [INPUT]: 个人对话模型的写入参数。
// [OUTPUT]: 验证最大输出必须给输入至少留出一个 Token。
// [POS]: sync 模型写入边界的容量回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"reflect"
	"testing"
)

func TestWriteThinkingEfforts(t *testing.T) {
	caps := map[string]any{"context_window_tokens": 4096.0, "max_output_tokens": 1024.0, "supports_vision": false}
	input := map[string]any{"protocol": "openai_chat_completions", "model_id": "private", "display_name": "Private", "base_url": "https://example.test", "advanced_config": caps}
	for _, tc := range []struct {
		raw   any
		want  []string
		valid bool
	}{
		{[]any{}, []string{}, true}, {[]any{"low", "max"}, []string{"low", "max"}, true}, {[]any{"high", "high"}, nil, false}, {[]any{"turbo"}, nil, false}, {nil, nil, false}, {"low", nil, false},
	} {
		caps["thinking_efforts"] = tc.raw
		body, err := validateModelInput(input, false)
		if (err == nil) != tc.valid {
			t.Fatalf("%#v: %v", tc.raw, err)
		}
		if tc.valid && !reflect.DeepEqual(body["advanced_config"].(map[string]any)["thinking_efforts"], tc.want) {
			t.Fatalf("lost efforts: %#v", body)
		}
	}
}

func TestChatModelOutputLimit(t *testing.T) {
	limits := map[string]any{"context_window_tokens": 4096.0, "max_output_tokens": 4096.0, "supports_vision": false}
	input := map[string]any{
		"protocol": "anthropic", "model_id": "chat", "display_name": "Chat",
		"api_key": "test-key", "base_url": "https://example.test", "advanced_config": limits,
	}
	for _, output := range []float64{4095, 4096, 4097} {
		limits["max_output_tokens"] = output
		_, err := validateModelInput(input, true)
		if (err == nil) != (output < 4096) {
			t.Errorf("context 4096, output %.0f: unexpected validation result: %v", output, err)
		}
	}
}
