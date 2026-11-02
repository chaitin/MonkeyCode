/**
 * [INPUT]: 依赖真实 JSON-RPC 连接、可控传输与客户端登记表。
 * [OUTPUT]: 验证失效连接不会被选择、界面语言按会话控制端隔离并在断线后保留。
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

func TestClientLanguageTracksSessionControllerAndSurvivesDisconnect(t *testing.T) {
	registry := NewRegistry(nil)
	chinese, _ := testClient(t, registry, nil)
	english, _ := testClient(t, registry, nil)
	registry.SetLanguage(chinese, "zh-CN")
	registry.SetLanguage(english, "en-US")
	registry.Watch("chinese-session", chinese)
	registry.Watch("other-session", english)
	registry.SetLanguage(english, "en-GB")
	if registry.SessionLanguage("chinese-session") != "zh-CN" || registry.SessionLanguage("other-session") != "en-GB" {
		t.Fatal("another window changed this session's display language")
	}
	registry.Watch("chinese-session", english)
	if registry.SessionLanguage("chinese-session") != "en-GB" {
		t.Fatal("new controller language not adopted")
	}
	registry.Remove(english)
	if registry.SessionLanguage("chinese-session") != "en-GB" {
		t.Fatal("disconnect lost the display language")
	}
	registry.Watch("chinese-session", chinese)
	if registry.SessionLanguage("chinese-session") != "zh-CN" {
		t.Fatal("reopened session lost the current client language")
	}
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
