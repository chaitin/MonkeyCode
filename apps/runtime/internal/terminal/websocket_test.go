// [INPUT]: 依赖真实 HTTP/WebSocket、鉴权生命周期和终端管理器。
// [OUTPUT]: 验证握手、拒绝输入回执与后续序号、撤销，以及部分写入错误先发送再断流。
// [POS]: 终端数据面的实际传输回归；上层入口另测 Host、Origin 和访问断言。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func TestRealWebSocketReplayInputAndRevocation(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	var allowed atomic.Bool
	allowed.Store(true)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.ServeHTTP(w, r, Peer{Subject: "owner", Allowed: allowed.Load})
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+Path, &websocket.DialOptions{Subprotocols: []string{Subprotocol}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if err := writeJSON(ctx, ws, AttachRequest{Type: "attach", Identity: identity(m, r), ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "control-if-free"}); err != nil {
		t.Fatal(err)
	}
	var generation uint64
	for {
		var message map[string]json.RawMessage
		if err := readJSON(ctx, ws, &message); err != nil {
			t.Fatal(err)
		}
		var kind string
		_ = json.Unmarshal(message["type"], &kind)
		if kind == "attached" {
			_ = json.Unmarshal(message["controlGeneration"], &generation)
		}
		if kind == "replay_end" {
			var seq uint64
			_ = json.Unmarshal(message["seq"], &seq)
			if err := writeJSON(ctx, ws, clientMessage{Type: "ack", Seq: seq}); err != nil {
				t.Fatal(err)
			}
			break
		}
	}
	if err := writeJSON(ctx, ws, clientMessage{Type: "input", InputSeq: 1, ControlGeneration: generation - 1, Data: base64.StdEncoding.EncodeToString([]byte("stale"))}); err != nil {
		t.Fatal(err)
	}
	for {
		var frame map[string]any
		if err := readJSON(ctx, ws, &frame); err != nil {
			t.Fatal(err)
		}
		if frame["type"] == "error" {
			if frame["code"] != "terminal_control_changed" || frame["requestType"] != "input" || frame["inputSeq"] != float64(1) || frame["writtenBytes"] != float64(0) || frame["outcomeUnknown"] != false {
				t.Fatalf("input rejection lost its identity: %+v", frame)
			}
			break
		}
	}
	if err := writeJSON(ctx, ws, clientMessage{Type: "input", InputSeq: 2, ControlGeneration: generation, Data: base64.StdEncoding.EncodeToString([]byte("hello\n"))}); err != nil {
		t.Fatal(err)
	}
	for {
		var message map[string]json.RawMessage
		if err := readJSON(ctx, ws, &message); err != nil {
			t.Fatal(err)
		}
		var kind string
		_ = json.Unmarshal(message["type"], &kind)
		if kind == "error" {
			t.Fatalf("input failed: %s", message["code"])
		}
		if kind == "input_ack" {
			break
		}
	}
	allowed.Store(false)
	for {
		if _, _, err := ws.Read(ctx); err != nil {
			break
		}
	}
	state, err := m.Get("session")
	if err != nil || state.State != "running" {
		t.Fatalf("revocation stopped process: %+v %v", state, err)
	}
}

func TestUpgradeRejectsWrongProtocolAndUnknownQuery(t *testing.T) {
	m := newTestManager(t, &fakeBackend{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.ServeHTTP(w, r, Peer{Subject: "owner", Allowed: func() bool { return true }})
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	for _, request := range []struct{ path, protocol string }{{Path, "monkeyai.v1"}, {Path + "?reattach=1&token=bad", Subprotocol}, {Path + "?reattach=1&reattach=1", Subprotocol}, {Path + "?reattach=1&bad=%zz", Subprotocol}, {Path + "?reattach=1&bad;key=value", Subprotocol}} {
		ws, response, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+request.path, &websocket.DialOptions{Subprotocols: []string{request.protocol}})
		if ws != nil {
			_ = ws.CloseNow()
		}
		if err == nil || response == nil || response.StatusCode != http.StatusBadRequest {
			t.Fatalf("accepted %s %s", request.path, request.protocol)
		}
	}
}

type partialInputProcess struct {
	*fakeProcess
	writes atomic.Int32
}

func (p *partialInputProcess) Write(context.Context, []byte) (int, error) {
	p.writes.Add(1)
	return 3, io.ErrShortWrite
}

func TestPartialInputErrorReachesClientBeforeSocketCloses(t *testing.T) {
	p := &partialInputProcess{fakeProcess: newFakeProcess()}
	m := newTestManager(t, singleBackend{p})
	r := request(m, "session", 0)
	if _, err := m.Open(r); err != nil {
		t.Fatal(err)
	}
	awaitState(t, m, "session", "running")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.ServeHTTP(w, r, Peer{Subject: "owner", Allowed: func() bool { return true }})
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+Path, &websocket.DialOptions{Subprotocols: []string{Subprotocol}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if err := writeJSON(ctx, ws, AttachRequest{Type: "attach", Identity: identity(m, r), ViewID: uuid.NewString(), ViewGeneration: 1, Mode: "control-if-free"}); err != nil {
		t.Fatal(err)
	}
	var generation float64
	for {
		var frame map[string]any
		if err := readJSON(ctx, ws, &frame); err != nil {
			t.Fatal(err)
		}
		if frame["type"] == "attached" {
			generation = frame["controlGeneration"].(float64)
		}
		if frame["type"] == "replay_end" {
			if err := writeJSON(ctx, ws, map[string]any{"type": "ack", "seq": frame["seq"]}); err != nil {
				t.Fatal(err)
			}
			break
		}
	}
	if err := writeJSON(ctx, ws, clientMessage{Type: "input", InputSeq: 1, ControlGeneration: uint64(generation), Data: base64.StdEncoding.EncodeToString([]byte("partial"))}); err != nil {
		t.Fatal(err)
	}
	for {
		var frame map[string]any
		if err := readJSON(ctx, ws, &frame); err != nil {
			t.Fatalf("connection closed before input result: %v", err)
		}
		if frame["type"] == "error" {
			if frame["requestType"] != "input" || frame["inputSeq"] != float64(1) || frame["writtenBytes"] != float64(3) || frame["outcomeUnknown"] != true {
				t.Fatalf("wrong partial input result: %+v", frame)
			}
			break
		}
	}
	if _, _, err := ws.Read(ctx); err == nil {
		t.Fatal("failed input connection remained open")
	}
	if p.writes.Load() != 1 {
		t.Fatal("partial input was retried")
	}
	if state, _ := m.Get("session"); state.State != "running" {
		t.Fatal("input failure killed terminal")
	}
}
