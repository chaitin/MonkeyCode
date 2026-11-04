// [INPUT]: 依赖真实任务事件、历史投影、检查点与恢复重放。
// [OUTPUT]: 验证停止通知只更新任务，保留原消息和用时，旧检查点重建时移除多余思考。
// [POS]: 后台任务停止与转录分离的存储回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"
)

func TestStoppedTaskNotificationOnlyUpdatesTask(t *testing.T) {
	for _, taskType := range []string{"process", "agent"} {
		for _, status := range []string{"idle", "running", "error"} {
			t.Run(taskType+"/"+status, func(t *testing.T) {
				f := newHistoryFixture(t)
				name := "Bash"
				if taskType == "agent" {
					name = "Agent"
				}
				f.start("启动任务")
				f.event("tool_call", map[string]any{"id": "call-1", "name": name, "input": map[string]any{
					"command": "preview", "description": "预览任务", "run_in_background": true,
				}})
				f.event("tool_result", map[string]any{"id": "call-1", "name": name, "content": map[string]any{
					"task_id": "task-1", "task_type": taskType, "status": "running",
				}})
				f.finish()
				switch status {
				case "running":
					f.start("继续处理")
					f.event("model_delta", map[string]any{"text": "正在处理其他工作"})
				case "error":
					f.record("in", "turn/stopped", map[string]any{"stop_reason": "error", "error": "upstream unavailable"})
				}
				before := f.page(f.store, PageOptions{})
				if before.Session.Tasks == nil || len(*before.Session.Tasks) != 1 || (*before.Session.Tasks)[0].Status != "running" {
					t.Fatal("fixture did not launch a running task")
				}
				f.event("task_notification", map[string]any{
					"task_id": "task-1", "task_type": taskType, "description": "预览任务", "status": "stopped", "exit_code": -1,
				})
				after := f.page(f.store, PageOptions{})
				if !reflect.DeepEqual(after.Messages, before.Messages) || !reflect.DeepEqual(after.ToolCalls, before.ToolCalls) {
					t.Fatalf("stop notification changed transcript or message timings: %#v", after.Messages)
				}
				if after.Session.Status != before.Session.Status || after.Session.LastError != before.Session.LastError {
					t.Fatal("stop notification changed the parent turn status or error")
				}
				if got := f.store.HasPending("session"); got != (status == "running") {
					t.Fatalf("pending turn = %v, parent status = %s", got, status)
				}
				task := (*after.Session.Tasks)[0]
				if task.Status != "stopped" || task.FinishedAt == nil || task.ExitCode == nil || *task.ExitCode != -1 {
					t.Fatalf("stop notification lost task state: %#v", task)
				}
				if status == "running" {
					f.finish()
				}
				want := f.page(f.store, PageOptions{})
				f.store.Release("session")
				recovered := f.page(f.open(), PageOptions{})
				if !reflect.DeepEqual(recovered.Messages, want.Messages) || !reflect.DeepEqual(recovered.Session.Tasks, want.Session.Tasks) {
					t.Fatal("reopening restored an extra thought or lost task state")
				}
			})
		}
	}
}

func TestOtherTaskNotificationsRemainInTranscript(t *testing.T) {
	for _, taskType := range []string{"process", "agent"} {
		for _, status := range []string{"completed", "error", "matched"} {
			t.Run(taskType+"/"+status, func(t *testing.T) {
				f := newHistoryFixture(t)
				f.record("in", "turn/started", map[string]any{"source": "notification"})
				data := map[string]any{"task_id": "task-1", "task_type": taskType, "description": "预览任务", "status": status}
				f.event("task_notification", data)
				f.finish()
				messages := f.page(f.store, PageOptions{}).Messages
				if len(messages) != 1 || len(messages[0].Parts) != 1 || messages[0].Parts[0].Type != "thought" ||
					messages[0].Parts[0].Text == nil || *messages[0].Parts[0].Text != TaskNotificationText(data) {
					t.Fatalf("lost normal task notification: %#v", messages)
				}
				if origin := messages[0].Origin; origin == nil || origin.Type != "notification" || len(origin.Tasks) != 1 || origin.Tasks[0].Status != status {
					t.Fatalf("lost notification turn origin: %#v", origin)
				}
			})
		}
	}
}

func TestStoppedTaskNotificationRebuildsOldTranscript(t *testing.T) {
	f := newHistoryFixture(t)
	f.turn("完成")
	f.event("task_notification", map[string]any{"task_id": "task-1", "task_type": "process", "status": "stopped"})
	f.store.Release("session")
	events := f.read("events.jsonl")

	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta["schema_version"] = 3
	legacy := &ReplayRecord{Version: ReplayVersion, FromSeq: 4, ToSeq: 4, Message: &Message{
		ID: "a-stop", Role: "assistant", StartedAt: 1, EndedAt: new(int64),
		Parts: []Part{textPart("thought", "后台命令「task-1」已停止")},
	}}
	line, err := encodeLine(legacy)
	if err != nil {
		t.Fatal(err)
	}
	replay := append(f.read("replay.jsonl"), line...)
	f.write("replay.jsonl", replay)
	meta["replay_bytes"] = len(replay)
	meta["message_count"] = 3
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)

	page := f.page(f.open(), PageOptions{})
	if len(page.Messages) != 2 {
		t.Fatalf("old stop thought survived rebuilding: %#v", page.Messages)
	}
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("rebuilding modified authoritative events")
	}
}
