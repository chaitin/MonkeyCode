// [INPUT]: 依赖真实任务事件、状态持久化及检查点重建。
// [OUTPUT]: 验证用户停止记录不被原始任务事件的重新投影抹除。
// [POS]: 任务提示历史在升级与恢复时的持久化回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestUserTaskStopsSurviveProjectionRebuild(t *testing.T) {
	for _, taskType := range []string{"process", "agent"} {
		t.Run(taskType, func(t *testing.T) {
			f := newHistoryFixture(t)
			name := "Bash"
			if taskType == "agent" {
				name = "Agent"
			}
			f.start("启动预览")
			f.event("tool_call", map[string]any{"id": "call", "name": name, "input": map[string]any{"command": "preview", "description": "预览任务", "run_in_background": true}})
			f.event("tool_result", map[string]any{"id": "call", "name": name, "content": map[string]any{"task_id": "task", "task_type": taskType, "status": "running"}})
			f.finish()
			f.event("task_notification", map[string]any{"task_id": "task", "task_type": taskType, "status": "stopped"})
			page := f.page(f.store, PageOptions{})
			tasks := append([]Task(nil), (*page.Session.Tasks)...)
			stops := []int64{*tasks[0].FinishedAt}
			tasks[0].UserStops = stops
			if _, err := f.store.SetState("session", StatePatch{"tasks": tasks}, false); err != nil {
				t.Fatal(err)
			}
			f.store.Release("session")
			var meta map[string]any
			if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
				t.Fatal(err)
			}
			meta["schema_version"] = SchemaVersion - 1
			encoded, err := json.Marshal(meta)
			if err != nil {
				t.Fatal(err)
			}
			f.write("meta.json", encoded)
			rebuilt := f.page(f.open(), PageOptions{})
			if got := (*rebuilt.Session.Tasks)[0].UserStops; !reflect.DeepEqual(got, stops) {
				t.Fatalf("rebuilding lost user stops: %v, want %v", got, stops)
			}
			if !reflect.DeepEqual(rebuilt.Messages, page.Messages) {
				t.Fatal("manual stops changed assistant history")
			}
		})
	}
}
