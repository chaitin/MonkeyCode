// [INPUT]: 依赖实际状态写入、存储快照与 JSON-RPC 通知。
// [OUTPUT]: 验证超大状态的字段提示、执行标识、结束语义与后台任务摘要。
// [POS]: 状态传输回归；正文保持完整，快路径不等待详情消费。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestStateDetailsKeepExecutionAndTaskSummaryOnControl(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	if _, err := disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "running", ExecutionID: "old"}); err != nil {
		t.Fatal(err)
	}
	info, _ := disk.Live("s")
	registry := NewRegistry(nil)
	client, wire := testClient(t, registry, nil)
	registry.SetStateHTTP(client, true)
	registry.Watch("s", client)
	m := &Manager{deps: Deps{Store: disk, Clients: registry}}
	s := &LiveSession{stored: info}
	large := strings.Repeat("任务👋", 300_000)
	tasks := []store.Task{{ID: "proc", Type: "process", Status: "running", Subject: large, Background: true}}
	m.mu.Lock()
	m.writeState(s, store.StatePatch{"status": "idle", "executionId": nil, "tasks": tasks, "files": []store.FileChange{{Path: "result.txt", Operation: "created"}}}, true)
	m.mu.Unlock()
	var notice struct {
		State    map[string]any `json:"state"`
		Deferred []string       `json:"stateDeferred"`
		Finish   bool           `json:"finish"`
		Summary  struct {
			Running bool `json:"processesRunning"`
			Settled bool `json:"settled"`
		} `json:"taskSummary"`
	}
	select {
	case data := <-wire.outgoing:
		var frame jsonrpc.Message
		if len(data) > inlineContentBytes || json.Unmarshal(data, &frame) != nil || frame.Method != "_monkeyai/session/state" || json.Unmarshal(frame.Params, &notice) != nil {
			t.Fatal("invalid state notice")
		}
	case <-time.After(time.Second):
		t.Fatal("state notice blocked")
	}
	if notice.State["status"] != "idle" || notice.State["executionId"] != nil || !notice.Finish || !notice.Summary.Running || notice.Summary.Settled || len(notice.Deferred) != 2 {
		t.Fatalf("lost control state: %+v", notice)
	}
	result, err := m.StateDetails(context.Background(), "s")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := jsonrpc.Encode(result)
	var detail struct {
		State struct {
			Tasks []store.Task       `json:"tasks"`
			Files []store.FileChange `json:"files"`
		} `json:"state"`
	}
	if json.Unmarshal(data, &detail) != nil || len(detail.State.Tasks) != 1 || detail.State.Tasks[0].Subject != large || len(detail.State.Files) != 1 {
		t.Fatal("state detail lost content")
	}
	m.mu.Lock()
	m.writeState(s, store.StatePatch{"tasks": []store.Task{{ID: "proc", Type: "process", Status: "completed", Subject: "done"}}}, false)
	m.mu.Unlock()
	var small jsonrpc.Message
	select {
	case data := <-wire.outgoing:
		_ = json.Unmarshal(data, &small)
	case <-time.After(time.Second):
		t.Fatal("small state blocked")
	}
	var done map[string]any
	_ = json.Unmarshal(small.Params, &done)
	if done["stateDeferred"] != nil || done["taskSummary"].(map[string]any)["processesRunning"] != false || done["taskSummary"].(map[string]any)["settled"] != true {
		t.Fatal("small task notification lost its completion summary")
	}
}
