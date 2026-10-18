// [INPUT]: 依赖真实会话队列、远程连接与阻塞写入的帧传输。
// [OUTPUT]: 验证慢观察者不占用会话锁，超限只断开该连接。
// [POS]: 远程慢读隔离回归；快速观察者持续读取队列与 RPC 回执。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type stoppedReader struct {
	*remoteTestTransport
	writing chan struct{}
}

func (s *stoppedReader) Write(ctx context.Context, _ []byte) error {
	select {
	case s.writing <- struct{}{}:
	default:
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.closed:
		return context.Canceled
	}
}

func TestSlowRemoteObserverDoesNotBlockAnotherClient(t *testing.T) {
	a, auth, _ := operationAppWithScopes(t, false, access.SessionRead, access.SessionControl)
	if _, err := a.store.Create(&store.SessionInfo{ID: "session", Cwd: t.TempDir(), Mode: "auto", Status: "created"}); err != nil {
		t.Fatal(err)
	}
	slow := &stoppedReader{remoteTestTransport: newRemoteTestTransport(), writing: make(chan struct{}, 1)}
	slowConn, err := a.ConnectRemote(context.Background(), slow, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(slowConn.Close)
	a.clients.Watch("session", slowConn)
	fast := newRemoteTestTransport()
	fastConn, err := a.ConnectRemote(context.Background(), fast, auth)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(fastConn.Close)
	// Get 在会话锁内广播队列；慢连接的网络写入不能阻止这个请求结束。
	replies := make(chan jsonrpc.Message, 1)
	go func() {
		replies <- uploadRPC(t, fast, "_monkeyai/session/queue", map[string]any{"sessionId": "session", "action": "get"})
	}()
	select {
	case <-slow.writing:
	case <-time.After(time.Second):
		t.Fatal("slow transport was not exercised")
	}
	select {
	case reply := <-replies:
		if reply.Error != nil {
			t.Fatal(reply.Error)
		}
	case <-time.After(time.Second):
		t.Fatal("slow observer blocked the session lock")
	}
	for i := 0; i < 300; i++ {
		slowConn.Notify("queued", map[string]any{"sequence": i})
	}
	select {
	case <-slowConn.Closed():
	case <-time.After(time.Second):
		t.Fatal("overloaded observer stayed alive")
	}
	if fastConn.Context().Err() != nil {
		t.Fatal("fast connection was closed with the slow one")
	}
	if reply := uploadRPC(t, fast, "_monkeyai/session/queue", map[string]any{"sessionId": "session", "action": "get"}); reply.Error != nil {
		t.Fatal(reply.Error)
	}
}
