// [INPUT]: 依赖真实 WebSocket、yamux 对端和标准库的关闭错误。
// [OUTPUT]: 验证控制流心跳、关闭原因分类及数据流半关闭后 relay 仍可读完 HTTP 响应。
// [POS]: 隧道传输诊断回归，与端点的实际断线恢复测试互补。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/hashicorp/yamux"
)

func TestDataStreamDrainsResponseAfterRuntimeClose(t *testing.T) {
	for _, tc := range []struct {
		name             string
		size             int
		readHeadersEarly bool
	}{
		{"queue", 293, false},
		{"messages", 261702, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			body := bytes.Repeat([]byte("x"), tc.size)
			closed := make(chan struct{})
			bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ws, err := websocket.Accept(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer ws.CloseNow()
				data, err := NewStreams(ctx, ws, true, "data")
				if err != nil {
					t.Error(err)
					return
				}
				srv := &http.Server{
					Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
						if n, err := w.Write(body); err != nil || n != len(body) {
							t.Errorf("runtime 写入 %d/%d 字节: %v", n, len(body), err)
						}
					}),
					ConnState: func(_ net.Conn, state http.ConnState) {
						if state == http.StateClosed {
							close(closed)
						}
					},
				}
				_ = srv.Serve(data)
			}))
			defer bridge.Close()
			ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(bridge.URL, "http"), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer ws.CloseNow()
			relay, err := yamux.Server(websocket.NetConn(ctx, ws, websocket.MessageBinary), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer relay.Close()
			stream, err := relay.Open()
			if err != nil {
				t.Fatal(err)
			}
			defer stream.Close()
			if _, err := io.WriteString(stream, "POST /read/session HTTP/1.1\r\nHost: device.internal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); err != nil {
				t.Fatal(err)
			}
			delayRelayRead := func() {
				t.Helper()
				select {
				case <-closed:
				case <-ctx.Done():
					t.Fatal("runtime 未关闭响应流")
				}
				time.Sleep(1800 * time.Millisecond)
			}
			// 慢读发生在响应头之前或正文期间，两处都必须保留已写入的字节。
			if !tc.readHeadersEarly {
				delayRelayRead()
			}
			res, err := http.ReadResponse(bufio.NewReader(stream), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if tc.readHeadersEarly {
				delayRelayRead()
			}
			got, err := io.ReadAll(res.Body)
			if err != nil || res.StatusCode != http.StatusOK || !bytes.Equal(got, body) {
				t.Fatalf("relay 收到 HTTP %d，%d/%d 字节: %v", res.StatusCode, len(got), len(body), err)
			}
		})
	}
}

// yamux v0 的 Ping ACK 是独立的 12 字节帧头。只丢第一个应答，业务流正常传输。
type omitFirstPong struct {
	net.Conn
	omitted bool
}

func (c *omitFirstPong) Write(p []byte) (int, error) {
	if !c.omitted && len(p) == 12 && bytes.Equal(p[:4], []byte{0, 2, 0, 2}) {
		c.omitted = true
		return len(p), nil
	}
	return c.Conn.Write(p)
}

func TestControlStreamSurvivesOneMissingPong(t *testing.T) {
	if testing.Short() {
		t.Skip("uses the production heartbeat interval")
	}
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		cfg := yamux.DefaultConfig()
		cfg.EnableKeepAlive = false
		cfg.LogOutput = io.Discard
		peer, err := yamux.Server(&omitFirstPong{Conn: websocket.NetConn(r.Context(), ws, websocket.MessageBinary)}, cfg)
		if err != nil {
			t.Error(err)
			return
		}
		defer peer.Close()
		stream, err := peer.AcceptStream()
		if err == nil {
			defer stream.Close()
			// 旧 relay 主动探测。执行端关闭主动保活后仍须回 Pong。
			if _, err := peer.Ping(); err != nil {
				t.Errorf("执行端没有回应 relay 的 Ping: %v", err)
				return
			}
			_, _ = io.Copy(stream, stream)
		}
	}))
	defer server.Close()
	ws, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	control, err := NewStreams(t.Context(), ws, true, "control")
	if err != nil {
		t.Fatal(err)
	}
	defer control.Close()
	stream, err := control.Open(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	// 每轮用同一条流往返一次，跨过原先第 45 秒的传输层超时。
	for i := 0; i < 4; i++ {
		if i > 0 {
			time.Sleep(HeartbeatInterval + time.Second)
		}
		if err := stream.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
			t.Fatal(err)
		}
		var reply [1]byte
		if _, err := stream.Write([]byte{byte(i)}); err != nil {
			t.Fatal(err)
		}
		if _, err := io.ReadFull(stream, reply[:]); err != nil || reply[0] != byte(i) {
			t.Fatalf("原控制流未返回第 %d 个应答: %v", i, err)
		}
	}
}

func TestClosedErrorIdentifiesChannelAndKeepsPeerTextPrivate(t *testing.T) {
	for _, channel := range []string{"control", "data"} {
		s := &Streams{channel: channel}
		for _, sample := range []struct {
			err  error
			want string
		}{
			{yamux.ErrKeepAliveTimeout, "keepalive_timeout"},
			{io.ErrUnexpectedEOF, "unexpected_eof"},
			{websocket.CloseError{Code: websocket.StatusInternalError, Reason: "private message"}, "websocket_1011"},
			{errors.New("private address"), "transport_error"},
		} {
			err := s.ClosedError(sample.err)
			if !errors.Is(err, ErrClosed) || err.Error() != "tunnel_closed: channel="+channel+" cause="+sample.want {
				t.Fatalf("%s: %s", channel, err)
			}
		}
	}
}
