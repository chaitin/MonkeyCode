// [INPUT]: 依赖连接展示语言元数据提取与持久操作摘要。
// [OUTPUT]: 验证展示语言不参与操作摘要，保留其他元数据并拒绝非法值。
// [POS]: ACP 连接语言与业务请求的隔离回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"strings"
	"testing"
)

func TestClientLanguageDoesNotChangeOperationPayload(t *testing.T) {
	var first string
	for _, language := range []string{"zh-CN", "en-US"} {
		p := params{"cwd": "/fixture", "_meta": map[string]any{"clientLanguage": language, "operationId": "same-operation", "expectedRevision": float64(2)}}
		got, err := takeClientLanguage(p)
		if err != nil || got != language {
			t.Fatalf("language = %q: %v", got, err)
		}
		meta := p["_meta"].(map[string]any)
		if _, exists := meta["clientLanguage"]; exists || meta["operationId"] != "same-operation" || meta["expectedRevision"] != float64(2) {
			t.Fatalf("business metadata changed: %+v", meta)
		}
		digest, err := operation.Digest(p)
		if err != nil {
			t.Fatal(err)
		}
		if first == "" {
			first = digest
		} else if digest != first {
			t.Fatal("language changed operation digest")
		}
	}
	for _, value := range []any{"", strings.Repeat("x", 65), true, nil, []any{"zh-CN"}} {
		if _, err := takeClientLanguage(params{"_meta": map[string]any{"clientLanguage": value}}); err == nil {
			t.Fatalf("accepted invalid language: %#v", value)
		}
	}
	if got, err := takeClientLanguage(params{}); got != "" || err != nil {
		t.Fatal("legacy request rejected")
	}
}
