// [INPUT]: 依赖共享资源配置装饰入口。
// [OUTPUT]: 验证普通与单轮会话有语言时下发，无语言时不强制指定。
// [POS]: 客户端输出语言的默认值回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestResponseLanguageDecoration(t *testing.T) {
	r := newResources(resourcesDeps{})
	for _, language := range []string{"", "zh-CN", "en-US"} {
		config := r.decorate(&engine.ResourceConfig{}, store.ResourcePreferences{}, CapabilityScope{}, nil, language)
		if config.ResponseLanguage != language {
			t.Fatalf("response language = %q want %q", config.ResponseLanguage, language)
		}
		if config.ExpertDisplay != nil {
			t.Fatal("ordinary session acquired expert labels")
		}
	}
}
