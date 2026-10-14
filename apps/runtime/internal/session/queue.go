package session

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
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
}

// QueueAttachmentInput 是客户端给的附件引用。
type QueueAttachmentInput struct {
	URI          string
	Name         string
	CanvasNodeID string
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
	if s.submission != nil && s.submission.id != "" {
		snapshot["submittingId"] = s.submission.id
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
		client.Notify("_monkeyai/session/state", map[string]any{"sessionId": s.stored.ID, "queue": snapshot, "eventSeq": response["eventSeq"], "state": map[string]any{}, "finish": false})
	}
	return response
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

// kickQueue 在会话空闲时发出队首；锁外调用。
func (m *Manager) kickQueue(s *LiveSession, sendIfPaused string) {
	m.mu.Lock()
	if m.deps.Closing() || s.phase == PhaseClosing || m.sessions[s.stored.ID] != s || s.submission != nil || s.cancelling != nil || m.busy(s) {
		m.mu.Unlock()
		return
	}
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		m.mu.Unlock()
		m.log("queue read: " + err.Error())
		return
	}
	if s.lateSteer != "" {
		found := false
		for _, message := range queue.Messages {
			if message.ID == s.lateSteer {
				found = true
			}
		}
		if !found {
			s.lateSteer = ""
		}
	}
	wanted := sendIfPaused
	if wanted == "" {
		wanted = s.lateSteer
	}
	paused := queue.Paused || s.queueHeld
	immediate := paused && wanted != ""
	var first *store.QueuedMessage
	if immediate {
		for i := range queue.Messages {
			if queue.Messages[i].ID == wanted {
				first = &queue.Messages[i]
			}
		}
	} else if len(queue.Messages) > 0 {
		first = &queue.Messages[0]
	}
	if (paused && !immediate) || queue.DispatchingID != "" || first == nil || first.Steer != nil {
		m.mu.Unlock()
		return
	}
	if _, editing := s.queueEdits[first.ID]; editing {
		m.mu.Unlock()
		return
	}
	if first.ID == s.lateSteer {
		s.lateSteer = ""
	}
	// 占位要在同一把锁里完成：TS 里 kickQueue 到 dispatchQueued 之间没有让出的机会，两次 kick 不会都通过
	// "没有提交中"的检查；这里要是先放锁再在 goroutine 里占位，并发的两次 kick 就会有一次报"正在提交另一条消息"
	claim, err := m.claimDispatch(s, first.ID, immediate)
	m.mu.Unlock()
	if err != nil {
		m.log("queue send: " + err.Error())
		return
	}
	go func() {
		if err := m.runDispatch(context.Background(), s, claim); err != nil {
			m.log("queue send: " + err.Error())
		}
	}()
}

// busyRetryDelay 是引擎回"上一轮还在收尾"之后重试队首的退让时间：立刻重试只会再撞上同一个"忙"。
const busyRetryDelay = time.Second

// retryQueueLater 稍后再试一次队首：不报错也不暂停，用户操作或那一轮的 turn/stopped 都会提前触发。
func (m *Manager) retryQueueLater(s *LiveSession) {
	time.AfterFunc(busyRetryDelay, func() { m.kickQueue(s, "") })
}

// dispatchClaim 是占住提交位后要发的那条消息与当时的队列。
type dispatchClaim struct {
	sub       *submission
	message   *store.QueuedMessage
	queue     store.SessionQueue
	immediate bool
	steering  bool
	// held 是占位时内存里记着的暂停（queueHeld）：runDispatch 在锁外，不能再去读会话上的字段
	held bool
}

// claimDispatch 校验并占住本会话的提交位，先公布准备中的条目；锁内。
func (m *Manager) claimDispatch(s *LiveSession, id string, immediate bool) (*dispatchClaim, error) {
	if s.submission != nil {
		return nil, queueError("正在提交另一条消息，请稍后再试")
	}
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		return nil, err
	}
	var message *store.QueuedMessage
	for i := range queue.Messages {
		if queue.Messages[i].ID == id {
			message = &queue.Messages[i]
		}
	}
	if _, editing := s.queueEdits[id]; message == nil || editing {
		return nil, queueError("消息已变化，请刷新列表")
	}
	if queue.DispatchingID != "" && queue.DispatchingID != id {
		return nil, queueError("有消息的发送结果待确认")
	}
	subCtx, cancel := context.WithCancelCause(context.Background())
	sub := &submission{id: id, ctx: subCtx, abort: cancel, automatic: !immediate, preparing: !isActive(s) || m.resources.needsPreparation(s)}
	s.submission = sub
	// 先公布准备中的条目
	m.saveQueue(s, queue)
	return &dispatchClaim{sub: sub, message: message, queue: queue, immediate: immediate, steering: immediate && m.busy(s), held: s.queueHeld}, nil
}

func (m *Manager) dispatchQueued(ctx context.Context, s *LiveSession, id string, immediate bool) error {
	m.mu.Lock()
	claim, err := m.claimDispatch(s, id, immediate)
	m.mu.Unlock()
	if err != nil {
		return err
	}
	return m.runDispatch(ctx, s, claim)
}

// runDispatch 把占住的那条消息发出去；锁外调用，结束时释放提交位并续发队列。
func (m *Manager) runDispatch(ctx context.Context, s *LiveSession, claim *dispatchClaim) error {
	sub, message, queue, immediate, steering := claim.sub, claim.message, claim.queue, claim.immediate, claim.steering
	id := sub.id
	continueQueue := false
	retryLater := false
	var steerGeneration uint64
	var dispatchErr error
	func() {
		if steering {
			if err := m.prepareInput(ctx, s, message.Text, message.Attachments, sub); err != nil {
				dispatchErr = err
				return
			}
			m.mu.Lock()
			if err := m.currentSubmission(s, sub); err != nil {
				m.mu.Unlock()
				dispatchErr = err
				return
			}
			if m.busy(s) {
				sub.steer = true
				m.unarchive(s)
				if err := m.markDispatching(s, sub); err != nil {
					m.mu.Unlock()
					dispatchErr = err
					return
				}
				steerGeneration = s.turnGeneration
				m.mu.Unlock()
				if err := m.deps.Engine.Steer(ctx, s.stored.ID, attachmentMessage(message.Text, message.Attachments, message.CanvasNodes)); err != nil {
					dispatchErr = err
					return
				}
			} else {
				m.mu.Unlock()
				if _, err := m.startPrompt(ctx, s, message.Text, nil, sub, message.Attachments, message.CanvasNodes); err != nil {
					dispatchErr = err
					return
				}
			}
		} else {
			if !immediate && (queue.Paused || claim.held) {
				return
			}
			if _, err := m.startPrompt(ctx, s, message.Text, nil, sub, message.Attachments, message.CanvasNodes); err != nil {
				dispatchErr = err
				return
			}
		}
		m.mu.Lock()
		acknowledged := false
		current, err := m.deps.Store.Queue(s.stored.ID)
		if err == nil {
			next := current.Clone()
			if !sub.steer {
				next.Messages = []store.QueuedMessage{}
				for _, item := range current.Messages {
					if item.ID != id {
						next.Messages = append(next.Messages, item)
					}
				}
			}
			next.DispatchingID = ""
			acknowledged = m.storeQueue(s, next) == nil
		}
		m.mu.Unlock()
		// 出队没存上：占位还留在文件里，这条显示为"发送结果待确认"，队列被它挡住；不自动续发下一条
		continueQueue = acknowledged
	}()
	m.mu.Lock()
	if dispatchErr != nil && m.sessions[s.stored.ID] == s && s.submission == sub {
		current, err := m.deps.Store.Queue(s.stored.ID)
		if err == nil {
			var rpcErr *engine.RPCError
			isRPC := errors.As(dispatchErr, &rpcErr)
			lower := strings.ToLower(dispatchErr.Error())
			busy := isRPC && strings.Contains(lower, "busy")
			// 本轮已决定收尾或已经收尾：这条没进本轮，排到队首，本轮结束后第一个发，不当成错误
			late := sub.steer && isRPC && (strings.Contains(lower, "no longer accepting steer") || strings.Contains(lower, "not running"))
			known := !sub.submitted || isRPC
			pause := !known || (!busy && !late && !immediate && !sub.aborted())
			next := current.Clone()
			for i := range next.Messages {
				if next.Messages[i].ID != id {
					continue
				}
				if late {
					// 本次插话已明确拒收，转为普通消息；显式重发时也不能恢复旧的待确认标记。
					next.Messages[i].Steer = nil
				} else if known {
					next.Messages[i].Steer = message.Steer
				} else if next.Messages[i].Steer != nil {
					next.Messages[i].Steer.State = "unconfirmed"
				}
			}
			if pause {
				next.Paused = true
			}
			if late {
				var front, rest []store.QueuedMessage
				for _, item := range next.Messages {
					if item.ID == id {
						front = append(front, item)
					} else {
						rest = append(rest, item)
					}
				}
				next.Messages = append(front, rest...)
			}
			if known {
				next.DispatchingID = ""
			}
			if pause {
				m.holdQueue(s, next)
			} else {
				m.saveQueue(s, next)
			}
			continueQueue = late || sub.aborted()
			if busy {
				// 引擎说上一轮还在收尾：这条留在队首，隔一小会儿再试（立刻重试只会再撞上同一个"忙"）。
				// 不当错误、不暂停，用户操作或那一轮的 turn/stopped 都会提前把它发出去
				retryLater = true
			}
			if late {
				// not running 确认引擎已经结束；no longer accepting 可能还在收尾，仍须等 turn/stopped。
				if strings.Contains(lower, "not running") {
					m.finishStoppedTurn(s, steerGeneration, "complete")
				}
				// 消息已保留并将作为新轮次续发，不能再向客户端报发送失败。
				dispatchErr = nil
				if current.Paused {
					s.lateSteer = id
				}
			} else if !busy && !sub.aborted() {
				patch := store.StatePatch{"lastError": errorReason(dispatchErr)}
				if !steering && !m.busy(s) {
					patch["status"] = "error"
				}
				m.writeState(s, patch, false)
			}
		}
	}
	if s.submission == sub {
		s.submission = nil
		if m.sessions[s.stored.ID] == s {
			if !m.busy(s) {
				m.unconfirmSteers(s)
			}
			_, _ = m.deps.Store.SetState(s.stored.ID, store.StatePatch{}, false)
			m.notifyQueue(s)
			m.mu.Unlock()
			if continueQueue {
				m.kickQueue(s, "")
			} else if retryLater {
				m.retryQueueLater(s)
			}
			return dispatchErr
		}
	}
	m.mu.Unlock()
	return dispatchErr
}

// errorReason：参数错误把原因码放在 data.reason，记进 lastError 的必须是原因码。
func errorReason(err error) string {
	var rpcErr *jsonrpc.Error
	if errors.As(err, &rpcErr) {
		if data, ok := rpcErr.Data.(map[string]any); ok {
			if reason, ok := data["reason"].(string); ok {
				return reason
			}
		}
	}
	// 引擎没在预算内回复这类错误自带原因码：和应答帧共用一套归一，原文不进 lastError
	// （界面把 lastError 当原因码翻译，塞原文过去只会照原样显示给用户）
	var reasoned jsonrpc.Reasoned
	if errors.As(err, &reasoned) {
		if reason := reasoned.WireReason(); reason != "" {
			return reason
		}
	}
	// 引擎原文里认得出的模式（会话忙、上游拒绝、上下文超限之类）也记原因码；认不出的原样保留
	text := err.Error()
	if reason := store.EngineErrorReason(text); reason != text {
		return reason
	}
	return text
}

func (m *Manager) attachmentSources(files []QueueAttachmentInput) ([]AttachmentSource, error) {
	var out []AttachmentSource
	for _, file := range files {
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
		out = append(out, AttachmentSource{Name: file.Name, Path: path, CanvasNodeID: file.CanvasNodeID})
	}
	return out, nil
}

// Queue 读取和操作会话待发送列表。
func (m *Manager) Queue(ctx context.Context, request QueueRequest, client Client) (map[string]any, error) {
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
				next := store.QueuedMessage{ID: id, Text: strings.TrimSpace(request.Text), Attachments: append(kept, stagedFiles.references...), CanvasNodes: canvasNodes}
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
