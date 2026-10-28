// [INPUT]: 依赖已鉴权的连接身份、终端标识、视图代次与实时权限查询。
// [OUTPUT]: 提供有界附着、控制仲裁、双重输出额度与可取消重排；合法输入帧先消费序号。
// [POS]: 网络与进程之间的所有权边界；撤销附着不会终止终端进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"bytes"
	"context"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
	"github.com/google/uuid"
)

const (
	attachmentRetention = time.Minute
	maxViewRecords      = 64
	outputHigh          = 256 * 1024
	outputLow           = 64 * 1024
	outputEventsHigh    = 128
	outputEventsLow     = 32
)

type Peer struct {
	Subject, Name string
	Allowed       func() bool
}
type viewKey struct{ subject, session, terminal, view string }
type viewRecord struct {
	generation uint64
	current    string
	expires    time.Time
}
type sentEvent struct {
	seq   uint64
	bytes int
}

type AttachRequest struct {
	Type string `json:"type"`
	Identity
	ViewID         string `json:"viewId"`
	ViewGeneration uint64 `json:"viewGeneration"`
	AfterSeq       uint64 `json:"afterSeq"`
	Mode           string `json:"mode"`
}

type Attached struct {
	Type           string `json:"type"`
	AttachmentID   string `json:"attachmentId"`
	ViewID         string `json:"viewId"`
	ViewGeneration uint64 `json:"viewGeneration"`
	ReplayTo       uint64 `json:"replayTo"`
	State
}

type Connection struct {
	replaySent                             bool
	manager                                *Manager
	ID                                     string
	peer                                   Peer
	ctx                                    context.Context
	cancel                                 context.CancelFunc
	class                                  string
	created                                time.Time
	term                                   *instance
	view                                   viewKey
	viewGeneration                         uint64
	invalid, released, ready               bool
	finishing                              bool
	finishTimer                            *time.Timer
	nextDelivery                           time.Time
	replayTo, lastSent, lastAck, lastInput uint64
	sent                                   []sentEvent
	pendingBytes                           int
	paused                                 bool
	ackAt                                  time.Time
	messages                               chan any
	final                                  chan any
}

// Reserve 在 WebSocket Upgrade 之前计入名额，未完成 attach 也不能绕过预算。
func (m *Manager) Reserve(peer Peer, candidate bool) (*Connection, error) {
	if peer.Subject == "" || peer.Allowed == nil || !peer.Allowed() {
		return nil, failure("permission_denied")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || m.backendErr != nil {
		return nil, failure("terminal_unavailable")
	}
	class := "regular"
	if candidate {
		if m.candidate != nil {
			return nil, limit("reattach_connections")
		}
		class = "candidate"
	} else if m.regular >= MaxAttachments {
		return nil, limit("attachments")
	}
	ctx, cancel := context.WithCancel(m.ctx)
	c := &Connection{manager: m, ID: uuid.NewString(), peer: peer, ctx: ctx, cancel: cancel, class: class, created: m.options.now(), ackAt: m.options.now(), messages: make(chan any, MaxQueueItems), final: make(chan any, 1)}
	m.connections[c.ID] = c
	if candidate {
		m.candidate = c
	} else {
		m.regular++
	}
	return c, nil
}

func (c *Connection) allowed() bool { return c.ctx.Err() == nil && c.peer.Allowed() }
func (c *Connection) send(message any) {
	select {
	case c.messages <- message:
	case <-c.ctx.Done():
	default:
		c.cancel()
	}
}

// fail 停止本附着的新输入，保留最多一个网络写入期限发送最终结果。
func (c *Connection) fail(message any) {
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.finishing || c.invalid {
		return
	}
	c.finishing = true
	if t := c.term; t != nil {
		m.discardInput(t, c.ID)
		if t.controller != nil && t.controller.AttachmentID == c.ID {
			t.controller = nil
			t.generation++
		}
		m.notify(t)
	}
	c.finishTimer = time.AfterFunc(networkTimeout, c.cancel)
	c.final <- message
}

func (c *Connection) Close() {
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.released {
		return
	}
	m.invalidate(c)
	c.released = true
	if c.finishTimer != nil {
		c.finishTimer.Stop()
	}
	delete(m.connections, c.ID)
	if c.class == "regular" {
		m.regular--
	}
	if m.candidate == c {
		m.candidate = nil
	}
}

func (m *Manager) invalidate(c *Connection) {
	if c.invalid {
		return
	}
	c.invalid = true
	c.cancel()
	if t := c.term; t != nil {
		if t.controller != nil && t.controller.AttachmentID == c.ID {
			t.controller = nil
			t.generation++
			m.discardInput(t, c.ID)
		}
		if view := m.views[c.view]; view != nil && view.current == c.ID {
			view.current = ""
			view.expires = m.options.now().Add(attachmentRetention)
		}
		m.notify(t)
	}
}

func (m *Manager) discardInput(t *instance, source string) {
	keep := t.users[:0]
	var dropped []*input
	for _, request := range t.users {
		if request.source == source {
			t.userBytes -= len(request.data)
			dropped = append(dropped, request)
			close(request.done)
		} else {
			keep = append(keep, request)
		}
	}
	for i := len(keep); i < len(t.users); i++ {
		t.users[i] = nil
	}
	t.users = keep
	if len(dropped) > 0 {
		go func() {
			for _, request := range dropped {
				if request.complete != nil {
					request.complete(0, failure("terminal_control_changed"))
				}
			}
		}()
	}
}

func (m *Manager) pruneViews() {
	now := m.options.now()
	for key, record := range m.views {
		if record.current == "" && !record.expires.After(now) {
			delete(m.views, key)
		}
	}
	if len(m.views) < maxViewRecords {
		return
	}
	var oldest viewKey
	var found *viewRecord
	for key, record := range m.views {
		if record.current == "" && (found == nil || record.expires.Before(found.expires)) {
			oldest, found = key, record
		}
	}
	if found != nil {
		delete(m.views, oldest)
	}
}

func (c *Connection) Attach(request AttachRequest) (Attached, error) {
	if !c.allowed() {
		return Attached{}, failure("permission_denied")
	}
	if request.Type != "attach" || !validUUID(request.ViewID) || request.ViewGeneration == 0 || request.ViewGeneration > MaxSafeInteger || (request.Mode != "observe" && request.Mode != "control-if-free") {
		return Attached{}, failure("invalid_terminal_attachment")
	}
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	m.expire()
	if c.invalid || c.term != nil {
		return Attached{}, failure("invalid_terminal_attachment")
	}
	t, err := m.find(request.Identity)
	if err != nil {
		return Attached{}, err
	}
	if t.state == "starting" {
		return Attached{}, conflict("terminal_starting")
	}
	state := m.state(t)
	if request.AfterSeq > state.LastSeq || request.AfterSeq > MaxSafeInteger {
		return Attached{}, failure("invalid_terminal_sequence")
	}
	if request.AfterSeq+1 < state.FirstSeq {
		return Attached{}, failure("terminal_history_lost")
	}
	key := viewKey{c.peer.Subject, t.session.ID, t.request.TerminalID, request.ViewID}
	m.pruneViews()
	record := m.views[key]
	var old *Connection
	if record != nil {
		if request.ViewGeneration <= record.generation {
			return Attached{}, conflict("view_changed")
		}
		if record.current != "" {
			old = m.connections[record.current]
		}
	}
	if c.class == "candidate" && record == nil {
		return Attached{}, conflict("view_expired")
	}
	if old != nil && c.class != "candidate" {
		return Attached{}, conflict("reattach_required")
	}
	count := 0
	for _, conn := range m.connections {
		if conn.term == t && !conn.invalid {
			count++
		}
	}
	if old == nil && count >= MaxPerTerminal {
		return Attached{}, limit("terminal_attachments")
	}
	if record == nil && len(m.views) >= maxViewRecords {
		return Attached{}, limit("view_records")
	}
	if c.class == "candidate" {
		if old != nil {
			m.invalidate(old)
			old.class = "retiring"
			c.class = "regular"
			m.candidate = old
		} else {
			if m.regular >= MaxAttachments {
				return Attached{}, limit("attachments")
			}
			c.class = "regular"
			m.regular++
			m.candidate = nil
		}
	}
	c.term, c.view, c.viewGeneration = t, key, request.ViewGeneration
	c.replayTo = t.sequence
	c.lastSent = request.AfterSeq
	c.lastAck = request.AfterSeq
	c.ackAt = m.options.now()
	m.views[key] = &viewRecord{generation: request.ViewGeneration, current: c.ID}
	if t.state == "running" && t.controller == nil && request.Mode == "control-if-free" {
		t.controller = &Controller{AttachmentID: c.ID, Name: c.peer.Name}
		t.generation++
	}
	m.notify(t)
	return Attached{Type: "attached", AttachmentID: c.ID, ViewID: request.ViewID, ViewGeneration: request.ViewGeneration, ReplayTo: c.replayTo, State: m.state(t)}, nil
}

func (c *Connection) Claim(ctx context.Context, expected uint64) (State, error) {
	if !c.allowed() {
		return State{}, failure("permission_denied")
	}
	m := c.manager
	m.mu.Lock()
	t := c.term
	if t == nil || c.invalid || c.finishing || !c.ready || t.state != "running" {
		m.mu.Unlock()
		return State{}, failure("invalid_terminal_attachment")
	}
	if t.generation != expected {
		m.mu.Unlock()
		return State{}, failure("terminal_control_changed")
	}
	if t.controller == nil || t.controller.AttachmentID != c.ID {
		if t.controller != nil {
			m.discardInput(t, t.controller.AttachmentID)
		}
		t.controller = &Controller{AttachmentID: c.ID, Name: c.peer.Name}
		t.generation++
		m.notify(t)
	}
	flight := t.flight
	resize := t.resizeFlight
	m.mu.Unlock()
	if flight != nil && flight.source != "" {
		select {
		case <-flight.done:
		case <-ctx.Done():
			return State{}, ctx.Err()
		}
	}
	if resize != nil {
		select {
		case <-resize.done:
		case <-ctx.Done():
			return State{}, ctx.Err()
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.invalid || c.finishing || t.controller == nil || t.controller.AttachmentID != c.ID {
		return State{}, failure("terminal_control_changed")
	}
	m.notify(t)
	return m.state(t), nil
}

func (c *Connection) Release(generation uint64) error {
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	t := c.term
	if t == nil || c.invalid {
		return failure("invalid_terminal_attachment")
	}
	if t.controller == nil || t.controller.AttachmentID != c.ID || t.generation != generation {
		return failure("terminal_control_changed")
	}
	m.discardInput(t, c.ID)
	t.controller = nil
	t.generation++
	m.notify(t)
	return nil
}

func (c *Connection) Input(sequence, generation uint64, data []byte) error {
	if !c.allowed() {
		return failure("permission_denied")
	}
	if len(data) == 0 || len(data) > MaxInputBytes {
		return failure("invalid_terminal_input")
	}
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	t := c.term
	if t == nil || c.invalid || c.finishing || !c.ready {
		return failure("invalid_terminal_attachment")
	}
	if sequence != c.lastInput+1 || sequence > MaxSafeInteger {
		return failure("invalid_terminal_sequence")
	}
	// 序号记录本附着收到的合法帧。旧代次拒绝写入也必须消费序号，
	// 否则同一客户端重新接管后，后续输入会永久落在服务端期望值之后。
	c.lastInput = sequence
	if t.state != "running" {
		return failure("terminal_exited")
	}
	if t.controller == nil || t.controller.AttachmentID != c.ID || t.generation != generation || m.controlPending(t) {
		return failure("terminal_control_changed")
	}
	if len(t.users) >= MaxQueueItems || t.userBytes+len(data) > MaxQueuedInputBytes {
		return limit("input_queue")
	}
	request := &input{data: bytes.Clone(data), source: c.ID, generation: generation, allowed: c.allowed, done: make(chan struct{}), complete: func(n int, err error) {
		if err != nil {
			code := errorCode(err)
			unknown := code != "terminal_control_changed" && code != "terminal_exited" && code != "permission_denied"
			message := map[string]any{"type": "error", "code": code, "requestType": "input", "inputSeq": sequence, "writtenBytes": n, "outcomeUnknown": unknown}
			if unknown {
				c.fail(message)
			} else {
				c.send(message)
			}
		} else {
			c.send(map[string]any{"type": "input_ack", "inputSeq": sequence, "writtenBytes": n})
		}
	}}
	t.users = append(t.users, request)
	t.userBytes += len(data)
	m.wakeWriter(t)
	return nil
}

func (m *Manager) controlPending(t *instance) bool {
	if t.controller == nil {
		return false
	}
	input := t.flight != nil && t.flight.source != "" && (t.flight.source != t.controller.AttachmentID || t.flight.generation != t.generation)
	resize := t.resizeFlight != nil && (t.resizeFlight.source != t.controller.AttachmentID || t.resizeFlight.generation != t.generation)
	return input || resize
}

func (c *Connection) Resize(generation uint64, size pty.Size) error {
	if !size.Valid() {
		return failure("invalid_terminal_size")
	}
	if !c.allowed() {
		return failure("permission_denied")
	}
	m := c.manager
	m.mu.Lock()
	t := c.term
	m.mu.Unlock()
	if t == nil {
		return failure("invalid_terminal_attachment")
	}
	t.render.Lock()
	defer t.render.Unlock()
	m.mu.Lock()
	valid := !c.invalid && !c.finishing && c.ready && t.state == "running" && t.controller != nil && t.controller.AttachmentID == c.ID && t.generation == generation && !m.controlPending(t)
	operation := &resizeFlight{source: c.ID, generation: generation, done: make(chan struct{})}
	if valid {
		t.resizeFlight = operation
	}
	m.mu.Unlock()
	if !valid {
		return failure("terminal_control_changed")
	}
	defer func() {
		m.mu.Lock()
		if t.resizeFlight == operation {
			t.resizeFlight = nil
		}
		close(operation.done)
		m.notify(t)
		m.mu.Unlock()
	}()
	if !c.allowed() {
		return failure("permission_denied")
	}
	if err := t.process.Resize(size); err != nil {
		return failure("terminal_unavailable")
	}
	replies, err := t.virtual.Resize(t.ctx, size)
	if err != nil {
		if t.ctx.Err() != nil {
			// PTY 尺寸已改变而解析重排未完成，关闭尾部不能承诺完整显示。
			m.mu.Lock()
			t.truncated = true
			m.mu.Unlock()
			return failure("terminal_exited")
		}
		m.protocolFailed(t, "vt resize", err)
		return failure("terminal_protocol_failed")
	}
	m.mu.Lock()
	t.size = size
	m.append(t, Event{Type: "size", Cols: size.Cols, Rows: size.Rows})
	m.mu.Unlock()
	m.queueReplies(t, replies)
	return nil
}

func (c *Connection) Ack(sequence uint64) error {
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	if c.term == nil || c.invalid || sequence < c.lastAck || sequence > c.lastSent {
		return failure("invalid_terminal_sequence")
	}
	for len(c.sent) > 0 && c.sent[0].seq <= sequence {
		c.pendingBytes -= c.sent[0].bytes
		c.sent[0] = sentEvent{}
		c.sent = c.sent[1:]
	}
	if sequence > c.lastAck {
		c.ackAt = m.options.now()
	}
	c.lastAck = sequence
	if c.replaySent && sequence >= c.replayTo {
		c.ready = true
	}
	if c.pendingBytes < outputLow && len(c.sent) < outputEventsLow {
		c.paused = false
	}
	m.notify(c.term)
	return nil
}

func errorCode(err error) string {
	if coded, ok := err.(*Error); ok {
		return coded.Code
	}
	return "terminal_unavailable"
}
