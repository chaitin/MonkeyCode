// [INPUT]: 依赖真实管理器、协议替身，以及可选的锁定引擎和本机模型服务。
// [OUTPUT]: 验证专家删除后的切换、准备错误清理与回执丢失恢复。真实引擎验证旧配置失效时回放历史并在原会话续聊。
// [POS]: 专家恢复回归；临时定义不得连接旧依赖或启动模型轮次，所有模型响应均来自本机替身。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func recoveryExpert(id string) map[string]any {
	return map[string]any{"id": id, "name": id, "prompt": "Reply briefly.", "default_model": "", "connectors": []any{}, "builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{}}
}

func retireExpert(t *testing.T, m *Manager, s *LiveSession, inactive bool) {
	t.Helper()
	if _, err := SetLocalExperts(m.deps.ProfileDir, []any{recoveryExpert("analyst")}, nil); err != nil {
		t.Fatal(err)
	}
	m.resources.RefreshCatalogs()
	if inactive {
		if err := m.deps.Engine.DestroySession(t.Context(), s.stored.ID); err != nil {
			t.Fatal(err)
		}
		m.mu.Lock()
		setPhase(s, PhaseCreated, m.log)
		m.resources.onEngineExit(s)
		// 模拟宿主重启：恢复不得依赖尚留在内存里的旧专家定义。
		s.resourceExpert = nil
		m.mu.Unlock()
	}
}

func TestDeletedExpertSwitch(t *testing.T) {
	for _, inactive := range []bool{false, true} {
		for _, mode := range []string{"", "lost-reply", "reject"} {
			for _, target := range []string{"", "analyst"} {
				t.Run(fmt.Sprintf("inactive=%v/mode=%s/target=%s", inactive, mode, target), func(t *testing.T) {
					t.Setenv("MONKEYAI_TEST_EXPERT_SWITCH", mode)
					logPath := filepath.Join(t.TempDir(), "configs.jsonl")
					t.Setenv("MONKEYAI_TEST_IDENTITY_LOG", logPath)
					m, s := expertSwitchFixture(t)
					ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
					defer cancel()
					m.mu.Lock()
					err := m.writeState(s, store.StatePatch{"expertId": "reviewer"}, false)
					m.mu.Unlock()
					if err != nil {
						t.Fatal(err)
					}
					if err := m.ensureActive(ctx, s); err != nil {
						t.Fatal(err)
					}
					retireExpert(t, m, s, inactive)
					s.skillPreparationError = "expert_unavailable"
					cwd, id := s.stored.Cwd, s.stored.ID
					for attempt := 0; attempt < 2; attempt++ {
						result, err := m.SetExpert(ctx, id, target, nil, nil)
						if mode == "reject" {
							if err == nil || !strings.Contains(err.Error(), "switch rejected") || s.stored.ExpertID != "reviewer" || (inactive && isActive(s)) {
								t.Fatalf("failed switch leaked recovery state: %v, phase=%s, expert=%s", err, s.phase, s.stored.ExpertID)
							}
						} else if err != nil || result["expertId"] != target || s.stored.ExpertID != target || !isActive(s) {
							t.Fatalf("switch failed: %v, result=%v", err, result)
						}
						if (s.skillPreparationError == "expert_unavailable") != (mode == "reject") {
							t.Fatalf("专家切换后保留了错误的准备状态: %q", s.skillPreparationError)
						}
						if s.stored.PendingExpertSwitch != nil || s.stored.Cwd != cwd || s.stored.ID != id || (*s.stored.Capabilities)["design"]["canvasId"] != "original-canvas" {
							t.Fatal("switch lost task identity or left a pending transaction")
						}
						if mode == "reject" && inactive {
							m.mu.Lock()
							s.resourceAttempt = 0
							m.mu.Unlock()
						}
					}
					data, err := os.ReadFile(logPath)
					if err != nil {
						t.Fatal(err)
					}
					found := false
					lastRecoveryRevision := int64(0)
					for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
						var cfg engine.ResourceConfig
						if err := json.Unmarshal([]byte(line), &cfg); err != nil {
							t.Fatal(err)
						}
						if len(cfg.Experts) != 1 || cfg.Experts[0].Version != "recovery" {
							continue
						}
						found = true
						if cfg.Revision <= lastRecoveryRevision {
							t.Fatal("retry did not advance the engine's durable resource revision")
						}
						lastRecoveryRevision = cfg.Revision
						if cfg.Experts[0].ID != "reviewer" || len(cfg.MCPConfig.Servers) != 0 || len(cfg.Skills) != 0 || len(cfg.Rules) != 0 || cfg.BuiltinTools.Whitelist == nil || len(cfg.BuiltinTools.Whitelist) != 0 {
							t.Fatal("recovery enabled old dependencies or tools")
						}
						if _, err := os.Stat(cfg.Experts[0].Path); !os.IsNotExist(err) {
							t.Fatalf("recovery package was not cleaned: %v", err)
						}
					}
					if found != inactive {
						t.Fatalf("unexpected recovery: %v", found)
					}
				})
			}
		}
	}
}

type recoveryCatalog struct {
	creationCatalog
	url       string
	withdrawn atomic.Bool
}

func (c *recoveryCatalog) Gateway() *models.Gateway { return &models.Gateway{BaseURL: c.url} }
func (c *recoveryCatalog) Models() []models.AgentModel {
	id := "fixture"
	if c.withdrawn.Load() {
		id = "replacement"
	}
	return []models.AgentModel{{ID: id, Model: id, Protocol: models.ChatProtocols[0], ContextWindowTokens: 128000}}
}

func TestDeletedExpertRecoveryWithRealEngine(t *testing.T) {
	bin := os.Getenv("MONKEYAI_TEST_EXPERT_ENGINE")
	if bin == "" {
		t.Skip("set MONKEYAI_TEST_EXPERT_ENGINE to the pinned engine binary")
	}
	for _, target := range []string{"", "analyst"} {
		t.Run("target="+target, func(t *testing.T) {
			var mu sync.Mutex
			var prompts []string
			var promptModels []string
			autonomousTurns := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					Model    string            `json:"model"`
					Stream   bool              `json:"stream"`
					Messages json.RawMessage   `json:"messages"`
					Tools    []json.RawMessage `json:"tools"`
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					return
				}
				if !request.Stream {
					_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"fixture"}}]}`))
					return
				}
				// 标题生成不带工具；模型请求检查主对话，turn/started 另外检查引擎自主续跑。
				if len(request.Tools) > 0 {
					mu.Lock()
					prompts = append(prompts, string(request.Messages))
					promptModels = append(promptModels, request.Model)
					mu.Unlock()
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte("data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Fixture response.\"}}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":2,\"total_tokens\":12}}\n\ndata: [DONE]\n\n"))
			}))
			defer upstream.Close()
			catalog := &recoveryCatalog{url: upstream.URL}
			m, _ := resourcesManagerWithEngine(t, &connectorSource{}, catalog, engine.Options{Bin: bin, Env: map[string]string{"OHMYAGENT_DISABLE_CRON": "1"}})
			m.deps.Engine.Handlers().TurnStarted = append(m.deps.Engine.Handlers().TurnStarted, func(string, string) { mu.Lock(); autonomousTurns++; mu.Unlock() })
			if _, err := SetLocalExperts(m.deps.ProfileDir, []any{recoveryExpert("reviewer")}, nil); err != nil {
				t.Fatal(err)
			}
			m.resources.RefreshCatalogs()
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			cwd := t.TempDir()
			created, err := m.NewSession(ctx, cwd, map[string]any{"model": "fixture", "profile": "reviewer"}, nil)
			if err != nil {
				t.Fatal(err)
			}
			id := created["sessionId"].(string)
			s := m.Find(id)
			prompt := func(text string) {
				t.Helper()
				if _, err := m.Prompt(ctx, id, []map[string]any{{"type": "text", "text": text}}, nil); err != nil {
					t.Fatal(err)
				}
			}
			prompt("Remember the marker before deletion.")
			retireExpert(t, m, s, true)
			nextModel := "fixture"
			if target == "" {
				catalog.withdrawn.Store(true)
				nextModel = "replacement"
			}
			client, wire := testClient(t, m.deps.Clients, nil)
			if _, err := m.LoadSession(ctx, id, client); err != nil {
				t.Fatalf("旧配置失效时无法读取原会话历史: %v", err)
			}
			for found := false; !found; {
				select {
				case frame := <-wire.outgoing:
					found = strings.Contains(string(frame), "Remember the marker before deletion.")
				case <-ctx.Done():
					t.Fatal("没有回放原会话的消息")
				}
			}
			client.Close()
			if nextModel == "replacement" {
				if _, err := m.SetModel(ctx, id, nextModel, nil, false, nil, nil); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := m.SetExpert(ctx, id, target, nil, nil); err != nil {
				t.Fatal(err)
			}
			mu.Lock()
			count, started := len(prompts), autonomousTurns
			mu.Unlock()
			if count != 1 || started != 0 {
				t.Fatalf("recovery started an unrequested model turn: requests=%d, turns=%d", count, started)
			}
			prompt("Continue after deletion.")
			mu.Lock()
			defer mu.Unlock()
			if len(prompts) != 2 || !strings.Contains(prompts[1], "Remember the marker before deletion.") || !strings.Contains(prompts[1], "Fixture response.") || !strings.Contains(prompts[1], "Continue after deletion.") {
				t.Fatalf("history was lost or replayed: %v", prompts)
			}
			if promptModels[0] != "fixture" || promptModels[1] != nextModel {
				t.Fatalf("模型请求未使用会话选择: %v", promptModels)
			}
			if s.stored.ID != id || s.stored.Cwd != cwd || s.stored.ExpertID != target {
				t.Fatal("task identity changed")
			}
		})
	}
}
