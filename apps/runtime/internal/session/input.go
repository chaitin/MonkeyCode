// [INPUT]: 依赖提交占位、资源准备、能力输入选区、引擎与统计。
// [OUTPUT]: 准备和发送含独立单段/多段引用材料的输入；发送前检查尝试取消，能力恢复遵循准备 context；后台子代理手动停止同步用户停止时间，归档停止不唤醒模型。 按引擎轮次回执保存目标快照，不从轮次结束猜测目标完成。
// [POS]: 一轮执行的调度边界；等待被撤回时仍接受同一轮已确认的终态，不从取消等待推断结果。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ---------- 一轮对话 ----------

var (
	ErrScheduledSessionBusy = errors.New("scheduled chat is busy")
	ErrScheduledNotSent     = errors.New("scheduled input was not sent")
	// 仅本地发送前检查返回此标记；不能按错误文本推断引擎是否收到输入。
	errLocalPromptBusy = &engine.RPCError{Code: -32000, Message: "Session is busy"}
)

func (m *Manager) busy(s *LiveSession) bool {
	return s.turn != nil || s.stored.Status == "running" || m.deps.Store.HasPending(s.stored.ID)
}

func (m *Manager) currentSubmission(s *LiveSession, sub *submission) error {
	if sub.automatic {
		if queue, err := m.deps.Store.Queue(s.stored.ID); err == nil && queue.Paused {
			sub.abort(errors.New("queue paused"))
		}
	}
	if sub.aborted() {
		return context.Cause(sub.ctx)
	}
	if m.deps.Closing() || s.phase == PhaseClosing || m.sessions[s.stored.ID] != s || s.submission != sub {
		return errors.New("Session closed")
	}
	return nil
}

// setInputStage 广播客户端正在做的准备步骤。空步骤表示这段准备结束。交出去之后不再留着。
func (m *Manager) setInputStage(s *LiveSession, sub *submission, stage string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.submission != sub || sub.stage == stage {
		return
	}
	sub.stage = stage
	if stage != "" {
		sub.preparing = true
	}
	m.notifyQueue(s)
}

func (m *Manager) prepareInput(ctx context.Context, s *LiveSession, text string, files []store.QueuedAttachment, sub *submission) error {
	// 准备结束或失败都收掉步骤，避免交出去之后还显示客户端自己的动作。
	defer func() { m.setInputStage(s, sub, "") }()
	// 用户点名的技能（"/名字"）：先确认它启用且只有一个，资源准备完再核对没变，发送前等它在引擎里就绪
	requested, err := m.requestedSkill(s, text)
	if err != nil {
		return err
	}
	if err := m.resources.prepareSkills(sub.ctx, s); err != nil {
		return err
	}
	if requested != nil {
		prepared, err := m.requestedSkill(s, text)
		if err != nil {
			return err
		}
		if !requested.same(prepared) {
			return errors.New("技能已变化，请重新选择")
		}
	}
	m.mu.Lock()
	inactive := !isActive(s)
	m.mu.Unlock()
	if inactive {
		m.setInputStage(s, sub, "session")
	}
	if err := m.ensureActive(sub.ctx, s); err != nil {
		return err
	}
	m.mu.Lock()
	if err := m.currentSubmission(s, sub); err != nil {
		m.mu.Unlock()
		return err
	}
	problem := s.connectorError
	if problem == "" {
		problem = m.resources.ruleProblem(s)
	}
	cwd := s.stored.Cwd
	m.mu.Unlock()
	if problem != "" {
		return errors.New(problem)
	}
	if len(files) > 0 {
		m.setInputStage(s, sub, "files")
	}
	for _, file := range files {
		info, err := os.Stat(filepath.Join(cwd, filepath.FromSlash(file.Path)))
		if err != nil || !info.Mode().IsRegular() {
			return errors.New("attachment_unavailable: " + file.Name)
		}
	}
	if requested != nil {
		m.setInputStage(s, sub, "skill")
		if err := m.waitForRequestedSkill(sub.ctx, s, text, requested.version); err != nil {
			return err
		}
	}
	m.mu.Lock()
	task := s.resourceTask
	m.mu.Unlock()
	if task != nil {
		m.setInputStage(s, sub, "resources")
		select {
		case <-task:
		case <-sub.ctx.Done():
			return context.Cause(sub.ctx)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.currentSubmission(s, sub); err != nil {
		return err
	}
	problem = s.resourceError
	if problem == "" {
		problem = s.connectorError
	}
	if problem == "" {
		problem = m.resources.ruleProblem(s)
	}
	if problem != "" {
		return errors.New(problem)
	}
	if requested != nil {
		m.mu.Unlock()
		again, err := m.requestedSkill(s, text)
		m.mu.Lock()
		if err != nil {
			return err
		}
		if !requested.same(again) {
			return errors.New("技能已变化，请重新选择")
		}
		return m.currentSubmission(s, sub)
	}
	return nil
}

func (m *Manager) startPrompt(ctx context.Context, s *LiveSession, text string, files []AttachmentSource, sub *submission, saved []store.QueuedAttachment, canvasNodes []store.CanvasNodeRef) (*activeTurn, error) {
	m.mu.Lock()
	if m.busy(s) {
		m.mu.Unlock()
		return nil, errLocalPromptBusy
	}
	// 插入请求失去活动轮次后转为普通输入，也必须获得独立准备标识。
	if sub.id != "" && sub.preparationID == "" {
		sub.preparationID = uuid.NewString()
		m.notifyQueue(s)
	}
	cwd := s.stored.Cwd
	m.mu.Unlock()
	var stagedFiles *staged
	attachments := saved
	if saved == nil {
		var err error
		stagedFiles, err = stageAttachments(cwd, files)
		if err != nil {
			return nil, err
		}
		attachments = stagedFiles.references
	}
	discard := func() {
		if stagedFiles != nil && !sub.submitted {
			stagedFiles.discard()
		}
	}
	if err := m.prepareInput(ctx, s, text, attachments, sub); err != nil {
		discard()
		return nil, err
	}
	if m.deps.Capabilities != nil {
		if err := m.deps.Capabilities.Resume(sub.ctx, s.stored.ID); err != nil {
			discard()
			return nil, err
		}
	}
	if m.deps.Capabilities != nil {
		if err := m.deps.Capabilities.InputSelection(sub.ctx, s.stored.ID, canvasNodes); err != nil {
			discard()
			return nil, err
		}
	}
	command := ""
	quotedText, err := m.quotedText(s.stored.ID, text, sub)
	if err != nil {
		discard()
		return nil, err
	}
	if requested, err := m.requestedSkill(s, text); err == nil && requested != nil {
		command = requested.name
	}
	m.mu.Lock()
	if err := m.currentSubmission(s, sub); err != nil {
		m.mu.Unlock()
		discard()
		return nil, err
	}
	if m.busy(s) {
		m.mu.Unlock()
		discard()
		return nil, errLocalPromptBusy
	}
	if m.deps.Reporting.HasPending(s.stored.ID) {
		m.mu.Unlock()
		discard()
		return nil, errors.New("reporting_turn_pending")
	}
	// 统计上下文先提交；失败时输入还未发送，不能留下结果待确认的队列占位。
	input := reporting.Input{Kind: "prompt", Attachments: len(attachments), CanvasNodes: len(canvasNodes)}
	if err := m.beginReport(s, input, command); err != nil {
		m.mu.Unlock()
		discard()
		return nil, err
	}
	if err := m.markDispatching(s, sub, ""); err != nil {
		if rollbackErr := m.deps.Reporting.Rejected(s.stored.ID); rollbackErr != nil {
			m.log("reporting unsent input rollback: " + rollbackErr.Error())
		}
		m.mu.Unlock()
		discard()
		return nil, err
	}
	turn := newTurn()
	turn.skillOwner = sub.skillOwner
	if turn.skillOwner == nil && sub.id != "" {
		turn.skillOwner = s.deliveryOwners[sub.id]
	}
	turn.unattended = sub.unattended
	turn.adaptiveRun = sub.adaptiveRun
	sub.turn = turn
	turn.slot = sub.slot
	s.turn = turn
	s.turnGeneration++
	s.firstSteerOrder = 0
	s.streamed = ""
	// 上一轮记下的错误不能带进这一轮
	s.errorReason = ""
	previousStatus, previousError := s.stored.Status, s.stored.LastError
	phaseWasReady := s.phase == PhaseReady
	if phaseWasReady {
		setPhase(s, PhaseRunning, m.log)
	}
	m.writeState(s, store.StatePatch{"status": "running"}, false)
	m.unarchive(s)
	m.mu.Unlock()
	err = m.deps.Engine.SendMessage(ctx, s.stored.ID, attachmentMessage(quotedText, attachments, canvasNodes))
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		if s.turn == turn {
			var rpcErr *engine.RPCError
			if errors.As(err, &rpcErr) && strings.Contains(strings.ToLower(rpcErr.Message), "busy") {
				// 引擎没收下这一轮，而上面两处 busy 检查已证明运行时这边没有进行中的轮次：
				// "运行中"只是刚刚写上去的乐观值，必须回滚。留着它会话会永远停在运行中——引擎
				// 不会为没收下的轮次发 turn/stopped，之后所有调度也都只会走 steer 并被拒。
				if reportErr := m.deps.Reporting.Rejected(s.stored.ID); reportErr != nil {
					m.log("reporting rejected turn: " + reportErr.Error())
				}
				s.turn = nil
				turn.reject(err)
				if phaseWasReady {
					setPhase(s, PhaseReady, m.log)
				}
				if previousStatus == "" || previousStatus == "running" {
					previousStatus = "idle"
				}
				m.writeState(s, store.StatePatch{"status": previousStatus, "lastError": previousError}, false)
			} else {
				reason := "error"
				if sub.aborted() {
					reason = "interrupted"
				}
				m.finishTurn(s, &engine.TurnStopped{SessionID: s.stored.ID, StopReason: reason, Error: err.Error()})
			}
		}
		discard()
		return nil, err
	}
	m.notifyUser(s, sub.id)
	return turn, nil
}

func (m *Manager) unarchive(s *LiveSession) {
	if s.stored.ArchivedAt == "" {
		return
	}
	eventSeq, err := m.deps.Store.SetState(s.stored.ID, store.StatePatch{"archivedAt": store.Delete}, false)
	if err != nil {
		return
	}
	m.deps.Clients.Broadcast("_monkeyai/session/state", map[string]any{"sessionId": s.stored.ID, "state": map[string]any{"archivedAt": nil}, "finish": false, "eventSeq": eventSeq})
}

func (m *Manager) markDispatching(s *LiveSession, sub *submission, steerDigest string) error {
	if err := m.currentSubmission(s, sub); err != nil {
		return err
	}
	sub.preparing = false
	if sub.id != "" {
		// 队列消息的发送占位必须先落盘：引擎收下之后出队没存上、或者进程中途退出，都靠它认出"已发出、结果待确认"，
		// 不然同一条消息会在队首被再取出来发一遍（重复执行工具、重复扣额度）
		queue, err := m.deps.Store.Queue(s.stored.ID)
		if err != nil {
			return err
		}
		next := queue.Clone()
		next.DispatchingID = sub.id
		var steerOrder int64
		for i := range next.Messages {
			if next.Messages[i].ID == sub.id {
				if sub.steer {
					steerOrder = m.deps.Store.Sequence(s.stored.ID)
					next.Messages[i].Steer = &store.QueueSteer{State: "pending", Order: steerOrder, InputSHA256: steerDigest}
				} else {
					next.Messages[i].Steer = nil
				}
			}
		}
		if err := m.storeQueue(s, next); err != nil {
			return err
		}
		if s.firstSteerOrder == 0 {
			s.firstSteerOrder = steerOrder
		}
	}
	sub.submitted = true
	return nil
}

// ScheduledPrompt 只把确定没提交给引擎的拒绝与可能已发送的失败区分开。
func (m *Manager) ScheduledPrompt(ctx context.Context, id, text string, files []AttachmentSource, slot *ScheduledSlot, check func(*store.SessionInfo) bool, anchor func(string)) (*PromptResponse, error) {
	return m.ScheduledPromptForRun(ctx, id, text, files, slot, check, anchor, "")
}
func (m *Manager) ScheduledPromptForRun(ctx context.Context, id, text string, files []AttachmentSource, slot *ScheduledSlot, check func(*store.SessionInfo) bool, anchor func(string), adaptiveRun string) (*PromptResponse, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, errors.Join(ErrScheduledNotSent, err)
	}
	s.configuring.Lock()
	m.mu.Lock()
	ok := !s.scheduled && s.handoff == nil && check(s.stored) && m.sessions[id] == s
	m.mu.Unlock()
	if ok {
		s.scheduled = true
	}
	s.configuring.Unlock()
	if !ok {
		return nil, errors.Join(ErrScheduledNotSent, jsonrpc.InvalidRequest("schedule_session_changed"))
	}
	defer func() { s.configuring.Lock(); s.scheduled = false; s.configuring.Unlock() }()
	if err := prepareScheduledRule(m.deps.ProfileDir); err != nil {
		return nil, errors.Join(ErrScheduledNotSent, err)
	}
	sub := &submission{unattended: true, slot: slot, onScheduleMessage: anchor, adaptiveRun: adaptiveRun}
	result, err := m.prompt(ctx, id, []map[string]any{{"type": "text", "text": text}}, nil, sub, files)
	if err != nil && !sub.submitted {
		if errors.Is(err, errLocalPromptBusy) {
			return nil, ErrScheduledSessionBusy
		}
		return nil, errors.Join(ErrScheduledNotSent, err)
	}
	if sub.turn != nil {
		// 本地断连也会关闭 done 以唤醒聊天窗口，但不能充当计划的执行回执。
		select {
		case <-sub.turn.done:
			switch sub.turn.receipt {
			case "error":
				return nil, &ScheduledTurnFailure{Cause: sub.turn.err}
			case "complete", "interrupted", "max_turns":
				return sub.turn.response, sub.turn.err
			}
		default:
		}
		return nil, errors.New("scheduled turn has no confirmed outcome")
	}
	return result, err
}

// ScheduledTurnFailure 表示引擎确认了失败，不表示网络或进程失去联系。
type ScheduledTurnFailure struct{ Cause error }

func (e *ScheduledTurnFailure) Error() string {
	if e.Cause != nil {
		return e.Cause.Error()
	}
	return "turn failed"
}

func (m *Manager) Prompt(ctx context.Context, id string, blocks []map[string]any, client Client) (*PromptResponse, error) {
	return m.prompt(ctx, id, blocks, client, nil, nil)
}
func (m *Manager) prompt(ctx context.Context, id string, blocks []map[string]any, client Client, scheduled *submission, files []AttachmentSource) (*PromptResponse, error) {
	if m.deps.Closing != nil && m.deps.Closing() {
		return nil, errors.New("Runtime is shutting down")
	}
	if m.oneShots.Has(id) {
		var parts []string
		for _, block := range blocks {
			if block["type"] == "text" {
				if value, _ := block["text"].(string); value != "" {
					parts = append(parts, value)
				}
			}
		}
		return m.oneShots.prompt(ctx, id, strings.Join(parts, "\n"), client)
	}
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	for s.cancelling != nil {
		pending := s.cancelling
		m.mu.Unlock()
		select {
		case <-pending:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		m.mu.Lock()
		if m.sessions[id] != s || s.phase == PhaseClosing {
			m.mu.Unlock()
			return nil, jsonrpc.ResourceNotFound(id)
		}
	}
	queue, err := m.deps.Store.Queue(id)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	if s.submission != nil || s.handoff != nil || m.busy(s) || (!queue.Paused && len(queue.Messages) > 0) {
		m.mu.Unlock()
		if scheduled != nil {
			return nil, errLocalPromptBusy
		}
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "session is busy"}
	}
	m.deps.Clients.Watch(s.stored.ID, client)
	var textParts []string
	for _, block := range blocks {
		switch block["type"] {
		case "text":
			if value, _ := block["text"].(string); value != "" {
				textParts = append(textParts, value)
			}
		case "resource_link":
			uri, _ := block["uri"].(string)
			name, _ := block["name"].(string)
			if strings.HasPrefix(uri, "file:") {
				path, err := fileURLToPath(uri)
				if err != nil {
					m.mu.Unlock()
					return nil, &jsonrpc.Error{Code: -32000, Message: "attachment_not_local: " + name}
				}
				files = append(files, AttachmentSource{Name: name, Path: path})
			} else if uri != "" {
				textParts = append(textParts, "@"+uri)
			}
		}
	}
	textValue := strings.Join(textParts, "\n")
	if strings.TrimSpace(textValue) == "" && len(files) == 0 {
		m.mu.Unlock()
		return nil, jsonrpc.InvalidParams("empty_prompt")
	}
	parent := context.Background()
	if scheduled != nil {
		parent = ctx
	}
	subCtx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	sub := scheduled
	if sub == nil {
		sub = &submission{skillOwner: client}
	}
	sub.ctx, sub.abort = subCtx, cancel
	s.submission = sub
	m.mu.Unlock()
	m.approvals.Deliver(s.stored.ID)
	turn, err := m.startPrompt(ctx, s, textValue, files, sub, nil, nil)
	m.mu.Lock()
	if s.submission == sub {
		s.submission = nil
	}
	m.mu.Unlock()
	if err != nil {
		if sub.aborted() && !(scheduled != nil && sub.submitted) {
			return &PromptResponse{StopReason: "cancelled"}, nil
		}
		if strings.HasPrefix(err.Error(), "attachment_") {
			return nil, &jsonrpc.Error{Code: -32000, Message: err.Error()}
		}
		return nil, err
	}
	if scheduled != nil {
		select {
		case <-turn.done:
		case <-ctx.Done():
			m.mu.Lock()
			execution := ""
			generation := s.turnGeneration
			if s.turn == turn {
				execution = s.stored.ExecutionID
			}
			m.mu.Unlock()
			if execution != "" {
				cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
				confirmation, err := m.CancelExecution(cleanup, id, execution)
				stop()
				if err == nil && confirmation.Matched && confirmation.Stopped {
					m.mu.Lock()
					if s.turn == turn {
						m.finishStoppedTurn(s, generation, "interrupted")
					}
					m.mu.Unlock()
				}
			}
			return nil, ctx.Err()
		}
	} else {
		<-turn.done
	}
	if turn.err != nil {
		return nil, turn.err
	}
	return turn.response, nil
}

// Cancel 停止当前轮次。
func (m *Manager) Cancel(ctx context.Context, id string) error {
	if m.oneShots.Has(id) {
		m.oneShots.cancel(ctx, id)
		return nil
	}
	s, err := m.must(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	if s.stored.Parent != nil {
		m.mu.Unlock()
		return m.cancelChild(ctx, s)
	}
	m.pauseQueue(s, true)
	if s.turn != nil {
		s.turn.handoff = nil
	}
	if s.handoff != nil {
		s.handoff.cancel()
	}
	for _, edit := range s.queueEdits {
		if edit.saving {
			edit.cancelled = true
		}
	}
	if s.submission != nil {
		s.submission.abort(errors.New("cancelled"))
	}
	if m.deps.Capabilities != nil {
		m.mu.Unlock()
		if err := m.deps.Capabilities.Stop(ctx, id); err != nil {
			m.log("capability stop failed: " + err.Error())
		}
		m.mu.Lock()
	}
	if s.submission != nil && !s.submission.submitted && s.turn == nil && !m.busy(s) {
		m.writeState(s, store.StatePatch{"status": "interrupted"}, true)
		m.mu.Unlock()
		return nil
	}
	if s.cancelling != nil {
		pending := s.cancelling
		m.mu.Unlock()
		<-pending
		return nil
	}
	if !m.busy(s) {
		m.mu.Unlock()
		return nil
	}
	done := make(chan struct{})
	s.cancelling = done
	generation := s.turnGeneration
	m.mu.Unlock()
	stopped, err := m.deps.Engine.Cancel(ctx, s.stored.ID)
	m.mu.Lock()
	if err == nil && stopped {
		m.finishStoppedTurn(s, generation, "interrupted")
	}
	if s.cancelling == done {
		s.cancelling = nil
	}
	m.mu.Unlock()
	close(done)
	return err
}

// StopForArchive 把归档当作会话级停止：暂停队列、终止当前轮次，并停止它启动的后台命令和子代理。
func (m *Manager) StopForArchive(ctx context.Context, id string) error {
	if err := m.Cancel(ctx, id); err != nil {
		return err
	}
	s, err := m.must(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	active := isActive(s)
	tasks := []store.Task{}
	if s.stored.Tasks != nil {
		for _, task := range *s.stored.Tasks {
			if task.Status == "running" && (task.Type == "process" || task.Background) {
				tasks = append(tasks, task)
			}
		}
	}
	m.mu.Unlock()
	if active {
		for _, task := range tasks {
			var stopErr error
			if task.Type == "process" {
				_, stopErr = m.deps.Engine.CancelTaskForArchive(ctx, id, task.ID, "")
			} else if task.AgentID != "" {
				_, stopErr = m.deps.Engine.CancelTaskForArchive(ctx, id, "", task.AgentID)
			}
			if stopErr != nil {
				var rpcErr *engine.RPCError
				if errors.As(stopErr, &rpcErr) {
					return &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
				}
				return stopErr
			}
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !stopAllTasks(s.stored, time.Now().UnixMilli()) {
		return nil
	}
	for _, task := range tasks {
		if task.Type == "agent" && task.SessionID != "" {
			if child := m.sessions[task.SessionID]; child != nil {
				m.finishChild(child, "interrupted", "")
			}
		}
	}
	m.writeState(s, store.StatePatch{"tasks": tasksOf(s.stored)}, false)
	return nil
}

func (m *Manager) cancelChild(ctx context.Context, child *LiveSession) error {
	m.mu.Lock()
	parent := m.sessions[child.stored.Parent.SessionID]
	var task *store.Task
	if parent != nil && parent.stored.Tasks != nil {
		for i := range *parent.stored.Tasks {
			item := &(*parent.stored.Tasks)[i]
			if item.Type == "agent" && item.SessionID == child.stored.ID {
				task = item
			}
		}
	}
	if parent == nil || task == nil || task.Status != "running" {
		m.mu.Unlock()
		return nil
	}
	if !task.Background {
		m.mu.Unlock()
		return m.Cancel(ctx, parent.stored.ID)
	}
	agentID, taskID, startedAt := task.AgentID, task.ID, task.StartedAt
	active := isActive(parent)
	m.mu.Unlock()
	if agentID == "" || !active {
		return nil
	}
	stopped, err := m.deps.Engine.CancelSubagent(ctx, parent.stored.ID, agentID)
	if err != nil {
		var rpcErr *engine.RPCError
		if errors.As(err, &rpcErr) {
			return &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
		}
		return err
	}
	if stopped {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.markTaskStoppedByUser(parent, taskID, startedAt)
	}
	return nil
}

// finishTurn 收尾一轮；锁内。
func (m *Manager) finishTurn(s *LiveSession, info *engine.TurnStopped) {
	if err := m.finishReport(s, info); err != nil {
		m.log("reporting finish: " + err.Error())
		m.pauseQueue(s, false)
	}
	if m.restartPending {
		go m.ApplyConfigChange(context.Background())
	}
	turn := s.turn
	if s.phase == PhaseRunning {
		setPhase(s, PhaseReady, m.log)
	}
	workspace.ForgetIndex(s.stored.Cwd)
	s.firstSteerOrder = 0
	m.unconfirmSteers(s)
	if info.StopReason != "complete" {
		m.pauseQueue(s, false)
	}
	status := "idle"
	switch info.StopReason {
	case "interrupted":
		status = "interrupted"
	case "error":
		status = "error"
	}
	patch := store.StatePatch{"status": status}
	if len(info.Goal) > 0 {
		m.rememberGoalLocked(s, info.Goal)
	}
	if s.stored.ExecutionID != "" {
		patch["executionId"] = nil
	}
	if status == "error" {
		reason := store.EngineErrorReason(info.Error)
		if reason == "" {
			reason = "turn failed"
		}
		patch["lastError"] = reason
		patch["lastErrorInTranscript"] = reason == s.errorReason
	} else {
		patch["lastError"] = store.Delete
		patch["lastErrorInTranscript"] = store.Delete
	}
	if info.ContextUsed != nil && info.ContextWindow != nil && *info.ContextWindow > 0 {
		patch["context"] = store.Context{Used: *info.ContextUsed, Window: *info.ContextWindow}
	}
	m.writeState(s, patch, true)
	s.turn = nil
	s.streamed = ""
	m.deps.Store.Flush(s.stored.ID)
	for _, child := range m.childrenLocked(s.stored.ID) {
		if s.stored.Tasks == nil {
			continue
		}
		for _, task := range *s.stored.Tasks {
			if task.SessionID == child.stored.ID && !task.Background {
				m.finishChild(child, "interrupted", "")
			}
		}
	}
	if info.StopReason == "complete" {
		go m.kickQueue(s, "")
	}
	if turn == nil {
		return
	}
	if info.StopReason == "error" {
		message := info.Error
		if message == "" {
			message = "turn failed"
		}
		if strings.HasPrefix(message, "attachment_") {
			turn.reject(&jsonrpc.Error{Code: -32000, Message: message})
		} else {
			turn.reject(errors.New(message))
		}
		return
	}
	stopReason := "end_turn"
	switch info.StopReason {
	case "interrupted":
		stopReason = "cancelled"
	case "max_turns":
		stopReason = "max_turn_requests"
	}
	response := &PromptResponse{TurnStatus: status, StopReason: stopReason, Usage: json.RawMessage("null"), SchedulePreview: turn.schedulePreview}
	if u := info.Usage; u != nil {
		input := int64(0)
		if u.InputTokens != nil {
			input = *u.InputTokens
		}
		output := int64(0)
		if u.OutputTokens != nil {
			output = *u.OutputTokens
		}
		var cachedRead, cachedWrite any
		if u.CacheReadInputTokens != nil {
			cachedRead = *u.CacheReadInputTokens
		}
		if u.CacheCreationInputTokens != nil {
			cachedWrite = *u.CacheCreationInputTokens
		}
		response.Usage = map[string]any{"inputTokens": input, "outputTokens": output, "totalTokens": input + output, "cachedReadTokens": cachedRead, "cachedWriteTokens": cachedWrite}
	}
	if turn.handoff != nil && info.StopReason == "complete" && s.cancelling == nil {
		m.startExpertHandoff(s, turn, response)
	} else {
		turn.resolve(response)
	}
}

// finishStoppedTurn 用引擎的停止确认补齐缺失的 turn/stopped；不重复收尾，也不影响后来开始的轮次。锁内。
func (m *Manager) finishStoppedTurn(s *LiveSession, generation uint64, reason string) {
	if m.sessions[s.stored.ID] != s || s.turnGeneration != generation || !m.busy(s) {
		return
	}
	// “不再运行”不足以证明成功；只接受明确已停止的取消回执。
	if s.turn != nil && reason == "interrupted" {
		s.turn.receipt = reason
	}
	m.finishTurn(s, &engine.TurnStopped{SessionID: s.stored.ID, StopReason: reason})
}
