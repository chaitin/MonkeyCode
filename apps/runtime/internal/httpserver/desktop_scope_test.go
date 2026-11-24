package httpserver

import (
	"context"
	"fmt"
	"github.com/coder/websocket"
	"net/http"
	"testing"
	"time"
)

func TestDesktopScopeRevokesExistingAndFutureAccess(t *testing.T) {
	files := NewWorkspaceFiles(func(string) string { return "" })
	link, err := files.Publish("session", "index.html", "预览")
	if err != nil {
		t.Fatal(err)
	}
	terminalUp, terminalDown := make(chan struct{}), make(chan struct{})
	server, err := Start(Options{Token: "before", Files: files.Serve, Knowledge: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }), Terminal: func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{TerminalSubprotocol}})
		if err != nil {
			return
		}
		defer ws.CloseNow()
		close(terminalUp)
		<-r.Context().Done()
		close(terminalDown)
	}})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	base := fmt.Sprintf("127.0.0.1:%d", server.Port)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	check := func(path, token string, want int) {
		t.Helper()
		r, err := http.NewRequestWithContext(ctx, "GET", "http://"+base+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatal(path, res.StatusCode, want)
		}
	}
	dial := func(path, protocol string) *websocket.Conn {
		t.Helper()
		c, _, err := websocket.Dial(ctx, "ws://"+base+path, &websocket.DialOptions{Subprotocols: []string{protocol, TokenSubprotocol + "before"}})
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	acp := dial(ACPPath, ACPSubprotocol)
	defer acp.CloseNow()
	terminal := dial(TerminalPath, TerminalSubprotocol)
	defer terminal.CloseNow()
	select {
	case <-terminalUp:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	check("/health", "before", 200)
	check(link, "", 200)
	files.RotateSigningKey()
	server.SetDesktopToken("")
	select {
	case <-terminalDown:
	case <-ctx.Done():
		t.Fatal("终端未断开")
	}
	if _, _, err := acp.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("窗口连接未断开", err)
	}
	check("/health", "before", 401)
	check(link, "", 401)
	check("/knowledge/mcp", "", 204)
	server.SetDesktopToken("after")
	check("/health", "before", 401)
	check("/health", "after", 200)
	check(link, "", 403)
}
