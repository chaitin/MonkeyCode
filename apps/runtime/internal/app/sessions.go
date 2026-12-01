// [INPUT]: 依赖支持稳定消息定位的会话存储、客户端订阅、项目书签与工作区预览。
// [OUTPUT]: 注册含后台命令及子代理运行标记、当前专家身份、版本和卡片预览的会话列表及草稿查询；远程历史通过会话出站投影补齐文件身份。 独立设备另注册会话提醒只读查询。列表同步精简目标状态，供重连后的完成提醒判定。
// [POS]: App 的会话数据入口；会话订阅由 Registry 跟踪，文件预览先核对历史记录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// 会话的读路径：列表、历史分页、大纲、工具输出全文；项目与草稿。

func (a *App) registerSessionReads() {
	a.registerSessionReminders()
	a.sessionReadRoute("_monkeyai/session/state/get", func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := checkedParams("_monkeyai/session/state/get", raw)
		if err != nil {
			return nil, err
		}
		return a.sessions.StateDetails(ctx, p["sessionId"].(string))
	})
	a.sessionHTTPReader("_monkeyai/session/queue", func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := parseParams(raw)
		if err != nil {
			return nil, err
		}
		if p["action"] != "get" {
			return nil, denied()
		}
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		value, err := a.sessions.ReadQueue(id)
		if err != nil {
			return nil, err
		}
		return a.sessions.ClientQueue(ctx, id, value), nil
	})
	a.router.Handle("session/list", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		sessions := []any{}
		listed := a.store.List()
		var scheduled map[string]schedule.SessionPlan
		if a.schedulesReady() && a.scheduleClient(conn) {
			available := make(map[string]bool, len(listed))
			for _, s := range listed {
				available[s.ID] = true
			}
			var err error
			scheduled, err = a.schedules.SessionPlans(available)
			if err != nil {
				a.log("无法读取定时会话归属：" + err.Error())
			}
		}
		for _, s := range listed {
			meta := map[string]any{"status": s.Status, "createdAt": s.CreatedAt, "agentsRunning": s.AgentsRunning, "processesRunning": s.ProcessesRunning, "expertId": s.ExpertID, "configurationRevision": s.ConfigurationRevision}
			meta["goalSummary"] = s.GoalSummary
			if plan, ok := scheduled[s.ID]; ok {
				meta["scheduledSession"] = true
				meta["previousScheduleSession"] = !plan.Latest
				if plan.Run != "" {
					meta["schedulePlanId"] = plan.ID
					meta["scheduleRunId"] = plan.Run
				}
			}
			if s.ReadAt != "" {
				// 其他端看过这一轮的时间；客户端据此抑制未读，不需要认识是谁读的。
				meta["readAt"] = s.ReadAt
			}
			if kind := a.sessions.PendingKind(s.ID); kind != "" {
				/*
					等你确认：列表页据此标注，冷启动也不用先订阅一遍才知道。
					只给种类，不给正文——摘要是广播给所有端的。
				*/
				meta["pendingInteraction"] = kind
			}
			if s.ProjectID != "" {
				meta["projectId"] = s.ProjectID
			}
			if s.IsDefaultWorkspace != nil && *s.IsDefaultWorkspace {
				meta["isDefaultWorkspace"] = true
			}
			if s.TitleSource != "" {
				meta["titleSource"] = s.TitleSource
			}
			if s.Pinned {
				meta["pinned"] = true
			}
			if s.ArchivedAt != "" {
				meta["archivedAt"] = s.ArchivedAt
			}
			if s.Parent != nil {
				meta["parent"] = s.Parent
			}
			if s.Agent != nil {
				meta["agent"] = s.Agent
			}
			if s.Capabilities != nil {
				meta["capabilities"] = *s.Capabilities
			}
			if s.Card != nil {
				meta["card"] = s.Card
			}
			var title any
			if s.Title != nil {
				title = *s.Title
			}
			sessions = append(sessions, map[string]any{"sessionId": s.ID, "cwd": s.Cwd, "title": title, "updatedAt": s.UpdatedAt, "_meta": meta})
		}
		return map[string]any{"sessions": sessions}, nil
	})
	a.sessionReadRoute("_monkeyai/session/messages", func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := parseParams(raw)
		if err != nil {
			return nil, err
		}
		sessionID, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		limit, err := p.optionalNumber("limit")
		if err != nil {
			return nil, err
		}
		cursor, err := p.optionalString("cursor")
		if err != nil {
			return nil, err
		}
		direction, err := p.optionalString("direction")
		if err != nil {
			return nil, err
		}
		messageID, err := p.optionalString("messageId")
		if err != nil {
			return nil, err
		}
		meta, _ := p["_meta"].(map[string]any)
		reading, _ := meta["reading"].(string)
		options := store.PageOptions{Limit: limit}
		if (reading == "open" || reading == "tail") && cursor == nil && messageID == nil {
			options.RecentTurns = 2
		}
		if messageID != nil {
			options.MessageID = *messageID
		}
		if cursor != nil {
			options.Cursor = *cursor
		}
		if direction != nil {
			if *direction != "older" && *direction != "newer" {
				return nil, jsonrpc.InvalidParams("invalid_direction")
			}
			options.Direction = *direction
		}
		var page *store.HistoryPage
		if reading == "open" && cursor == nil && messageID == nil && direction == nil {
			var preview bool
			page, preview, err = a.store.OpeningPage(sessionID, options)
			if preview {
				return openingPreview(page), nil
			}
		} else {
			info, e := a.store.Get(sessionID)
			if e != nil {
				return nil, e
			}
			if info != nil {
				page, err = a.store.Page(sessionID, options)
			}
		}
		if err != nil {
			return nil, err
		}
		if page == nil {
			return nil, jsonrpc.ResourceNotFound(sessionID)
		}
		switch reading {
		case "open", "tail", "page", "steps":
			return readingHistory(ctx, page, reading, options.MessageID, meta["expanded"])
		}
		return session.ClientHistory(ctx, page), nil
	})
	a.router.Handle("_monkeyai/session/outline", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		p, err := parseParams(raw)
		if err != nil {
			return nil, err
		}
		sessionID, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		info, err := a.store.Get(sessionID)
		if err != nil {
			return nil, err
		}
		if info == nil {
			return nil, jsonrpc.ResourceNotFound(sessionID)
		}
		return a.store.Outline(sessionID)
	})
	a.sessionReadRoute("_monkeyai/session/tool_output", func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := parseParams(raw)
		if err != nil {
			return nil, err
		}
		sessionID, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		toolCallID, err := p.requireString("toolCallId")
		if err != nil {
			return nil, err
		}
		info, err := a.store.Get(sessionID)
		if err != nil {
			return nil, err
		}
		if info == nil {
			return nil, jsonrpc.ResourceNotFound(sessionID)
		}
		tool, err := a.store.ToolCall(sessionID, toolCallID)
		if err != nil {
			return nil, err
		}
		if tool == nil {
			return nil, jsonrpc.ResourceNotFound(toolCallID)
		}
		output := ""
		if tool.Output != nil {
			output = *tool.Output
		}
		result := map[string]any{"output": output, "length": text.CodePointLength(output)}
		meta, _ := p["_meta"].(map[string]any)
		if meta["reading"] == "detail" {
			result["hasOutput"] = tool.Output != nil
			if tool.Input != nil {
				result["input"] = tool.Input
			}
		}
		return result, nil
	})
	a.router.Handle("_monkeyai/projects/list", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		if _, err := parseParams(raw); err != nil {
			return nil, err
		}
		return store.Projects(a.opts.ProfileDir)
	})
	// 预览会话改动过的文件：路径授权是"它在会话的改动列表里"
	a.withParams("_monkeyai/session/files/preview", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		path := p["path"].(string)
		if path == "" {
			return nil, errors.New("Invalid file preview request")
		}
		toolCallID, _ := p["toolCallId"].(string)
		messageID, _ := p["messageId"].(string)
		tool, err := a.store.FileTool(p["sessionId"].(string), path, toolCallID, messageID)
		if err != nil {
			return nil, err
		}
		if p["metadataOnly"] == true {
			return map[string]any{"path": path, "kind": "unavailable", "tool": tool}, nil
		}
		preview, err := workspace.PreviewFile(path)
		if err != nil {
			return nil, err
		}
		out := toMap(preview)
		out["tool"] = tool
		return out, nil
	})
	// 存储抛出的原因码放进错误的结构化字段，界面按它显示具体提示
	projectRequest := func(run func() (any, error)) (any, error) {
		result, err := run()
		if err != nil && store.ProjectErrors[err.Error()] {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		return result, err
	}
	a.withParams("_monkeyai/projects/create", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return projectRequest(func() (any, error) { return store.CreateProject(a.opts.ProfileDir, p["name"], p["cwd"]) })
	})
	a.withParams("_monkeyai/projects/update", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return projectRequest(func() (any, error) { return store.UpdateProject(a.opts.ProfileDir, p) })
	})
	a.withParams("_monkeyai/projects/move", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		beforeID, _ := p["beforeId"].(string)
		return projectRequest(func() (any, error) {
			return store.MoveProject(a.opts.ProfileDir, p["id"].(string), beforeID, p["beforeId"] == nil)
		})
	})
	a.withParams("_monkeyai/projects/remove", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return projectRequest(func() (any, error) { return store.RemoveProject(a.opts.ProfileDir, p["id"].(string)) })
	})
	a.router.Handle("_monkeyai/drafts", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		if _, err := parseParams(raw); err != nil {
			return nil, err
		}
		book, err := store.Drafts(a.opts.ProfileDir)
		if err != nil {
			return nil, err
		}
		return a.clientDrafts(ctx, book), nil
	})
}
