package httpserver

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// 关停不做关闭握手：对端不读不应答时，Close 也要立刻返回，退出预算留给会话落盘与引擎收尾
func TestCloseDoesNotWaitForUnresponsivePeers(t *testing.T) {
	const token = "token-for-tests"
	accepted := make(chan struct{}, 4)
	server, err := Start(Options{Token: token, Log: func(string) {}, ACP: func(*websocket.Conn, bool) { accepted <- struct{}{} }})
	if err != nil {
		t.Fatal(err)
	}
	var clients []*websocket.Conn
	for i := 0; i < 2; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		// 像页面那样带 token 子协议握手，然后既不读也不写：收不到服务端的关闭帧，更不会应答
		conn, _, err := websocket.Dial(ctx, fmt.Sprintf("ws://127.0.0.1:%d%s", server.Port, ACPPath), &websocket.DialOptions{Subprotocols: []string{ACPSubprotocol, TokenSubprotocol + token}})
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		defer conn.CloseNow()
		clients = append(clients, conn)
		select {
		case <-accepted:
		case <-time.After(5 * time.Second):
			t.Fatal("the server did not hand the connection to ACP")
		}
	}
	started := time.Now()
	server.Close()
	if took := time.Since(started); took > 1500*time.Millisecond {
		t.Fatalf("Close waited %v for peers that never answer the close handshake", took)
	}
	for _, conn := range clients {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, _, err := conn.Read(ctx)
		cancel()
		if err == nil {
			t.Fatal("the client still reads from a connection the server dropped")
		}
	}
}
