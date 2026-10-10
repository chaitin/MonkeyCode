/**
 * [INPUT]: 依赖真实 JSON-RPC 连接、可控传输与客户端登记表。
 * [OUTPUT]: 验证连接关闭与登记移除之间不会再选择失效客户端。
 * [POS]: 会话客户端生命周期回归；显式控制移除回调的时序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"io"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

type clientTransport struct {
	incoming chan []byte
	outgoing chan []byte
	closed   chan struct{}
	once     sync.Once
}

func (t *clientTransport) Read(ctx context.Context) ([]byte, error) {
	select {
	case frame := <-t.incoming:
		return frame, nil
	case <-t.closed:
		return nil, io.EOF
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (t *clientTransport) Write(ctx context.Context, frame []byte) error {
	select {
	case t.outgoing <- append([]byte{}, frame...):
		return nil
	case <-t.closed:
		return io.ErrClosedPipe
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (t *clientTransport) Close() error {
	t.once.Do(func() { close(t.closed) })
	return nil
}

func testClient(t *testing.T, registry *Registry, beforeRemove func()) (Client, *clientTransport) {
	t.Helper()
	transport := &clientTransport{incoming: make(chan []byte, 8), outgoing: make(chan []byte, 8), closed: make(chan struct{})}
	client := jsonrpc.Serve(context.Background(), transport, jsonrpc.NewRouter(), func(client *jsonrpc.Conn) {
		if beforeRemove != nil {
			beforeRemove()
		}
		registry.Remove(client)
	})
	registry.Add(client)
	t.Cleanup(func() {
		client.Close()
		select {
		case <-client.Closed():
		case <-time.After(time.Second):
			t.Error("client did not finish closing")
		}
	})
	return client, transport
}

func TestClosedClientIsUnavailableBeforeRegistryRemoval(t *testing.T) {
	registry := NewRegistry(nil)
	online, _ := testClient(t, registry, nil)
	release := make(chan struct{})
	closing, _ := testClient(t, registry, func() { <-release })
	t.Cleanup(func() { close(release) })
	registry.Watch("session", online)
	registry.Watch("session", closing)
	closing.Close()

	if registry.Alive(closing) {
		t.Fatal("a cancelled transport is still considered alive before its registry entry is removed")
	}
	if registry.Latest() != online || registry.Pick("session") != online {
		t.Fatal("a closed connection was selected for an interaction")
	}
	if targets := registry.Targets("session"); len(targets) != 1 || targets[0] != online {
		t.Fatalf("targets still include the closed connection: %v", targets)
	}
	if all := registry.All(); len(all) != 1 || all[0] != online {
		t.Fatalf("broadcast recipients still include the closed connection: %v", all)
	}
}
