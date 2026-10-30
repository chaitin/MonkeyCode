/**
 * [INPUT]: 依赖原始引擎事件、开轮服务归属与封存前确认的工具身份。
 * [OUTPUT]: 提供确定性的轮次统计聚合；从开启本轮的输入事件提取去掉 NUL 与附件行并截断的正文。
 * [POS]: 事件日志到统计报告的转换器；正文只在本机解析。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package reporting

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	txt "github.com/chaitin/MonkeyAI/runtime/internal/text"
)

type terminal struct {
	EndOffset     *int64        `json:"end_offset,omitempty"`
	At            string        `json:"at"`
	Reason        string        `json:"reason"`
	ErrorCode     string        `json:"error_code,omitempty"`
	Usage         *engine.Usage `json:"usage,omitempty"`
	SubagentUsage *engine.Usage `json:"subagent_usage,omitempty"`
	ContextUsed   *int64        `json:"context_used,omitempty"`
	ContextWindow *int64        `json:"context_window,omitempty"`
}

func termination(info *engine.TurnStopped, at string) *terminal {
	return &terminal{At: at, Reason: info.StopReason, ErrorCode: safeCode(info.Error), Usage: info.Usage, SubagentUsage: info.SubagentUsage, ContextUsed: info.ContextUsed, ContextWindow: info.ContextWindow}
}
func readEvents(ctx context.Context, path string, offset int64, endOffset *int64, visit func(store.Event) error) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err = file.Seek(offset, io.SeekStart); err != nil {
		return err
	}
	var source io.Reader = file
	if endOffset != nil {
		if *endOffset < offset {
			return errors.New("reporting_invalid_event_range")
		}
		source = io.LimitReader(file, *endOffset-offset)
	}
	reader := bufio.NewReader(source)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		line, err := reader.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			return nil
		} // 忽略崩溃留下的最后一条不完整记录。
		if err != nil {
			return err
		}
		var event store.Event
		if err = json.Unmarshal(line, &event); err != nil {
			return errors.New("reporting_invalid_event_log")
		}
		if err = visit(event); err != nil {
			return err
		}
	}
}
func text(v any) string           { s, _ := v.(string); return s }
func object(v any) map[string]any { m, _ := v.(map[string]any); return m }

// openingInput 先去掉服务端拒绝的 NUL，再剥离附件行，只保留前 maxInputTextChars 个码点，并标记是否截断。
// NUL 必须在剥离之前去掉：落在附件行里的 NUL 会让该行识别失败，上传路径随正文泄露。
func openingInput(message, cwd string) (string, bool) {
	value := store.PromptText(strings.ReplaceAll(message, "\x00", ""), cwd)
	if txt.CodePointLength(value) <= maxInputTextChars {
		return value, false
	}
	return txt.TruncateCodePoints(value, maxInputTextChars), true
}
func skillFor(resources map[string]Resource, name, trigger string, ok bool) Skill {
	result := Skill{Trigger: trigger, OK: false, Reason: "unresolved"}
	seen := map[string]Resource{}
	for _, r := range resources {
		if r.Kind == "skill" && value(r.Name) == name && !strings.HasPrefix(r.ID, "builtin:") {
			seen[r.ID] = r
		}
	}
	if len(seen) > 1 {
		result.Reason = "ambiguous"
		return result
	}
	for _, r := range seen {
		return Skill{ID: r.ID, Name: value(r.Name), Origin: value(r.Source), Version: value(r.Version), Digest: value(r.Digest), Trigger: trigger, OK: ok}
	}
	return result
}
func classify(name string, resources map[string]Resource) Tool {
	tool := Tool{Category: "builtin", Name: name}
	switch name {
	case "Skill", "SkillSearch":
		tool.Category = "skill"
	case "Workflow":
		tool.Category = "workflow"
	case "Agent":
		tool.Category = "agent"
	}
	if r, ok := resources["tool/"+name]; ok && tool.Category != "skill" {
		tool.ResourceID = r.ID
		tool.Origin = value(r.Source)
		tool.Version = value(r.Version)
	}
	if strings.HasPrefix(name, "mcp__") {
		parts := strings.SplitN(strings.TrimPrefix(name, "mcp__"), "__", 2)
		tool.Category = "local_mcp"
		// 服务归属在开轮时固定，工具名还可由本轮发现补充；不能采用模型临时拼出的资源名。
		tool.Name = "mcp"
		if len(parts) == 2 {
			if r, ok := resources["mcp/"+parts[0]]; ok {
				tool.Category = r.Kind
				tool.ResourceID = r.ID
				tool.Origin = value(r.Source)
				tool.Version = value(r.Version)
				if _, known := resources["mcp-tool/"+parts[0]+"/"+parts[1]]; known {
					tool.Target = parts[1]
				}
			}
		}
	}
	if tool.Category == "builtin" {
		if _, known := resources["tool/"+name]; !known {
			tool.Name = "unknown"
		}
	}
	return tool
}

// collect 只读取冻结上下文和指定事件范围，不使用当前资源目录。
func collect(path string, p *pending, finished *terminal, recovered bool, cwd string) (Turn, error) {
	return collectContext(context.Background(), path, p, finished, recovered, cwd)
}
func collectContext(ctx context.Context, path string, p *pending, finished *terminal, recovered bool, cwd string) (Turn, error) {
	out := p.Turn
	out.Recovered = recovered
	out.Tools = []Tool{}
	out.Skills = []Skill{}
	calls := map[string]*store.ToolCall{}
	permissions := map[string]bool{}
	decisions := map[string]bool{}
	lastAt := out.StartedAt
	native := finished
	if native != nil && native.At == "" {
		native = nil
	}
	commandApplied := false
	captured := false
	var boundary *int64
	if finished != nil {
		boundary = finished.EndOffset
	}
	err := readEvents(ctx, path, p.Offset, boundary, func(event store.Event) error {
		var message store.EngineMessage
		if err := json.Unmarshal(event.Message, &message); err != nil {
			return errors.New("reporting_invalid_engine_message")
		}
		params := message.Params
		method := message.Method
		if method == "" {
			method = event.RequestMethod
		}
		lastAt = event.At
		switch method {
		case "session/sendMessage":
			if event.Direction == "out" {
				out.InputSeq = event.Seq
				// 开启本轮的输入：用户输入或一次性 Agent 收到的提示词，去掉附件行后截断。
				out.Input.Text, out.Input.TextTruncated = openingInput(text(params["message"]), cwd)
				captured = true
			}
			if event.Direction == "in" && message.Error == nil {
				commandApplied = true
			}
		case "permission/request":
			permissions[text(params["request_id"])] = true
		case "permission/respond":
			if event.Direction == "out" {
				id := text(params["request_id"])
				if approved, ok := params["approved"].(bool); ok {
					decisions[id] = approved
				}
			}
		case "turn/stopped":
			data, _ := json.Marshal(params)
			var stop struct {
				Reason        string        `json:"stop_reason"`
				Error         string        `json:"error"`
				Usage         *engine.Usage `json:"usage"`
				SubagentUsage *engine.Usage `json:"subagent_usage"`
				Used          *int64        `json:"context_used"`
				Window        *int64        `json:"context_window"`
			}
			if err := json.Unmarshal(data, &stop); err != nil {
				return err
			}
			native = &terminal{At: event.At, Reason: stop.Reason, ErrorCode: safeCode(stop.Error), Usage: stop.Usage, SubagentUsage: stop.SubagentUsage, ContextUsed: stop.Used, ContextWindow: stop.Window}
		case "event/stream":
			data := object(params["data"])
			switch text(params["type"]) {
			case "user_message":
				if text(data["source"]) == "steer" {
					out.Input.Steers++
				} else {
					commandApplied = true
					// 引擎内部子代理、通知与定时轮次没有 sendMessage，取首条 user_message 作为开启输入。
					if !captured {
						out.Input.Text, out.Input.TextTruncated = openingInput(text(data["message"]), cwd)
						captured = true
					}
				}
			case "compaction":
				if kind := text(data["kind"]); kind != "micro" && kind != "tool_result_summary" {
					out.Compactions++
				}
			case "tool_call", "tool_result", "agent_result":
				id := text(params["tool_call_id"])
				if id == "" {
					id = text(data["id"])
				}
				if id == "" {
					out.Truncated = true
					break
				}
				tool := calls[id]
				if tool == nil {
					tool = &store.ToolCall{ID: id, Name: text(data["name"]), StartedAt: millis(event.At), Status: "in_progress"}
					calls[id] = tool
				}
				if name := text(data["name"]); name != "" {
					tool.Name = name
				}
				if input, ok := data["input"]; ok {
					tool.Input, _ = json.Marshal(input)
				}
				if text(params["type"]) != "tool_call" {
					failed, _ := data["is_error"].(bool)
					failed = failed || text(data["status"]) == "error"
					tool.IsError = &failed
					tool.Status = "completed"
					if failed {
						tool.Status = "failed"
					}
					end := millis(event.At)
					tool.EndedAt = &end
					output := text(data["content"])
					tool.Output = &output
				}
			}
		}
		return nil
	})
	if err != nil {
		return out, err
	}
	if native == nil {
		native = &terminal{At: lastAt, Reason: "interrupted"}
	}
	out.EndedAt = native.At
	if before(out.EndedAt, out.StartedAt) {
		out.EndedAt = out.StartedAt
	}
	out.StopReason = native.Reason
	switch out.StopReason {
	case "complete", "interrupted", "error", "max_turns", "output_limit", "unknown":
	default:
		out.StopReason = "unknown"
	}
	out.ErrorCode = native.ErrorCode
	out.Usage = native.Usage
	out.SubagentUsage = native.SubagentUsage
	out.ContextUsed = native.ContextUsed
	out.ContextWindow = native.ContextWindow
	out.Permissions.Asked = len(permissions)
	for id, allow := range decisions {
		if permissions[id] {
			if allow {
				out.Permissions.Allowed++
			} else {
				out.Permissions.Denied++
			}
		}
	}
	if p.Command != nil && commandApplied {
		out.Skills = append(out.Skills, *p.Command)
	}
	groups := map[string]*Tool{}
	files := map[string]string{}
	ids := make([]string, 0, len(calls))
	for id := range calls {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool {
		a, b := calls[ids[i]], calls[ids[j]]
		if a.StartedAt == b.StartedAt {
			return ids[i] < ids[j]
		}
		return a.StartedAt < b.StartedAt
	})
	for _, id := range ids {
		call := calls[id]
		tool := classify(call.Name, p.Resources)
		keyBytes, _ := json.Marshal(tool)
		key := string(keyBytes)
		group := groups[key]
		if group == nil {
			group = &tool
			groups[key] = group
		}
		group.Calls++
		if call.Status == "failed" {
			group.Failed++
		}
		if call.EndedAt != nil && *call.EndedAt >= call.StartedAt {
			group.Duration += *call.EndedAt - call.StartedAt
		}
		if call.EndedAt == nil {
			out.Truncated = true
		}
		for _, file := range store.SuccessfulFileChanges(call, cwd) {
			files[file.Path] = file.Operation
		}
		if call.Output == nil {
			continue
		}
		if call.Name == "Skill" || call.Name == "Workflow" {
			var input map[string]any
			_ = json.Unmarshal(call.Input, &input)
			trigger := "model"
			if call.Name == "Workflow" {
				if text(input["action"]) != "complete_step" {
					continue
				}
				trigger = "workflow"
			}
			names := []string{}
			for _, line := range strings.Split(*call.Output, "\n") {
				if strings.HasPrefix(line, "# Skill: ") {
					names = append(names, strings.TrimSpace(strings.TrimPrefix(line, "# Skill: ")))
					if trigger == "model" {
						break
					}
				}
			}
			if len(names) == 0 && trigger == "model" {
				names = append(names, text(input["skill"]))
			}
			for _, name := range names {
				out.Skills = append(out.Skills, skillFor(p.Resources, name, trigger, call.Status == "completed" && !strings.HasPrefix(*call.Output, "Skill not found")))
			}
		}
	}
	keys := make([]string, 0, len(groups))
	for key := range groups {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		out.Tools = append(out.Tools, *groups[key])
	}
	if len(out.Tools) > maxToolsPerTurn {
		out.Tools = out.Tools[:maxToolsPerTurn]
		out.Truncated = true
	}
	if len(out.Skills) > maxSkillsPerTurn {
		out.Skills = out.Skills[:maxSkillsPerTurn]
		out.Truncated = true
	}
	for _, op := range files {
		switch op {
		case "created":
			out.Files.Created++
		case "updated":
			out.Files.Updated++
		case "deleted":
			out.Files.Deleted++
		}
	}
	return out, nil
}
func millis(s string) int64 { t, _ := time.Parse(time.RFC3339Nano, s); return t.UnixMilli() }

func before(left, right string) bool {
	a, errA := time.Parse(time.RFC3339Nano, left)
	b, errB := time.Parse(time.RFC3339Nano, right)
	return errA == nil && errB == nil && a.Before(b)
}
