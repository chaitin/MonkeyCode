package app

import (
	"context"
	"encoding/json"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 会话的读路径：列表、历史分页、大纲、工具输出全文；项目与草稿。

func (a *App) registerSessionReads() {
	a.router.Handle("session/list", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		sessions := []any{}
		for _, s := range a.store.List() {
			meta := map[string]any{"status": s.Status, "createdAt": s.CreatedAt}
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
			var title any
			if s.Title != nil {
				title = *s.Title
			}
			sessions = append(sessions, map[string]any{"sessionId": s.ID, "cwd": s.Cwd, "title": title, "updatedAt": s.UpdatedAt, "_meta": meta})
		}
		return map[string]any{"sessions": sessions}, nil
	})
	a.router.Handle("_monkeyai/session/messages", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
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
		info, err := a.store.Get(sessionID)
		if err != nil {
			return nil, err
		}
		if info == nil {
			return nil, jsonrpc.ResourceNotFound(sessionID)
		}
		options := store.PageOptions{Limit: limit}
		if cursor != nil {
			options.Cursor = *cursor
		}
		if direction != nil {
			if *direction != "older" && *direction != "newer" {
				return nil, jsonrpc.InvalidParams("invalid_direction")
			}
			options.Direction = *direction
		}
		return a.store.Page(sessionID, options)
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
	a.router.Handle("_monkeyai/session/tool_output", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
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
		return map[string]any{"output": output, "length": text.CodePointLength(output)}, nil
	})
	a.router.Handle("_monkeyai/projects/list", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		if _, err := parseParams(raw); err != nil {
			return nil, err
		}
		return store.Projects(a.opts.ProfileDir)
	})
	a.router.Handle("_monkeyai/drafts", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		if _, err := parseParams(raw); err != nil {
			return nil, err
		}
		return store.Drafts(a.opts.ProfileDir)
	})
}
