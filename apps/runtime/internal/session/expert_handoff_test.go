package session

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestExpertHandoffDroppedOnInterruptedTurn(t *testing.T) {
	for _, reason := range []string{"interrupted", "error", "max_turns"} {
		t.Run(reason, func(t *testing.T) {
			m, s := expertSwitchFixture(t)
			m.mu.Lock()
			defer m.mu.Unlock()
			turn := newTurn()
			turn.handoff = &expertHandoff{target: "reviewer"}
			s.turn = turn
			m.finishTurn(s, &engine.TurnStopped{SessionID: s.stored.ID, StopReason: reason})
			select {
			case <-turn.done:
			default:
				t.Fatal("原轮次没有结束")
			}
			if s.handoff != nil || s.stored.ExpertID != "" || s.stored.PendingExpertSwitch != nil {
				t.Fatal("未正常结束的轮次仍触发交接")
			}
		})
	}
}

func TestRejectPromotingTemporaryExpertPreservesReturnAddress(t *testing.T) {
	t.Setenv("MONKEYAI_TEST_EXPERT_SWITCH", "reject")
	m, s := expertSwitchFixture(t)
	previous := "reviewer"
	m.mu.Lock()
	err := m.writeState(s, store.StatePatch{"returnExpertId": &previous}, false)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	// Same current expert, different scope. Reading just the ID would mistake a
	// rejected scope change for a successful commit.
	if _, err = m.SetExpert(t.Context(), s.stored.ID, "", nil, nil); err == nil {
		t.Fatal("引擎拒绝后仍报告切换成功")
	}
	if s.stored.ReturnExpertID == nil || *s.stored.ReturnExpertID != previous || s.stored.PendingExpertSwitch != nil {
		t.Fatal("切换失败丢失原专家")
	}
}

func TestTaskExpertConnectorLifetime(t *testing.T) {
	for _, scenario := range []string{"return", "user-keeps-one", "promote"} {
		t.Run(scenario, func(t *testing.T) {
			// Even if the switch acknowledgement is lost, readback must commit the overrides together with the role.
			t.Setenv("MONKEYAI_TEST_EXPERT_SWITCH", "lost-reply")
			capture := filepath.Join(t.TempDir(), "config.jsonl")
			t.Setenv("MONKEYAI_TEST_IDENTITY_LOG", capture)
			ids := []string{connectorKept, connectorDeleted, connectorExtra}
			source := &connectorSource{}
			var rows []map[string]any
			var deps []any
			for _, id := range ids {
				rows = append(rows, nonIndependentConnector(id, "none"))
				deps = append(deps, map[string]any{"connector_id": id, "required": true})
			}
			source.publish(rows...)
			source.resolve = resolveWithAuthorizationModes(rows...)
			m, _ := resourcesManager(t, source)
			s := storedSession(t, m, map[string]string{})
			if _, err := SetLocalExperts(m.deps.ProfileDir, []any{map[string]any{"id": "linked", "name": "Linked", "prompt": "Use linked tools", "default_model": "", "builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{}, "connectors": deps}}, nil); err != nil {
				t.Fatal(err)
			}
			m.resources.RefreshCatalogs()
			kept, off, absent := store.ConnectorEnabledKey(ids[0]), store.ConnectorEnabledKey(ids[1]), store.ConnectorEnabledKey(ids[2])
			m.mu.Lock()
			prefs := m.resources.preferences(s).Clone()
			prefs.Enabled = map[string]bool{kept: true, off: false}
			err := m.writeState(s, store.StatePatch{"resourcePreferences": prefs}, false)
			m.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			if _, err = m.setExpert(t.Context(), s.stored.ID, "linked", nil, nil, &expertHandoff{mode: "task", valid: func() bool { return true }}); err != nil {
				t.Fatal(err)
			}
			info, err := m.deps.Store.Get(s.stored.ID)
			if err != nil {
				t.Fatal(err)
			}
			if marked, ok := info.TaskConnectorOverrides[absent]; !ok || marked || !info.TaskConnectorOverrides[off] || len(info.TaskConnectorOverrides) != 2 {
				t.Fatal("临时开启来源错误", info.TaskConnectorOverrides)
			}
			if scenario == "user-keeps-one" {
				yes := true
				if _, err = m.resources.change(t.Context(), s, store.PreferenceChange{Kind: "resource", ID: absent, Enabled: &yes}, nil); err != nil {
					t.Fatal(err)
				}
			}
			target := ""
			if scenario == "promote" {
				target = "linked"
			}
			if _, err = m.SetExpert(t.Context(), s.stored.ID, target, nil, nil); err != nil {
				t.Fatal(err)
			}
			info, err = m.deps.Store.Get(s.stored.ID)
			if err != nil {
				t.Fatal(err)
			}
			want := map[string]bool{kept: true, off: scenario == "promote"}
			if scenario != "return" {
				want[absent] = true
			}
			if info.ReturnExpertID != nil || len(info.TaskConnectorOverrides) != 0 {
				t.Fatal("临时调用未结束", info)
			}
			for _, id := range ids {
				k := store.ConnectorEnabledKey(id)
				on, ok := info.ResourcePreferences.Enabled[k]
				v, present := want[k]
				if on != v || ok != present {
					t.Errorf("恢复后 %s=%v（存在 %v），期望 %v（存在 %v）", k, on, ok, v, present)
				}
			}
			// Check the actual configuration sent to the engine, not just stored switches.
			b, err := os.ReadFile(capture)
			if err != nil {
				t.Fatal(err)
			}
			var final engine.ResourceConfig
			for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
				var cfg engine.ResourceConfig
				if err := json.Unmarshal([]byte(line), &cfg); err != nil {
					t.Fatal(err)
				}
				if cfg.Revision >= final.Revision {
					final = cfg
				}
			}
			actual := map[string]bool{}
			for _, srv := range final.MCPConfig.Servers {
				if srv.Connector != nil {
					actual[store.ConnectorEnabledKey(srv.Connector.ID)] = srv.Enabled == nil || *srv.Enabled
				}
			}
			for _, id := range ids {
				k := store.ConnectorEnabledKey(id)
				if actual[k] != want[k] {
					t.Errorf("引擎连接器 %s=%v，期望 %v", id, actual[k], want[k])
				}
			}
		})
	}
}
