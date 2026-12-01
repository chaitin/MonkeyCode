// [INPUT]: 依赖与发送端相同的单段/多段引用封装、引擎事件、资源发现、会话投影和客户端通知。
// [OUTPUT]: 唤醒可信交付调用等待并透传真实交付轮次；订阅资源发现并交给统计适配层；投影执行与文件事件，文件通知只携带本次工具改动，发送有界正文通知；标题变化与子会话创建同步列表摘要；发送确认关联执行标识并释放提交位。 接受引擎自主 Goal 轮次并同步目标状态；目标创建先回显真实目标输入，不回显内部续跑指令。
// [POS]: 任务名称变化同步正文观察端，截断结果不影响名称；恢复子会话历史时释放管理器锁，并在登记前复核父会话；已有摘要和进度不受旧显示偏好过滤。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
	"maps"
	"time"
)

// ---------- 引擎事件 ----------

func (m *Manager) bindEngine() {
	handlers := m.deps.Engine.Handlers()
	handlers.GoalChanged = append(handlers.GoalChanged, m.onGoalChanged)
	handlers.ResourcesChanged = append(handlers.ResourcesChanged, m.onResourcesChanged)
	handlers.Message = append(handlers.Message, m.onEngineMessage)
	handlers.Event = append(handlers.Event, m.onEngineEvent)
	handlers.Permission = append(handlers.Permission, m.onPermission)
	handlers.Question = append(handlers.Question, m.onQuestion)
	handlers.Delivery = append(handlers.Delivery, m.onDeliveryRequest)
	handlers.PrepareSkill = append(handlers.PrepareSkill, m.onPrepareSkill)
	handlers.RequestCancelled = append(handlers.RequestCancelled, func(info engine.RequestCancelled) {
		m.mu.Lock()
		_, ok := m.sessions[info.SessionID]
		m.mu.Unlock()
		if !ok {
			return
		}
		m.notifyRequestClosed(info.SessionID, info.RequestID, m.approvals.Cancel(info.SessionID, info.RequestID), info.Reason)
	})
	handlers.TurnStarted = append(handlers.TurnStarted, func(sessionID, source string) {
		m.mu.Lock()
		defer m.mu.Unlock()
		s := m.sessions[sessionID]
		if s == nil {
			return
		}
		s.turnGeneration++
		s.firstSteerOrder = 0
		if source != "cron" && source != "goal" {
			source = "notification"
		}
		if err := m.beginReport(s, reporting.Input{Kind: source}, ""); err != nil {
			m.log("reporting autonomous turn: " + err.Error())
		}
		if s.phase == PhaseReady {
			setPhase(s, PhaseRunning, m.log)
		} else if s.phase != PhaseRunning {
			m.log(fmt.Sprintf("session %s: engine started a turn while the runtime phase is %s", sessionID, s.phase))
		}
		m.writeState(s, store.StatePatch{"status": "running"}, false)
	})
	handlers.TurnStopped = append(handlers.TurnStopped, func(info *engine.TurnStopped) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if s := m.sessions[info.SessionID]; s != nil {
			if s.turn != nil {
				s.turn.receipt = info.StopReason
			}
			m.finishTurn(s, info)
		}
	})
	handlers.Exit = append(handlers.Exit, func(int) {
		if m.deps.Capabilities != nil {
			m.deps.Capabilities.Reset()
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		// 本地和解：运行中的会话标为中断，挂起的 prompt 结束；引擎里的后台命令和子代理也都没了
		for _, s := range m.sessions {
			if s.phase == PhaseClosing {
				continue
			}
			m.pauseQueue(s, false)
			if s.submission != nil {
				s.submission.abort(errors.New("engine exited"))
			}
			setPhase(s, PhaseCreated, m.log)
			m.approvals.Clear(s.stored.ID)
			m.resources.onEngineExit(s)
			if stopAllTasks(s.stored, time.Now().UnixMilli()) {
				m.writeState(s, store.StatePatch{"tasks": tasksOf(s.stored)}, false)
			}
			if s.turn != nil || m.deps.Store.HasPending(s.stored.ID) || s.stored.Status == "running" {
				// 引擎进程已经退出；跟普通聊天一样，这是明确中断，不是等待方断连。
				m.finishStoppedTurn(s, s.turnGeneration, "interrupted")
			}
		}
	})
}

func tasksOf(info *store.SessionInfo) any {
	if info.Tasks == nil {
		return nil
	}
	return *info.Tasks
}

// stopAllTasks：引擎退出后运行中的任务一律标为已停止。
func stopAllTasks(info *store.SessionInfo, at int64) bool {
	changed := false
	if info.Tasks == nil {
		return false
	}
	for i := range *info.Tasks {
		task := &(*info.Tasks)[i]
		if task.Status != "running" {
			continue
		}
		task.Status = "stopped"
		finished := at
		task.FinishedAt = &finished
		changed = true
	}
	return changed
}

// clientTool：发给客户端的工具卡，输出截断并保留已有批次小结。
func (m *Manager) clientTool(tool *store.ToolCall) *store.ToolCall {
	return previewToolCall(tool)
}

func (m *Manager) notifyToolSummary(s *LiveSession, outcome Outcome) {
	for _, client := range m.deps.Clients.Targets(s.stored.ID) {
		if outcome.Progress != nil {
			params := map[string]any{"sessionId": s.stored.ID}
			for k, v := range outcome.Progress {
				params[k] = v
			}
			m.notifyToolProgress(s, client, params)
		}
		if outcome.ToolSummary != nil {
			params := map[string]any{"sessionId": s.stored.ID}
			for k, v := range outcome.ToolSummary {
				params[k] = v
			}
			m.notifyContent(s, client, "_monkeyai/session/tool_summary", params, m.deps.Store.Sequence(s.stored.ID), nil)
		}
	}
}

func (m *Manager) notifyRequestClosed(sessionID, requestID string, entry *Interaction, reason string) {
	params := map[string]any{"sessionId": sessionID, "requestId": requestID, "reason": reason}
	if entry != nil && entry.Kind == "permission" {
		if toolCall, ok := entry.Params["toolCall"].(map[string]any); ok {
			params["toolCallId"] = toolCall["toolCallId"]
		}
	}
	for _, client := range m.approvalTargets(sessionID) {
		value := params
		if entry != nil && m.deps.InteractionRPC != nil && m.deps.InteractionRPC(client) {
			value = make(map[string]any, len(params)+1)
			for key, item := range params {
				value[key] = item
			}
			value["interactionVersion"] = entry.Version
		}
		client.Notify("_monkeyai/session/request_cancelled", value)
	}
}

// ResetForRestart：引擎将被重启，内存里的实例全部作废。
func (m *Manager) ResetForRestart() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if s.phase != PhaseClosing {
			m.pauseQueue(s, false)
			setPhase(s, PhaseCreated, m.log)
		}
	}
}

func (m *Manager) onEngineMessage(exchange engine.Exchange) {
	if m.deps.Reporting != nil && m.oneShots.Has(exchange.SessionID) {
		if err := m.deps.Reporting.RecordTransient(exchange.SessionID, exchange); err != nil {
			m.log("reporting transient log: " + err.Error())
		}
	}
	var message struct {
		Method string          `json:"method"`
		Params map[string]any  `json:"params"`
		Error  json.RawMessage `json:"error"`
		Result map[string]any  `json:"result"`
	}
	_ = json.Unmarshal(wtf8.Sanitize(exchange.Message), &message)
	// 助手发来的工作区原文件不归消息独占；只在首次事件捕获指纹，重放不能从磁盘补算。
	var inputSnapshot *store.InputSnapshot
	if message.Method == "event/stream" && message.Params["type"] == "send_user_message" && exchange.Direction == "in" {
		data, _ := message.Params["data"].(map[string]any)
		if info, err := m.deps.Store.Get(exchange.SessionID); err == nil && info != nil {
			inputSnapshot = sentFileSnapshot(info.Cwd, store.SentMessageParts(data))
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	parent, _ := message.Params["parent_session_id"].(string)
	s := m.sessions[exchange.SessionID]
	if s == nil && parent != "" && parent != exchange.SessionID {
		s = m.adoptChild(exchange.SessionID, parent, message.Params)
	}
	if s == nil {
		return
	}
	if exchange.Direction == "in" && m.deps.Engine != nil && m.deps.Engine.Info().Has("cancelExecution") {
		var executionID string
		if exchange.RequestMethod == "session/sendMessage" && len(message.Error) == 0 {
			executionID, _ = message.Result["execution_id"].(string)
			if s.submission != nil && !s.submission.steer {
				s.submission.executionID = executionID
			}
		}
		if message.Method == "turn/started" {
			executionID, _ = message.Params["execution_id"].(string)
		}
		if executionID != "" {
			m.writeState(s, store.StatePatch{"executionId": executionID}, false)
		}
	}
	// 子代理每次开始或恢复执行，都保存独立的轮次上下文。
	if s.stored.Parent != nil && s.stored.Status != "running" && message.Method == "event/stream" {
		if err := m.beginReport(s, reporting.Input{Kind: "agent"}, ""); err != nil {
			m.log("reporting child turn: " + err.Error())
		}
	}
	// 已结束的子会话再收到事件就是被 SendMessage 唤醒了：先回到运行中
	if s.stored.Parent != nil && s.stored.Status != "running" && message.Method == "event/stream" {
		m.writeState(s, store.StatePatch{"status": "running"}, false)
	}
	data, _ := message.Params["data"].(map[string]any)
	consumedSteer := exchange.Direction == "in" && message.Method == "event/stream" && message.Params["type"] == "user_message" && data["source"] == "steer"
	queueMessageID := ""
	if exchange.Direction == "out" && message.Method == "session/sendMessage" {
		if s.submission != nil {
			queueMessageID = s.submission.id
		}
	} else if consumedSteer {
		queueMessageID = m.steerMessageID(s, stringOf(data["message"]))
	}
	if queueMessageID != "" {
		if queue, err := m.deps.Store.Queue(s.stored.ID); err == nil {
			for _, queued := range queue.Messages {
				if queued.ID == queueMessageID {
					inputSnapshot = store.AnnotationInputSnapshot(queued)
					break
				}
			}
		}
	}
	title, titleSource := s.stored.Title, s.stored.TitleSource
	previousCard := s.stored.Card
	taskSubjects := s.stored.TaskSubjects
	var handoffInput *store.HandoffInput
	if h := s.handoff; h != nil && h.eventID != "" && exchange.Direction == "in" && message.Method == "turn/started" && message.Params["source"] == engine.ExpertHandoffSource && message.Params["event_id"] == h.eventID {
		handoffInput = h.input
	}
	recorded, err := m.deps.Store.Record(s.stored.ID, store.EventInput{Direction: exchange.Direction, Message: exchange.Message, RequestMethod: exchange.RequestMethod, QueueMessageID: queueMessageID, InputSnapshot: inputSnapshot, HandoffInput: handoffInput})
	if err != nil {
		m.log("record failed: " + err.Error())
		return
	}
	s.lastEvent = recorded
	if consumedSteer && s.turn != nil && s.turn.handoff != nil && s.turn.handoff.input != nil {
		// 仅已消费的插话替换交接选区；展示归属仍绑定最初的输入。
		ids, err := m.deps.Store.InputSelection(s.stored.ID)
		if err != nil || ids == nil {
			m.log("expert handoff: corrected input selection unavailable")
			ids = []string{}
		}
		s.turn.handoff.input.NodeIDs = ids
	}
	if handoffInput != nil {
		h := s.handoff
		select {
		case <-h.started:
		default:
			s.turn = h.continuation // 仅继承输入；续办轮不授予账号管理权限。
			close(h.started)
		}
	}
	if m.deliveryEvent != nil {
		close(m.deliveryEvent)
	}
	m.deliveryEvent = make(chan struct{})
	if message.Method == "event/stream" && message.Params["type"] == "tool_result" && !maps.Equal(taskSubjects, s.stored.TaskSubjects) {
		params := map[string]any{"sessionId": s.stored.ID, "state": map[string]any{"taskSubjects": s.stored.TaskSubjects}, "finish": false, "eventSeq": recorded.EventSeq}
		for _, client := range m.deps.Clients.Targets(s.stored.ID) {
			m.notifyState(s, client, params)
		}
	}
	if s.stored.Title != title || s.stored.TitleSource != titleSource {
		m.updateReportMetadata(s.stored)
		m.notifySummary(s, nil)
	}
	if card := s.stored.Card; previousCard == nil && card != nil {
		params := map[string]any{"sessionId": s.stored.ID, "state": map[string]any{"card": card}, "finish": false, "eventSeq": recorded.EventSeq}
		for _, client := range m.deps.Clients.Targets(s.stored.ID) {
			m.notifyState(s, client, params)
		}
	}
	if message.Method == "goal/updated" && message.Params["mutation_origin"] == "user" {
		goal, _ := message.Params["goal"].(map[string]any)
		if user := m.deps.Store.UserMessage(s.stored.ID); user != nil && user.ID == "u-goal-"+stringOf(goal["goal_id"]) {
			m.notifyUser(s, "")
		}
	}
	method := message.Method
	if method == "" {
		method = exchange.RequestMethod
	}
	if method == "session/sendMessage" && len(message.Error) == 0 && s.submission != nil && s.submission.id != "" {
		if user := m.deps.Store.UserMessage(s.stored.ID); user != nil && user.QueueMessageID == s.submission.id && user.ID != s.submission.messageID {
			s.submission.messageID = user.ID
			m.notifyQueue(s)
		}
	}
	if len(recorded.MessageOrigins) > 0 || len(recorded.MessageTimings) > 0 {
		// 来源状态和用时都只是已有消息的元信息：不带正文，客户端按 id 合并
		params := map[string]any{"sessionId": s.stored.ID, "state": map[string]any{}, "finish": false, "eventSeq": recorded.EventSeq}
		if len(recorded.MessageOrigins) > 0 {
			params["messageOrigins"] = recorded.MessageOrigins
		}
		if len(recorded.MessageTimings) > 0 {
			params["messageTimings"] = recorded.MessageTimings
		}
		for _, client := range m.deps.Clients.Targets(s.stored.ID) {
			client.Notify("_monkeyai/session/state", params)
		}
	}
	// 在处理 ACK 的同一个事件中回显和出队，不能等续体：同一批 stdout 里可能紧跟模型输出甚至轮次结束
	if exchange.SessionID == s.stored.ID && exchange.Direction == "in" && exchange.RequestMethod == "session/sendMessage" && len(message.Error) == 0 {
		id := ""
		if s.submission != nil {
			id = s.submission.id
			if bind := s.submission.onScheduleMessage; bind != nil {
				if user := m.deps.Store.UserMessage(s.stored.ID); user != nil {
					bind(user.ID)
				}
				s.submission.onScheduleMessage = nil
			}
		}
		m.notifyUser(s, id)
		// 直接输入的提交位随回显一起释放：客户端看到回显就会立即插话，不能撞上还没轮到 Prompt 续体释放的占位。
		// 队列消息仍由 runDispatch 出队后释放，期间 submittingId 对客户端可见
		if s.submission != nil && s.submission.id == "" && s.submission.submitted {
			s.submission = nil
		}
	}
}

func (m *Manager) steerMessageID(s *LiveSession, message string) string {
	if s.firstSteerOrder == 0 {
		return ""
	}
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		return ""
	}
	var best *store.QueuedMessage
	digest := steerInputDigest(message)
	for i := range queue.Messages {
		item := &queue.Messages[i]
		if item.Steer == nil || item.Steer.Order < s.firstSteerOrder || item.Steer.InputSHA256 != digest {
			continue
		}
		if best == nil || item.Steer.Order < best.Steer.Order {
			best = item
		}
	}
	if best == nil {
		return ""
	}
	return best.ID
}

// adoptChild：子代理成为会话，挂在父会话和发起它的 Agent 调用下。
func (m *Manager) adoptChild(id, parentID string, params map[string]any) *LiveSession {
	parent := m.sessions[parentID]
	if parent == nil || parent.phase == PhaseClosing {
		return nil
	}
	toolCallID, _ := params["parent_tool_call_id"].(string)
	stored := m.deps.Store.CachedLive(id)
	if stored == nil {
		var err error
		func() {
			m.mu.Unlock()
			defer m.mu.Lock()
			stored, err = m.deps.Store.Live(id)
		}()
		if err != nil || m.sessions[parentID] != parent || parent.phase == PhaseClosing {
			return nil
		}
		if live := m.sessions[id]; live != nil {
			if live.phase == PhaseClosing || live.stored.Parent == nil || live.stored.Parent.SessionID != parentID {
				return nil
			}
			return live
		}
		// 关闭或删除可能在磁盘读取完成后释放了这次加载的实例。
		current := m.deps.Store.CachedLive(id)
		if stored != nil && stored != current {
			return nil
		}
		stored = current
	}
	if stored != nil && (stored.Parent == nil || stored.Parent.SessionID != parentID) {
		return nil
	}
	if stored == nil {
		now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		agent := &store.Agent{}
		if value, _ := params["parent_agent_type"].(string); value != "" {
			agent.Type = value
		}
		if value, _ := params["parent_name"].(string); value != "" {
			agent.Name = value
		}
		if value, _ := params["parent_description"].(string); value != "" {
			agent.Description = value
		}
		title := parent.stored.Title
		for _, candidate := range []string{agent.Description, agent.Name, agent.Type} {
			if candidate != "" {
				value := candidate
				title = &value
				break
			}
		}
		info := &store.SessionInfo{ID: id, ProjectID: parent.stored.ProjectID, Cwd: parent.stored.Cwd, IsDefaultWorkspace: parent.stored.IsDefaultWorkspace, Title: title, TitleSource: "agent", Parent: &store.Parent{SessionID: parentID, ToolCallID: toolCallID}, Agent: agent, Model: parent.stored.Model, Thinking: parent.stored.Thinking, Mode: parent.stored.Mode, Status: "running", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
		info.ChatWorktree = parent.stored.ChatWorktree
		if _, err := m.deps.Store.Create(info); err != nil {
			m.log("child session: " + err.Error())
			return nil
		}
		stored, _ = m.deps.Store.Live(id)
		if stored == nil {
			return nil
		}
	}
	if err := m.deps.Reporting.Register(stored, false); err != nil {
		m.log("reporting child registration: " + err.Error())
	}
	live := newLiveSession(stored, PhaseCreated)
	m.sessions[id] = live
	if err := m.beginReport(live, reporting.Input{Kind: "agent"}, ""); err != nil {
		m.log("reporting child turn: " + err.Error())
	}
	if parent.stored.Tasks != nil {
		for i := range *parent.stored.Tasks {
			task := &(*parent.stored.Tasks)[i]
			if task.Type == "agent" && task.ToolCallID == toolCallID && task.SessionID != id {
				task.SessionID = id
				m.writeState(parent, store.StatePatch{"tasks": tasksOf(parent.stored)}, false)
				break
			}
		}
	}
	m.notifySummary(live, nil)
	return live
}

// finishChild：子会话结束，由父会话收尾。
func (m *Manager) finishChild(child *LiveSession, status string, errText string) {
	child.firstSteerOrder = 0
	reason := "complete"
	if status == "error" {
		reason = "error"
	} else if status == "interrupted" {
		reason = "interrupted"
	}
	if err := m.finishReport(child, &engine.TurnStopped{SessionID: child.stored.ID, StopReason: reason}); err != nil {
		m.log("reporting child finish: " + err.Error())
	}
	if child.stored.Status != "running" && !m.deps.Store.HasPending(child.stored.ID) {
		return
	}
	patch := store.StatePatch{"status": status}
	if status == "error" {
		if errText == "" {
			errText = "sub-agent failed"
		}
		patch["lastError"] = errText
	}
	m.writeState(child, patch, true)
	child.streamed = ""
	m.deps.Store.Flush(child.stored.ID)
}

func (m *Manager) trackTasks(s *LiveSession, ev *engine.Event) {
	if s.stored.Tasks == nil || len(*s.stored.Tasks) == 0 {
		return
	}
	data := ev.Data
	if data == nil {
		data = map[string]any{}
	}
	var task *store.Task
	switch ev.Type {
	case "tool_call":
		if data["name"] != "Agent" {
			return
		}
	case "tool_result", "agent_result":
		for i := range *s.stored.Tasks {
			item := &(*s.stored.Tasks)[i]
			if item.ToolCallID == ev.ToolCallID || (item.LastToolCallID != "" && item.LastToolCallID == ev.ToolCallID) {
				task = item
				break
			}
		}
		if task == nil {
			return
		}
	case "task_notification":
		task = taskOfNotification(s.stored, data)
		if task == nil {
			return
		}
	default:
		return
	}
	if task != nil && task.Type == "agent" && task.SessionID != "" {
		child := m.sessions[task.SessionID]
		if child != nil && task.Status != "running" {
			status := "idle"
			if task.Status == "error" {
				status = "error"
			} else if task.Status == "stopped" {
				status = "interrupted"
			}
			content := ""
			if text, ok := data["content"].(string); ok && task.Status == "error" {
				content = text
			}
			m.finishChild(child, status, content)
		} else if child != nil && task.LastToolCallID != "" && task.LastToolCallID == ev.ToolCallID {
			if err := m.beginReport(child, reporting.Input{Kind: "agent"}, ""); err != nil {
				m.log("reporting child resume: " + err.Error())
			}
			m.writeState(child, store.StatePatch{"status": "running", "lastError": store.Delete}, false)
		}
	}
	m.writeState(s, store.StatePatch{"tasks": tasksOf(s.stored)}, false)
}

func taskOfNotification(info *store.SessionInfo, data map[string]any) *store.Task {
	taskID := stringOf(data["task_id"])
	agentID := stringOf(data["agent_id"])
	if agentID == "" {
		agentID = taskID
	}
	if taskID == "" && agentID == "" || info.Tasks == nil {
		return nil
	}
	for i := range *info.Tasks {
		task := &(*info.Tasks)[i]
		if data["task_type"] == "process" {
			if task.Type == "process" && task.ID == taskID {
				return task
			}
		} else if task.Type == "agent" && task.AgentID != "" && (task.AgentID == taskID || task.AgentID == agentID) {
			return task
		}
	}
	return nil
}

func (m *Manager) onEngineEvent(ev *engine.Event) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[ev.SessionID]
	if s == nil {
		return
	}
	child := s.stored.Parent != nil
	data := ev.Data
	if s.turn != nil && s.turn.unattended && ev.Type == "model_done" {
		s.turn.schedulePreview = schedulePreview(stringOf(data["text"]))
	}
	if data == nil {
		data = map[string]any{}
	}
	if ev.Type == "compaction" {
		if outcome := compactionOutcomeOf(data); outcome != nil {
			s.compaction = outcome
		}
	}
	if ev.Type == "user_message" {
		id := ""
		if data["source"] == "steer" {
			id = m.steerMessageID(s, stringOf(data["message"]))
		} else if s.submission != nil && !s.submission.steer {
			id = s.submission.id
		}
		m.notifyUser(s, id)
		return
	}
	outcome := translateEngineEvent(ev, &eventSession{id: s.stored.ID, streamed: &s.streamed, title: s.stored.Title, titleSource: s.stored.TitleSource, updatedAt: s.stored.UpdatedAt}, func(toolCallID string) *store.ToolCall {
		return m.deps.Store.PendingTool(s.stored.ID, toolCallID)
	})
	if outcome.Unhandled != "" {
		m.log("unhandled engine event: " + outcome.Unhandled)
	}
	if outcome.LastError != nil {
		if outcome.LastErrorInTranscript {
			s.errorReason = *outcome.LastError
		} else {
			s.errorReason = ""
		}
		m.writeState(s, store.StatePatch{"lastError": *outcome.LastError, "lastErrorInTranscript": outcome.LastErrorInTranscript}, false)
	}
	if outcome.Progress != nil || outcome.ToolSummary != nil {
		m.notifyToolSummary(s, outcome)
	}
	for _, update := range outcome.Updates {
		m.notifyClient(s, update, outcome.ToolOutput, !child, nil)
	}
	m.trackTasks(s, ev)
}

func compactionOutcomeOf(data map[string]any) *compactionOutcome {
	kind := stringOf(data["kind"])
	if kind == "micro" || kind == "tool_result_summary" || data["status"] == "starting" {
		return nil
	}
	outcome := &compactionOutcome{skipped: data["status"] == "skipped"}
	if saved, ok := data["tokens_saved"].(float64); ok && saved >= 0 {
		value := int64(saved)
		outcome.tokensSaved = &value
	}
	return outcome
}

func (m *Manager) updateTargets(s *LiveSession, fallback bool) []Client {
	targets := m.deps.Clients.Targets(s.stored.ID)
	if len(targets) == 0 && fallback {
		if latest := m.deps.Clients.Latest(); latest != nil {
			targets = append(targets, latest)
		}
	}
	return targets
}

func (m *Manager) notifyClient(s *LiveSession, update Update, extra map[string]any, fallback bool, targets []Client) {
	if targets == nil {
		targets = m.updateTargets(s, fallback)
	}
	eventSeq := m.deps.Store.Sequence(s.stored.ID)
	if s.lastEvent != nil {
		eventSeq = s.lastEvent.EventSeq
	}
	updateIndex := 0
	if s.hasLastUpdate && s.lastUpdateSeq == eventSeq {
		updateIndex = s.lastUpdateIndex + 1
	}
	s.hasLastUpdate = true
	s.lastUpdateSeq = eventSeq
	s.lastUpdateIndex = updateIndex
	message := m.deps.Store.ActiveMessage(s.stored.ID)
	messageID := ""
	if s.lastEvent != nil && s.lastEvent.MessageID != "" {
		messageID = s.lastEvent.MessageID
	} else if message != nil {
		messageID = message.ID
	}
	meta := map[string]any{"eventSeq": eventSeq, "updateIndex": updateIndex}
	if message != nil && message.TurnID != "" {
		meta["turnId"] = message.TurnID
	}
	if messageID != "" {
		meta["messageId"] = messageID
	}
	if message != nil && message.ID == messageID {
		meta["messageAt"] = message.At
		if message.StartedAt != 0 {
			// 回复的起点：客户端据此在流式中显示已用时
			meta["messageStartedAt"] = message.StartedAt
		}
		if message.Origin != nil {
			meta["messageOrigin"] = message.Origin
		}
	}
	name, _ := update["name"].(string)
	if update["sessionUpdate"] == "tool_call_update" && update["status"] == "completed" && (name == "Write" || name == "Edit" || name == "NotebookEdit" || name == "apply_patch") {
		toolCallID, _ := update["toolCallId"].(string)
		var changes []store.FileChange
		for _, file := range s.stored.Files {
			if toolCallID != "" && file.ToolCallID == toolCallID {
				changes = append(changes, file)
			}
		}
		if len(changes) > 0 {
			meta["fileChanges"] = changes
		}
	}
	for k, v := range extra {
		meta[k] = v
	}
	for _, client := range targets {
		m.notifyContent(s, client, "session/update", clientFilePayload(client.Context(), s.stored.ID, s.stored.Cwd, map[string]any{"sessionId": s.stored.ID, "update": update, "_meta": meta}), eventSeq, nil)
	}
	if s.turn == nil && s.lastEvent != nil && s.lastEvent.Finished {
		s.lastEvent.Finished = false
		m.writeState(s, store.StatePatch{"status": s.stored.Status}, true)
	}
}

func (m *Manager) onPermission(request *engine.PermissionRequest) {
	m.mu.Lock()
	s := m.sessions[request.SessionID]
	if s == nil {
		m.mu.Unlock()
		_ = m.deps.Engine.RespondPermission(context.Background(), request.RequestID, false, false)
		return
	}
	toolCallID := request.ToolCallID
	if toolCallID == "" {
		toolCallID = request.RequestID
	}
	var existing *store.ToolCall
	if request.ToolCallID != "" {
		existing = m.deps.Store.PendingTool(s.stored.ID, request.ToolCallID)
	}
	var input any
	if len(request.Input) > 0 {
		_ = json.Unmarshal(wtf8.Sanitize(request.Input), &input)
	}
	title := store.ToolTitle(request.Tool, input)
	if existing != nil {
		title = existing.Title
	}
	toolCall := map[string]any{"toolCallId": toolCallID, "title": title, "name": request.Tool, "kind": store.ToolKind(request.Tool), "status": "pending"}
	if len(request.Input) > 0 {
		toolCall["rawInput"] = input
	}
	params := map[string]any{"sessionId": s.stored.ID, "toolCall": toolCall, "options": permissionOptions}
	var slot *ScheduledSlot
	if s.turn != nil {
		slot = s.turn.slot
	}
	m.mu.Unlock()
	m.approvals.Enqueue(s.stored.ID, &Interaction{slot: slot, Kind: "permission", RequestID: request.RequestID, Method: "session/request_permission", Params: params})
}

func (m *Manager) onQuestion(request *engine.QuestionRequest) {
	m.mu.Lock()
	s := m.sessions[request.SessionID]
	// 引擎或技能若绕过了提问工具过滤，仍不能把无人值守轮次挂在客户端上。
	unattended := s != nil && s.turn != nil && s.turn.unattended
	var slot *ScheduledSlot
	if s != nil && s.turn != nil {
		slot = s.turn.slot
	}
	m.mu.Unlock()
	if s == nil || unattended {
		_ = m.deps.Engine.RespondQuestion(context.Background(), request.RequestID, nil, true, false)
		return
	}
	params := map[string]any{"sessionId": s.stored.ID, "requestId": request.RequestID, "questions": request.Questions}
	m.approvals.Enqueue(s.stored.ID, &Interaction{slot: slot, Kind: "question", RequestID: request.RequestID, Method: "_monkeyai/session/question", Params: params})
}
