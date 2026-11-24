// [INPUT]: 依赖已认证控制通道的反向 yamux 流与签名租约管理器。
// [OUTPUT]: 提供租约 HTTP 交换、有界通知读取及数据通道上线确认。事件流退出保留失联原因。
// [POS]: 执行设备到中转的控制客户端；不携带 OAuth 或本机 token。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

type controlClient struct {
	streams   *tunnel.Streams
	client    *http.Client
	transport *http.Transport
	leases    *access.Manager
}

func newControlClient(streams *tunnel.Streams, leases *access.Manager) *controlClient {
	transport := &http.Transport{Proxy: nil, DisableKeepAlives: true, DisableCompression: true, ResponseHeaderTimeout: tunnel.ControlTimeout, MaxResponseHeaderBytes: 32 * 1024,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return streams.Open(ctx) },
	}
	return &controlClient{client: &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, transport: transport, leases: leases, streams: streams}
}
func (c *controlClient) close() { c.transport.CloseIdleConnections() }

func (c *controlClient) exchange(ctx context.Context, request access.LeaseRequest) (string, error) {
	data, err := json.Marshal(request)
	if err != nil || len(data) > tunnel.HandshakeLimit {
		return "", tunnel.ErrMessage
	}
	ctx, cancel := context.WithTimeout(ctx, tunnel.ControlTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+tunnel.ControlHost+tunnel.ControlLeasePath, bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := c.client.Do(req)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, tunnel.HandshakeLimit+1))
	var reply tunnel.ControlReply
	if err != nil || tunnel.Decode(body, &reply) != nil {
		return "", tunnel.ErrMessage
	}
	if reply.Revocation != "" {
		if err := c.leases.Revoke(reply.Revocation); err != nil {
			c.leases.Close()
			return "", err
		}
		return "", access.ErrRevoked
	}
	if response.StatusCode != http.StatusOK || reply.Signed == "" || reply.Code != "" {
		return "", access.ErrFreshRequired
	}
	return reply.Signed, nil
}

// watch 的 ready 确认服务器已接管控制流。通知丢失时结束整个 endpoint，不能无感漏掉撤销。
func (c *controlClient) watch(ctx context.Context, ready chan<- struct{}, refresh func(string)) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+tunnel.ControlHost+tunnel.ControlEventsPath, nil)
	if err != nil {
		return err
	}
	response, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return access.ErrFreshRequired
	}
	watchdog := time.AfterFunc(tunnel.HeartbeatTimeout, func() {
		cancel(fmt.Errorf("%w: channel=control cause=heartbeat_timeout", tunnel.ErrClosed))
	})
	defer watchdog.Stop()
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 1024), tunnel.HandshakeLimit)
	first := true
	for scanner.Scan() {
		var event tunnel.ControlEvent
		if tunnel.Decode(scanner.Bytes(), &event) != nil || event.Validate() != nil {
			return tunnel.ErrMessage
		}
		if first {
			if event.Type != "ready" {
				return tunnel.ErrMessage
			}
			first = false
			close(ready)
		} else if event.Type == "ready" {
			return tunnel.ErrMessage
		}
		watchdog.Reset(tunnel.HeartbeatTimeout)
		switch event.Type {
		case "refresh":
			refresh(event.ConnectionID)
		case "revocation":
			if err := c.leases.Revoke(event.Signed); err != nil {
				return err
			}
			select {
			case <-c.leases.Done():
				return access.ErrRevoked
			default:
			}
		}
	}
	if cause := context.Cause(ctx); cause != nil {
		return cause
	}
	if err := scanner.Err(); err != nil {
		return c.streams.ClosedError(err)
	}
	return c.streams.ClosedError(io.EOF)
}

func (c *controlClient) dataReady(ctx context.Context, epoch uint64) error {
	ctx, cancel := context.WithTimeout(ctx, tunnel.ControlTimeout)
	defer cancel()
	delay := 10 * time.Millisecond
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+tunnel.ControlHost+tunnel.ControlStatusPath, nil)
		if err != nil {
			return err
		}
		response, err := c.client.Do(req)
		if err != nil {
			return err
		}
		data, readErr := io.ReadAll(io.LimitReader(response.Body, tunnel.HandshakeLimit+1))
		response.Body.Close()
		var status tunnel.ControlStatus
		if readErr != nil || response.StatusCode != http.StatusOK || tunnel.Decode(data, &status) != nil || status.Epoch != epoch {
			return tunnel.ErrMessage
		}
		if status.DataOnline {
			return nil
		}
		timer := time.NewTimer(delay)
		delay = min(delay*2, 250*time.Millisecond)
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		}
	}
}
