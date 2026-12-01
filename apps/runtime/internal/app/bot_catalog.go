package app

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"sort"
)

type botField struct {
	typ, desc string
	required  bool
}
type botTool struct {
	name, desc string
	fields     map[string]botField
	write      bool
}

var botTools = []botTool{
	{"list_projects", "列出或按名称查找已授权的项目。", map[string]botField{"name": {"string", "名称筛选", false}, "cursor": {"integer", "从零开始的位置", false}, "limit": {"integer", "每页数量，1 至 100", false}}, false},
	{"create_project", "在已授权的项目根目录内创建项目。", map[string]botField{"name": {"string", "项目名", true}, "directory": {"string", "已授权根目录内的相对目录", false}}, true},
	{"create_session", "创建会话并提交首条消息。", map[string]botField{"message": {"string", "首条消息正文", true}, "project_id": {"string", "所属项目", false}, "expert_id": {"string", "首问专家", false}, "model_id": {"string", "首问模型", false}, "permission_mode": {"string", "会话权限模式", false}, "attachments": {"array", "已上传文件或已授权设备文件引用", false}}, true},
	{"send_session_message", "在已有会话开始新一轮，忙时拒绝，不排队。", map[string]botField{"session_id": {"string", "会话 ID", true}, "message": {"string", "追问正文", true}, "attachments": {"array", "附件列表", false}}, true},
	{"list_session_messages", "分页读取该会话的文字消息。", map[string]botField{"session_id": {"string", "会话 ID", true}, "turn_id": {"string", "历史轮次标识筛选", false}, "cursor": {"string", "上一页返回的位置", false}, "limit": {"integer", "每页数量，1 至 100", false}}, false},
	{"update_session", "归档或恢复会话，不停止执行。", map[string]botField{"session_id": {"string", "会话 ID", true}, "archived": {"boolean", "是否归档", true}}, true},
	{"stop_session_turn", "仅停止指定执行轮次。", map[string]botField{"session_id": {"string", "会话 ID", true}, "turn_id": {"string", "发送回执的执行 ID", true}}, true},
}

func (t botTool) schema() map[string]any {
	p := map[string]any{}
	req := []string{}
	for k, f := range t.fields {
		v := map[string]any{"type": f.typ, "description": f.desc}
		if k == "permission_mode" {
			v["enum"] = []string{"auto", "default", "plan", "bypassPermissions"}
		}
		if f.typ == "array" {
			v["maxItems"] = 32
			v["items"] = map[string]any{"type": "object", "required": []string{"name"}, "additionalProperties": false, "properties": map[string]any{"name": map[string]string{"type": "string"}, "uploadId": map[string]string{"type": "string"}, "fileRef": map[string]string{"type": "object"}}, "oneOf": []any{map[string]any{"required": []string{"uploadId"}}, map[string]any{"required": []string{"fileRef"}}}}
		}
		p[k] = v
		if f.required {
			req = append(req, k)
		}
	}
	sort.Strings(req)
	return map[string]any{"name": t.name, "description": t.desc, "inputSchema": map[string]any{"type": "object", "properties": p, "required": req, "additionalProperties": false}}
}
func (t botTool) validate(p params) error {
	for k := range p {
		if _, ok := t.fields[k]; !ok {
			return jsonrpc.InvalidParams("unknown_" + k)
		}
	}
	for k, f := range t.fields {
		v, ok := p[k]
		if !ok && !f.required {
			continue
		}
		valid := false
		switch f.typ {
		case "string":
			s, ok := v.(string)
			valid = ok && len(s) > 0
		case "array":
			ls, ok := v.([]any)
			valid = ok && len(ls) <= 32
		case "integer":
			n, ok := v.(float64)
			valid = ok && n >= 0 && n <= 2147483647 && float64(int(n)) == n && (k != "limit" || (n >= 1 && n <= 100))
		case "boolean":
			_, valid = v.(bool)
		}
		if !valid {
			return jsonrpc.InvalidParams("invalid_" + k)
		}
	}
	return nil
}
