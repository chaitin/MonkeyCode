// [INPUT]: 依赖真实管理器、持久存储与显式专家切换协议替身。
// [OUTPUT]: 验证双向切换、画布保留、并发门禁及回执丢失和暂时未知提交的恢复。
// [POS]: 专家切换事务回归；不调用模型或重放输入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func expertSwitchFixture(t *testing.T) (*Manager, *LiveSession) {
	t.Helper()
	m, _ := resourcesManager(t, &connectorSource{})
	if _, err := SetLocalExperts(m.deps.ProfileDir, []any{map[string]any{"id": "reviewer", "name": "Reviewer", "prompt": "Review current files", "default_model": "", "connectors": []any{}, "builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{}}}, nil); err != nil {
		t.Fatal(err)
	}
	m.resources.RefreshCatalogs()
	s := storedSession(t, m, nil)
	caps := map[string]map[string]any{"design": {"canvasId": "original-canvas", "localDesignPath": ".monkeyai/design/original-canvas", "profile": "implementation"}}
	m.mu.Lock()
	err := m.writeState(s, store.StatePatch{"capabilities": caps}, false)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	return m, s
}

func TestExpertResourceProjectionUsesRevisionBeforeStateVersion(t *testing.T) {
	m, s := expertSwitchFixture(t)
	m.mu.Lock()
	defer m.mu.Unlock()
	s.resourceSnapshot = &engine.ResourceSnapshot{Revision: 10, StateVersion: 100}
	next := &engine.ResourceSnapshot{Revision: 11, StateVersion: 1}
	m.resources.accept(s, next)
	if s.resourceSnapshot != next {
		t.Fatal("new executor snapshot was blocked")
	}
	m.resources.accept(s, &engine.ResourceSnapshot{Revision: 10, StateVersion: 200})
	if s.resourceSnapshot != next {
		t.Fatal("late old executor replaced current snapshot")
	}
}

func TestExpertSwitchPreservesTaskAndRejectsUnsafeBoundaries(t *testing.T) {
	m, s := expertSwitchFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cwd := s.stored.Cwd
	for _, target := range []string{"reviewer", "", "reviewer"} {
		result, err := m.SetExpert(ctx, s.stored.ID, target, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if result["expertId"] != target || m.Find(s.stored.ID) != s || s.stored.Cwd != cwd || s.stored.ExpertID != target || s.stored.PendingExpertSwitch != nil {
			t.Fatalf("task identity changed: %+v", result)
		}
		if (*s.stored.Capabilities)["design"]["canvasId"] != "original-canvas" {
			t.Fatal("canvas was replaced")
		}
		saved, err := m.deps.Store.Get(s.stored.ID)
		if err != nil || saved.ExpertID != target || saved.PendingExpertSwitch != nil {
			t.Fatalf("identity not durable: %+v %v", saved, err)
		}
	}
	stale := uint64(0)
	if _, err := m.SetExpert(ctx, s.stored.ID, "", nil, &stale); err == nil {
		t.Fatal("stale client switched expert")
	}
	m.mu.Lock()
	s.stored.Status = "running"
	m.mu.Unlock()
	if _, err := m.SetExpert(ctx, s.stored.ID, "", nil, nil); err == nil {
		t.Fatal("switch accepted a running foreground turn")
	}
	m.mu.Lock()
	s.stored.Status = "idle"
	m.mu.Unlock()
	if _, err := m.SetExpert(ctx, s.stored.ID, "missing", nil, nil); err == nil {
		t.Fatal("missing expert accepted")
	}
	if s.stored.ExpertID != "reviewer" || s.stored.PendingExpertSwitch != nil {
		t.Fatal("failed preparation damaged the active role")
	}
}

func TestExpertSwitchRecoversLostOrUnknownCommitWithoutReplayingInput(t *testing.T) {
	for _, mode := range []string{"lost-reply", "unknown", "reject"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("MONKEYAI_TEST_EXPERT_SWITCH", mode)
			m, s := expertSwitchFixture(t)
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			_, err := m.SetExpert(ctx, s.stored.ID, "reviewer", nil, nil)
			if mode == "lost-reply" {
				if err != nil || s.stored.ExpertID != "reviewer" || s.stored.PendingExpertSwitch != nil {
					t.Fatalf("lost reply not resolved: %v", err)
				}
			} else if mode == "unknown" {
				if err == nil || s.stored.PendingExpertSwitch == nil || s.stored.ExpertID != "" {
					t.Fatalf("unknown commit guessed a result: %v", err)
				}
				if err := m.ensureActive(ctx, s); err != nil {
					t.Fatal(err)
				}
				if s.stored.ExpertID != "reviewer" || s.stored.PendingExpertSwitch != nil {
					t.Fatal("durable readback did not recover")
				}
			} else if err == nil || s.stored.ExpertID != "" || s.stored.PendingExpertSwitch != nil {
				t.Fatalf("rejected switch damaged previous role: %v", err)
			}
		})
	}
}
