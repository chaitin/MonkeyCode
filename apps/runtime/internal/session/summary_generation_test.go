// [INPUT]: 会话创建、恢复、单轮入口与真实 stdio 适配器。
// [OUTPUT]: 验证摘要生成偏好显式传给引擎，恢复时重传最新设置，展示开关不干扰生成。
// [POS]: 摘要生成从本机配置到引擎请求的接线回归，不调用模型。
// [PROTOCOL]: 变更时检查 guidelines.md。
package session

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSummaryGenerationPreferenceReachesEverySessionCreation(t *testing.T) {
	for _, mode := range []string{"new", "resume", "run-once"} {
		t.Run(mode, func(t *testing.T) {
			capture := filepath.Join(t.TempDir(), "summary-requests.jsonl")
			t.Setenv("MONKEYAI_TEST_SUMMARY_LOG", capture)
			m, _ := resourcesManager(t, &connectorSource{})
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			var live *LiveSession
			if mode == "resume" {
				live = storedSession(t, m, nil)
			}
			// 每次都使用最新生成偏好；展示开关始终关闭，不能覆盖生成设置。
			for _, enabled := range []bool{false, true} {
				// 引擎替身的新建 ID 固定，第二个新会话使用独立资料目录。
				if mode == "new" && enabled {
					m, _ = resourcesManager(t, &connectorSource{})
				}
				display := false
				if _, err := m.deps.Local.SetDisplayPreferences(&display, &enabled); err != nil {
					t.Fatal(err)
				}
				if mode == "resume" {
					if err := m.ensureActive(ctx, live); err != nil {
						t.Fatal(err)
					}
					if err := m.deps.Engine.DestroySession(ctx, live.stored.ID); err != nil {
						t.Fatal(err)
					}
					m.mu.Lock()
					setPhase(live, PhaseCreated, m.log)
					m.mu.Unlock()
				} else if _, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "runOnce": mode == "run-once"}, nil); err != nil {
					t.Fatal(err)
				}
				data, err := os.ReadFile(capture)
				if err != nil {
					t.Fatal(err)
				}
				want := "false"
				if enabled {
					want = "false\ntrue"
				}
				if strings.TrimSpace(string(data)) != want {
					t.Fatalf("%s did not explicitly send generation=%v: %s", mode, enabled, data)
				}
			}
		})
	}
}
