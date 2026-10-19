/**
 * [INPUT]: 依赖会话创建、恢复与资源更新入口及隔离的引擎协议替身。
 * [OUTPUT]: 验证部署身份进入普通/单轮/恢复配置，变更单独触发热更新且不受规则开关影响。
 * [POS]: runtime 到引擎身份数据的协议回归，不调用真实模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestIdentityReachesCreationRestorationAndHotUpdate(t *testing.T) {
	for _, mode := range []string{"new", "resume", "run-once"} {
		t.Run(mode, func(t *testing.T) {
			capture := filepath.Join(t.TempDir(), "identity-requests.jsonl")
			t.Setenv("MONKEYAI_TEST_IDENTITY_LOG", capture)
			m, _ := resourcesManager(t, &connectorSource{})
			identity := engine.AgentIdentity{ProductName: "当前产品", WorkspaceName: "当前团队"}
			m.resources.deps.identity = func() *engine.AgentIdentity {
				value := identity
				return &value
			}
			readConfigs := func() []*engine.ResourceConfig {
				t.Helper()
				data, err := os.ReadFile(capture)
				if err != nil {
					t.Fatal(err)
				}
				var configs []*engine.ResourceConfig
				for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
					var config engine.ResourceConfig
					if err := json.Unmarshal([]byte(line), &config); err != nil {
						t.Fatal(err)
					}
					configs = append(configs, &config)
				}
				return configs
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			var live *LiveSession
			if mode == "resume" {
				live = storedSession(t, m, nil)
				if err := m.ensureActive(ctx, live); err != nil {
					t.Fatal(err)
				}
			} else {
				created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "runOnce": mode == "run-once"}, nil)
				if err != nil {
					t.Fatal(err)
				}
				if mode == "new" {
					live = m.Find(created["sessionId"].(string))
				}
			}
			configs := readConfigs()
			if len(configs) == 0 || configs[0].Identity == nil || *configs[0].Identity != identity {
				t.Fatalf("%s lost identity in engine request: %+v", mode, configs)
			}
			if mode == "run-once" {
				return
			}
			identity = engine.AgentIdentity{ProductName: "改名后产品"}
			if err := m.ensureActive(ctx, live); err != nil {
				t.Fatal(err)
			}
			configs = readConfigs()
			last := configs[len(configs)-1]
			if last.Identity == nil || *last.Identity != identity || last.Revision <= configs[0].Revision {
				t.Fatalf("identity-only update not sent: %+v", last)
			}
			count := len(configs)
			if err := m.ensureActive(ctx, live); err != nil {
				t.Fatal(err)
			}
			if len(readConfigs()) != count {
				t.Fatal("unchanged identity caused duplicate updates")
			}
		})
	}
}
