// [INPUT]: 依赖真实资源库和已保存的历史会话引用账本。
// [OUTPUT]: 测量相同资源配置重复登记时，历史会话数量对耗时和分配的影响。
// [POS]: 会话资源热路径基准；文件准备和首次登记不计入计时。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func BenchmarkRetainUnchangedReferences(b *testing.B) {
	for _, count := range []int{1, 10_000} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			profile := b.TempDir()
			root := store.ResourceRoot(profile)
			relative := "skills/user/local/review/" + strings.Repeat("a", 64)
			sources := map[string][]string{"active": {relative}}
			for i := 0; i < count; i++ {
				sources[fmt.Sprintf("history-%d", i)] = []string{relative}
			}
			if err := store.WriteJSON(filepath.Join(root, ".session-resource-versions.json"), sources); err != nil {
				b.Fatal(err)
			}
			library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
			config := &engine.ResourceConfig{Revision: 1, Skills: []engine.ResourceRef{{Path: filepath.Join(root, filepath.FromSlash(relative)), Enabled: true}}}
			if err := library.Retain("active", config, nil); err != nil {
				b.Fatal(err)
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if err := library.Retain("active", config, nil); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
