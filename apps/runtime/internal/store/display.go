// [INPUT]: 依赖引擎事件字段和共享文本规则。
// [OUTPUT]: 提供工具标题与类别（apply_patch 归为 edit）、任务通知、保留生命周期状态、成功规模与目标达成情况的压缩展示和批次摘要投影。 错误记录同时保留原因码和原始报错；历史兼容提醒保留原文且不作为错误。
// [POS]: 实时会话与历史投影共用的展示规则，避免重载前后语义分叉。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 引擎事件的展示投影：工具标题与类别、任务通知文案、压缩记录、错误原因码、批次小结。
// 与原 TS 内核（已删除）的 packages/runtime/src/engines/ohmyagent/{tool-display,task-notification,compaction,errors,tool-summary}.ts 对应；
// 实时翻译与历史投影必须共用这些函数，否则同一条内容在实时和刷新之后显示得不一样。

func HistoryNoticePart(value any) *Part {
	message, ok := value.(string)
	if !ok || text.Trim(message) == "" {
		return nil
	}
	return &Part{Type: "history_notice", Text: &message}
}

func str(value any) string {
	s, _ := value.(string)
	return s
}

func num(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case int64:
		return float64(v), true
	case int:
		return float64(v), true
	}
	return 0, false
}

func record(value any) map[string]any {
	m, _ := value.(map[string]any)
	return m
}

// stringify 与 String(value) 一致地把 JSON 值变成文字。
func stringify(value any) string {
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
	data, _ := marshal(value)
	return string(data)
}

func pick(input any, keys ...string) string {
	o := record(input)
	if o == nil {
		return ""
	}
	for _, key := range keys {
		if s, ok := o[key].(string); ok && s != "" {
			return s
		}
	}
	return ""
}

// ToolTitle 是工具卡的标题：工具名加上命令、路径、查询之类的目标，目标超过 120 个码点截断。
func ToolTitle(name string, input any) string {
	target := ""
	if name == "ToolLoad" {
		if ids, ok := record(input)["ids"].([]any); ok {
			var names []string
			for _, id := range ids {
				if s, ok := id.(string); ok {
					names = append(names, s)
				}
			}
			target = strings.Join(names, ", ")
		}
	}
	if target == "" {
		target = pick(input, "command", "file_path", "path", "pattern", "query", "url", "description", "prompt", "name", "skill", "id")
	}
	if target == "" {
		return name
	}
	if text.CodePointLength(target) > 120 {
		target = text.TruncateCodePoints(target, 120) + "…"
	}
	return name + " " + target
}

// ToolKind 是 ACP 的工具类别。
func ToolKind(name string) string {
	switch name {
	case "Read":
		return "read"
	case "Glob", "Grep", "McpListResources", "McpReadResource", "LSP", "ToolSearch", "SkillSearch", "CapabilitySearch":
		return "search"
	case "ToolLoad", "SkillLoad", "Skill":
		return "read"
	case "Write", "Edit", "NotebookEdit", "apply_patch":
		return "edit"
	case "Bash", "PowerShell", "TaskStop":
		return "execute"
	case "WebFetch", "WebSearch", "browser_research", "mcp__monkeyai_browser__browser_research", "mcp__monkey_browser__browser_research":
		return "fetch"
	case "Agent":
		return "think"
	case "EnterPlanMode", "ExitPlanMode":
		return "switch_mode"
	}
	return "other"
}

// TaskNotificationSubject 是任务通知里任务的名字。
func TaskNotificationSubject(data map[string]any) string {
	for _, key := range []string{"description", "name", "agent_type", "task_id", "agent_id"} {
		if value, ok := data[key]; ok && value != nil {
			return stringify(value)
		}
	}
	return ""
}

// TaskNotificationText 是任务通知的展示文案。
func TaskNotificationText(data map[string]any) string {
	kind := "后台子代理"
	if data["task_type"] == "process" {
		kind = "后台命令"
	}
	subject := TaskNotificationSubject(data)
	exit := ""
	if code, ok := num(data["exit_code"]); ok {
		exit = "，退出码 " + strconv.FormatFloat(code, 'f', -1, 64)
	}
	status := stringify(data["status"])
	var outcome string
	switch status {
	case "completed":
		outcome = "已完成" + exit
	case "error":
		outcome = "出错" + exit
	case "stopped":
		outcome = "已停止"
	case "matched":
		outcome = "已就绪"
		if pattern := str(data["pattern"]); pattern != "" {
			outcome += "（匹配 " + pattern + "）"
		}
	default:
		outcome = status
	}
	return fmt.Sprintf("%s「%s」%s", kind, subject, outcome)
}

var microKinds = map[string]bool{"micro": true, "tool_result_summary": true}

func count(value any) *int64 {
	n, ok := num(value)
	if !ok || n < 0 {
		return nil
	}
	v := int64(n)
	return &v
}

// CompactionPart 保存最终状态；开始提示由客户端临时展示，微压缩不产生记录。
func CompactionPart(data map[string]any) *Part {
	if microKinds[stringify(data["kind"])] {
		return nil
	}
	if data["status"] == "starting" || data["status"] == "in_progress" {
		return nil
	}
	kind := "auto"
	if value, ok := data["kind"]; ok && value != nil {
		kind = stringify(value)
	}
	status := ""
	switch data["status"] {
	case "failed", "skipped":
		status = stringify(data["status"])
	case "interrupted", "cancelled":
		status = "cancelled"
	}
	part := &Part{Type: "compaction", Kind: kind, Status: status}
	if status != "" {
		return part
	}
	part.TokensSaved = count(data["tokens_saved"])
	part.BeforeTokens = count(data["before_tokens"])
	part.AfterTokens = count(data["after_tokens"])
	part.TriggerTokens = count(data["trigger_tokens"])
	part.TargetTokens = count(data["target_tokens"])
	if reached, ok := data["target_reached"].(bool); ok {
		part.TargetReached = &reached
	}
	return part
}

var errorPatterns = []struct {
	pattern *regexp.Regexp
	reason  string
}{
	{regexp.MustCompile(`(^|[:\s])context canceled$`), "engine_cancelled"},
	{regexp.MustCompile(`context deadline exceeded`), "engine_timeout"},
	{regexp.MustCompile(`^agent loop exited without a result$`), "engine_no_result"},
	{regexp.MustCompile(`^internal error: `), "engine_internal"},
	{regexp.MustCompile(`^Session is busy processing a previous message$`), "session_running"},
	{regexp.MustCompile(`^Session not found: `), "session_missing"},
	{regexp.MustCompile(`latest user message exceeds the model input budget`), "context_overflow"},
	{regexp.MustCompile(`context_length_exceeded|prompt_too_long|prompt is too long|input is too long`), "context_overflow"},
	// 工具名不被模型接受：网关可能把上游的 4xx 包成 5xx，按原文认，不按状态码
	{regexp.MustCompile(`Invalid 'tools\[\d+\](?:\.function)?\.name'|tools\.\d+\.(?:custom\.)?name\b`), "tool_name_rejected"},
}

// rejectedBody 是上游说「请求本身不合法」的原文。只在 5xx 里看它：OpenAI 的 401（密钥错误）与部分 429 也带这个类型，
// 那些仍按状态码归为鉴权失败、限流
var rejectedBody = regexp.MustCompile(`invalid_request_error`)

var upstreamError = regexp.MustCompile(`^API error (\d{3})\b`)

// EngineErrorReason 把引擎报错原文变成原因码；认不出的原文原样返回。
func EngineErrorReason(value any) string {
	s, ok := value.(string)
	if !ok {
		return ""
	}
	s = text.Trim(s)
	if s == "" {
		return ""
	}
	for _, entry := range errorPatterns {
		if entry.pattern.MatchString(s) {
			return entry.reason
		}
	}
	if match := upstreamError.FindStringSubmatch(s); match != nil {
		status, _ := strconv.Atoi(match[1])
		switch {
		case status == 401 || status == 403:
			return "upstream_unauthorized"
		case status == 429:
			return "upstream_rate_limited"
		case status >= 500:
			// 网关把上游拒绝的请求包成 5xx 时，重试不会好，不能说「暂时不可用」
			if rejectedBody.MatchString(s) {
				return "upstream_rejected"
			}
			return "upstream_unavailable"
		}
	}
	return s
}

// ErrorPart 是进入消息流的错误记录；没有正文就不记。
func ErrorPart(value any) *Part {
	reason := EngineErrorReason(value)
	if reason == "" {
		return nil
	}
	return &Part{Type: "error", Reason: reason, RawError: str(value)}
}

// ToolUseSummary 是一批工具完成后的小结；没有正文或没有工具就不展示。
func ToolUseSummary(data map[string]any) (summary string, toolCallIDs []string) {
	summary = text.Trim(str(data["summary"]))
	if ids, ok := data["tool_call_ids"].([]any); ok {
		for _, id := range ids {
			if s, ok := id.(string); ok && s != "" {
				toolCallIDs = append(toolCallIDs, s)
			}
		}
	}
	if summary == "" || len(toolCallIDs) == 0 {
		return "", nil
	}
	return summary, toolCallIDs
}
