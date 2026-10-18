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
	budget   *dataBudget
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
	streams := &Streams{session: session, incoming: make(chan struct{}, limit), outgoing: make(chan struct{}, limit)}
	if channel == "data" {
		streams.budget = newDataBudget(session.CloseChan())
	}
	return streams, nil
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
	return s.open(ctx, dataStream)
}

// OpenTerminal 仅用于已鉴权的终端代理；控制通道不能申请终端流。
func (s *Streams) OpenTerminal(ctx context.Context, candidate bool) (net.Conn, error) {
	if s.budget == nil {
		return nil, ErrMessage
	}
	class := terminalStream
	if candidate {
		class = candidateStream
	}
	return s.open(ctx, class)
}

func (s *Streams) open(ctx context.Context, class streamClass) (net.Conn, error) {
	var permit *streamPermit
	if s.budget != nil {
		var err error
		permit, err = s.budget.acquire(ctx, class)
		if err != nil {
			return nil, err
		}
	}
	if class == candidateStream {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, permit.created.Add(CandidateTimeout))
		defer cancel()
	}
	if err := s.acquire(ctx, s.outgoing); err != nil {
		if permit != nil {
			permit.release()
		}
		return nil, err
	}
	release := sync.OnceFunc(func() {
		<-s.outgoing
		if permit != nil {
			permit.release()
		}
	})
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
			release()
		case <-s.Done():
			if conn != nil {
				_ = conn.Close()
			}
			release()
		}
	}()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.Done():
		return nil, ErrClosed
	case result := <-opened:
		if result.err != nil {
			release()
			return nil, result.err
		}
		conn := &countedConn{Conn: result.conn, release: release}
		if permit != nil && class == candidateStream {
			go func() {
				timer := time.NewTimer(time.Until(permit.created.Add(CandidateTimeout)))
				defer timer.Stop()
				select {
				case <-permit.promoted:
				case <-s.Done():
				case <-timer.C:
					_ = conn.Close()
				}
			}()
		}
		return conn, nil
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
