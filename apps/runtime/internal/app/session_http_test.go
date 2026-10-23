// [INPUT]: 依赖真实会话存储、访问身份、HTTP 与 ACP 连接。
// [OUTPUT]: 验证只读正文入口、诊断元数据兼容、并发预算及大历史不走控制回放。
// [POS]: 会话数据通道的应用回归；历史仍由既有查询读取。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func readSessionHTTP(a *App, auth *access.Context, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/read/session", strings.NewReader(body))
	if auth != nil {
		ctx, stop := auth.Attach(r.Context())
		defer stop()
		r = r.WithContext(ctx)
	}
	w := httptest.NewRecorder()
	a.sessionReadHTTP(w, r, auth)
	return w
}

func TestSessionHTTPReadRequiresReadScopeAndWhitelistedMethod(t *testing.T) {
	a, auth, _ := remoteAppFixture(t, access.SessionRead)
	var err error
	a.store, err = store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.store.FlushAll)
	if _, err = a.store.Create(&store.SessionInfo{ID: "old", Cwd: t.TempDir(), Mode: "auto", Status: "idle"}); err != nil {
		t.Fatal(err)
	}
	a.registerSessionReads()
	valid := `{"method":"_monkeyai/session/messages","params":{"sessionId":"old","_meta":{"requestId":"11111111-2222-4333-8444-555555555555"}}}`
	if w := readSessionHTTP(a, auth, valid); w.Code != http.StatusOK {
		t.Fatalf("read-only: %d %s", w.Code, w.Body)
	}
	if w := readSessionHTTP(a, nil, valid); w.Code != http.StatusForbidden {
		t.Fatalf("missing context: %d", w.Code)
	}
	_, writeOnly, _ := remoteAppFixture(t, access.SessionControl)
	if w := readSessionHTTP(a, writeOnly, valid); w.Code != http.StatusForbidden {
		t.Fatalf("missing read scope: %d", w.Code)
	}
	for _, body := range []string{
		`{"method":"session/new","params":{}}`,
		`{"method":"_monkeyai/session/messages","params":{"sessionId":"missing"}}`,
		`{"method":"_monkeyai/session/messages","params":{"sessionId":"old","limit":"wrong"}}`,
		valid + `{}`,
		strings.Repeat(" ", 64<<10) + valid,
	} {
		if w := readSessionHTTP(a, auth, body); w.Code == http.StatusOK {
			t.Fatalf("accepted invalid query: %.150s", body)
		}
	}
	if len(a.store.List()) != 1 {
		t.Fatal("read endpoint created a session")
	}
}

func TestSessionHTTPReadBudgetAndCancellation(t *testing.T) {
	a, auth, _ := remoteAppFixture(t, access.SessionRead)
	started := make(chan struct{}, 4)
	a.sessionReadRoute("_monkeyai/session/messages", func(ctx context.Context, _ json.RawMessage) (any, error) {
		started <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{}, 4)
	for i := 0; i < 4; i++ {
		go func() {
			request := httptest.NewRequest(http.MethodPost, "/read/session", strings.NewReader(`{"method":"_monkeyai/session/messages"}`))
			attached, stop := auth.Attach(ctx)
			defer stop()
			a.sessionReadHTTP(httptest.NewRecorder(), request.WithContext(attached), auth)
			done <- struct{}{}
		}()
	}
	for i := 0; i < 4; i++ {
		select {
		case <-started:
		case <-time.After(time.Second):
			t.Fatal("reader did not start")
		}
	}
	if w := readSessionHTTP(a, auth, `{"method":"_monkeyai/session/messages"}`); w.Code != http.StatusTooManyRequests {
		t.Fatalf("unbounded reads: %d", w.Code)
	}
	cancel()
	for i := 0; i < 4; i++ {
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("canceled reader retained slot")
		}
	}
	if len(a.readSlots) != 0 {
		t.Fatal("read slots leaked")
	}
}

func TestRemoteHistoryHTTPNegotiationAvoidsLargeLoadReplay(t *testing.T) {
	a, auth, wire, id := uploadApp(t, access.SessionRead, access.SessionControl)
	a.registerSessionReads()
	_ = wire.Close()
	wire = newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	text := strings.Repeat("历史👋", 400_000)
	message, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "session/sendMessage", "params": map[string]any{"session_id": id, "message": text}})
	if _, err := a.store.Record(id, store.EventInput{Direction: "out", Message: message}); err != nil {
		t.Fatal(err)
	}
	init, _ := fileProjectionRPC(t, wire, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{"_meta": map[string]any{"messageSnapshots": true, "historyHTTP": true}}})
	if !bytes.Contains(init.Result, []byte(`"sessionReads"`)) {
		t.Fatal("read capability missing")
	}
	info, _ := a.store.Get(id)
	loaded, notifications := fileProjectionRPC(t, wire, "session/load", map[string]any{"sessionId": id, "cwd": info.Cwd, "mcpServers": []any{}})
	if !bytes.Contains(loaded.Result, []byte(`"transport":"http"`)) {
		t.Fatal("HTTP history not negotiated")
	}
	for _, notification := range notifications {
		if notification.Method == "_monkeyai/session/message" || notification.Method == "session/update" {
			t.Fatalf("history replayed over control channel: %s", notification.Method)
		}
	}
	body, _ := json.Marshal(map[string]any{"method": "_monkeyai/session/messages", "params": map[string]any{"sessionId": id}})
	w := readSessionHTTP(a, auth, string(body))
	if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte(text)) {
		t.Fatalf("history lost: status %d, bytes %d", w.Code, w.Body.Len())
	}
	fileProjectionRPC(t, wire, "session/list", map[string]any{})
}
