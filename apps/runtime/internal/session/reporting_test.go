/**
 * [INPUT]: 依赖真实会话投影、管理器与本机上报存储。
 * [OUTPUT]: 验证输入标题、Agent 摘要、手动改名及恢复后的标题同步。
 * [POS]: 覆盖标题从事件和状态补丁进入上报队列的两条路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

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
