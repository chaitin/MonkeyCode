//go:build !windows

// [INPUT]: 依赖实际 TCP 连接、每方向总带宽与单程延迟。
// [OUTPUT]: 提供有界、保序的用户态链路仿真，所有隧道共享同一方向的预算。
// [POS]: 仅用于性能回归；进程内排队不等于真实网络丢包或操作系统 QoS。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"context"
	"io"
	"net"
	"net/http"
	"sync"
	"testing"
	"time"
)

type shapedDirection struct {
	mu   sync.Mutex
	next time.Time
}

type shapedLink struct {
	upload, download shapedDirection
	latency          time.Duration
	bytesPerSecond   int64
}

func (l *shapedLink) roundtrip(t *testing.T) time.Duration {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			defer conn.Close()
			_, _ = io.Copy(conn, conn)
		}
	}()
	client := l.client(&http.Client{})
	conn, err := client.Transport.(*http.Transport).DialContext(t.Context(), "tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	var durations []time.Duration
	for range 20 {
		start := time.Now()
		if _, err := conn.Write([]byte("network roundtrip")); err != nil {
			t.Fatal(err)
		}
		if _, err := io.ReadFull(conn, make([]byte, len("network roundtrip"))); err != nil {
			t.Fatal(err)
		}
		durations = append(durations, time.Since(start))
	}
	return percentile(durations)
}

func (l *shapedLink) schedule(direction *shapedDirection, bytes int) time.Time {
	direction.mu.Lock()
	defer direction.mu.Unlock()
	at := time.Now().Add(l.latency)
	if direction.next.After(at) {
		at = direction.next
	}
	direction.next = at.Add(time.Duration(bytes) * time.Second / time.Duration(l.bytesPerSecond))
	return at
}

type shapedConnection struct {
	net.Conn
	once          sync.Once
	peer, network net.Conn
	done          chan struct{}
}

func (c *shapedConnection) Close() error {
	c.once.Do(func() { close(c.done); _ = c.Conn.Close(); _ = c.peer.Close(); _ = c.network.Close() })
	return nil
}

func (l *shapedLink) client(original *http.Client) *http.Client {
	base := http.DefaultTransport.(*http.Transport)
	if transport, ok := original.Transport.(*http.Transport); ok {
		base = transport
	}
	transport := base.Clone()
	dial := transport.DialContext
	if dial == nil {
		dial = (&net.Dialer{}).DialContext
	}
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		conn, err := dial(ctx, network, address)
		if err != nil {
			return nil, err
		}
		client, peer := net.Pipe()
		wrapped := &shapedConnection{Conn: client, peer: peer, network: conn, done: make(chan struct{})}
		l.forward(wrapped, peer, conn, &l.upload)
		l.forward(wrapped, conn, peer, &l.download)
		return wrapped, nil
	}
	client := *original
	client.Transport = transport
	return &client
}

func (l *shapedLink) forward(connection *shapedConnection, reader io.Reader, writer io.Writer, direction *shapedDirection) {
	type packet struct {
		at   time.Time
		data []byte
	}
	queue := make(chan packet, 64)
	go func() {
		defer close(queue)
		buffer := make([]byte, 16*1024)
		for {
			n, err := reader.Read(buffer)
			if n > 0 {
				message := packet{at: l.schedule(direction, n), data: append([]byte(nil), buffer[:n]...)}
				select {
				case queue <- message:
				case <-connection.done:
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	go func() {
		defer connection.Close()
		for {
			select {
			case <-connection.done:
				return
			case message, ok := <-queue:
				if !ok {
					return
				}
				timer := time.NewTimer(max(time.Until(message.at), 0))
				select {
				case <-timer.C:
				case <-connection.done:
					timer.Stop()
					return
				}
				if _, err := writer.Write(message.data); err != nil {
					return
				}
			}
		}
	}()
}
