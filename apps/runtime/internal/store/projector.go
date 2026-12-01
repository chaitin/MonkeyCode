// [INPUT]: 依赖可还原单段/多段独立引用快照的原始引擎事件及历史格式标记、会话存储类型、活动时间规则、发送附件和文件变更投影。
// [OUTPUT]: 仅真实交付工具出现后补齐当前轮次标识，旧历史不增字段；为同包提供消息、完整工具记录和会话状态的投影转换；历史重放同样保留代码模式的父调用 id；任务停止回执只更新任务状态，不产生思考消息；历史兼容提醒独立保存，同一回复内按原文去重。 Goal 创建投影真实目标输入，自动续跑指令不投影为用户消息。
// [POS]: 成功任务结果同步会话名称映射；store 的事件投影层；实时记录与磁盘恢复共用，不依赖 ACP 通知；旧原生输入直接确认新轮次，当前格式仍按请求回执判重。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"bytes"
	"encoding/json"
	"strconv"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// 投影：直接消费引擎原始 JSON-RPC 事件，生成展示用的消息与工具记录；实时持久化和恢复重放共用，不依赖 ACP 通知。
// 与原 TS 内核（已删除）的 packages/runtime/src/store/session-projector.ts 逐条对应。

type pendingTurn struct {
	executionID  string
	handoffInput *HandoffInput
	id           string
	from         int64
	messages     []*Message
	toolCalls    map[string]*ToolCall
	streamed     string
	hasRequestID bool
	requestID    json.RawMessage
	// errorReason 是本轮已经作为 ErrorPart 记进转录的错误；turn/stopped 常用同一个字符串再报一次，据此判重
	errorReason string
}

type pendingInput struct {
	event      *Event
	message    *EngineMessage
	previousAt string
}

type projection struct {
	info    *SessionInfo
	pending *pendingTurn
	goalID  string
	// pendingInput：busy 竞争时先保留原轮次，只有引擎明确接受新输入才替换它
	pendingInput *pendingInput
}

func (p *projection) ensurePending(event *Event, params map[string]any) *pendingTurn {
	if p.pending == nil {
		id := "turn-" + strconv.FormatInt(event.Seq, 10)
		at := parseMillis(event.At)
		assistant := &Message{ID: "a-" + id, Role: "assistant", At: at, StartedAt: at, Parts: []Part{}}
		if params["source"] == "notification" {
			assistant.Origin = &Origin{Type: "notification"}
		}
		p.pending = &pendingTurn{id: id, from: event.Seq, messages: []*Message{assistant}, toolCalls: map[string]*ToolCall{}}
	}
	// 回复的占位和用户输入建在同一个事件上；时间戳要跟着自己最后一段内容走
	if last := p.pending.last(); last != nil && last.Role == "assistant" {
		last.At = parseMillis(event.At)
	}
	return p.pending
}

// endedAfter 给出不早于消息起点的结束时间：事件时间戳倒退时按零时长处理，不让用时变成负数。
func endedAfter(message *Message, at int64) *int64 {
	if at < message.StartedAt {
		at = message.StartedAt
	}
	return &at
}

func (t *pendingTurn) deliveryTurnID() string {
	for _, tool := range t.toolCalls {
		if tool.Name == DeliveryToolName {
			return t.id
		}
	}
	return ""
}

func (t *pendingTurn) last() *Message {
	if len(t.messages) == 0 {
		return nil
	}
	return t.messages[len(t.messages)-1]
}

func appendText(turn *pendingTurn, kind, value string) {
	if value == "" {
		return
	}
	message := turn.last()
	if n := len(message.Parts); n > 0 && message.Parts[n-1].Type == kind {
		joined := wtf8.Join(*message.Parts[n-1].Text, value)
		message.Parts[n-1].Text = &joined
		return
	}
	message.Parts = append(message.Parts, textPart(kind, value))
}

// finishProjection 完成派生投影，不向原始日志添加任何合成事件。
func finishProjection(p *projection, seq int64, at string) []*ReplayRecord {
	turn := p.pending
	p.pending = nil
	if turn == nil {
		return nil
	}
	for _, message := range turn.messages {
		if message.Origin != nil && message.Origin.Type == "steer" && message.Origin.State == "received" {
			message.Origin = &Origin{Type: "steer", State: "deferred"}
		}
	}
	// 回复到这一刻停止接收内容；被 steer 接管的那条已经在插入时记过
	for _, message := range turn.messages {
		if message.Role == "assistant" && (p.info.Status == "interrupted" || p.info.Status == "error") {
			message.ForkBlocked = true
		}
		if message.Role == "assistant" && message.EndedAt == nil {
			message.EndedAt = endedAfter(message, parseMillis(at))
		}
	}
	// 前台子代理随轮次一起结束
	stopForegroundTasks(p.info, parseMillis(at))
	if p.info.Status == "interrupted" || p.info.Status == "error" {
		for _, tool := range turn.toolCalls {
			if tool.Status != "pending" && tool.Status != "in_progress" {
				continue
			}
			tool.Status = "failed"
			isError := true
			tool.IsError = &isError
			ended := parseMillis(at)
			tool.EndedAt = &ended
		}
	}
	records := make([]*ReplayRecord, 0, len(turn.messages))
	var sources []SearchSource
	seenSources := make(map[string]bool)
	readIcons := make(map[string]string)
	hitIcons := make(map[string]string)
	for _, message := range turn.messages {
		tools := map[string]*ToolCall{}
		for _, part := range message.Parts {
			if part.Type == "tool_call" {
				if tool, ok := turn.toolCalls[part.ToolCallID]; ok {
					tools[part.ToolCallID] = tool
					if site, icon := openedSiteFavicon(tool); site != "" && icon != "" {
						readIcons[site] = icon
					}
					for _, source := range SearchSourcePreview(tool) {
						if source.Favicon != "" {
							hitIcons[sourceIconSite(source.URL)] = source.Favicon
						}
						if !seenSources[source.URL] {
							seenSources[source.URL] = true
							sources = append(sources, source)
						}
					}
				}
			}
		}
		r := &ReplayRecord{Version: ReplayVersion, FromSeq: turn.from, ToSeq: seq, Message: message, ToolCalls: tools}
		if message.ID == "u-"+turn.id {
			r.TurnStatus = p.info.Status
		}
		records = append(records, r)
	}
	// 插话可以把一轮拆成多个分页记录；最终回答自己携带完整来源，不依赖之前的页。
	if final := turn.last(); final != nil && final.Role == "assistant" {
		if len(readIcons) > 0 || len(hitIcons) > 0 {
			for i := range sources {
				if sources[i].Favicon != "" {
					continue
				}
				site := sourceIconSite(sources[i].URL)
				if icon := hitIcons[site]; icon != "" {
					sources[i].Favicon = icon
				} else {
					sources[i].Favicon = readIcons[site]
				}
			}
		}
		final.SearchSources = sources
	}
	return records
}

// promptTitle 用提问当标题：空白折叠后取前 60 个码点。
func promptTitle(value string) string {
	return text.TruncateCodePoints(text.CollapseWhitespace(value), 60)
}

// titleFromEvents 从事件日志（新的在前）找回自动标题：最近一次引擎摘要，没有就用首条输入。
func titleFromEvents(info *SessionInfo, newestFirst func(yield func(*Event) bool)) (title, source string, ok bool) {
	prompt := ""
	newestFirst(func(event *Event) bool {
		message := event.parsed()
		params := message.Params
		if id := str(params["session_id"]); id != "" && id != info.ID {
			return true
		}
		method := event.method(message)
		if method == "session/sendMessage" && event.Direction == "out" {
			split := splitAttachmentMessage(stringify(params["message"]), info.Cwd)
			if split.Text != "" {
				prompt = split.Text
			} else if len(split.Files) > 0 {
				prompt = split.Files[0].Name
			}
		} else if method == "event/stream" {
			data := record(params["data"])
			summary := text.Trim(str(data["summary"]))
			if params["type"] == "session_summary" && summary != "" {
				title, source, ok = summary, "agent", true
				return false
			}
			if params["type"] == "user_message" && params["source"] != "expert_handoff" && data["source"] != "steer" && truthy(data["message"]) {
				prompt = stringify(data["message"])
			}
		}
		return true
	})
	if ok {
		return title, source, true
	}
	if prompt != "" {
		return promptTitle(prompt), "prompt", true
	}
	return "", "", false
}

// truthy 与 JS 的真值判断一致。
func truthy(value any) bool {
	switch v := value.(type) {
	case nil:
		return false
	case bool:
		return v
	case string:
		return v != ""
	case float64:
		return v != 0
	}
	return true
}

func (p *projection) beginInput(event *Event, message *EngineMessage, previousAt string) []*ReplayRecord {
	var records []*ReplayRecord
	if p.pending != nil {
		p.info.Status = "interrupted"
		records = append(records, finishProjection(p, event.Seq-1, previousAt)...)
	}
	turn := p.ensurePending(event, message.Params)
	turn.hasRequestID = true
	turn.requestID = message.ID
	split := splitAttachmentMessage(stringify(message.Params["message"]), p.info.Cwd)
	applyAnnotationSnapshot(&split, event.InputSnapshot, p.info.Cwd)
	parts := canvasNodeParts(split.CanvasNodes)
	if split.Text != "" {
		parts = append(parts, textPart("text", split.Text))
	}
	parts = append(parts, split.Files...)
	user := &Message{TurnID: turn.deliveryTurnID(), ID: "u-" + turn.id, Role: "user", At: parseMillis(event.At), Parts: parts, Quote: split.Quote, Quotes: split.Quotes, QueueMessageID: event.QueueMessageID}
	turn.messages = append([]*Message{user}, turn.messages...)
	if p.info.Title == nil {
		source := split.Text
		if source == "" && len(split.Files) > 0 {
			source = split.Files[0].Name
		}
		title := promptTitle(source)
		p.info.Title = &title
		p.info.TitleSource = "prompt"
	}
	p.info.Status = "running"
	p.info.LastError = ""
	return records
}

var modelEvents = map[string]bool{"model_start": true, "model_delta": true, "thinking_delta": true, "model_done": true}

// projectEvent 处理一条原始事件，返回本次完成的 replay 记录。
func projectEvent(p *projection, event *Event) []*ReplayRecord {
	previousAt := p.info.UpdatedAt
	message := event.parsed()
	method := event.method(message)
	if updatesActivity(method) {
		p.info.UpdatedAt = event.At
	}
	params := message.Params
	if params == nil {
		params = map[string]any{}
	}
	// 子代理的事件记在它自己的子会话里；别的会话的消息不投影
	if id := str(params["session_id"]); id != "" && id != p.info.ID {
		return nil
	}
	if method == "session/sendMessage" && event.Direction == "out" {
		if p.pending != nil && !p.pending.hasRequestID {
			p.pendingInput = &pendingInput{event: event, message: message, previousAt: previousAt}
			return nil
		}
		return p.beginInput(event, message, previousAt)
	}
	if method == "session/sendMessage" && event.Direction == "in" {
		var receipt struct {
			ExecutionID string `json:"execution_id"`
		}
		_ = json.Unmarshal(message.Result, &receipt)
		stamp := func() {
			if receipt.ExecutionID != "" && message.Error == nil && p.pending != nil && bytes.Equal(p.pending.requestID, message.ID) {
				p.pending.executionID = receipt.ExecutionID
				for _, m := range p.pending.messages {
					m.ExecutionID = receipt.ExecutionID
				}
			}
		}
		if proposed := p.pendingInput; proposed != nil && bytes.Equal(proposed.message.ID, message.ID) {
			p.pendingInput = nil
			if message.Error != nil {
				return nil
			}
			records := p.beginInput(proposed.event, proposed.message, proposed.previousAt)
			stamp()
			return records
		}
		if message.Error != nil && p.pending != nil && p.pending.hasRequestID && bytes.Equal(p.pending.requestID, message.ID) {
			p.pending = nil
			p.info.Status = "error"
			p.info.LastError = message.Error.Message
		}
		stamp()
		return nil
	}
	if method == "session/switchMode" && event.Direction == "in" && message.Error == nil {
		var result struct {
			PermissionMode string `json:"permission_mode"`
		}
		if json.Unmarshal(message.Result, &result) == nil && result.PermissionMode != "" {
			p.info.Mode = result.PermissionMode
		}
		return nil
	}
	if method == "goal/updated" {
		goal := record(params["goal"])
		id := str(goal["goal_id"])
		if id == "" {
			return nil
		}
		isNew := id != p.goalID
		p.goalID = id
		revision, _ := num(goal["objective_revision"])
		generation, _ := num(goal["generation"])
		continuation, _ := num(goal["continuation_index"])
		objective := str(goal["objective"])
		if !isNew || p.pending != nil || params["mutation_origin"] != "user" ||
			revision != 1 || generation != 1 || continuation != 0 ||
			goal["status"] != "active" || !truthy(goal["is_current"]) || objective == "" {
			return nil
		}
		turn := p.ensurePending(event, params)
		user := &Message{TurnID: turn.deliveryTurnID(), ID: "u-goal-" + id, Role: "user", At: parseMillis(event.At), Parts: []Part{textPart("text", objective)}}
		turn.messages = append([]*Message{user}, turn.messages...)
		if p.info.Title == nil {
			title := promptTitle(objective)
			p.info.Title, p.info.TitleSource = &title, "prompt"
		}
		return nil
	}
	if method == "turn/started" {
		turn := p.ensurePending(event, params)
		if event.Direction == "in" && params["source"] == "expert_handoff" {
			turn.handoffInput = event.HandoffInput
		}
		p.info.Status = "running"
		p.info.LastError = ""
		return nil
	}
	if method == "turn/stopped" {
		if p.pending != nil && params["stop_reason"] != "complete" && params["stop_reason"] != "end_turn" {
			if m := p.pending.last(); m != nil && m.Role == "assistant" {
				m.ForkBlocked = true
			}
		}
		if n, ok := num(params["fork_cursor"]); ok && n > 0 && params["stop_reason"] == "complete" && p.pending != nil {
			if m := p.pending.last(); m != nil && m.Role == "assistant" {
				m.Forkable = true
			}
		}
		if used, ok := num(params["context_used"]); ok {
			if window, ok := num(params["context_window"]); ok {
				p.info.Context = &Context{Used: int64(used), Window: int64(window)}
			}
		}
		switch params["stop_reason"] {
		case "interrupted":
			p.info.Status = "interrupted"
		case "error":
			p.info.Status = "error"
		default:
			p.info.Status = "idle"
		}
		if p.info.Status == "error" {
			reason := EngineErrorReason(params["error"])
			if reason == "" {
				reason = "turn failed"
			}
			p.info.LastError = reason
			inTranscript := p.pending != nil && reason == p.pending.errorReason
			p.info.LastErrorInTranscript = &inTranscript
		} else {
			p.info.LastError = ""
			p.info.LastErrorInTranscript = nil
		}
		records := finishProjection(p, event.Seq, event.At)
		for _, r := range records {
			r.ForkStopKnown = true
		}
		return records
	}
	if method != "event/stream" {
		return nil
	}
	data := record(params["data"])
	if data == nil {
		data = map[string]any{}
	}
	standalone := p.pending == nil && p.info.Status != "running"
	kind := stringify(params["type"])
	if modelEvents[kind] && p.pending != nil {
		for _, m := range p.pending.messages {
			if m.Origin != nil && m.Origin.Type == "steer" && m.Origin.State == "received" {
				applied := parseMillis(event.At)
				m.Origin = &Origin{Type: "steer", State: "applied", AppliedAt: &applied}
			}
		}
	}
	switch kind {
	case "user_message":
		if (params["source"] == "goal" || params["source"] == "expert_handoff") && data["source"] != "steer" {
			return nil
		}
		var records []*ReplayRecord
		if event.native && data["source"] != "steer" {
			// 原生历史不含发送请求和回执；中断后可能没有 turn_done，新输入直接划分轮次。
			if p.pending != nil {
				p.info.Status = "interrupted"
				records = finishProjection(p, event.Seq-1, previousAt)
			}
			p.info.LastError = ""
			p.info.LastErrorInTranscript = nil
		}
		turn := p.ensurePending(event, params)
		if data["source"] == "steer" {
			split := splitAttachmentMessage(stringify(data["message"]), p.info.Cwd)
			applyAnnotationSnapshot(&split, event.InputSnapshot, p.info.Cwd)
			at := parseMillis(event.At)
			if last := turn.last(); last != nil && last.Role == "assistant" && len(last.Parts) == 0 {
				turn.messages = turn.messages[:len(turn.messages)-1]
			} else if last != nil && last.Role == "assistant" && last.EndedAt == nil {
				// 之后的内容都记到新回复上：原回复的用时到插入这一刻为止
				last.EndedAt = endedAfter(last, at)
			}
			parts := canvasNodeParts(split.CanvasNodes)
			if split.Text != "" {
				parts = append(parts, textPart("text", split.Text))
			}
			parts = append(parts, split.Files...)
			seq := strconv.FormatInt(event.Seq, 10)
			turn.messages = append(turn.messages,
				&Message{ExecutionID: turn.executionID, TurnID: turn.deliveryTurnID(), ID: "u-steer-" + seq, Role: "user", At: at, Parts: parts, Quote: split.Quote, Quotes: split.Quotes, Origin: &Origin{Type: "steer", State: "received"}, QueueMessageID: event.QueueMessageID},
				&Message{ExecutionID: turn.executionID, TurnID: turn.deliveryTurnID(), ID: "a-steer-" + seq, Role: "assistant", At: at, StartedAt: at, Parts: []Part{}},
			)
			turn.streamed = ""
			return nil
		}
		// session/sendMessage 已记录输入，原始 user_message 回声不重复展示
		hasUser := false
		for _, m := range turn.messages {
			if m.Role == "user" {
				hasUser = true
			}
		}
		if !hasUser {
			split := splitAttachmentMessage(stringify(data["message"]), p.info.Cwd)
			applyAnnotationSnapshot(&split, event.InputSnapshot, p.info.Cwd)
			value := split.Text
			parts := canvasNodeParts(split.CanvasNodes)
			if value != "" {
				parts = append(parts, textPart("text", value))
			}
			parts = append(parts, split.Files...)
			turn.messages = append([]*Message{{TurnID: turn.deliveryTurnID(), ID: "u-" + turn.id, Role: "user", At: parseMillis(event.At), Parts: parts, Quote: split.Quote, Quotes: split.Quotes}}, turn.messages...)
			if p.info.Title == nil {
				title := promptTitle(value)
				p.info.Title = &title
				p.info.TitleSource = "prompt"
			}
		}
		p.info.Status = "running"
		return records
	case "model_delta":
		if !truthy(data["text"]) {
			break
		}
		turn := p.ensurePending(event, params)
		value := stringify(data["text"])
		turn.streamed = wtf8.Join(turn.streamed, value)
		appendText(turn, "text", value)
	case "thinking_delta":
		if truthy(data["text"]) {
			appendText(p.ensurePending(event, params), "thought", stringify(data["text"]))
		}
	case "model_done":
		turn := p.pending
		if turn == nil {
			break
		}
		full := stringify(data["text"])
		if len(full) >= len(turn.streamed) && full[:len(turn.streamed)] == turn.streamed {
			appendText(turn, "text", full[len(turn.streamed):])
		}
		turn.streamed = ""
	case "tool_call", "tool_result", "agent_result":
		turn := p.ensurePending(event, params)
		var id string
		if kind == "tool_call" {
			id = firstString(data["id"], params["tool_call_id"])
		} else {
			id = firstString(params["tool_call_id"], data["id"])
		}
		old := turn.toolCalls[id]
		name := ""
		if value, ok := data["name"]; ok && value != nil {
			name = stringify(value)
		} else if old != nil {
			name = old.Name
		}
		tool := old
		if tool == nil {
			tool = &ToolCall{ID: id, Name: name, ParentToolCallID: stringify(data["parent_tool_call_id"]), Title: ToolTitle(name, data["input"]), Kind: ToolKind(name), Status: "in_progress", StartedAt: parseMillis(event.At)}
			if input, ok := data["input"]; ok {
				tool.Input, _ = marshal(input)
			}
		}
		if kind != "tool_call" {
			if truthy(data["is_error"]) || data["status"] == "error" {
				tool.Status = "failed"
			} else {
				tool.Status = "completed"
			}
			isError := tool.Status == "failed"
			tool.IsError = &isError
			var output string
			if content, ok := data["content"].(string); ok {
				output = content
			} else {
				content := data["content"]
				if content == nil {
					content = ""
				}
				encoded, _ := marshal(content)
				output = string(encoded)
			}
			tool.Output = &output
			ended := parseMillis(event.At)
			tool.EndedAt = &ended
			settleTask(p.info, tool, ended)
			projectTaskSubjects(p.info, tool)
		} else {
			launchAgentTask(p.info, tool, tool.StartedAt)
		}
		turn.toolCalls[id] = tool
		if name == DeliveryToolName {
			for _, message := range turn.messages {
				message.TurnID = turn.id
			}
		}
		current := turn.last()
		if old == nil {
			current.Parts = append(current.Parts, Part{Type: "tool_call", ToolCallID: id})
		}
		if files := successfulFileChanges(tool, p.info.Cwd, relocatedRoots(p.info, event.Seq), current.ID); len(files) > 0 {
			current.Files = mergeFileChanges(current.Files, files)
			p.info.Files = mergeFileChanges(p.info.Files, files)
		}
	case "todo_update":
		plan := []PlanItem{}
		if todos, ok := data["todos"].([]any); ok {
			for _, item := range todos {
				t := record(item)
				content := ""
				for _, key := range []string{"subject", "content", "title", "description"} {
					if value, ok := t[key]; ok && value != nil {
						content = stringify(value)
						break
					}
				}
				status := "pending"
				switch t["status"] {
				case "completed", "done":
					status = "completed"
				case "in_progress":
					status = "in_progress"
				}
				plan = append(plan, PlanItem{Content: content, Status: status, Priority: "medium"})
			}
		}
		p.info.Plan = &plan
	case "usage":
		if used, ok := num(data["context_used"]); ok {
			if window, ok := num(data["context_window"]); ok {
				p.info.Context = &Context{Used: int64(used), Window: int64(window)}
			}
		}
	case "session_summary":
		title := text.Trim(str(data["summary"]))
		if title != "" && p.info.TitleSource != "user" {
			p.info.Title = &title
			p.info.TitleSource = "agent"
		}
	case "send_user_message":
		for _, part := range SentMessageParts(data) {
			if part.Type == "file" && event.InputSnapshot != nil {
				part.OriginalSHA256 = event.InputSnapshot.SentFileSHA256[part.URI]
			}
			turn := p.ensurePending(event, params)
			if part.Type == "text" {
				appendText(turn, "text", *part.Text)
			} else {
				turn.last().Parts = append(turn.last().Parts, part)
			}
		}
	case "history_notice":
		if part := HistoryNoticePart(data["message"]); part != nil {
			last := p.ensurePending(event, params).last()
			duplicate := false
			for _, previous := range last.Parts {
				if previous.Type == part.Type && previous.Text != nil && *previous.Text == *part.Text {
					duplicate = true
					break
				}
			}
			if !duplicate {
				last.Parts = append(last.Parts, *part)
			}
		}
	case "task_notification":
		applyTaskNotification(p.info, data, parseMillis(event.At))
		if data["status"] == "stopped" {
			return nil
		}
		turn := p.ensurePending(event, params)
		appendText(turn, "thought", TaskNotificationText(data))
		// 记下是哪些任务唤醒了这一轮，界面的续跑分隔线据此说明原因
		for _, m := range turn.messages {
			if m.Origin != nil && m.Origin.Type == "notification" {
				taskType := "agent"
				if data["task_type"] == "process" {
					taskType = "process"
				}
				m.Origin.Tasks = append(m.Origin.Tasks, NotificationTask{Type: taskType, Subject: TaskNotificationSubject(data), Status: stringify(data["status"])})
				break
			}
		}
	case "tool_use_summary":
		// 批次小结在整批工具跑完后才到：挂回工具记录本身，不做成新的消息片段
		turn := p.pending
		summary, ids := ToolUseSummary(data)
		if turn == nil || summary == "" {
			break
		}
		for _, id := range ids {
			if tool, ok := turn.toolCalls[id]; ok {
				tool.Summary = summary
			}
		}
	case "compaction":
		if part := CompactionPart(data); part != nil {
			turn := p.ensurePending(event, params)
			last := turn.last()
			last.Parts = append(last.Parts, *part)
		}
	case "error":
		if data["kind"] == "transient_retry" {
			appendText(p.ensurePending(event, params), "thought", "上游暂时出错，正在重试（第 "+stringify(data["attempt"])+" 次）")
			break
		}
		part := ErrorPart(data["error"])
		if part == nil {
			break
		}
		turn := p.ensurePending(event, params)
		last := turn.last()
		last.Parts = append(last.Parts, *part)
		turn.errorReason = part.Reason
		p.info.LastError = part.Reason
		inTranscript := true
		p.info.LastErrorInTranscript = &inTranscript
	}
	if standalone && p.pending != nil {
		return finishProjection(p, event.Seq, event.At)
	}
	return nil
}

func firstString(values ...any) string {
	for _, value := range values {
		if value != nil {
			return stringify(value)
		}
	}
	return ""
}
