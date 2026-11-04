// [INPUT]: 依赖实际存储与目标状态通知。
// [OUTPUT]: 验证新目标 2 亿 Token 系统默认预算、自定义预算继承与旧目标隔离、目标持久版本、跨目标迟到回执、清除状态同步，以及真实目标先于思考回显且内部续跑不冒充用户。
// [POS]: 会话目标投影回归，不启动模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"testing"
)

func TestGoalConversationAnnouncesObjectiveBeforeThought(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	info, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	registry := NewRegistry(nil)
	client, wire := testClient(t, registry, nil)
	registry.SetSnapshots(client, true)
	registry.Watch(info.ID, client)
	s := newLiveSession(info, PhaseReady)
	m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{info.ID: s}}
	push := func(method string, params map[string]any) {
		t.Helper()
		params["session_id"] = info.ID
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
		m.onEngineMessage(engine.Exchange{SessionID: info.ID, Direction: "in", Message: raw})
		if method == "event/stream" {
			body, _ := json.Marshal(params)
			var event engine.Event
			_ = json.Unmarshal(body, &event)
			m.onEngineEvent(&event)
		}
	}
	next := func(want string) jsonrpc.Message {
		t.Helper()
		select {
		case frame := <-wire.outgoing:
			var message jsonrpc.Message
			if json.Unmarshal(frame, &message) != nil || message.Method != want {
				t.Fatalf("wanted %s, got %s", want, frame)
			}
			return message
		case <-time.After(time.Second):
			t.Fatal("missing goal conversation notification")
			return jsonrpc.Message{}
		}
	}
	push("goal/updated", map[string]any{"mutation_origin": "user", "goal": map[string]any{
		"goal_id": "g", "objective": "完成真实目标", "objective_revision": 1, "generation": 1,
		"continuation_index": 0, "status": "active", "is_current": true,
	}})
	first := next("_monkeyai/session/message")
	var payload struct {
		Message store.Message `json:"message"`
	}
	if err := json.Unmarshal(first.Params, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Message.Role != "user" || *payload.Message.Parts[0].Text != "完成真实目标" {
		t.Fatalf("first message is not the submitted objective: %s", first.Params)
	}
	push("turn/started", map[string]any{"source": "goal"})
	push("event/stream", map[string]any{"source": "goal", "type": "user_message", "data": map[string]any{"message": "Internal continuation instruction."}})
	push("event/stream", map[string]any{"source": "goal", "type": "thinking_delta", "data": map[string]any{"text": "先核对目标"}})
	thought := next("session/update")
	var update struct {
		Update struct {
			Kind string `json:"sessionUpdate"`
		} `json:"update"`
	}
	_ = json.Unmarshal(thought.Params, &update)
	if update.Update.Kind != "agent_thought_chunk" {
		t.Fatalf("internal prompt appeared before thought: %s", thought.Params)
	}
}

func TestGoalDefaultsUseSystemBudgetWithoutCustomization(t *testing.T) {
	for _, local := range []*store.LocalConfig{nil, store.NewLocalConfig(t.TempDir(), nil, true)} {
		m := &Manager{deps: Deps{Local: local}}
		control, err := m.goalControl(GoalRequest{Action: "create"})
		if err != nil || control.Limits == nil || control.Limits.TokenBudget == nil || *control.Limits.TokenBudget != 200_000_000 {
			t.Fatalf("missing system budget: %+v %v", control, err)
		}
	}
}

func TestGoalDefaultsOnlyApplyToNewGoals(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, nil, true)
	m := &Manager{deps: Deps{Local: local}}
	first := int64(50_000)
	if _, err := local.SetGoalPreferences(&first); err != nil {
		t.Fatal(err)
	}
	control, err := m.goalControl(GoalRequest{SessionID: "s", RequestID: "stable", Action: "create", Objective: "Finish tests"})
	if err != nil || control.Limits == nil || control.Limits.TokenBudget == nil || *control.Limits.TokenBudget != first || !control.ExpectedAbsent {
		t.Fatalf("default missing: %+v %v", control, err)
	}
	second := int64(75_000)
	if _, err := local.SetGoalPreferences(&second); err != nil {
		t.Fatal(err)
	}
	next, err := m.goalControl(GoalRequest{Action: "create"})
	if err != nil || next.Limits == nil || *next.Limits.TokenBudget != second || *control.Limits.TokenBudget != first {
		t.Fatal("new default changed an existing request")
	}
	for _, action := range []string{"get", "edit", "pause", "resume", "clear"} {
		request, err := m.goalControl(GoalRequest{Action: action})
		if err != nil || request.Limits != nil {
			t.Fatalf("%s unexpectedly changed a goal budget", action)
		}
	}
	if _, err := local.SetGoalPreferences(nil); err != nil {
		t.Fatal(err)
	}
	next, err = m.goalControl(GoalRequest{Action: "create"})
	if err != nil || next.Limits == nil || next.Limits.TokenBudget == nil || *next.Limits.TokenBudget != 200_000_000 {
		t.Fatal("clearing customization did not restore the system budget")
	}
	if err := os.WriteFile(filepath.Join(profile, "prefs.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.goalControl(GoalRequest{Action: "create"}); err == nil {
		t.Fatal("unreadable defaults silently created an unlimited goal")
	}
}

func TestGoalSnapshotUsesPersistentVersionAcrossGoals(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	if _, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle"}); err != nil {
		t.Fatal(err)
	}
	info, _ := disk.Live("s")
	m := &Manager{deps: Deps{Store: disk, Clients: NewRegistry(nil)}}
	s := &LiveSession{stored: info}
	put := func(raw string) {
		t.Helper()
		if err := m.rememberGoalLocked(s, json.RawMessage(raw)); err != nil {
			t.Fatal(err)
		}
	}
	put(`{"goal_id":"first","state_version":5,"is_current":true,"status":"active"}`)
	put(`{"goal_id":"first","state_version":4,"is_current":true,"status":"paused"}`)
	var goal struct {
		ID      string `json:"goal_id"`
		Version int    `json:"state_version"`
		Current bool   `json:"is_current"`
	}
	_ = json.Unmarshal(info.Goal, &goal)
	if goal.Version != 5 {
		t.Fatal("older snapshot overwrote newer goal")
	}
	put(`{"goal_id":"second","state_version":9,"is_current":true,"status":"active"}`)
	put(`{"goal_id":"first","state_version":8,"is_current":false,"status":"paused"}`)
	_ = json.Unmarshal(info.Goal, &goal)
	if goal.ID != "second" || goal.Version != 9 {
		t.Fatal("late response restored an old goal")
	}
	put(`{"goal_id":"second","state_version":10,"is_current":false,"status":"paused"}`)
	restored, err := disk.Get("s")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(restored.Goal, &goal)
	if goal.Current {
		t.Fatal("cleared goal was not persisted")
	}
}
