/**
 * [INPUT]: 依赖真实会话投影、管理器与本机上报存储。
 * [OUTPUT]: 验证旧会话新轮次登记且不补历史、标题同步、父子及临时会话的工具发现，以及资源版本与服务归属隔离。
 * [POS]: 覆盖新轮次、标题与工具身份从会话进入上报上下文和 HTTP 上传的路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestOldSessionReportsOnlyNewTurns(t *testing.T) {
	for _, tc := range []struct {
		name    string
		enabled bool
		paused  bool
	}{
		{"enabled", true, false},
		{"disabled", false, false},
		{"paused", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const id = "10000000-0000-4000-8000-000000000001"
			var acked atomic.Int64
			received := make(chan []reporting.Turn, 4)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/api/v1/settings":
					fmt.Fprintf(w, `{"settings":{"session_reporting":{"enabled":%t}}}`, tc.enabled)
				case r.URL.Path == "/api/v1/sessions/"+id && r.Method == http.MethodPut:
					var metadata reporting.Session
					if err := json.NewDecoder(r.Body).Decode(&metadata); err != nil {
						t.Error(err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					fmt.Fprintf(w, `{"state_seq":%d,"acked_turn":%d}`, metadata.StateSeq, acked.Load())
				case r.URL.Path == "/api/v1/sessions/"+id+"/turns":
					reader, err := gzip.NewReader(r.Body)
					if err != nil {
						t.Error(err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					defer reader.Close()
					var batch struct {
						Turns []reporting.Turn `json:"turns"`
					}
					if err := json.NewDecoder(reader).Decode(&batch); err != nil || len(batch.Turns) == 0 {
						t.Errorf("invalid turn batch: %v", err)
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					acked.Store(batch.Turns[len(batch.Turns)-1].Index)
					received <- batch.Turns
					fmt.Fprintf(w, `{"acked_turn":%d}`, acked.Load())
				default:
					fmt.Fprint(w, `{}`)
				}
			}))
			defer server.Close()
			api := controlplane.New(server.URL, func(context.Context) (string, error) { return "test-oauth", nil })
			defer api.Stop()
			profile := t.TempDir()
			sessions, err := store.NewStore(profile, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer sessions.FlushAll()
			if _, err := sessions.Create(&store.SessionInfo{ID: id, CreatedAt: "2025-01-01T00:00:00Z", Cwd: t.TempDir(), Mode: "auto", Status: "idle"}); err != nil {
				t.Fatal(err)
			}
			record := func(method, direction string, params map[string]any) {
				t.Helper()
				message, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := sessions.Record(id, store.EventInput{Direction: direction, Message: message}); err != nil {
					t.Fatal(err)
				}
			}
			// 历史会话有完整旧轮次，但没有独立的上报状态。
			record("session/sendMessage", "out", map[string]any{"message": "旧消息不补报"})
			record("turn/stopped", "in", map[string]any{"stop_reason": "complete"})
			reporter, err := reporting.New(reporting.Options{ProfileDir: profile, API: api, Device: reporting.Device{MachineID: "20000000-0000-4000-8000-000000000001", ClientType: "desktop"}})
			if err != nil {
				t.Fatal(err)
			}
			defer reporter.Stop()
			reporter.Start()
			deadline := time.Now().Add(5 * time.Second)
			for !reporter.Status().PolicyKnown {
				if time.Now().After(deadline) {
					t.Fatal("reporting policy was not loaded")
				}
				time.Sleep(time.Millisecond)
			}
			if tc.paused {
				reporter.Pause()
			}
			m := &Manager{deps: Deps{Reporting: reporter, Store: sessions, Clients: NewRegistry(nil), Log: func(line string) { t.Log(line) }}, sessions: map[string]*LiveSession{}}
			live, err := m.must(id)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := m.setState(id, store.StatePatch{"title": "旧会话改名", "titleSource": "user"}, false); err != nil {
				t.Fatal(err)
			}
			if reporter.Enrolled(id) {
				t.Fatal("reading or renaming old history enrolled it")
			}
			for _, message := range []string{"新消息一", "新消息二"} {
				if err := m.beginReport(live, reporting.Input{Kind: "prompt"}, ""); err != nil {
					t.Fatal(err)
				}
				if !tc.enabled || tc.paused {
					if reporter.Enrolled(id) || reporter.HasPending(id) {
						t.Fatal("new input bypassed disabled reporting or logout")
					}
					return
				}
				if !reporter.HasPending(id) {
					t.Fatal("old session silently skipped its new input")
				}
				record("session/sendMessage", "out", map[string]any{"message": message})
				record("turn/stopped", "in", map[string]any{"stop_reason": "complete"})
				if err := m.finishReport(live, &engine.TurnStopped{SessionID: id, StopReason: "complete"}); err != nil {
					t.Fatal(err)
				}
			}
			var turns []reporting.Turn
			timeout := time.NewTimer(8 * time.Second)
			defer timeout.Stop()
			for len(turns) < 2 {
				select {
				case batch := <-received:
					turns = append(turns, batch...)
				case <-timeout.C:
					t.Fatalf("new turns were not uploaded: %+v", reporter.Status())
				}
			}
			if len(turns) != 2 || turns[0].Index != 1 || turns[1].Index != 2 || turns[0].Input.Text != "新消息一" || turns[1].Input.Text != "新消息二" || turns[0].InputSeq <= 2 {
				t.Fatalf("old history was replayed or new turns were lost: %+v", turns)
			}
		})
	}
}

func TestOldChildInputRegistersItsParentMetadata(t *testing.T) {
	const parentID = "10000000-0000-4000-8000-000000000001"
	const childID = "10000000-0000-4000-8000-000000000002"
	profile := t.TempDir()
	sessions, err := store.NewStore(profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer sessions.FlushAll()
	for _, id := range []string{parentID, childID} {
		info := &store.SessionInfo{ID: id, CreatedAt: "2025-01-01T00:00:00Z", Cwd: t.TempDir(), Mode: "auto", Status: "idle"}
		if id == childID {
			info.Parent = &store.Parent{SessionID: parentID}
		}
		if _, err := sessions.Create(info); err != nil {
			t.Fatal(err)
		}
	}
	reporter, err := reporting.New(reporting.Options{ProfileDir: profile, Device: reporting.Device{MachineID: "20000000-0000-4000-8000-000000000001", ClientType: "desktop"}})
	if err != nil {
		t.Fatal(err)
	}
	defer reporter.Stop()
	info, err := sessions.Live(childID)
	if err != nil {
		t.Fatal(err)
	}
	live := newLiveSession(info, PhaseReady)
	m := &Manager{deps: Deps{Reporting: reporter, Store: sessions}, sessions: map[string]*LiveSession{childID: live}}
	if err := m.beginReport(live, reporting.Input{Kind: "agent"}, ""); err != nil {
		t.Fatal(err)
	}
	if !reporter.Enrolled(parentID) || reporter.HasPending(parentID) || !reporter.HasPending(childID) {
		t.Fatal("old child input was skipped because its parent was not registered")
	}
}

func TestReportingTracksProjectedAndManualTitles(t *testing.T) {
	for _, native := range []bool{false, true} {
		name := "submitted input"
		if native {
			name = "native user_message"
		}
		t.Run(name, func(t *testing.T) {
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
			const id = "10000000-0000-4000-8000-000000000001"
			if _, err = sessions.Create(&store.SessionInfo{ID: id, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Cwd: t.TempDir(), Mode: "auto", Status: "idle"}); err != nil {
				t.Fatal(err)
			}
			info, err := sessions.Live(id)
			if err != nil {
				t.Fatal(err)
			}
			if err = reporter.Register(info, false); err != nil {
				t.Fatal(err)
			}
			m := &Manager{deps: Deps{Reporting: reporter, Store: sessions, Clients: NewRegistry(nil), Log: func(line string) { t.Log(line) }}, sessions: map[string]*LiveSession{id: newLiveSession(info, PhaseReady)}, oneShots: &OneShots{}}
			metadata := func() reporting.Session {
				t.Helper()
				data, err := os.ReadFile(filepath.Join(profile, "runtime", "reporting", id, "state.json"))
				if err != nil {
					t.Fatal(err)
				}
				var state struct {
					Session reporting.Session `json:"session"`
				}
				if err = json.Unmarshal(data, &state); err != nil {
					t.Fatal(err)
				}
				return state.Session
			}
			expect := func(title, source string, seq int64) {
				t.Helper()
				current := metadata()
				if current.Title == nil || *current.Title != title || current.TitleSource != source || current.StateSeq != seq {
					t.Fatalf("wanted %q/%s at %d, got %+v", title, source, seq, current)
				}
			}
			event := func(kind string, data map[string]any) {
				message, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "event/stream", "params": map[string]any{"session_id": id, "type": kind, "data": data}})
				m.onEngineMessage(engine.Exchange{SessionID: id, Direction: "in", Message: message})
			}
			if native {
				event("user_message", map[string]any{"message": "首条输入"})
			} else {
				message, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/sendMessage", "params": map[string]any{"session_id": id, "message": "首条输入"}})
				m.onEngineMessage(engine.Exchange{SessionID: id, Direction: "out", Message: message})
			}
			expect("首条输入", "prompt", 2)
			event("session_summary", map[string]any{"summary": "自动标题"})
			expect("自动标题", "agent", 3)
			if _, err := m.SetState(id, store.StatePatch{"title": "手动标题", "titleSource": "user"}, false); err != nil {
				t.Fatal(err)
			}
			expect("手动标题", "user", 4)
			event("session_summary", map[string]any{"summary": "后续自动标题"})
			expect("手动标题", "user", 4)
			// 关闭的会话依旧可以改名；不依赖 Manager 的活动会话表。
			delete(m.sessions, id)
			if _, err := m.SetState(id, store.StatePatch{"title": "", "titleSource": store.Delete}, false); err != nil {
				t.Fatal(err)
			}
			expect("", "", 5)
			// 本地投影已保存、统计快照尚未更新时，恢复会话补齐标题。
			if _, err := sessions.SetState(id, store.StatePatch{"title": "待同步标题", "titleSource": "user"}, false); err != nil {
				t.Fatal(err)
			}
			if _, err := m.must(id); err != nil {
				t.Fatal(err)
			}
			expect("待同步标题", "user", 6)
		})
	}
}

func TestResourceNotificationsPersistToolsForParentChildAndOneShot(t *testing.T) {
	m, _ := resourcesManager(t, &connectorSource{ready: true})
	const parentID = "10000000-0000-4000-8000-000000000001"
	const childID = "10000000-0000-4000-8000-000000000002"
	const otherID = "10000000-0000-4000-8000-000000000003"
	const transientID = "10000000-0000-4000-8000-000000000004"
	const laterChildID = "10000000-0000-4000-8000-000000000005"
	opening := &engine.ResourceSnapshot{Revision: 7, StateVersion: 1, Items: []engine.ResourceItem{{ID: "mcp-server/c1", Kind: "mcp_server", Name: "c1", Enabled: true}}}
	create := func(id string, child, transient bool) *LiveSession {
		t.Helper()
		info := &store.SessionInfo{ID: id, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Cwd: t.TempDir(), Mode: "auto", Status: "idle"}
		if child {
			info.Parent = &store.Parent{SessionID: parentID, ToolCallID: "agent-call"}
		}
		if !transient {
			if _, err := m.deps.Store.Create(info); err != nil {
				t.Fatal(err)
			}
			var err error
			info, err = m.deps.Store.Live(id)
			if err != nil {
				t.Fatal(err)
			}
		}
		if err := m.deps.Reporting.Register(info, transient); err != nil {
			t.Fatal(err)
		}
		s := newLiveSession(info, PhaseReady)
		s.resourceSnapshot = opening
		s.serverKeys = map[string]string{"c1": store.ConnectorServerKey(connectorKept)}
		s.serverKeysRevision = opening.Revision
		if transient {
			m.oneShots.mu.Lock()
			m.oneShots.sessions[id] = &oneShot{info: info, resources: opening, servers: s.serverKeys}
			m.oneShots.mu.Unlock()
			if err := m.deps.Reporting.Begin(reporting.Begin{Info: info, Resources: opening, Servers: s.serverKeys}); err != nil {
				t.Fatal(err)
			}
		} else {
			m.mu.Lock()
			m.sessions[id] = s
			err := m.beginReport(s, reporting.Input{Kind: "prompt"}, "")
			m.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
		}
		return s
	}
	parent := create(parentID, false, false)
	create(childID, true, false)
	create(otherID, false, false)
	create(transientID, false, true)
	discovered := &engine.ResourceSnapshot{Revision: 7, StateVersion: 2, Items: append(append([]engine.ResourceItem{}, opening.Items...), engine.ResourceItem{ID: "mcp-tool/c1/lookup", Kind: "tool", Name: "lookup", Enabled: true, Available: true})}
	notify := func(id string, snapshot *engine.ResourceSnapshot) {
		for _, handler := range m.deps.Engine.Handlers().ResourcesChanged {
			handler(id, snapshot)
		}
	}
	expect := func(id string, known bool) {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(m.deps.ProfileDir, "runtime", "reporting", id, "state.json"))
		if err != nil {
			t.Fatal(err)
		}
		var state struct {
			Pending struct {
				Resources map[string]reporting.Resource `json:"resources"`
			} `json:"pending"`
		}
		if err := json.Unmarshal(data, &state); err != nil {
			t.Fatal(err)
		}
		if _, ok := state.Pending.Resources["mcp-tool/c1/lookup"]; ok != known {
			t.Fatalf("session %s persisted tool = %t, want %t", id, ok, known)
		}
	}
	notify(parentID, discovered)
	expect(parentID, true)
	expect(childID, true)
	expect(otherID, false)
	expect(transientID, false)
	if parent.resourceSnapshot != discovered {
		t.Fatal("resource notification did not refresh the next turn's snapshot")
	}
	notify(parentID, opening)
	if parent.resourceSnapshot != discovered {
		t.Fatal("stale resource notification replaced the current snapshot")
	}
	create(laterChildID, true, false)
	expect(laterChildID, true)
	notify(transientID, discovered)
	expect(transientID, true)
	if m.oneShots.sessions[transientID].resources != discovered {
		t.Fatal("transient session did not accept resource discovery")
	}
}

func TestToolDiscoveryUsesSnapshotConfiguration(t *testing.T) {
	for _, order := range []string{"pending", "notification-first", "configuration-first", "different-owner"} {
		t.Run(order, func(t *testing.T) {
			m, _ := resourcesManager(t, &connectorSource{ready: true})
			id := "10000000-0000-4000-8000-000000000001"
			info := &store.SessionInfo{ID: id, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Cwd: t.TempDir(), Mode: "auto", Status: "idle"}
			if _, err := m.deps.Store.Create(info); err != nil {
				t.Fatal(err)
			}
			info, err := m.deps.Store.Live(id)
			if err != nil {
				t.Fatal(err)
			}
			if err := m.deps.Reporting.Register(info, false); err != nil {
				t.Fatal(err)
			}
			s := newLiveSession(info, PhaseReady)
			s.resourceSnapshot = &engine.ResourceSnapshot{Revision: 7, StateVersion: 1, Items: []engine.ResourceItem{{ID: "mcp-server/c1", Kind: "mcp_server", Name: "c1", Enabled: true}}}
			s.serverKeys = map[string]string{"c1": store.ConnectorServerKey(connectorKept)}
			s.serverKeysRevision = 7
			m.sessions[id] = s
			if err := m.beginReport(s, reporting.Input{Kind: "prompt"}, ""); err != nil {
				t.Fatal(err)
			}
			config := &engine.ResourceConfig{Revision: 9, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{{Name: "c1", PreferenceKey: store.ConnectorServerKey(connectorKept)}}}}
			if order == "different-owner" {
				config.MCPConfig.Servers[0].PreferenceKey = "server/22222222-2222-4222-8222-222222222222"
			}
			discovered := &engine.ResourceSnapshot{Revision: 9, StateVersion: 2, Items: append(append([]engine.ResourceItem{}, s.resourceSnapshot.Items...), engine.ResourceItem{ID: "mcp-tool/c1/lookup", Kind: "tool", Name: "lookup", Enabled: true, Available: true})}
			expect := func(want bool) {
				t.Helper()
				data, err := os.ReadFile(filepath.Join(m.deps.ProfileDir, "runtime", "reporting", id, "state.json"))
				if err != nil {
					t.Fatal(err)
				}
				var state struct {
					Pending struct {
						Resources map[string]reporting.Resource `json:"resources"`
					} `json:"pending"`
				}
				if err := json.Unmarshal(data, &state); err != nil {
					t.Fatal(err)
				}
				if _, known := state.Pending.Resources["mcp-tool/c1/lookup"]; known != want {
					t.Fatalf("tool known = %t, want %t", known, want)
				}
			}
			switch order {
			case "pending", "different-owner":
				s.resourcePending = config
				m.onResourcesChanged(id, discovered)
				expect(order == "pending")
			case "notification-first":
				m.onResourcesChanged(id, discovered)
				expect(false)
				m.resources.sent(s, config)
				expect(true)
			case "configuration-first":
				m.resources.sent(s, config)
				expect(false)
				m.onResourcesChanged(id, discovered)
				expect(true)
			}
		})
	}
}
