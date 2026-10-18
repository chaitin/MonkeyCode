// [INPUT]: 依赖真实 WebSocket、输出缓存和独立观察端。
// [OUTPUT]: 验证输出字节和事件双重额度；小帧与零字节事件回放等待 ACK，慢端不阻塞其他观察者。
// [POS]: 终端慢消费者的传输回归；通过实际帧和关闭结果验证行为。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func TestUnacknowledgedObserverIsBoundedAndDoesNotBlockOtherClients(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, r.SessionID, "running")
	m.mu.Lock()
	for range 64 {
		m.append(m.instances[r.TerminalID], Event{Type: "output", Data: bytes.Repeat([]byte("x"), 16*1024)})
	}
	m.mu.Unlock()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.ServeHTTP(w, r, Peer{Subject: "owner", Allowed: func() bool { return true }})
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	address := "ws" + strings.TrimPrefix(server.URL, "http") + Path
	slow, _, err := websocket.Dial(ctx, address, &websocket.DialOptions{Subprotocols: []string{Subprotocol}})
	if err != nil {
		t.Fatal(err)
	}
	defer slow.CloseNow()
	started := time.Now()
	if err := writeJSON(ctx, slow, AttachRequest{Type: "attach", Identity: identity(m, r), ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "observe"}); err != nil {
		t.Fatal(err)
	}
	var received atomic.Int64
	creditUsed := make(chan struct{})
	var creditOnce sync.Once
	type outcome struct {
		code, resource string
		err            error
	}
	closed := make(chan outcome, 1)
	go func() {
		var result outcome
		for {
			var frame map[string]json.RawMessage
			if err := readJSON(ctx, slow, &frame); err != nil {
				result.err = err
				closed <- result
				return
			}
			var kind string
			_ = json.Unmarshal(frame["type"], &kind)
			if kind == "output" {
				var data string
				_ = json.Unmarshal(frame["data"], &data)
				bytes, err := base64.StdEncoding.DecodeString(data)
				if err != nil {
					result.err = err
					closed <- result
					return
				}
				if received.Add(int64(len(bytes))) >= 256*1024 {
					creditOnce.Do(func() { close(creditUsed) })
				}
			}
			if kind == "error" {
				_ = json.Unmarshal(frame["code"], &result.code)
				_ = json.Unmarshal(frame["resource"], &result.resource)
			}
			// 持续读网络但不 ACK，等价于显示端不再完成渲染；不能拖住另一端。
		}
	}()
	select {
	case <-creditUsed:
	case result := <-closed:
		t.Fatalf("observer disconnected before reaching its credit: %+v", result)
	case <-time.After(3 * time.Second):
		t.Fatal("observer did not receive its initial credit")
	}
	fast, stopFast := context.WithTimeout(ctx, 5*time.Second)
	err = replayTerminal(fast, address, identity(m, r))
	stopFast()
	if err != nil {
		t.Fatalf("healthy observer blocked behind the stalled observer: %v", err)
	}
	if received.Load() != 256*1024 {
		t.Fatalf("unacknowledged output exceeded 256 KiB: %d", received.Load())
	}
	queried := make(chan List, 1)
	go func() { queried <- m.List() }()
	select {
	case state := <-queried:
		if state.ActiveCount != 1 {
			t.Fatalf("stalled output changed process quota: %+v", state)
		}
	case <-time.After(time.Second):
		t.Fatal("stalled output blocked terminal queries")
	}
	select {
	case result := <-closed:
		if result.code != "terminal_limit_reached" || result.resource != "output_ack" {
			t.Fatalf("wrong slow-consumer result: %+v", result)
		}
	case <-ctx.Done():
		t.Fatal("stalled observer did not close within the slow-consumer budget")
	}
	if elapsed := time.Since(started); elapsed < 9*time.Second || elapsed > 12*time.Second {
		t.Fatalf("slow-consumer deadline: %v", elapsed)
	}
	state, err := m.Get(r.SessionID)
	if err != nil || state.State != "running" {
		t.Fatalf("observer timeout killed the process: %+v %v", state, err)
	}
}

func TestSmallEventReplayWaitsForAcknowledgement(t *testing.T) {
	for _, kind := range []string{"output", "size"} {
		t.Run(kind, func(t *testing.T) {
			m := newTestManager(t, &fakeBackend{})
			r := request(m, "session", 0)
			if _, err := m.Open(r); err != nil {
				t.Fatal(err)
			}
			awaitState(t, m, r.SessionID, "running")
			const total = 1500
			m.mu.Lock()
			for range total {
				event := Event{Type: kind, Cols: 80, Rows: 24}
				if kind == "output" {
					event.Data = []byte("x")
				}
				m.append(m.instances[r.TerminalID], event)
			}
			m.mu.Unlock()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				m.ServeHTTP(w, r, Peer{Subject: "owner", Allowed: func() bool { return true }})
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+Path, &websocket.DialOptions{Subprotocols: []string{Subprotocol}})
			if err != nil {
				t.Fatal(err)
			}
			defer ws.CloseNow()
			if err := writeJSON(ctx, ws, AttachRequest{Type: "attach", Identity: identity(m, r), ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "observe"}); err != nil {
				t.Fatal(err)
			}
			type received struct {
				frame map[string]any
				err   error
			}
			frames := make(chan received, 1)
			go func() {
				for {
					var frame map[string]any
					err := readJSON(ctx, ws, &frame)
					if err == nil && (frame["type"] == "attached" || frame["type"] == "control") {
						continue
					}
					select {
					case frames <- received{frame, err}:
					case <-ctx.Done():
						return
					}
					if err != nil {
						return
					}
				}
			}()
			next := func() map[string]any {
				t.Helper()
				select {
				case result := <-frames:
					if result.err != nil {
						t.Fatal(result.err)
					}
					return result.frame
				case <-ctx.Done():
					t.Fatal(ctx.Err())
					return nil
				}
			}
			for seq := 1; seq <= outputEventsHigh; seq++ {
				if frame := next(); frame["type"] != kind || frame["seq"] != float64(seq) {
					t.Fatalf("wrong replay event: %+v", frame)
				}
			}
			select {
			case result := <-frames:
				t.Fatalf("sent beyond event credit without an ACK: %+v", result)
			case <-time.After(150 * time.Millisecond):
			}
			if err := writeJSON(ctx, ws, clientMessage{Type: "ack", Seq: outputEventsHigh}); err != nil {
				t.Fatal(err)
			}
			for seq := outputEventsHigh + 1; seq <= total; seq++ {
				if frame := next(); frame["type"] != kind || frame["seq"] != float64(seq) {
					t.Fatalf("replay skipped or repeated an event: %+v", frame)
				}
				if err := writeJSON(ctx, ws, clientMessage{Type: "ack", Seq: uint64(seq)}); err != nil {
					t.Fatal(err)
				}
			}
			if frame := next(); frame["type"] != "replay_end" || frame["seq"] != float64(total) {
				t.Fatalf("missing replay boundary: %+v", frame)
			}
		})
	}
}
