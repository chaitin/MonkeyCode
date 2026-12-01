// [INPUT]: 依赖引擎事件、store 工具和发送附件投影、文本长度转换。
// [OUTPUT]: 提供 ACP 更新映射、Outcome 和工具输出预览上限；错误同时携带原因码和原始报错；代码模式的内层调用保留父调用 id 供界面缩进；任务停止回执不发送思考片段；压缩通知区分临时开始提示与最终状态，透传成功记录的阈值与目标达成情况；历史兼容提醒使用独立元信息，不混入正文或错误状态。
// [POS]: session 的事件翻译层；通知使用工具预览，存储与发送由调用方负责。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// 引擎事件 → ACP 会话更新的翻译。只做映射，不碰存储与连接；调用方负责发送与落盘。

// ToolOutputPreviewChars 是工具输出随会话更新下发的预览上限（码点）；store 历史分页保留完整输出。
const ToolOutputPreviewChars = 64_000

// Update 是一条 ACP SessionUpdate（按 JSON 对象表示）。
type Update = map[string]any

// Outcome 是翻译一条引擎事件的结果。
type Outcome struct {
	Updates []Update
	// ToolOutput：本条工具更新的输出被截断时，附在通知 _meta 里
	ToolOutput map[string]any
	// LastError：需要写进会话元信息的错误；LastErrorInTranscript：该错误已作为 ErrorPart 进入转录
	LastError             *string
	LastErrorInTranscript bool
	// Progress：工具执行进度快照（瞬态）；ToolSummary：工具批次小结（实时补发）
	Progress    map[string]any
	ToolSummary map[string]any
	Unhandled   string
}

type eventSession struct {
	id          string
	streamed    *string
	title       *string
	titleSource string
	updatedAt   string
}

// toolOutputMeta：输出长度按码点计；超过预览上限时给出截断标记。
func toolOutputMeta(t *store.ToolCall) map[string]any {
	if t.Output == nil || len(*t.Output) <= ToolOutputPreviewChars {
		return nil
	}
	length := text.CodePointLength(*t.Output)
	if length <= ToolOutputPreviewChars {
		return nil
	}
	return map[string]any{"outputTruncated": true, "outputLength": length}
}

// previewToolCall：来源取自完整结果；正文预览仍只带输出头部。
func previewToolCall(t *store.ToolCall) *store.ToolCall {
	meta := toolOutputMeta(t)
	sources := store.SearchSourcePreview(t)
	if meta == nil && len(sources) == 0 {
		return t
	}
	copied := *t
	copied.SearchSources = sources
	if meta == nil {
		return &copied
	}
	truncated := text.TruncateCodePoints(*t.Output, ToolOutputPreviewChars)
	copied.Output = &truncated
	flag := true
	copied.OutputTruncated = &flag
	length := int64(meta["outputLength"].(int))
	copied.OutputLength = &length
	return &copied
}

func rawInput(t *store.ToolCall) any {
	if len(t.Input) == 0 {
		return nil
	}
	var value any
	_ = json.Unmarshal(wtf8.Sanitize(t.Input), &value)
	return value
}

func toolLocations(name string, input json.RawMessage) []map[string]any {
	locations := []map[string]any{}
	if name != "Read" && name != "Write" && name != "Edit" && name != "NotebookEdit" {
		return locations
	}
	var object map[string]any
	_ = json.Unmarshal(input, &object)
	for _, key := range []string{"file_path", "path", "notebook_path"} {
		if value, ok := object[key].(string); ok && value != "" {
			return append(locations, map[string]any{"path": value})
		}
	}
	return locations
}

func toolCallUpdate(t *store.ToolCall, withOutput bool) Update {
	base := Update{"toolCallId": t.ID, "title": t.Title, "name": t.Name, "kind": t.Kind, "status": t.Status, "locations": toolLocations(t.Name, t.Input)}
	// 代码模式的内层调用带父调用 id，客户端据此缩进到发起它的 ExecuteCode 下。
	if t.ParentToolCallID != "" {
		base["_meta"] = map[string]any{"parentToolCallId": t.ParentToolCallID}
	}
	if len(t.Input) > 0 {
		base["rawInput"] = rawInput(t)
	}
	if !withOutput {
		base["sessionUpdate"] = "tool_call"
		return base
	}
	preview := previewToolCall(t)
	if len(preview.SearchSources) > 0 {
		meta, _ := base["_meta"].(map[string]any)
		if meta == nil {
			meta = map[string]any{}
			base["_meta"] = meta
		}
		meta["searchSources"] = preview.SearchSources
	}
	base["sessionUpdate"] = "tool_call_update"
	content := []any{}
	output := ""
	if preview.Output != nil {
		output = *preview.Output
	}
	if output != "" {
		content = append(content, map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": output}})
	}
	base["content"] = content
	if preview.Output != nil {
		base["rawOutput"] = output
	}
	return base
}

// compactionUpdate 是压缩记录的 ACP 形式：规模放在更新自己的 _meta 里。
func compactionUpdate(part *store.Part, compactionID string) Update {
	details := map[string]any{"kind": part.Kind}
	if part.TokensSaved != nil {
		details["tokensSaved"] = *part.TokensSaved
	}
	if part.BeforeTokens != nil {
		details["beforeTokens"] = *part.BeforeTokens
	}
	if part.AfterTokens != nil {
		details["afterTokens"] = *part.AfterTokens
	}
	if part.TriggerTokens != nil {
		details["triggerTokens"] = *part.TriggerTokens
	}
	if part.TargetTokens != nil {
		details["targetTokens"] = *part.TargetTokens
	}
	if part.TargetReached != nil {
		details["targetReached"] = *part.TargetReached
	}
	status := part.Status
	if status == "" {
		status = "completed"
	}
	return Update{"sessionUpdate": "compaction_update", "compactionId": compactionID, "status": status, "_meta": details}
}

// errorUpdate 借 agent_message_chunk 的壳承载错误记录，真正的载荷放在更新自己的 _meta 里。
func errorUpdate(part *store.Part) Update {
	meta := map[string]any{"reason": part.Reason}
	if part.RawError != "" {
		meta["rawError"] = part.RawError
	}
	return Update{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "\n\n⚠️ " + part.Reason}, "_meta": meta}
}

func historyNoticeUpdate(part *store.Part) Update {
	return Update{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": *part.Text}, "_meta": map[string]any{"historyNotice": true}}
}

func textChunk(kind, value string) Update {
	return Update{"sessionUpdate": kind, "content": map[string]any{"type": "text", "text": value}}
}

func stringOf(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		if v {
			return "true"
		}
		return "false"
	}
	data, _ := json.Marshal(value)
	return string(data)
}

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

func nowMillis() int64 { return time.Now().UnixMilli() }

// translateEngineEvent 翻译一条引擎事件；会更新 session.streamed（流式对账计数）。
func translateEngineEvent(ev *engine.Event, session *eventSession, pendingTool func(toolCallID string) *store.ToolCall) Outcome {
	data := ev.Data
	if data == nil {
		data = map[string]any{}
	}
	one := func(update Update) Outcome { return Outcome{Updates: []Update{update}} }
	switch ev.Type {
	case "model_delta":
		chunk := stringOf(data["text"])
		if chunk == "" {
			return Outcome{}
		}
		*session.streamed = wtf8.Join(*session.streamed, chunk)
		return one(textChunk("agent_message_chunk", chunk))
	case "thinking_delta":
		chunk := stringOf(data["text"])
		if chunk == "" {
			return Outcome{}
		}
		return one(textChunk("agent_thought_chunk", chunk))
	case "model_done":
		// 权威全文对账：流式片段可能在背压下丢失
		full := stringOf(data["text"])
		if full == "" {
			return Outcome{}
		}
		streamed := *session.streamed
		var updates []Update
		if len(full) > len(streamed) && full[:len(streamed)] == streamed {
			updates = append(updates, textChunk("agent_message_chunk", full[len(streamed):]))
		}
		*session.streamed = ""
		return Outcome{Updates: updates}
	case "tool_call":
		id := stringOf(data["id"])
		if id == "" || data["id"] == nil {
			id = ev.ToolCallID
		}
		name := stringOf(data["name"])
		t := &store.ToolCall{ID: id, Name: name, ParentToolCallID: stringOf(data["parent_tool_call_id"]), Title: store.ToolTitle(name, data["input"]), Kind: store.ToolKind(name), Status: "in_progress", StartedAt: nowMillis()}
		if input, ok := data["input"]; ok {
			t.Input, _ = json.Marshal(input)
		}
		return one(toolCallUpdate(t, false))
	case "tool_result", "agent_result":
		id := ev.ToolCallID
		previous := pendingTool(id)
		var t *store.ToolCall
		if previous != nil {
			copied := *previous
			t = &copied
		} else {
			name := stringOf(data["name"])
			title := name
			if title == "" {
				title = id
			}
			t = &store.ToolCall{ID: id, Name: name, ParentToolCallID: stringOf(data["parent_tool_call_id"]), Title: title, Kind: "other", Status: "in_progress", StartedAt: nowMillis()}
		}
		var output string
		if ev.Type == "tool_result" {
			if truthy(data["is_error"]) {
				t.Status = "failed"
			} else {
				t.Status = "completed"
			}
			if content, ok := data["content"].(string); ok {
				output = content
			} else {
				content := data["content"]
				if content == nil {
					content = ""
				}
				encoded, _ := json.Marshal(content)
				output = string(encoded)
			}
			isError := truthy(data["is_error"])
			t.IsError = &isError
			ended := nowMillis()
			t.EndedAt = &ended
		} else {
			output = stringOf(data["content"])
			if data["status"] == "error" {
				t.Status = "failed"
			} else {
				t.Status = "completed"
			}
		}
		t.Output = &output
		return Outcome{Updates: []Update{toolCallUpdate(t, true)}, ToolOutput: toolOutputMeta(t)}
	case "todo_update":
		entries := []any{}
		if todos, ok := data["todos"].([]any); ok {
			for _, item := range todos {
				t, _ := item.(map[string]any)
				content := ""
				for _, key := range []string{"subject", "content", "title", "description"} {
					if value, ok := t[key]; ok && value != nil {
						content = stringOf(value)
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
				entries = append(entries, map[string]any{"content": content, "status": status, "priority": "medium"})
			}
		}
		return one(Update{"sessionUpdate": "plan", "entries": entries})
	case "usage":
		used, _ := data["context_used"].(float64)
		size, _ := data["context_window"].(float64)
		if used >= 0 && size > 0 {
			return one(Update{"sessionUpdate": "usage_update", "used": used, "size": size})
		}
		return Outcome{}
	case "session_summary":
		summary, _ := data["summary"].(string)
		if text.Trim(summary) == "" || session.titleSource == "user" {
			return Outcome{}
		}
		var title any
		if session.title != nil {
			title = *session.title
		}
		return one(Update{"sessionUpdate": "session_info_update", "title": title, "updatedAt": session.updatedAt})
	case "send_user_message":
		outcome := Outcome{}
		for _, part := range store.SentMessageParts(data) {
			if part.Type == "text" {
				outcome.Updates = append(outcome.Updates, textChunk("agent_message_chunk", *part.Text))
			} else {
				outcome.Updates = append(outcome.Updates, Update{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "resource_link", "name": part.Name, "uri": part.URI}})
			}
		}
		return outcome
	case "history_notice":
		if part := store.HistoryNoticePart(data["message"]); part != nil {
			return one(historyNoticeUpdate(part))
		}
		return Outcome{}
	case "task_notification":
		if data["status"] == "stopped" {
			return Outcome{}
		}
		return one(textChunk("agent_thought_chunk", store.TaskNotificationText(data)))
	case "tool_progress_summary":
		summary := text.Trim(stringOf(data["summary"]))
		if summary == "" {
			return Outcome{}
		}
		sequence, ok := data["sequence"].(float64)
		if !ok || sequence < 0 {
			sequence = 0
		}
		return Outcome{Progress: map[string]any{"summary": summary, "sequence": sequence}}
	case "tool_use_summary":
		summary, ids := store.ToolUseSummary(data)
		if summary == "" {
			return Outcome{}
		}
		return Outcome{ToolSummary: map[string]any{"summary": summary, "toolCallIds": ids}}
	case "compaction":
		part := store.CompactionPart(data)
		if data["status"] == "starting" && data["kind"] != "micro" && data["kind"] != "tool_result_summary" {
			part = &store.Part{Type: "compaction", Kind: stringOf(data["kind"]), Status: "in_progress"}
		}
		if part == nil {
			return Outcome{}
		}
		id := strconv.FormatInt(nowMillis(), 10)
		if ev.Seq != nil {
			id = strconv.FormatFloat(*ev.Seq, 'f', -1, 64)
		}
		return one(compactionUpdate(part, id))
	case "error":
		if data["kind"] == "transient_retry" {
			return one(textChunk("agent_thought_chunk", "上游暂时出错，正在重试（第 "+stringOf(data["attempt"])+" 次）"))
		}
		part := store.ErrorPart(data["error"])
		if part == nil {
			return Outcome{}
		}
		reason := part.Reason
		return Outcome{Updates: []Update{errorUpdate(part)}, LastError: &reason, LastErrorInTranscript: true}
	case "user_message", "model_start", "turn_done", "report_findings":
		return Outcome{}
	}
	return Outcome{Unhandled: ev.Type}
}
