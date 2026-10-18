// [INPUT]: 依赖真实 WebSocket、有界历史与多个观察连接。
// [OUTPUT]: 验证回放同时遵守逐连接和 profile 发送预算，查询不等待网络额度。
// [POS]: 实际字节流的速率回归；不以计数器镜像替代传输证据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func replayTerminal(ctx context.Context, address string, identity Identity) error {
	ws, _, err := websocket.Dial(ctx, address, &websocket.DialOptions{Subprotocols: []string{Subprotocol}})
	if err != nil {
		return err
	}
	defer ws.CloseNow()
	if err := writeJSON(ctx, ws, AttachRequest{Type: "attach", Identity: identity, ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "observe"}); err != nil {
		return err
	}
	for {
		var frame map[string]json.RawMessage
		if err := readJSON(ctx, ws, &frame); err != nil {
			return err
		}
		var kind string
		_ = json.Unmarshal(frame["type"], &kind)
		if kind == "error" {
			return fmt.Errorf("replay error: %s", frame["code"])
		}
		if kind == "output" || kind == "replay_end" {
			if err := writeJSON(ctx, ws, map[string]any{"type": "ack", "seq": frame["seq"]}); err != nil {
				return err
			}
		}
		if kind == "replay_end" {
			return nil
		}
	}
}

func TestReplaySendBudgetsApplyAcrossRealConnections(t *testing.T) {
	for _, scenario := range []struct {
		name               string
		clients, terminals int
		bytes              int
		minimum            time.Duration
	}{{"one", 1, 1, 1024 * 1024, 1500 * time.Millisecond}, {"profile", 8, 2, 256 * 1024, 850 * time.Millisecond}} {
		t.Run(scenario.name, func(t *testing.T) {
			m := newTestManager(t, &fakeBackend{})
			var requests []OpenRequest
			for i := range scenario.terminals {
				r := request(m, fmt.Sprintf("session-%d", i), 0)
				if _, err := m.Open(r); err != nil {
					t.Fatal(err)
				}
				awaitState(t, m, r.SessionID, "running")
				m.mu.Lock()
				data := bytes.Repeat([]byte("x"), MaxInputBytes)
				for range scenario.bytes / len(data) {
					m.append(m.instances[r.TerminalID], Event{Type: "output", Data: data})
				}
				m.mu.Unlock()
				requests = append(requests, r)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				m.ServeHTTP(w, r, Peer{Subject: "owner", Allowed: func() bool { return true }})
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			start := time.Now()
			var workers sync.WaitGroup
			failures := make(chan error, scenario.clients)
			for i := range scenario.clients {
				workers.Add(1)
				go func() {
					defer workers.Done()
					failures <- replayTerminal(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+Path, identity(m, requests[i%len(requests)]))
				}()
			}
			queries := make(chan struct{})
			go func() {
				defer close(queries)
				for range 100 {
					m.List()
				}
			}()
			select {
			case <-queries:
			case <-time.After(time.Second):
				t.Error("network pacing blocked terminal queries")
			}
			workers.Wait()
			close(failures)
			for err := range failures {
				if err != nil {
					t.Error(err)
				}
			}
			if elapsed := time.Since(start); elapsed < scenario.minimum {
				t.Fatalf("replay bypassed rate budget: %v", elapsed)
			}
		})
	}
}
