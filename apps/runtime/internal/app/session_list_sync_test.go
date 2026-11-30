// [INPUT]: 依赖真实本机与远程 ACP、操作创建入口及隔离引擎进程。
// [OUTPUT]: 验证未打开任务的另一端收到创建和标题摘要；失败与临时会话不进入列表；故障历史加载期间其他会话与诊断可用。
// [POS]: 侧栏跨窗口同步的应用回归；覆盖两个创建方向，不订阅正文。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func TestSessionCreationNotifiesUnopenedLocalAndRemoteSidebars(t *testing.T) {
	for _, remoteCreates := range []bool{true, false} {
		name := map[bool]string{true: "remote-to-local", false: "local-to-remote"}[remoteCreates]
		t.Run(name, func(t *testing.T) {
			a, authorization, gate := operationApp(t)
			if err := os.WriteFile(gate, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			localWire, remoteWire := newRemoteTestTransport(), newRemoteTestTransport()
			local := a.Connect(context.Background(), localWire, true)
			t.Cleanup(local.Close)
			remote, err := a.ConnectRemote(context.Background(), remoteWire, authorization)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(remote.Close)
			creator, observer, observed := localWire, remoteWire, remote
			if remoteCreates {
				creator, observer, observed = remoteWire, localWire, local
			}
			meta := map[string]any{"model": "fixture"}
			if remoteCreates {
				meta["operationId"] = uuid.NewString()
			}
			params := map[string]any{"cwd": "", "_meta": meta}
			created, _ := fileProjectionRPC(t, creator, "session/new", params)
			var result struct {
				SessionID string `json:"sessionId"`
			}
			if err := json.Unmarshal(created.Result, &result); err != nil || result.SessionID == "" {
				t.Fatalf("creation: %s %v", created.Result, err)
			}
			readSummary := func() map[string]any {
				t.Helper()
				timer := time.NewTimer(5 * time.Second)
				defer timer.Stop()
				for {
					select {
					case raw := <-observer.out:
						var frame jsonrpc.Message
						if err := json.Unmarshal(raw, &frame); err != nil {
							t.Fatal(err)
						}
						if frame.Method == "session/update" || frame.Method == "_monkeyai/session/message" {
							t.Fatalf("sidebar received task contents: %s", frame.Method)
						}
						if frame.Method != "_monkeyai/session/state" {
							continue
						}
						var notice struct {
							SessionID string         `json:"sessionId"`
							State     map[string]any `json:"state"`
						}
						if err := json.Unmarshal(frame.Params, &notice); err != nil || notice.SessionID != result.SessionID {
							t.Fatalf("summary: %s %v", frame.Params, err)
						}
						for _, field := range []string{"files", "tasks", "plan", "resourcePreferences"} {
							if _, exists := notice.State[field]; exists {
								t.Fatalf("sidebar received detail field %s", field)
							}
						}
						return notice.State
					case <-timer.C:
						t.Fatal("missing sidebar summary")
						return nil
					}
				}
			}
			state := readSummary()
			cwd, _ := state["cwd"].(string)
			createdAt, _ := state["createdAt"].(string)
			if state["status"] != "created" || cwd == "" || createdAt == "" || state["isDefaultWorkspace"] != true {
				t.Fatalf("missing creation metadata: %+v", state)
			}
			for _, client := range a.clients.Targets(result.SessionID) {
				if client == observed {
					t.Fatal("sidebar observation subscribed to task contents")
				}
			}
			input := map[string]any{"sessionId": result.SessionID, "action": "add", "id": uuid.NewString(), "text": "远程新任务", "sendIfIdle": true}
			if remoteCreates {
				input["_meta"] = map[string]any{"operationId": uuid.NewString()}
			}
			sendQueueRequest(t, creator, input)
			if reply := operationReply(t, creator); reply.Error != nil {
				t.Fatal(reply.Error)
			}
			for state["title"] != "远程新任务" || state["status"] != "running" {
				state = readSummary()
			}
			// 同一连接的请求回执作为屏障，之前的帧必须全部是摘要。
			_, notifications := fileProjectionRPC(t, observer, "initialize", map[string]any{"protocolVersion": 1})
			for _, notification := range notifications {
				if notification.Method == "session/update" || notification.Method == "_monkeyai/session/message" {
					t.Fatalf("sidebar received task contents: %s", notification.Method)
				}
			}
		})
	}
}

func TestFailedAndTransientCreationDoNotNotifySidebar(t *testing.T) {
	a, _, gate := operationApp(t)
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	creator, observer := newRemoteTestTransport(), newRemoteTestTransport()
	first := a.Connect(context.Background(), creator, true)
	second := a.Connect(context.Background(), observer, true)
	t.Cleanup(first.Close)
	t.Cleanup(second.Close)
	failed, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": map[string]any{"cwd": "", "_meta": map[string]any{"model": "missing-model"}}})
	creator.in <- failed
	if reply := operationReply(t, creator); reply.Error == nil {
		t.Fatal("invalid model was accepted")
	}
	fileProjectionRPC(t, creator, "session/new", map[string]any{"cwd": t.TempDir(), "_meta": map[string]any{"model": "fixture", "runOnce": true}})
	_, notices := fileProjectionRPC(t, observer, "initialize", map[string]any{"protocolVersion": 1})
	for _, notice := range notices {
		if notice.Method == "_monkeyai/session/state" {
			t.Fatalf("non-persistent session reached sidebar: %s", notice.Params)
		}
	}
	if sessions := a.store.List(); len(sessions) != 0 {
		t.Fatalf("non-persistent session was listed: %+v", sessions)
	}
}

func TestSessionHistoryFailureIsolatedFromWorkspace(t *testing.T) {
	const bad = "bad"
	const good = "healthy"
	started := make(chan struct{})
	resume := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(resume) })
	var once sync.Once
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	a, _ := operationAppWithSessionDeps(t, operationCatalog{}, engine.Options{Bin: binary}, func(a *App, deps *session.Deps) {
		disk, err := store.NewStore(a.opts.ProfileDir, func(id string, _ error) {
			if id == bad {
				once.Do(func() { close(started); <-resume })
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		a.store = disk
		deps.Store = disk
	}, access.SessionRead)
	defer unblock()
	a.registerSessionReads()
	a.registerRuntimeDiagnostics()
	for _, id := range []string{bad, good} {
		if _, err := a.store.Create(&store.SessionInfo{ID: id, Cwd: t.TempDir(), Status: "idle", CreatedAt: "2026-09-01T00:00:00Z", UpdatedAt: "2026-09-01T00:00:00Z"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.store.Record(bad, store.EventInput{Direction: "out", Message: json.RawMessage(`{"jsonrpc":"2.0","method":"session/destroy"}`)}); err != nil {
		t.Fatal(err)
	}
	a.store.Release(bad)
	a.store.Release(good)
	// 已提交的末行损坏，暂停活动时间诊断；尾部第二条坏行使完整加载返回错误。
	dir := filepath.Join(a.opts.ProfileDir, "runtime", "sessions", bad)
	events := filepath.Join(dir, "events.jsonl")
	raw, err := os.ReadFile(events)
	if err != nil {
		t.Fatal(err)
	}
	raw[0] = 0
	if err := os.WriteFile(events, append(raw, []byte("bad\n")...), 0600); err != nil {
		t.Fatal(err)
	}
	failed := make(chan error, 2)
	go func() {
		_, err := a.sessions.SetState(bad, store.StatePatch{"pinned": true}, false)
		failed <- err
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("故障会话未进入加载")
	}
	go func() { _, err := a.sessions.ResourceState(context.Background(), bad); failed <- err }()
	wire := newRemoteTestTransport()
	conn := a.Connect(context.Background(), wire, true)
	t.Cleanup(conn.Close)
	list, _ := fileProjectionRPC(t, wire, "session/list", map[string]any{})
	var listed struct{ Sessions []struct{ SessionID string } }
	if err := json.Unmarshal(list.Result, &listed); err != nil || len(listed.Sessions) != 2 {
		t.Fatalf("加载故障会话时列表不完整: %s", list.Result)
	}
	ids := map[string]bool{}
	for _, row := range listed.Sessions {
		ids[row.SessionID] = true
	}
	if !ids[bad] || !ids[good] {
		t.Fatal("列表未保留两条会话", ids)
	}
	fileProjectionRPC(t, wire, "_monkeyai/runtime/status", map[string]any{})
	fileProjectionRPC(t, wire, "_monkeyai/session/messages", map[string]any{"sessionId": good})
	fileProjectionRPC(t, wire, "_monkeyai/session/queue", map[string]any{"sessionId": good, "action": "get"})
	unblock()
	for range 2 {
		if err := <-failed; err == nil {
			t.Fatal("损坏历史必须向本会话返回错误")
		}
	}
}
