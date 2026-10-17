// [INPUT]: 依赖设备私钥、已确认设备身份、发现所得 WS/WSS 地址与 HTTP 客户端。
// [OUTPUT]: 提供经过身份确认、保存和 ready 确认的隧道连接；保留 Upgrade 前的认证与权限错误码。
// [POS]: 执行设备的出站接入；握手期限与长期连接 context 分开。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/coder/websocket"
)

// Persist 必须在本机持久保存确认结果后返回；返回错误时不确认 ready。
type DialConfig struct {
	BridgeURL  string
	Token      string
	Identity   device.Identity
	Hello      Hello
	PrivateKey ed25519.PrivateKey
	HTTPClient *http.Client
	Persist    func(Ready) error
}

type Connection struct {
	ready   Ready
	Streams *Streams
	socket  *websocket.Conn
	cancel  context.CancelFunc
	once    sync.Once
}

func (c *Connection) Ready() Ready {
	out := c.ready
	if out.Addresses != nil {
		addresses := *out.Addresses
		out.Addresses = &addresses
	}
	return out
}
func (c *Connection) Close() error {
	var err error
	c.once.Do(func() {
		c.cancel()
		if c.Streams != nil {
			err = c.Streams.Close()
		}
		_ = c.socket.CloseNow()
	})
	return err
}

func Dial(ctx context.Context, cfg DialConfig) (*Connection, error) {
	cfg.Hello.Protocols = cfg.Hello.Protocols.clone()
	id, err := cfg.Identity.Normalized()
	if err != nil || cfg.Hello.Validate() != nil || cfg.Hello.MachineID != id.MachineID || len(cfg.PrivateKey) != ed25519.PrivateKeySize || cfg.Token == "" || cfg.Persist == nil {
		return nil, ErrMessage
	}
	base, err := url.Parse(cfg.BridgeURL)
	if err != nil || (base.Scheme != "ws" && base.Scheme != "wss") || base.Hostname() == "" || base.User != nil || base.Fragment != "" || base.RawQuery != "" {
		return nil, ErrMessage
	}
	query := base.Query()
	query.Set("channel_kind", cfg.Hello.Channel)
	query.Set("tunnel_version", strconv.Itoa(Version))
	base.RawQuery = query.Encode()
	client := http.DefaultClient
	if cfg.HTTPClient != nil {
		client = cfg.HTTPClient
	}
	copied := *client
	copied.Timeout = 0
	copied.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	lifetime, cancel := context.WithCancel(ctx)
	handshake, stopHandshake := context.WithTimeout(lifetime, HandshakeTimeout)
	defer stopHandshake()
	ws, response, err := websocket.Dial(handshake, base.String(), &websocket.DialOptions{HTTPClient: &copied, HTTPHeader: http.Header{"Authorization": []string{"Bearer " + cfg.Token}}, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		cancel()
		if response != nil && response.Body != nil {
			defer response.Body.Close()
			if failure := upgradeFailure(response); failure != nil {
				return nil, failure
			}
		}
		return nil, err
	}
	connection := &Connection{socket: ws, cancel: cancel}
	success := false
	defer func() {
		if !success {
			_ = connection.Close()
		}
	}()
	ws.SetReadLimit(HandshakeLimit)
	if err := Write(handshake, ws, cfg.Hello); err != nil {
		return nil, err
	}
	var challenge Challenge
	if err := Read(handshake, ws, &challenge); err != nil {
		return nil, err
	}
	if challenge.Validate() != nil || challenge.ServerID != id.ServerID || challenge.OwnerID != id.UserID {
		return nil, failure("device_identity_mismatch")
	}
	proof, err := Sign(cfg.Hello, challenge, cfg.PrivateKey)
	if err != nil {
		return nil, err
	}
	if err := Write(handshake, ws, proof); err != nil {
		return nil, err
	}
	var ready Ready
	if err := Read(handshake, ws, &ready); err != nil {
		return nil, err
	}
	if ready.Validate(cfg.Hello, challenge) != nil {
		return nil, ErrMessage
	}
	httpScheme := "https"
	if base.Scheme == "ws" {
		httpScheme = "http"
	}
	if ready.Addresses != nil && (!trustedAddress(ready.Addresses.HTTPBase, httpScheme) || !trustedAddress(ready.Addresses.FilesBase, httpScheme)) {
		return nil, ErrMessage
	}
	if err := cfg.Persist(ready); err != nil {
		return nil, err
	}
	if err := Write(handshake, ws, Acknowledge{Type: "ready_ack", RegistrationVersion: ready.RegistrationVersion, LeaseEpoch: ready.LeaseEpoch}); err != nil {
		return nil, err
	}
	connection.ready = ready
	if cfg.Hello.Intent != "bind_identity" {
		streams, err := NewStreams(lifetime, ws, true, cfg.Hello.Channel)
		if err != nil {
			return nil, err
		}
		connection.Streams = streams
	}
	success = true
	return connection, nil
}

// Upgrade 前仍是 REST 错误形状；只放行与 HTTP 状态匹配的已知错误码。
// 代理返回的 HTML、未知错误和 message 不进入客户端状态或日志。
func upgradeFailure(response *http.Response) error {
	if response.StatusCode != http.StatusUnauthorized && response.StatusCode != http.StatusForbidden {
		return nil
	}
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, HandshakeLimit)).Decode(&body) != nil {
		return nil
	}
	if response.StatusCode == http.StatusUnauthorized && body.Error.Code == "invalid_token" {
		return failure("invalid_token")
	}
	if response.StatusCode == http.StatusForbidden && body.Error.Code == "permission_denied" {
		return failure("permission_denied")
	}
	return nil
}

func trustedAddress(value, scheme string) bool {
	u, err := url.Parse(value)
	return err == nil && u.Scheme == scheme && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == ""
}

func Write(ctx context.Context, c *websocket.Conn, message any) error {
	data, err := json.Marshal(message)
	if err != nil || len(data) > HandshakeLimit {
		return ErrMessage
	}
	return c.Write(ctx, websocket.MessageText, data)
}
func Read(ctx context.Context, c *websocket.Conn, message any) error {
	kind, data, err := c.Read(ctx)
	if err != nil {
		return err
	}
	if kind != websocket.MessageText || len(data) > HandshakeLimit {
		return ErrMessage
	}
	// 错误消息也走严格解码；未知消息不能被当成一个空 ready。
	var errorMessage Failure
	if Decode(data, &errorMessage) == nil && errorMessage.Type == "error" {
		if !text(errorMessage.Code, 128) {
			return ErrMessage
		}
		return &errorMessage
	}
	return Decode(data, message)
}

var ErrClosed = errors.New("tunnel_closed")
