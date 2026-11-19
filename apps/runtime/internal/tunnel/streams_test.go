// [INPUT]: 依赖真实 WebSocket、yamux 对端和标准库的关闭错误。
// [OUTPUT]: 验证执行端回应旧 relay 的 Ping、控制流容忍漏回 Pong，以及各通道的脱敏日志分类。
// [POS]: 隧道传输诊断回归，与端点的实际断线恢复测试互补。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"bytes"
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
