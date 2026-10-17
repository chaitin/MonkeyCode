// [INPUT]: 依赖已完成握手的 WebSocket、长期 context 和通道类型。
// [OUTPUT]: 提供有界的 yamux 流打开、接收及 net.Listener 适配。
// [POS]: 隧道字节传输层；不把远程流伪装成本机连接，也不隐式授予业务权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"context"
	"io"
	"net"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"
)

type Streams struct {
	session  *yamux.Session
	incoming chan struct{}
	outgoing chan struct{}
}

func NewStreams(ctx context.Context, ws *websocket.Conn, client bool, channel string) (*Streams, error) {
	limit := ControlStreams
	if channel == "data" {
		limit = DataStreams
	} else if channel != "control" {
		return nil, ErrMessage
	}
	config := yamux.DefaultConfig()
	config.AcceptBacklog = limit
	config.MaxStreamWindowSize = 256 * 1024
	config.KeepAliveInterval = 15 * time.Second
	config.ConnectionWriteTimeout = 10 * time.Second
	config.StreamOpenTimeout = 10 * time.Second
	config.StreamCloseTimeout = time.Second
	config.LogOutput = io.Discard
	conn := websocket.NetConn(ctx, ws, websocket.MessageBinary)
	// NetConn 会撤销旧上限，在取得适配器后重新设置外层消息预算。
	ws.SetReadLimit(FrameLimit)
	var session *yamux.Session
	var err error
	if client {
		session, err = yamux.Client(conn, config)
	} else {
		session, err = yamux.Server(conn, config)
	}
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	return &Streams{session: session, incoming: make(chan struct{}, limit), outgoing: make(chan struct{}, limit)}, nil
}
func (s *Streams) Done() <-chan struct{} { return s.session.CloseChan() }
func (s *Streams) Close() error          { return s.session.Close() }
func (s *Streams) Addr() net.Addr        { return s.session.Addr() }
func (s *Streams) acquire(ctx context.Context, slots chan struct{}) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.Done():
		return ErrClosed
	case slots <- struct{}{}:
		return nil
	}
}
func (s *Streams) Accept() (net.Conn, error) {
	if err := s.acquire(context.Background(), s.incoming); err != nil {
		return nil, err
	}
	conn, err := s.session.Accept()
	if err != nil {
		<-s.incoming
		return nil, err
	}
	return &countedConn{Conn: conn, release: func() { <-s.incoming }}, nil
}
func (s *Streams) Open(ctx context.Context) (net.Conn, error) {
	if err := s.acquire(ctx, s.outgoing); err != nil {
		return nil, err
	}
	type result struct {
		conn net.Conn
		err  error
	}
	opened := make(chan result)
	// 库的 OpenStream 无 context；先限并发，取消后由同一 goroutine 回收迟到的流。
	go func() {
		conn, err := s.session.Open()
		select {
		case opened <- result{conn, err}:
		case <-ctx.Done():
			if conn != nil {
				_ = conn.Close()
			}
			<-s.outgoing
		case <-s.Done():
			if conn != nil {
				_ = conn.Close()
			}
			<-s.outgoing
		}
	}()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.Done():
		return nil, ErrClosed
	case result := <-opened:
		if result.err != nil {
			<-s.outgoing
			return nil, result.err
		}
		return &countedConn{Conn: result.conn, release: func() { <-s.outgoing }}, nil
	}
}

type countedConn struct {
	net.Conn
	release func()
	once    sync.Once
}

func (c *countedConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(c.release)
	return err
}
