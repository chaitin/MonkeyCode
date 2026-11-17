// [INPUT]: 真实任务工具事件、历史分页、磁盘恢复与旧检查点。
// [OUTPUT]: 验证名称来源、失败隔离、跨页保留与升级补全，原始事件不变。
// [POS]: 会话任务名称的持久投影回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"
)

func TestTaskSubjectSources(t *testing.T) {
	for _, tc := range []struct {
		label, name string
		input       map[string]any
		output      any
		failed      bool
		want        map[string]string
	}{
		{label: "create", name: "TaskCreate", output: map[string]any{"task": map[string]any{"id": "task-1", "subject": " 检查布局 "}}, want: map[string]string{"task-1": "检查布局"}},
		{label: "get", name: "TaskGet", output: map[string]any{"task": map[string]any{"id": "task-1", "subject": "检查布局"}}, want: map[string]string{"task-1": "检查布局"}},
		{label: "rename", name: "TaskUpdate", input: map[string]any{"task_id": "task-1", "subject": "检查兼容性"}, output: "Updated task task-1: [subject]", want: map[string]string{"task-1": "检查兼容性"}},
		{label: "list", name: "TaskList", output: "- task-1 [manual]: pending — 检查布局 [blocked by: agent-1]\r\n- task-2 [manual]: completed — 页面 — 兼容验证 [deps: task-1]\n- process-1 [process]: error — Exit code: 1\n- agent-1 [agent]: running — name: 代理 — description: 不作为名称", want: map[string]string{"task-1": "检查布局", "task-2": "页面 — 兼容验证"}},
		{label: "failed", name: "TaskCreate", output: map[string]any{"task": map[string]any{"id": "task-1", "subject": "不应采纳"}}, failed: true},
		{label: "failed-rename", name: "TaskUpdate", input: map[string]any{"task_id": "task-1", "subject": "不应采纳"}, output: "Error: task not found"},
		{label: "mismatched-rename", name: "TaskUpdate", input: map[string]any{"task_id": "task-1", "subject": "不应采纳"}, output: "Updated task task-2: [subject]"},
		{label: "invalid-id", name: "TaskGet", output: map[string]any{"task": map[string]any{"id": 1, "subject": "不应采纳"}}},
		{label: "incomplete", name: "TaskGet", output: "{\"task\":"},
		{label: "empty", name: "TaskList", output: "No tasks."},
		{label: "script", name: "ExecuteCode", output: "- task-1 [manual]: pending — 不应采纳"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			f := newHistoryFixture(t)
			f.start("处理任务")
			f.event("tool_call", map[string]any{"id": "call", "name": tc.name, "input": tc.input})
			f.event("tool_result", map[string]any{"id": "call", "content": tc.output, "is_error": tc.failed})
			page := f.page(f.store, PageOptions{})
			if !reflect.DeepEqual(page.Session.TaskSubjects, tc.want) {
				t.Fatalf("task subjects = %#v, want %#v", page.Session.TaskSubjects, tc.want)
			}
			if page.Session.Tasks != nil && len(*page.Session.Tasks) != 0 {
				t.Fatal("manual names must not become background tasks")
			}
		})
	}
}

func TestTaskSubjectsSurvivePagingRestartAndSchemaUpgrade(t *testing.T) {
	f := newHistoryFixture(t)
	f.start("创建任务")
	f.event("tool_call", map[string]any{"id": "create", "name": "TaskCreate", "input": map[string]any{"subject": "原名称"}})
	f.event("tool_result", map[string]any{"id": "create", "content": map[string]any{"task": map[string]any{"id": "task-1", "subject": "原名称"}}})
	f.finish()
	f.start("更新任务")
	f.event("tool_call", map[string]any{"id": "rename", "name": "TaskUpdate", "input": map[string]any{"task_id": "task-1", "subject": "检查布局"}})
	f.event("tool_result", map[string]any{"id": "rename", "content": "Updated task task-1: [subject]"})
	f.finish()
	for i := 0; i < 10; i++ {
		f.turn("后续消息")
	}
	limit := float64(2)
	options := PageOptions{Limit: &limit}
	check := func(s *Store) {
		t.Helper()
		page := f.page(s, options)
		if !reflect.DeepEqual(page.Session.TaskSubjects, map[string]string{"task-1": "检查布局"}) || page.OlderCursor == nil || len(page.ToolCalls) != 0 {
			t.Fatalf("latest page lost unloaded task name: %#v", page.Session.TaskSubjects)
		}
		older := f.page(s, PageOptions{Limit: &limit, Cursor: *page.OlderCursor})
		if !reflect.DeepEqual(older.Session.TaskSubjects, page.Session.TaskSubjects) {
			t.Fatal("older page lost session-wide names")
		}
		page.Session.TaskSubjects["task-1"] = "不得修改存储"
		if f.page(s, options).Session.TaskSubjects["task-1"] != "检查布局" {
			t.Fatal("history response shares mutable task names with storage")
		}
	}
	check(f.store)
	f.store.Release("session")
	events := f.read("events.jsonl")
	reopened := f.open()
	check(reopened)
	reopened.Release("session")

	var meta map[string]any
	if err := json.Unmarshal(f.read("meta.json"), &meta); err != nil {
		t.Fatal(err)
	}
	meta["schema_version"] = 9
	meta["taskSubjects"] = map[string]string{"stale": "过期映射"}
	encoded, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	f.write("meta.json", encoded)
	check(f.open())
	if !bytes.Equal(events, f.read("events.jsonl")) {
		t.Fatal("name recovery modified authoritative events")
	}
}
