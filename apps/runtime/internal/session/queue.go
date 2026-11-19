// [INPUT]: 依赖会话状态、客户端登记、附件、同会话多段引用快照和持久队列。
// [OUTPUT]: 仅空闲直发新增输入登记发起连接；提供队列快照与只读查询；远程协商后只通知修订，发送委托给 queue_dispatch。
// [POS]: 会话待发送列表的业务入口；写入失败保留原消息与附件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 待发送列表：排队、编辑、立即发送（轮次进行中转成 steer）、自动续发；迟到拒收转回普通消息。

var queueIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)

// QueueRequest 是 _monkeyai/session/queue 的参数。
type QueueRequest struct {
	SessionID       string
	Action          string
	ID              string
	BeforeID        *string
	HasBeforeID     bool
	SendIfIdle      bool
	EditID          string
	HasEditID       bool
	Text            string
	Attachments     []QueueAttachmentInput
	KeepAttachments []string
	HasKeep         bool
	CanvasNodes     []store.CanvasNodeRef
	HasCanvasNodes  bool
	Quote           *store.MessageQuote
	Quotes          []*store.MessageQuote
	HasQuote        bool
}

// QueueAttachmentInput 是客户端给的附件引用。
type QueueAttachmentInput struct {
	BrowserAnnotation *store.BrowserAnnotation
	URI               string
	UploadID          string
	FileRef           *device.FileRef
	Name              string
	CanvasNodeID      string
	// Source 只能由应用层校验上传或文件身份后注入，不从协议参数解码。
	Source *AttachmentSource
}

func queueError(message string) error {
	return &jsonrpc.Error{Code: -32000, Message: message}
}

func (m *Manager) queueSnapshot(s *LiveSession) (map[string]any, error) {
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		return nil, err
	}
	snapshot := map[string]any{"paused": queue.Paused || s.queueHeld, "messages": queue.Messages}
	if queue.DispatchingID != "" {
		snapshot["dispatchingId"] = queue.DispatchingID
	}
	if s.submission != nil && s.submission.stage != "" {
		snapshot["inputStage"] = s.submission.stage
	}
	if s.submission != nil && s.submission.id != "" {
		snapshot["submittingId"] = s.submission.id
		if s.submission.preparationID != "" {
			snapshot["preparationId"] = s.submission.preparationID
		}
		if s.submission.preparing {
			snapshot["preparing"] = true
		}
		if s.submission.messageID != "" {
			snapshot["submittingMessageId"] = s.submission.messageID
		}
	}
	editing := []string{}
	for id, edit := range s.queueEdits {
		if edit.owner != nil {
			editing = append(editing, id)
		}
	}
	snapshot["editingIds"] = editing
	return snapshot, nil
}

// notifyQueue 把队列快照发给打开本会话的连接并返回它；锁内。
func (m *Manager) notifyQueue(s *LiveSession) map[string]any {
	snapshot, err := m.queueSnapshot(s)
	if err != nil {
		m.log("queue read: " + err.Error())
		return nil
	}
	response := map[string]any{"sessionId": s.stored.ID, "queue": snapshot, "eventSeq": m.deps.Store.Sequence(s.stored.ID)}
	for _, client := range m.deps.Clients.Targets(s.stored.ID) {
		if m.deps.Clients.QueueHTTP(client) {
			client.Notify("_monkeyai/session/state", map[string]any{"sessionId": s.stored.ID, "queueChanged": true, "eventSeq": response["eventSeq"], "state": map[string]any{}, "finish": false})
			continue
		}
		client.Notify("_monkeyai/session/state", clientFilePayload(client.Context(), s.stored.ID, s.stored.Cwd, map[string]any{"sessionId": s.stored.ID, "queue": snapshot, "eventSeq": response["eventSeq"], "state": map[string]any{}, "finish": false}))
	}
	return response
}

// ReadQueue 返回同一修订的完整快照，不广播、不登记观察连接。
func (m *Manager) ReadQueue(id string) (map[string]any, error) {
	if err := m.deps.Store.Prepare(id); err != nil {
		return nil, err
	}
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.phase == PhaseClosing || m.deps.Closing() {
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Session closed"}
	}
	queue, err := m.queueSnapshot(s)
	if err != nil {
		return nil, err
	}
	return map[string]any{"sessionId": id, "queue": queue, "eventSeq": m.deps.Store.Sequence(id)}, nil
}

// saveQueue 落盘并广播；写入失败只记日志。只用于失败也不会让消息被多发的写入：
// 发送占位与发送后的出队用 storeQueue 判断结果，自动暂停用 holdQueue。
func (m *Manager) saveQueue(s *LiveSession, queue store.SessionQueue) {
	_ = m.storeQueue(s, queue)
}

// holdQueue 写入一次自动暂停（取消、出错、待确认）；锁内。写不进去就在内存里记着暂停（queueHeld），
// 队列照样停住、界面照样显示已暂停，直到用户点继续。
func (m *Manager) holdQueue(s *LiveSession, queue store.SessionQueue) {
	if err := m.storeQueue(s, queue); err != nil {
		if queue.Paused && !s.queueHeld {
			s.queueHeld = true
			m.notifyQueue(s)
		}
		return
	}
	if queue.Paused {
		s.queueHeld = false
	}
}

// storeQueue 落盘并广播，失败报给调用方：用户的增删改必须知道没存上，附件也只能在存上之后回收，
// 不然文件里还引用着的附件已经被删掉了，应答却说成功。
func (m *Manager) storeQueue(s *LiveSession, queue store.SessionQueue) error {
	if _, err := m.deps.Store.SetQueue(s.stored.ID, queue); err != nil {
		m.log("queue save: " + err.Error())
		return queueError("待发送列表没能写入本机磁盘，请检查磁盘空间与权限后重试")
	}
	m.notifyQueue(s)
	return nil
}

func (m *Manager) pauseQueue(s *LiveSession, force bool) {
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		if force {
			m.log("queue pause: " + err.Error())
		} else {
			m.log("queue pause: " + err.Error())
		}
		return
	}
	if !queue.Paused && (force || len(queue.Messages) > 0) {
		next := queue.Clone()
		next.Paused = true
		m.holdQueue(s, next)
	}
}

func (m *Manager) setQueueEdit(s *LiveSession, id string, edit *queueEdit) map[string]any {
	if s.queueEdits == nil {
		s.queueEdits = map[string]*queueEdit{}
	}
	if edit != nil {
		s.queueEdits[id] = edit
	} else {
		delete(s.queueEdits, id)
	}
	_, _ = m.deps.Store.SetState(s.stored.ID, store.StatePatch{}, false)
	return m.notifyQueue(s)
}

func (m *Manager) ownsQueueEdit(edit *queueEdit, editID string, hasEditID bool, client Client) bool {
	return edit != nil && edit.owner != nil && hasEditID && edit.editID == editID && edit.owner == client
}

func (m *Manager) unconfirmSteers(s *LiveSession) {
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		return
	}
	changed := false
	next := queue.Clone()
	for i := range next.Messages {
		message := &next.Messages[i]
		if message.Steer != nil && message.Steer.State == "pending" && (s.submission == nil || message.ID != s.submission.id) {
			message.Steer.State = "unconfirmed"
			changed = true
		}
	}
	if !changed {
		return
	}
	next.Paused = true
	m.holdQueue(s, next)
}

func (m *Manager) attachmentSources(files []QueueAttachmentInput) ([]AttachmentSource, error) {
	var out []AttachmentSource
	for _, file := range files {
		if file.Source != nil {
			source := *file.Source
			source.BrowserAnnotation = file.BrowserAnnotation
			out = append(out, source)
			continue
		}
		if !strings.HasPrefix(file.URI, "file:") {
			return nil, queueError("attachment_not_local: " + file.Name)
		}
		if file.CanvasNodeID != "" && len(file.CanvasNodeID) > 256 {
			return nil, jsonrpc.InvalidParams("invalid_canvas_nodes")
		}
		path, err := fileURLToPath(file.URI)
		if err != nil {
			return nil, queueError("attachment_not_local: " + file.Name)
		}
		out = append(out, AttachmentSource{Name: file.Name, Path: path, CanvasNodeID: file.CanvasNodeID, BrowserAnnotation: file.BrowserAnnotation})
	}
	return out, nil
}

// Queue 读取和操作会话待发送列表。
func (m *Manager) Queue(ctx context.Context, request QueueRequest, client Client) (map[string]any, error) {
	quotes := store.MessageQuotes(request.Quote, request.Quotes)
	if request.Action == "add" || request.Action == "update" {
		if request.Quote != nil && request.Quotes != nil {
			return nil, jsonrpc.InvalidParams("invalid_message_quote")
		}
		raw, _ := json.Marshal(quotes)
		if len(quotes) > 0 {
			if _, err := store.ParseMessageQuotes(raw); err != nil || strings.TrimSpace(request.Text) == "" {
				return nil, jsonrpc.InvalidParams("invalid_message_quote")
			}
		}
	}
	for _, quote := range quotes {
		if request.Action != "add" && request.Action != "update" {
			break
		}
		if quote.SessionID != request.SessionID {
			return nil, jsonrpc.InvalidParams("invalid_message_quote")
		}
		page, err := m.deps.Store.Page(request.SessionID, store.PageOptions{MessageID: quote.MessageID})
		if err != nil {
			return nil, jsonrpc.InvalidParams("quote_source_unavailable")
		}
		found := false
		for _, message := range page.Messages {
			if message.ID == quote.MessageID && message.Role == quote.Role {
				found = true
				break
			}
		}
		if !found {
			return nil, jsonrpc.InvalidParams("quote_source_unavailable")
		}
	}
	if err := m.deps.Store.Prepare(request.SessionID); err != nil {
		return nil, err
	}
	s, err := m.must(request.SessionID)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if s.phase == PhaseClosing || m.deps.Closing() {
		m.mu.Unlock()
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Session closed"}
	}
	m.mu.Unlock()
	m.watch(s, client)
	m.mu.Lock()
	if request.Action == "get" {
		defer m.mu.Unlock()
		return m.notifyQueue(s), nil
	}
	if request.Action == "resume" || request.Action == "sendNow" || (request.Action == "add" && request.SendIfIdle) {
		cancelling := s.cancelling
		m.mu.Unlock()
		if cancelling != nil {
			<-cancelling
		}
		m.mu.Lock()
		if m.sessions[s.stored.ID] != s || s.phase == PhaseClosing || m.deps.Closing() {
			m.mu.Unlock()
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Session closed"}
		}
	}
	if request.Action == "resume" {
		queue, err := m.deps.Store.Queue(s.stored.ID)
		if err != nil {
			m.mu.Unlock()
			return nil, err
		}
		unconfirmed := false
		for _, message := range queue.Messages {
			if message.Steer != nil && message.Steer.State == "unconfirmed" {
				unconfirmed = true
			}
		}
		if (queue.DispatchingID != "" && (s.submission == nil || queue.DispatchingID != s.submission.id)) || unconfirmed {
			m.mu.Unlock()
			return nil, queueError("有消息的发送结果待确认，请先核对记录后删除或重发")
		}
		next := queue.Clone()
		next.Paused = false
		if err := m.storeQueue(s, next); err != nil {
			m.mu.Unlock()
			return nil, err
		}
		s.queueHeld = false
		m.mu.Unlock()
		m.kickQueue(s, "")
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.notifyQueue(s), nil
	}
	id := request.ID
	held := s.queueEdits[id]
	owned := m.ownsQueueEdit(held, request.EditID, request.HasEditID, client)
	if request.Action == "endEdit" {
		if !owned {
			defer m.mu.Unlock()
			return m.notifyQueue(s), nil
		}
		if held.saving {
			m.mu.Unlock()
			return nil, queueError("这条消息正在保存，请稍后再试")
		}
		m.setQueueEdit(s, id, nil)
		m.mu.Unlock()
		m.kickQueue(s, "")
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.notifyQueue(s), nil
	}
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	sendIfIdle := request.Action == "add" && request.SendIfIdle && !m.busy(s) && s.submission == nil && s.cancelling == nil
	var message *store.QueuedMessage
	for i := range queue.Messages {
		if queue.Messages[i].ID == id {
			message = &queue.Messages[i]
		}
	}
	if request.Action == "add" && message != nil {
		defer m.mu.Unlock()
		return m.notifyQueue(s), nil
	}
	// 空队列的新输入不继承旧暂停
	if request.Action == "add" && (queue.Paused || s.queueHeld) && len(queue.Messages) == 0 && s.submission == nil && s.cancelling == nil && len(s.queueEdits) == 0 {
		next := queue.Clone()
		next.Paused = false
		if m.storeQueue(s, next) == nil {
			s.queueHeld = false
			queue = next
		}
	}
	if request.Action != "add" && message == nil {
		m.mu.Unlock()
		return nil, queueError("这条消息已发送或删除，请刷新列表")
	}
	if (s.submission != nil && s.submission.id == id) || (held != nil && held.saving) {
		m.mu.Unlock()
		return nil, queueError("这条消息正在提交，请稍后再试")
	}
	if message != nil && message.Steer != nil && message.Steer.State == "pending" {
		m.mu.Unlock()
		return nil, queueError("这条补充指令已提交，正在等待本轮接收")
	}
	if (queue.DispatchingID == id || (message != nil && message.Steer != nil)) && request.Action != "remove" && request.Action != "sendNow" {
		m.mu.Unlock()
		return nil, queueError("发送结果待确认，请先核对记录后删除或重发")
	}
	if request.Action == "beginEdit" {
		if !m.deps.Clients.Alive(client) {
			m.mu.Unlock()
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Client disconnected"}
		}
		if owned {
			defer m.mu.Unlock()
			return m.notifyQueue(s), nil
		}
		if held != nil {
			m.mu.Unlock()
			return nil, queueError("这条消息正在其他窗口编辑")
		}
		defer m.mu.Unlock()
		return m.setQueueEdit(s, id, &queueEdit{owner: client, editID: request.EditID}), nil
	}
	if held != nil && !(request.Action == "update" && owned) {
		m.mu.Unlock()
		return nil, queueError("这条消息正在编辑，请先保存或取消编辑")
	}
	if request.Action == "update" && request.HasEditID && !owned {
		m.mu.Unlock()
		return nil, queueError("编辑状态已失效，请重新开始编辑")
	}
	switch request.Action {
	case "sendNow":
		m.mu.Unlock()
		if err := m.dispatchQueued(ctx, s, id, true); err != nil {
			return nil, err
		}
		m.mu.Lock()
	case "remove":
		next := queue.Clone()
		next.Messages = []store.QueuedMessage{}
		for _, item := range queue.Messages {
			if item.ID != id {
				next.Messages = append(next.Messages, item)
			}
		}
		if queue.DispatchingID == id {
			next.DispatchingID = ""
		}
		if err := m.storeQueue(s, next); err != nil {
			m.mu.Unlock()
			return nil, err
		}
		if queue.DispatchingID != id && message.Steer == nil {
			discardQueuedAttachments(s.stored.Cwd, message.Attachments)
		}
	case "move":
		if request.BeforeID == nil || *request.BeforeID != id {
			var messages []store.QueuedMessage
			for _, item := range queue.Messages {
				if item.ID != id {
					messages = append(messages, item)
				}
			}
			index := len(messages)
			if request.BeforeID != nil {
				index = -1
				for i, item := range messages {
					if item.ID == *request.BeforeID {
						index = i
					}
				}
				if index < 0 {
					m.mu.Unlock()
					return nil, queueError("目标消息已发送或删除，请刷新列表")
				}
			}
			moved := append([]store.QueuedMessage{}, messages[:index]...)
			moved = append(moved, *message)
			moved = append(moved, messages[index:]...)
			next := queue.Clone()
			next.Messages = moved
			if err := m.storeQueue(s, next); err != nil {
				m.mu.Unlock()
				return nil, err
			}
		}
	case "add", "update":
		if s.queueEdits == nil {
			s.queueEdits = map[string]*queueEdit{}
		}
		edit := held
		if edit == nil {
			edit = &queueEdit{}
		}
		edit.saving = true
		edit.cancelled = false
		s.queueEdits[id] = edit
		cwd := s.stored.Cwd
		m.mu.Unlock()
		saved := false
		var stagedFiles *staged
		sources, err := m.attachmentSources(request.Attachments)
		if err == nil {
			stagedFiles, err = stageAttachments(cwd, sources)
		}
		if err == nil {
			m.mu.Lock()
			err = func() error {
				if s.phase == PhaseClosing || m.deps.Closing() || m.sessions[s.stored.ID] != s {
					return errors.New("Session closed")
				}
				current, err := m.deps.Store.Queue(s.stored.ID)
				if err != nil {
					return err
				}
				var previous *store.QueuedMessage
				for i := range current.Messages {
					if current.Messages[i].ID == id {
						previous = &current.Messages[i]
					}
				}
				if request.Action == "update" && previous == nil {
					return errors.New("这条消息已发送或删除")
				}
				kept := []store.QueuedAttachment{}
				if previous != nil {
					for _, file := range previous.Attachments {
						keep := request.Action == "add" || !request.HasKeep
						if !keep {
							for _, path := range request.KeepAttachments {
								if path == file.Path {
									keep = true
								}
							}
						}
						if keep {
							kept = append(kept, file)
						}
					}
					if request.Action == "update" && request.HasKeep {
						for _, path := range request.KeepAttachments {
							found := false
							for _, file := range previous.Attachments {
								if file.Path == path {
									found = true
								}
							}
							if !found {
								return jsonrpc.InvalidParams("invalid_attachment")
							}
						}
					}
				}
				var canvasNodes []store.CanvasNodeRef
				if request.Action == "add" {
					canvasNodes = request.CanvasNodes
				} else if previous != nil {
					canvasNodes = previous.CanvasNodes
				}
				quote, quotes := request.Quote, request.Quotes
				if previous != nil && !request.HasQuote {
					quote, quotes = previous.Quote, previous.Quotes
				}
				for _, item := range store.MessageQuotes(quote, quotes) {
					if item.SessionID != request.SessionID || strings.TrimSpace(request.Text) == "" {
						return jsonrpc.InvalidParams("invalid_message_quote")
					}
				}
				next := store.QueuedMessage{ID: id, Text: strings.TrimSpace(request.Text), Attachments: append(kept, stagedFiles.references...), CanvasNodes: canvasNodes, Quote: quote, Quotes: quotes}
				annotationCount, itemCount, textCount := 0, 0, 0
				for _, file := range next.Attachments {
					if file.BrowserAnnotation != nil {
						annotationCount++
						itemCount += len(file.BrowserAnnotation.Items)
						for _, item := range file.BrowserAnnotation.Items {
							textCount += len([]rune(item.Text))
						}
					}
				}
				if annotationCount > 8 || itemCount > 32 || textCount > 16000 {
					return jsonrpc.InvalidParams("invalid_browser_annotation")
				}
				if next.Text == "" && len(next.Attachments) == 0 {
					return jsonrpc.InvalidParams("empty_prompt")
				}
				updated := current.Clone()
				if previous != nil {
					for i := range updated.Messages {
						if updated.Messages[i].ID == id {
							updated.Messages[i] = next
						}
					}
				} else {
					updated.Messages = append(updated.Messages, next)
				}
				// 空闲直发会在下面立即广播 submitting 状态；不要先把同一条消息短暂显示成普通排队项
				if request.Action == "add" && request.SendIfIdle {
					if _, err := m.deps.Store.SetQueue(s.stored.ID, updated); err != nil {
						return err
					}
				} else if err := m.storeQueue(s, updated); err != nil {
					return err
				}
				saved = true
				if request.Action == "add" && previous == nil && sendIfIdle {
					s.deliveryOwners = map[string]Client{id: client}
					s.deliveryReceipts = nil
				}
				if previous != nil {
					var dropped []store.QueuedAttachment
					for _, file := range previous.Attachments {
						found := false
						for _, item := range kept {
							if item.Path == file.Path {
								found = true
							}
						}
						if !found {
							dropped = append(dropped, file)
						}
					}
					discardQueuedAttachments(s.stored.Cwd, dropped)
				}
				return nil
			}()
			m.mu.Unlock()
		}
		if !saved && stagedFiles != nil {
			stagedFiles.discard()
		}
		m.mu.Lock()
		if s.queueEdits[id] == edit {
			edit.saving = false
			if saved || edit.owner == nil {
				delete(s.queueEdits, id)
			}
			if held != nil && m.sessions[s.stored.ID] == s && s.phase != PhaseClosing {
				_, _ = m.deps.Store.SetState(s.stored.ID, store.StatePatch{}, false)
				m.notifyQueue(s)
			}
		}
		m.mu.Unlock()
		kick := ""
		if saved && sendIfIdle && !edit.cancelled {
			kick = id
		}
		m.kickQueue(s, kick)
		if err != nil {
			return nil, err
		}
		m.mu.Lock()
	}
	m.mu.Unlock()
	m.kickQueue(s, "")
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.notifyQueue(s), nil
}

// ValidateQueueID 校验队列条目 id 的格式。
func ValidateQueueID(id string) bool { return queueIDPattern.MatchString(id) }
