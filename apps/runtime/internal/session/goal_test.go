// [INPUT]: 依赖实际存储与目标状态通知。
// [OUTPUT]: 验证目标持久版本、跨目标迟到回执和清除状态同步。
// [POS]: 会话目标投影回归，不启动模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"testing"
)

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
