package app

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var botID = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$")

func botString(p params, k string) string { s, _ := p[k].(string); return s }
func botNumber(p params, k string, d int) int {
	if n, ok := p[k].(float64); ok {
		return int(n)
	}
	return d
}
func (a *App) botRoot() (string, error) {
	if !filepath.IsAbs(a.opts.BotProjectRoot) {
		return "", errors.New("bot_project_root_unconfigured")
	}
	return filepath.EvalSymlinks(a.opts.BotProjectRoot)
}
func (a *App) botPathAllowed(path string) bool {
	base, e := a.botRoot()
	if e != nil {
		return false
	}
	p, e := filepath.EvalSymlinks(path)
	if e != nil {
		return false
	}
	rel, e := filepath.Rel(base, p)
	return e == nil && (rel == "." || filepath.IsLocal(rel))
}
func (a *App) botSession(id string) (*store.SessionInfo, error) {
	if !botID.MatchString(id) {
		return nil, jsonrpc.InvalidParams("invalid_session_id")
	}
	s, e := a.store.Get(id)
	if e != nil {
		return nil, e
	}
	if s == nil || (!(s.IsDefaultWorkspace != nil && *s.IsDefaultWorkspace) && !a.botPathAllowed(s.Cwd)) {
		return nil, denied()
	}
	return s, nil
}
func (a *App) botRead(name string, p params) (any, error) {
	limit := botNumber(p, "limit", 50)
	if name == "list_projects" {
		all, e := store.Projects(a.opts.ProfileDir)
		if e != nil {
			return nil, e
		}
		matches := []store.Project{}
		for _, v := range all {
			if a.botPathAllowed(v.Cwd) && strings.Contains(strings.ToLower(v.Name), strings.ToLower(botString(p, "name"))) {
				matches = append(matches, v)
			}
		}
		i := min(botNumber(p, "cursor", 0), len(matches))
		end := min(i+limit, len(matches))
		var next any
		if end < len(matches) {
			next = end
		}
		return map[string]any{"projects": matches[i:end], "next_cursor": next}, nil
	}
	sid := botString(p, "session_id")
	s, e := a.botSession(sid)
	if e != nil {
		return nil, e
	}
	count := float64(limit)
	page, e := a.store.Page(sid, store.PageOptions{Cursor: botString(p, "cursor"), Limit: &count, Direction: "older", StrictOlderLimit: true})
	if e != nil {
		return nil, e
	}
	msgs := []any{}
	for _, m := range page.Messages {
		if filter := botString(p, "turn_id"); filter != "" && filter != m.ExecutionID {
			continue
		}
		msgs = append(msgs, botHistoryMessage(m))
	}
	return map[string]any{"messages": msgs, "status": s.Status, "next_cursor": page.OlderCursor}, nil
}
func botHistoryMessage(m *store.Message) map[string]any {
	result := map[string]any{"message_id": m.ID, "turn_id": m.ExecutionID, "role": m.Role}
	var parts, failures []string
	for _, p := range m.Parts {
		switch p.Type {
		case "text":
			if p.Text != nil {
				parts = append(parts, *p.Text)
			}
		case "error":
			// 未分类的 Reason 可能就是上游诊断原文，只转达已知类别。
			msg := map[string]string{"engine_cancelled": "本轮已取消。", "engine_timeout": "本轮处理超时。", "engine_no_result": "本轮未生成回答。", "engine_internal": "引擎处理失败。", "session_running": "会话正在处理上一条消息。", "session_missing": "会话不存在。", "context_overflow": "输入超过模型的长度限制。", "tool_name_rejected": "模型不接受工具名称。", "upstream_unauthorized": "模型服务鉴权失败。", "upstream_rate_limited": "模型服务请求过于频繁。", "upstream_rejected": "模型服务拒绝了请求。", "upstream_unavailable": "模型服务暂时不可用。"}[p.Reason]
			if msg == "" {
				msg = "本轮处理失败。"
			}
			failures = append(failures, msg)
		}
	}
	result["text"] = strings.Join(parts, "\n")
	if len(failures) > 0 {
		result["errors"] = failures
	}
	return result
}
func (a *App) botWrite(ctx context.Context, tool string, p params, at *operation.Attempt, target device.Identity) (any, error) {
	sid := botString(p, "session_id")
	switch tool {
	case "create_project":
		name := strings.TrimSpace(botString(p, "name"))
		dir := botString(p, "directory")
		if dir == "" {
			dir = name
		}
		if name == "" || len([]rune(name)) > 80 || !filepath.IsLocal(dir) || dir == "." {
			return nil, jsonrpc.InvalidParams("invalid_project")
		}
		root, e := a.botRoot()
		if e != nil {
			return nil, e
		}
		r, e := os.OpenRoot(root)
		if e != nil {
			return nil, e
		}
		defer r.Close()
		if e = r.MkdirAll(dir, 0700); e != nil {
			return nil, e
		}
		cwd := filepath.Join(root, dir)
		if !a.botPathAllowed(cwd) {
			return nil, denied()
		}
		return store.CreateProject(a.opts.ProfileDir, name, cwd)
	case "update_session", "stop_session_turn", "send_session_message":
		s, e := a.botSession(sid)
		if e != nil {
			return nil, e
		}
		if tool == "update_session" {
			v := p["archived"].(bool)
			patch := store.StatePatch{"archivedAt": store.Delete}
			state := map[string]any{"archivedAt": nil}
			if v {
				stamp := s.ArchivedAt
				if stamp == "" {
					stamp = time.Now().UTC().Format(time.RFC3339Nano)
				}
				patch["archivedAt"] = stamp
				state["archivedAt"] = stamp
				patch["pinned"] = store.Delete
				state["pinned"] = false
			}
			seq, e := a.sessions.SetState(sid, patch, false)
			if e != nil {
				return nil, e
			}
			a.broadcast("_monkeyai/session/state", map[string]any{"sessionId": sid, "state": state, "finish": false, "eventSeq": seq})
			return map[string]any{"session_id": sid, "archived": v}, nil
		}
		if tool == "stop_session_turn" {
			id, e := operation.NormalizeID(botString(p, "turn_id"))
			if e != nil {
				return nil, e
			}
			result, e := a.sessions.CancelExecution(ctx, sid, id)
			if e != nil {
				return nil, e
			}
			status := "already_ended"
			if result.Matched {
				status = "stopping"
				if result.Stopped {
					status = "stopped"
				}
			}
			return map[string]any{"session_id": sid, "turn_id": id, "matched": result.Matched, "stopped": result.Stopped, "status": status}, nil
		}
	}
	msg := botString(p, "message")
	if strings.TrimSpace(msg) == "" {
		return nil, jsonrpc.InvalidParams("empty_message")
	}
	files, release, e := a.botAttachments(ctx, target, p)
	if e != nil {
		return nil, e
	}
	defer release()
	if tool == "create_session" {
		cwd := ""
		meta := map[string]any{}
		if project := botString(p, "project_id"); project != "" {
			all, e := store.Projects(a.opts.ProfileDir)
			if e != nil {
				return nil, e
			}
			for _, v := range all {
				if v.ID == project && a.botPathAllowed(v.Cwd) {
					cwd = v.Cwd
					break
				}
			}
			if cwd == "" {
				return nil, jsonrpc.ResourceNotFound(project)
			}
			meta["projectId"] = project
		}
		if mode := botString(p, "permission_mode"); mode != "" {
			if mode == "bypassPermissions" && a.opts.PermissionMode != mode {
				return nil, denied()
			}
			meta["mode"] = mode
		}
		if expert := botString(p, "expert_id"); expert != "" {
			meta["profile"] = expert
		}
		if model := botString(p, "model_id"); model != "" {
			if !a.models.HasChatModel(model) {
				return nil, jsonrpc.InvalidParams("model_unavailable")
			}
			meta["model"] = model
		}
		created, e := a.sessions.NewSessionForOperation(ctx, cwd, meta, nil, at.BindSession)
		if e != nil {
			return nil, e
		}
		sid, _ = created["sessionId"].(string)
	}
	if e := at.BindSession(sid); e != nil {
		return nil, e
	}
	receipt, e := a.sessions.StartBotTurn(ctx, sid, msg, files)
	if e != nil && tool == "create_session" {
		return map[string]any{"session_id": sid, "status": "submission_not_confirmed", "reason": e.Error()}, nil
	}
	return receipt, e
}
