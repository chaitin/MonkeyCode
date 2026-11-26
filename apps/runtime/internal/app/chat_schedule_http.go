package app

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"io"
	"net/http"
	"strings"
)

func newScheduleKey() string { return rand.Text() }
func (a *App) scheduleToken(sid string, adaptive bool) string {
	mac := hmac.New(sha256.New, []byte(a.scheduleKey))
	fmt.Fprintf(mac, "%d:%t:%s", a.logoutEpoch.Load(), adaptive, sid)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
func (a *App) sessionScheduleTools(sid string, adaptive bool) *engine.MCPServer {
	if a.scheduleKey == "" || sid == "" {
		return nil
	}
	f, err := a.requireFiles()
	if err != nil {
		return nil
	}
	states := map[string]bool{}
	for _, tool := range chatToolCatalog(adaptive) {
		states[tool.Name] = true
	}
	headers := map[string]string{"Authorization": "Bearer " + a.scheduleToken(sid, adaptive), "X-MonkeyAI-Session-Id": sid}
	if adaptive {
		headers["X-Schedule-Adaptive"] = "1"
	}
	return &engine.MCPServer{Name: "desktop_schedules", DisplayName: "定时任务", Description: "在当前设备保存定时任务，也显示在定时任务页面。", Transport: "streamable-http", URL: f.base + "/schedules/mcp", Headers: headers, ToolStates: states}
}

type scheduleTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func chatToolCatalog(adaptive bool) []scheduleTool {
	field := func(kind string) map[string]string { return map[string]string{"type": kind} }
	tool := func(name, desc string, required []string, fields map[string]string) scheduleTool {
		props := map[string]any{}
		for k, v := range fields {
			props[k] = field(v)
		}
		schema := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
		if len(required) > 0 {
			schema["required"] = required
		}
		return scheduleTool{name, desc, schema}
	}
	if adaptive {
		return []scheduleTool{tool("ScheduleWakeup", "仅为本轮自动跟进续约一次（delay_seconds 为 60 至 3600），或用 stop=true 结束。", nil, map[string]string{"delay_seconds": "integer", "stop": "boolean"})}
	}
	return []scheduleTool{
		tool("CronCreate", "创建固定或一次性定时任务。先读取执行设备当前时间；cron 为五段，zone 为执行时间所在的 IANA 时区。默认回到原聊天；仅用户明确要求时传 new_chat=true。原聊天的循环任务默认保留七天；用户明确要求长期重复时设 ongoing=true。以返回的 next_run_at 为准。", []string{"prompt", "cron", "zone", "recurring"}, map[string]string{"ongoing": "boolean", "prompt": "string", "name": "string", "cron": "string", "zone": "string", "recurring": "boolean", "new_chat": "boolean"}),
		tool("CronList", "查询当前聊天创建的任务、ID、修订号和下次时间。", nil, nil),
		tool("CronUpdate", "修改同一任务，带上查询到的 id 和 revision，不要删除重建。修改 cron 时同时指定 recurring。", []string{"id", "revision"}, map[string]string{"ongoing": "boolean", "id": "string", "revision": "integer", "prompt": "string", "name": "string", "cron": "string", "recurring": "boolean", "zone": "string", "enabled": "boolean"}),
		tool("CronDelete", "取消当前聊天创建的任务。使用查询到的 id 和 revision。", []string{"id", "revision"}, map[string]string{"id": "string", "revision": "integer"}),
		tool("ScheduleWakeup", "首次检查后创建回到当前聊天的自动跟进；delay_seconds 为 60 至 3600。", []string{"prompt", "delay_seconds"}, map[string]string{"prompt": "string", "delay_seconds": "integer"}),
	}
}
func (a *App) ScheduleHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	sid := r.Header.Get("X-MonkeyAI-Session-Id")
	adaptive := r.Header.Get("X-Schedule-Adaptive") == "1"
	if a.scheduleKey == "" || sid == "" || !a.schedulesReady() || !hmac.Equal([]byte(r.Header.Get("Authorization")), []byte("Bearer "+a.scheduleToken(sid, adaptive))) {
		http.Error(w, "schedule_scope_unavailable", http.StatusUnauthorized)
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		JSONRPC string
		ID      json.RawMessage
		Method  string
		Params  struct {
			Name            string
			Arguments       json.RawMessage
			ProtocolVersion string
		}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 128<<10))
	if err != nil || json.Unmarshal(body, &req) != nil || req.JSONRPC != "2.0" {
		http.Error(w, "invalid_request", 400)
		return
	}
	if len(req.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	reply := map[string]any{"jsonrpc": "2.0", "id": req.ID}
	var result any
	switch req.Method {
	case "initialize":
		result = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]string{"name": "desktop_schedules", "version": "1"}}
	case "ping":
		result = map[string]any{}
	case "tools/list":
		result = map[string]any{"tools": chatToolCatalog(adaptive)}
	case "tools/call":
		mode, run, unattended, ok := a.sessions.ScheduleCaller(sid)
		var value any
		if !ok || unattended != adaptive || adaptive && (run == "" || req.Params.Name != "ScheduleWakeup") || mode == "plan" && req.Params.Name != "CronList" {
			err = fmt.Errorf("当前轮次不能操作此定时任务")
		} else {
			var input chatScheduleInput
			raw := req.Params.Arguments
			if len(raw) == 0 {
				raw = json.RawMessage("{}")
			}
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.DisallowUnknownFields()
			err = dec.Decode(&input)
			if err == nil {
				err = validateToolArgs(adaptive, req.Params.Name, raw)
			}
			if err == nil {
				value, err = a.chatSchedule(sid, mode, run, req.Params.Name, input)
			}
		}
		data, _ := json.Marshal(value)
		message := string(data)
		if err != nil {
			message = err.Error()
		}
		result = map[string]any{"isError": err != nil, "content": []any{map[string]string{"type": "text", "text": message}}}
	default:
		reply["error"] = map[string]any{"code": -32601, "message": "method_not_found"}
	}
	if result != nil {
		reply["result"] = result
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(reply)
}
func validateToolArgs(adaptive bool, name string, raw json.RawMessage) error {
	var args map[string]json.RawMessage
	if json.Unmarshal(raw, &args) != nil || args == nil {
		return fmt.Errorf("参数必须是对象")
	}
	for _, t := range chatToolCatalog(adaptive) {
		if t.Name != name {
			continue
		}
		props := t.InputSchema["properties"].(map[string]any)
		for k, v := range args {
			if _, ok := props[k]; !ok || strings.TrimSpace(string(v)) == "null" {
				return fmt.Errorf("无效参数：%s", k)
			}
		}
		required, _ := t.InputSchema["required"].([]string)
		for _, k := range required {
			if _, ok := args[k]; !ok {
				return fmt.Errorf("缺少参数：%s", k)
			}
		}
		return nil
	}
	return fmt.Errorf("未知定时工具")
}
