// [INPUT]: 依赖真实状态写入、会话存储和观察端、侧栏、能力进程连接。
// [OUTPUT]: 验证侧栏专家身份与配置版本、执行、后台任务及活动时间同步；正文只给观察端，重启不恢复运行标记。 验证目标状态独立广播、清除与摘要体积边界。
// [POS]: 列表通知的边界回归；覆盖大任务正文、队列连续执行及关闭会话时的并发事件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestSidebarStateKeepsTaskAndQueueSummaryWithoutDetails(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	if _, err := disk.Create(&store.SessionInfo{ID: "s", ScheduledSession: true, Cwd: t.TempDir(), ExpertID: "expert-first", ConfigurationRevision: 3, Mode: "auto", Status: "running"}); err != nil {
		t.Fatal(err)
	}
	info, _ := disk.Live("s")
	registry := NewRegistry(nil)
	watcher, watching := testClient(t, registry, nil)
	_, sidebar := testClient(t, registry, nil)
	capability, provider := testClient(t, registry, nil)
	registry.Watch("s", watcher)
	registry.SetCapability(capability, true)
	m := &Manager{deps: Deps{Store: disk, Clients: registry}}
	s := &LiveSession{stored: info}
	read := func(wire *clientTransport) map[string]any {
		t.Helper()
		select {
		case data := <-wire.outgoing:
			var frame jsonrpc.Message
			var notice map[string]any
			if json.Unmarshal(data, &frame) != nil || frame.Method != "_monkeyai/session/state" || json.Unmarshal(frame.Params, &notice) != nil {
				t.Fatalf("invalid notification: %.200s", data)
			}
			return notice
		case <-time.After(time.Second):
			t.Fatal("missing state notification")
			return nil
		}
	}
	write := func(patch store.StatePatch, finish bool) map[string]any {
		t.Helper()
		m.mu.Lock()
		err := m.writeState(s, patch, finish)
		m.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		read(watching)
		return read(sidebar)
	}
	large := strings.Repeat("任务正文", 20_000)
	notice := write(store.StatePatch{"status": "idle", "tasks": []store.Task{{ID: "agent", Type: "agent", Status: "running", Subject: large}, {ID: "proc", Type: "process", Status: "running"}}, "files": []store.FileChange{{Path: "result.txt", Operation: "created"}}}, true)
	state := notice["state"].(map[string]any)
	if _, exists := state["scheduledSession"]; exists {
		t.Fatal("后续摘要覆盖了工作台当前的计划归属")
	}
	if state["expertId"] != "expert-first" || state["configurationRevision"] != float64(3) {
		t.Fatalf("lost expert identity: %+v", state)
	}
	if state["status"] != "idle" || notice["finish"] != true || notice["taskSummary"].(map[string]any)["agentsRunning"] != true || notice["taskSummary"].(map[string]any)["processesRunning"] != true {
		t.Fatalf("lost task state: %+v", notice)
	}
	for _, key := range []string{"tasks", "files", "plan", "resourcePreferences"} {
		if _, ok := state[key]; ok {
			t.Fatalf("sidebar received %s", key)
		}
	}
	if encoded, _ := json.Marshal(notice); len(encoded) > 2048 {
		t.Fatalf("summary contains body: %d bytes", len(encoded))
	}
	if listed := disk.List(); len(listed) != 1 || !listed[0].AgentsRunning || !listed[0].ProcessesRunning {
		t.Fatalf("list lost background agent: %+v", listed)
	}
	notice = write(store.StatePatch{"tasks": []store.Task{{ID: "agent", Type: "agent", Status: "completed", Subject: large}, {ID: "proc", Type: "process", Status: "running"}}}, false)
	if summary := notice["taskSummary"].(map[string]any); summary["agentsRunning"] != false || summary["processesRunning"] != true || summary["settled"] != true {
		t.Fatalf("lost task completion: %+v", notice)
	}
	notice = write(store.StatePatch{"expertId": "expert-next"}, false)
	state = notice["state"].(map[string]any)
	if state["expertId"] != "expert-next" || state["configurationRevision"] != float64(info.ConfigurationRevision) || info.ConfigurationRevision <= 3 {
		t.Fatalf("lost expert switch: %+v", state)
	}
	notice = write(store.StatePatch{"expertId": ""}, false)
	state = notice["state"].(map[string]any)
	if state["expertId"] != "" || state["configurationRevision"] != float64(info.ConfigurationRevision) {
		t.Fatalf("lost general expert reset: %+v", state)
	}
	// 目标在轮次之间仍活跃。未打开正文的端也要收到目标变化，且不附带长正文。
	for version, status := range []string{"active", "paused", "complete"} {
		raw, err := json.Marshal(map[string]any{"status": status, "is_current": true, "state_version": version + 1, "objective": large, "final_response": large})
		if err != nil {
			t.Fatal(err)
		}
		notice = write(store.StatePatch{"goal": json.RawMessage(raw)}, false)
		goal, ok := notice["goalSummary"].(map[string]any)
		if !ok || goal["status"] != status || goal["is_current"] != true || goal["state_version"] != float64(version+1) || len(goal) != 3 {
			t.Fatalf("lost compact goal state: %+v", goal)
		}
		if encoded, _ := json.Marshal(notice); len(encoded) > 2048 {
			t.Fatalf("goal summary contains body: %d bytes", len(encoded))
		}
		if listed := disk.List(); len(listed) != 1 || listed[0].GoalSummary == nil || listed[0].GoalSummary.Status != status {
			t.Fatalf("list lost goal state: %+v", listed)
		}
	}
	notice = write(store.StatePatch{"goal": nil}, false)
	if value, exists := notice["goalSummary"]; !exists || value != nil {
		t.Fatalf("goal clear was not broadcast: %+v", notice)
	}
	queue, err := disk.Queue("s")
	if err != nil {
		t.Fatal(err)
	}
	queue.Messages = append(queue.Messages, store.QueuedMessage{ID: "next", Text: "下一条"})
	if _, err := disk.SetQueue("s", queue); err != nil {
		t.Fatal(err)
	}
	notice = write(store.StatePatch{"status": "idle"}, true)
	if notice["queueContinues"] != true {
		t.Fatalf("lost queue continuation: %+v", notice)
	}
	select {
	case frame := <-provider.outgoing:
		t.Fatalf("capability received sidebar notification: %s", frame)
	default:
	}
	select {
	case frame := <-watching.outgoing:
		t.Fatalf("watcher received duplicate summary: %s", frame)
	default:
	}
}

func TestSidebarActivityUpdatesWhenExistingTitleDoesNotChange(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	title, before := "已有任务", "2026-09-01T00:00:00Z"
	_, err = disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Title: &title, TitleSource: "user", Status: "idle", CreatedAt: before, UpdatedAt: before})
	if err != nil {
		t.Fatal(err)
	}
	info, _ := disk.Live("s")
	registry := NewRegistry(nil)
	watcher, _ := testClient(t, registry, nil)
	_, sidebar := testClient(t, registry, nil)
	registry.Watch("s", watcher)
	s := &LiveSession{stored: info}
	m := &Manager{deps: Deps{Store: disk, Clients: registry}, sessions: map[string]*LiveSession{"s": s}}
	m.onEngineMessage(engine.Exchange{SessionID: "s", Direction: "out", Message: json.RawMessage(`{"jsonrpc":"2.0","id":1,"method":"session/sendMessage","params":{"session_id":"s","message":"继续执行"}}`)})
	m.onEngineMessage(engine.Exchange{SessionID: "s", Direction: "in", RequestMethod: "session/sendMessage", Message: json.RawMessage(`{"jsonrpc":"2.0","id":1,"result":{}}`)})
	select {
	case raw := <-sidebar.outgoing:
		var frame jsonrpc.Message
		var notice struct {
			State map[string]any `json:"state"`
		}
		if json.Unmarshal(raw, &frame) != nil || frame.Method != "_monkeyai/session/state" || json.Unmarshal(frame.Params, &notice) != nil {
			t.Fatalf("invalid sidebar notification: %s", raw)
		}
		if notice.State["title"] != title || notice.State["status"] != "running" || notice.State["updatedAt"] == before || notice.State["updatedAt"] != info.UpdatedAt {
			t.Fatalf("sidebar activity is stale: %+v", notice.State)
		}
	case <-time.After(time.Second):
		t.Fatal("unchanged title suppressed activity notification")
	}
}

func TestSidebarListDoesNotReviveTasksAfterRestart(t *testing.T) {
	dir := t.TempDir()
	disk, err := store.NewStore(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	at := "2026-10-29T00:00:00Z"
	_, err = disk.Create(&store.SessionInfo{ID: "s", Cwd: t.TempDir(), Mode: "auto", Status: "idle", CreatedAt: at, UpdatedAt: at, Tasks: &[]store.Task{{ID: "agent", Type: "agent", Status: "running"}, {ID: "proc", Type: "process", Status: "running"}}})
	if err != nil {
		t.Fatal(err)
	}
	disk.FlushAll()
	reopened, err := store.NewStore(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.FlushAll)
	if listed := reopened.List(); len(listed) != 1 || listed[0].AgentsRunning || listed[0].ProcessesRunning {
		t.Fatalf("restarted agent is marked running: %+v", listed)
	}
}

func TestApprovalDrainSummaryDuringEngineEvents(t *testing.T) {
	disk, err := store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(disk.FlushAll)
	const id = "s"
	if _, err := disk.Create(&store.SessionInfo{ID: id, Cwd: t.TempDir(), Status: "idle"}); err != nil {
		t.Fatal(err)
	}
	info, err := disk.Live(id)
	if err != nil || info == nil {
		t.Fatalf("live session: %v, %v", info, err)
	}
	m := &Manager{deps: Deps{Store: disk, Clients: NewRegistry(nil)}, sessions: map[string]*LiveSession{id: {stored: info}}}
	m.approvals = NewApprovalQueue(ApprovalDeps{PendingChanged: m.notifyPendingChange})
	before := disk.Sequence(id)
	const count = 32
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range count {
			m.onEngineMessage(engine.Exchange{SessionID: id, Direction: "in", Message: json.RawMessage(`{"jsonrpc":"2.0","method":"turn/started","params":{"session_id":"s"}}`)})
		}
	}()
	// 关闭时即使队列为空也会发摘要，此时引擎仍可更新同一个会话的活动时间。
	for {
		m.approvals.Drain(t.Context(), id)
		select {
		case <-done:
			if got := disk.Sequence(id); got != before+count {
				t.Fatalf("projected %d events, want %d", got-before, count)
			}
			return
		default:
		}
	}
}
