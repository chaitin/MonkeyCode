// [INPUT]: 依赖会话状态、引擎、提交占位和队列持久化。
// [OUTPUT]: 统一封装全部引用快照与插话输入，提供队列提交与准备标识，记录对应执行或未确认结果。
// [POS]: 队列调度层；queue.go 校验和保存列表，此处负责向引擎提交。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
	"strings"
	"time"
)

// 引擎尚在收尾时退让，避免忙碌拒收后立即再次提交。
const busyRetryDelay = time.Second

// 引擎回显完整的插话而不带队列 ID；引用附件的实际路径只在准备后确定。
func steerInputDigest(input string) string {
	sum := sha256.Sum256([]byte(input))
	return hex.EncodeToString(sum[:])
}

// kickQueue 在会话空闲时发出队首；锁外调用。
func (m *Manager) kickQueue(s *LiveSession, sendIfPaused string) {
	m.mu.Lock()
	if m.deps.Closing() || s.phase == PhaseClosing || m.sessions[s.stored.ID] != s || s.submission != nil || s.handoff != nil || s.cancelling != nil || m.busy(s) {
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
	if s.submission != nil || s.handoff != nil {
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
	steering := immediate && m.busy(s)
	sub := &submission{id: id, quote: message.Quote, quotes: message.Quotes, ctx: subCtx, abort: cancel, automatic: !immediate, preparing: !isActive(s) || m.resources.needsPreparation(s), done: make(chan struct{})}
	if !steering {
		sub.preparationID = uuid.NewString()
	}
	s.submission = sub
	// 先公布准备中的条目
	m.saveQueue(s, queue)
	return &dispatchClaim{sub: sub, message: message, queue: queue, immediate: immediate, steering: steering, held: s.queueHeld}, nil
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
	defer close(sub.done)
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
			quotedText, err := m.quotedText(s.stored.ID, message.Text, sub)
			if err != nil {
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
				input := attachmentMessage(quotedText, message.Attachments, message.CanvasNodes)
				if err := m.markDispatching(s, sub, steerInputDigest(input)); err != nil {
					m.mu.Unlock()
					dispatchErr = err
					return
				}
				steerGeneration = s.turnGeneration
				m.mu.Unlock()
				if err := m.deps.Engine.Steer(ctx, s.stored.ID, input); err != nil {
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
	if sub.preparationID != "" && !sub.steer {
		var rejected *engine.RPCError
		s.lastPreparation = &preparationOutcome{id: sub.preparationID, executionID: sub.executionID, unknown: sub.submitted && sub.executionID == "" && !errors.As(dispatchErr, &rejected)}
	}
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

// retryQueueLater 稍后再试一次队首：不报错也不暂停，用户操作或那一轮的 turn/stopped 都会提前触发。
func (m *Manager) retryQueueLater(s *LiveSession) {
	time.AfterFunc(busyRetryDelay, func() { m.kickQueue(s, "") })
}
