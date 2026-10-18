// [INPUT]: 依赖已通过传输鉴权的 HTTP 请求、实时 Peer 权限和终端管理器。
// [OUTPUT]: 提供独立终端 WebSocket；按字节和事件数控制回放，输入拒绝回执保留请求序号。
// [POS]: 终端数据面；调用方先检查 Host、Origin、token 或远程访问断言。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const (
	attachTimeout     = 5 * time.Second
	networkTimeout    = 5 * time.Second
	heartbeatInterval = 15 * time.Second
	heartbeatTimeout  = 45 * time.Second
	slowTimeout       = 10 * time.Second
)

type clientMessage struct {
	Type                      string `json:"type"`
	Seq                       uint64 `json:"seq,omitempty"`
	InputSeq                  uint64 `json:"inputSeq,omitempty"`
	ControlGeneration         uint64 `json:"controlGeneration,omitempty"`
	ExpectedControlGeneration uint64 `json:"expectedControlGeneration,omitempty"`
	Data                      string `json:"data,omitempty"`
	Cols                      int    `json:"cols,omitempty"`
	Rows                      int    `json:"rows,omitempty"`
	Nonce                     string `json:"nonce,omitempty"`
}

// ServeHTTP 的 Peer 只能由已鉴权的传输入口构造，不能从请求正文取身份。
func (m *Manager) ServeHTTP(w http.ResponseWriter, r *http.Request, peer Peer) {
	query, err := parseQuery(r)
	if err != nil || r.Method != http.MethodGet || !hasSubprotocol(r) {
		httpFailure(w, http.StatusBadRequest, failure("invalid_terminal_attachment"))
		return
	}
	c, err := m.Reserve(peer, query)
	if err != nil {
		status := http.StatusForbidden
		var coded *Error
		if errors.As(err, &coded) && coded.Code == "terminal_limit_reached" {
			status = http.StatusTooManyRequests
		}
		httpFailure(w, status, err)
		return
	}
	defer c.Close()
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{Subprotocol}, InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(MaxFrameBytes)
	stopRequest := context.AfterFunc(r.Context(), c.cancel)
	defer stopRequest()
	stopSocket := context.AfterFunc(c.ctx, func() { _ = ws.CloseNow() })
	defer stopSocket()
	ctx, cancel := context.WithDeadline(c.ctx, c.created.Add(attachTimeout))
	var attach AttachRequest
	err = readJSON(ctx, ws, &attach)
	cancel()
	if err != nil {
		return
	}
	result, err := c.Attach(attach)
	if err != nil {
		_ = writeJSON(c.ctx, ws, errorMessage(err, "attach"))
		return
	}
	if err = writeJSON(c.ctx, ws, result); err != nil {
		return
	}
	writerDone := make(chan struct{})
	pongs := make(chan string, 8)
	go func() { defer close(writerDone); defer c.cancel(); m.writeSocket(c, ws, attach.AfterSeq, pongs) }()
	m.readSocket(c, ws, pongs)
	c.cancel()
	<-writerDone
}

func hasSubprotocol(r *http.Request) bool {
	for _, value := range r.Header.Values("Sec-WebSocket-Protocol") {
		for _, protocol := range strings.Split(value, ",") {
			if strings.TrimSpace(protocol) == Subprotocol {
				return true
			}
		}
	}
	return false
}

func parseQuery(r *http.Request) (bool, error) {
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return false, failure("invalid_terminal_attachment")
	}
	if r.URL.RawQuery == "" {
		return false, nil
	}
	if len(values) != 1 || len(values["reattach"]) != 1 || values.Get("reattach") != "1" {
		return false, failure("invalid_terminal_attachment")
	}
	return true, nil
}

func httpFailure(w http.ResponseWriter, status int, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": errorCode(err)}})
}

func errorMessage(err error, requestType string) map[string]any {
	message := map[string]any{"type": "error", "code": errorCode(err), "requestType": requestType}
	var coded *Error
	if errors.As(err, &coded) {
		if coded.Reason != "" {
			message["reason"] = coded.Reason
		}
		if coded.Resource != "" {
			message["resource"] = coded.Resource
		}
	}
	return message
}

func readJSON(ctx context.Context, ws *websocket.Conn, value any) error {
	kind, data, err := ws.Read(ctx)
	if err != nil {
		return err
	}
	if kind != websocket.MessageText || len(data) > MaxFrameBytes {
		return failure("invalid_terminal_input")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return failure("invalid_terminal_input")
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return failure("invalid_terminal_input")
	}
	return nil
}

func writeJSON(parent context.Context, ws *websocket.Conn, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if len(data) > MaxFrameBytes {
		return failure("terminal_limit_reached")
	}
	ctx, cancel := context.WithTimeout(parent, networkTimeout)
	defer cancel()
	return ws.Write(ctx, websocket.MessageText, data)
}

func (m *Manager) readSocket(c *Connection, ws *websocket.Conn, pongs chan<- string) {
	for c.ctx.Err() == nil {
		var message clientMessage
		if err := readJSON(c.ctx, ws, &message); err != nil {
			return
		}
		if !c.allowed() {
			return
		}
		var err error
		switch message.Type {
		case "ack":
			err = c.Ack(message.Seq)
		case "input":
			var data []byte
			data, err = base64.StdEncoding.Strict().DecodeString(message.Data)
			if err != nil || base64.StdEncoding.EncodeToString(data) != message.Data {
				err = failure("invalid_terminal_input")
			} else {
				err = c.Input(message.InputSeq, message.ControlGeneration, data)
			}
		case "resize":
			err = c.Resize(message.ControlGeneration, pty.Size{Cols: message.Cols, Rows: message.Rows})
		case "claim":
			_, err = c.Claim(c.ctx, message.ExpectedControlGeneration)
		case "release":
			err = c.Release(message.ControlGeneration)
		case "heartbeat":
			if !validUUID(message.Nonce) {
				err = failure("invalid_terminal_input")
			} else {
				select {
				case pongs <- message.Nonce:
				default:
					return
				}
			}
		default:
			err = failure("invalid_terminal_input")
		}
		if err != nil {
			response := errorMessage(err, message.Type)
			if message.Type == "input" {
				response["inputSeq"] = message.InputSeq
				response["writtenBytes"] = 0
				response["outcomeUnknown"] = false
			}
			c.send(response)
		}
	}
}

func (c *Connection) markSent(event Event) bool {
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.invalid {
		return false
	}
	if c.paused && (c.pendingBytes >= outputLow || len(c.sent) >= outputEventsLow) {
		return false
	}
	// 输出缓存可保存 4096 条事件，单个附着不能一次把这些小帧压入浏览器。
	// 128 条在途事件为客户端的 256 帧队列留出控制回执和回放标记空间。
	if c.pendingBytes+len(event.Data) > outputHigh || len(c.sent) >= outputEventsHigh {
		c.paused = true
		return false
	}
	if len(c.sent) == 0 {
		c.ackAt = m.options.now()
	}
	c.pendingBytes += len(event.Data)
	c.sent = append(c.sent, sentEvent{event.Seq, len(event.Data)})
	c.lastSent = event.Seq
	return true
}

func (m *Manager) writeSocket(c *Connection, ws *websocket.Conn, position uint64, pongs <-chan string) {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	lastPong, nextPing := time.Now(), time.Now().Add(heartbeatInterval)
	nonce, lastEcho := "", ""
	var generation uint64
	var pending bool
	var delivery *Event
	var deliverAt time.Time
	deliveryTimer := time.NewTimer(time.Hour)
	deliveryTimer.Stop()
	defer deliveryTimer.Stop()
	replayed := false
	identity := Identity{RuntimeInstanceID: m.id, SessionID: c.term.session.ID, TerminalID: c.term.request.TerminalID}
	pongReceived := func(pong string) bool {
		if pong == nonce && nonce != "" {
			lastPong = time.Now()
			nonce = ""
			return true
		}
		if pong == lastEcho {
			return true
		}
		lastEcho = pong
		return writeJSON(c.ctx, ws, map[string]any{"type": "heartbeat", "nonce": pong}) == nil
	}
	for c.ctx.Err() == nil {
		now := time.Now()
		if !c.allowed() || now.Sub(lastPong) >= heartbeatTimeout {
			return
		}
		select {
		case message := <-c.final:
			_ = writeJSON(c.ctx, ws, message)
			return
		default:
		}
		m.mu.Lock()
		slow := len(c.sent) > 0 && now.Sub(c.ackAt) >= slowTimeout
		m.mu.Unlock()
		if slow {
			_ = writeJSON(c.ctx, ws, errorMessage(limit("output_ack"), "ack"))
			return
		}
		if !now.Before(nextPing) {
			if nonce == "" {
				nonce = uuid.NewString()
			}
			nextPing = now.Add(heartbeatInterval)
			if writeJSON(c.ctx, ws, map[string]any{"type": "heartbeat", "nonce": nonce}) != nil {
				return
			}
		}
		// 即使持续刷屏，也先消费心跳和控制回执，不能用输出循环饿死检测。
		select {
		case pong := <-pongs:
			if !pongReceived(pong) {
				return
			}
		default:
		}
		select {
		case message := <-c.messages:
			if writeJSON(c.ctx, ws, message) != nil {
				return
			}
		default:
		}
		events, state, changed, err := m.Read(identity, position, 1)
		if err != nil {
			_ = writeJSON(c.ctx, ws, errorMessage(err, "output"))
			return
		}
		if state.ControlGeneration != generation || state.ControlPending != pending {
			generation, pending = state.ControlGeneration, state.ControlPending
			if writeJSON(c.ctx, ws, map[string]any{"type": "control", "controlGeneration": generation, "controller": state.Controller, "pending": pending}) != nil {
				return
			}
		}
		if !replayed && position >= c.replayTo {
			m.mu.Lock()
			c.replaySent = true
			m.mu.Unlock()
			if writeJSON(c.ctx, ws, map[string]any{"type": "replay_end", "seq": c.replayTo}) != nil {
				return
			}
			replayed = true
		}
		if delivery == nil && len(events) > 0 && c.markSent(events[0]) {
			event := events[0]
			delivery = &event
			deliverAt = m.reserveDelivery(c, len(event.Data))
			deliveryTimer.Reset(max(time.Until(deliverAt), 0))
		}
		if delivery != nil && !time.Now().Before(deliverAt) {
			if writeJSON(c.ctx, ws, delivery) != nil {
				return
			}
			position = delivery.Seq
			delivery = nil
			deliveryTimer.Stop()
			continue
		}
		select {
		case <-c.ctx.Done():
			return
		case message := <-c.final:
			_ = writeJSON(c.ctx, ws, message)
			return
		case message := <-c.messages:
			if writeJSON(c.ctx, ws, message) != nil {
				return
			}
		case <-changed:
		case pong := <-pongs:
			if !pongReceived(pong) {
				return
			}
		case <-ticker.C:
		case <-deliveryTimer.C:
		}
	}
}
