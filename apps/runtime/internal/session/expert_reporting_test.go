/**
 * [INPUT]: 依赖专家切换夹具、会话存储与上报持久状态。
 * [OUTPUT]: 验证专家切换前后及回执前自动开轮的身份；子代理借用父快照时保留自身执行身份和父专家技能归属。
 * [POS]: 会话专家到轮次上报的接线回归；不调用模型或服务端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestExpertSwitchFreezesReportedTurnIdentity(t *testing.T) {
	m, session := expertSwitchFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	for _, target := range []string{"reviewer", "", "reviewer"} {
		if _, err := m.SetExpert(ctx, session.stored.ID, target, nil, nil); err != nil {
			t.Fatal(err)
		}
		if m.deps.Reporting.HasPending(session.stored.ID) {
			t.Fatal("只切换专家就产生了使用轮次")
		}
		m.mu.Lock()
		err := m.beginReport(session, reporting.Input{Kind: "prompt"}, "")
		if err == nil {
			err = m.finishReport(session, &engine.TurnStopped{StopReason: "complete"})
		}
		m.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
	}
	for index, want := range []string{`"reviewer"`, "null", `"reviewer"`} {
		path := filepath.Join(m.deps.ProfileDir, "runtime", "reporting", session.stored.ID, "sealed", fmt.Sprintf("%010d.json", index+1))
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var sealed struct {
			Pending struct {
				Turn reporting.Turn `json:"turn"`
			} `json:"pending"`
		}
		if err := json.Unmarshal(data, &sealed); err != nil {
			t.Fatal(err)
		}
		if string(sealed.Pending.Turn.ExpertID) != want {
			t.Fatalf("第 %d 轮身份随当前专家改变：got %s, want %s", index+1, sealed.Pending.Turn.ExpertID, want)
		}
	}
}

func TestAutonomousTurnBeforeExpertSwitchReplyReportsAppliedExpert(t *testing.T) {
	for _, target := range []string{"reviewer", ""} {
		name := target
		if name == "" {
			name = "general"
		}
		t.Run(name, func(t *testing.T) {
			t.Setenv("MONKEYAI_TEST_EXPERT_SWITCH", "turn-before-reply")
			m, session := expertSwitchFixture(t)
			if target == "" {
				m.mu.Lock()
				err := m.writeState(session, store.StatePatch{"expertId": "reviewer"}, false)
				m.mu.Unlock()
				if err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			if _, err := m.SetExpert(ctx, session.stored.ID, target, nil, nil); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(filepath.Join(m.deps.ProfileDir, "runtime", "reporting", session.stored.ID, "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			var state struct {
				Pending *struct {
					Turn reporting.Turn `json:"turn"`
				} `json:"pending"`
			}
			if err := json.Unmarshal(data, &state); err != nil {
				t.Fatal(err)
			}
			want := "null"
			if target != "" {
				want = `"reviewer"`
			}
			if state.Pending == nil || string(state.Pending.Turn.ExpertID) != want {
				t.Fatalf("切换回执前的自动轮次记到了旧专家：pending=%+v, want=%s", state.Pending, want)
			}
		})
	}
}

func TestChildReportSeparatesExecutorFromBorrowedExpertResources(t *testing.T) {
	for _, scenario := range []struct {
		name, childExpert string
		parentSwitching   bool
	}{
		{"general", "", false},
		{"child-expert", "child-expert", false},
		{"parent-switching", "", true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			const parentID = "10000000-0000-4000-8000-000000000001"
			const childID = "10000000-0000-4000-8000-000000000002"
			profile := t.TempDir()
			sessions, err := store.NewStore(profile, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer sessions.FlushAll()
			reporter, err := reporting.New(reporting.Options{ProfileDir: profile, Device: reporting.Device{MachineID: "20000000-0000-4000-8000-000000000001", ClientType: "desktop"}})
			if err != nil {
				t.Fatal(err)
			}
			defer reporter.Stop()
			m := &Manager{deps: Deps{Reporting: reporter, Store: sessions}, sessions: map[string]*LiveSession{}}
			for _, id := range []string{parentID, childID} {
				info := &store.SessionInfo{ID: id, ExpertID: "monkeyai-design", CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Cwd: t.TempDir(), Mode: "auto", Status: "idle"}
				if id == childID {
					info.ExpertID = scenario.childExpert
					info.Parent = &store.Parent{SessionID: parentID}
				} else if scenario.parentSwitching {
					info.ExpertID = "old-expert"
					info.PendingExpertSwitch = &store.ExpertSwitchIntent{PreviousID: "old-expert", TargetID: "monkeyai-design", ResourceRevision: 2}
				}
				if _, err := sessions.Create(info); err != nil {
					t.Fatal(err)
				}
				info, err = sessions.Live(id)
				if err != nil {
					t.Fatal(err)
				}
				m.sessions[id] = newLiveSession(info, PhaseReady)
			}
			m.sessions[parentID].resourceSnapshot = &engine.ResourceSnapshot{Revision: 2, Items: []engine.ResourceItem{{ID: "expert-skill/ppt", Kind: "skill", Name: "ppt", Enabled: true, Available: true}}}
			if err := m.beginReport(m.sessions[childID], reporting.Input{Kind: "agent"}, ""); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(filepath.Join(profile, "runtime", "reporting", childID, "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			var state struct {
				Pending struct {
					Turn      reporting.Turn                `json:"turn"`
					Resources map[string]reporting.Resource `json:"resources"`
				} `json:"pending"`
			}
			if err := json.Unmarshal(data, &state); err != nil {
				t.Fatal(err)
			}
			want := "null"
			if scenario.childExpert != "" {
				want = `"child-expert"`
			}
			if string(state.Pending.Turn.ExpertID) != want || m.sessions[childID].stored.ExpertID != scenario.childExpert {
				t.Fatalf("子代理误用父专家身份：%s", state.Pending.Turn.ExpertID)
			}
			if skill := state.Pending.Resources["expert-skill/ppt"]; skill.ID != "skill:expert:monkeyai-design:ppt" {
				t.Fatalf("借用的专家技能归属改变：%+v", skill)
			}
			if reporter.HasPending(parentID) {
				t.Fatal("补父会话登记产生了专家使用轮次")
			}
		})
	}
}

func TestExpertReportDoesNotAdoptUncommittedSwitch(t *testing.T) {
	m, session := expertSwitchFixture(t)
	m.mu.Lock()
	defer m.mu.Unlock()
	session.stored.ExpertID = "reviewer"
	session.stored.PendingExpertSwitch = &store.ExpertSwitchIntent{PreviousID: "reviewer", TargetID: "", ResourceRevision: 2}
	session.resourceSnapshot = &engine.ResourceSnapshot{Revision: 1}
	if err := m.beginReport(session, reporting.Input{Kind: "notification"}, ""); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(m.deps.ProfileDir, "runtime", "reporting", session.stored.ID, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	var state struct {
		Pending struct {
			Turn reporting.Turn `json:"turn"`
		} `json:"pending"`
	}
	if err := json.Unmarshal(data, &state); err != nil {
		t.Fatal(err)
	}
	if string(state.Pending.Turn.ExpertID) != `"reviewer"` {
		t.Fatalf("尚未生效的切换改变了轮次专家：%s", state.Pending.Turn.ExpertID)
	}
}
