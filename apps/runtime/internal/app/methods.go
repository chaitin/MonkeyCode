/**
 * [INPUT]: 依赖协议方法表与运行时子系统。
 * [OUTPUT]: 提供ACP 初始化、配置和宿主请求路由，包括容器输入的独立标题生成。
 * [POS]: 对客户端暴露经过校验的运行时能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

type handler = func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error)

// withParams 先按方法表校验形状，再交给处理函数。
func (a *App) withParams(method string, run func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error)) {
	a.router.Handle(method, func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		p, err := parseParams(raw)
		if err != nil {
			return nil, err
		}
		if err := validateShape(method, p); err != nil {
			return nil, err
		}
		return run(ctx, conn, p)
	})
}

func (a *App) requireSession(id string) error {
	info, err := a.store.Get(id)
	if err != nil {
		return err
	}
	if info == nil {
		return jsonrpc.ResourceNotFound(id)
	}
	return nil
}

func (a *App) registerMethods() {
	a.registerACP()
	a.registerSessionReads()
	a.registerSessionWrites()
	a.registerWorkspace()
	a.registerConfig()
	a.registerResources()
}

type initializeParams struct {
	ProtocolVersion    int `json:"protocolVersion"`
	ClientCapabilities struct {
		Meta struct {
			Role             string `json:"role"`
			MessageSnapshots bool   `json:"messageSnapshots"`
		} `json:"_meta"`
	} `json:"clientCapabilities"`
}

func (a *App) registerACP() {
	a.router.Handle("initialize", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		var p initializeParams
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &p); err != nil {
				return nil, jsonrpc.InvalidParams("params_object_required")
			}
		}
		a.clients.SetSnapshots(conn, p.ClientCapabilities.Meta.MessageSnapshots)
		capability := p.ClientCapabilities.Meta.Role == "capability"
		// 能力进程的身份只认不带 Origin 的本机连接：页面拿着连接 token 也不能自称能力进程去要网关密钥、动凭据
		if capability && a.clients.IsPage(conn) {
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_role_not_allowed"})
		}
		a.clients.SetCapability(conn, capability)
		return map[string]any{
			"protocolVersion": ProtocolVersion,
			"agentCapabilities": map[string]any{
				"loadSession":         true,
				"promptCapabilities":  map[string]any{"image": false, "embeddedContext": true},
				"sessionCapabilities": map[string]any{"list": map[string]any{}, "delete": map[string]any{}, "close": map[string]any{}},
				// 在线能力：界面据此决定显示哪些入口
				"_meta": map[string]any{"capabilities": a.capabilityMeta()},
			},
			"agentInfo": map[string]any{"name": "monkeyai-runtime", "version": Version},
		}, nil
	})
	a.router.Handle("authenticate", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		return map[string]any{}, nil
	})
	a.withParams("session/new", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		cwd, _ := p["cwd"].(string)
		var meta map[string]any
		if value, ok := p["_meta"].(map[string]any); ok {
			meta = value
		}
		return a.sessions.NewSession(ctx, cwd, meta, conn)
	})
	a.withParams("session/load", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		return a.sessions.LoadSession(ctx, id, conn)
	})
	a.withParams("session/prompt", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		var blocks []map[string]any
		if list, ok := p["prompt"].([]any); ok {
			for _, item := range list {
				if block, ok := item.(map[string]any); ok {
					blocks = append(blocks, block)
				}
			}
		}
		return a.sessions.Prompt(ctx, id, blocks, conn)
	})
	a.withParams("session/cancel", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		return nil, a.sessions.Cancel(ctx, id)
	})
	a.withParams("session/set_mode", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		mode, err := p.requireString("modeId")
		if err != nil {
			return nil, err
		}
		if err := a.sessions.SetMode(ctx, id, mode, conn); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})
	a.withParams("session/close", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		if err := a.sessions.CloseSession(ctx, id); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})
	a.withParams("session/delete", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		deleteWorkspace := false
		if meta, ok := p["_meta"].(map[string]any); ok {
			deleteWorkspace = meta["deleteWorkspace"] == true
		}
		if err := a.deleteSession(ctx, id, deleteWorkspace); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})
}

func (a *App) registerSessionWrites() {
	a.withParams("_monkeyai/sessions/delete", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		ids, err := p.requireStrings("sessionIds")
		if err != nil {
			return nil, err
		}
		seen := map[string]bool{}
		var unique []string
		for _, id := range ids {
			if !seen[id] {
				seen[id] = true
				unique = append(unique, id)
			}
		}
		if len(unique) == 0 {
			return nil, jsonrpc.InvalidParams("missing_sessionIds")
		}
		if len(unique) > 200 {
			return nil, jsonrpc.InvalidParams("too_many_sessionIds")
		}
		for _, id := range unique {
			if !session.ValidateQueueID(id) {
				return nil, jsonrpc.InvalidParams("invalid_sessionIds")
			}
		}
		if _, err := p.optionalBool("deleteWorkspace"); err != nil {
			return nil, err
		}
		deleteWorkspace := p["deleteWorkspace"] == true
		deleted := []string{}
		failed := []map[string]any{}
		for _, id := range unique {
			if err := a.deleteSession(ctx, id, deleteWorkspace); err != nil {
				failed = append(failed, map[string]any{"sessionId": id, "reason": err.Error()})
			} else {
				deleted = append(deleted, id)
			}
		}
		return map[string]any{"deleted": deleted, "failed": failed}, nil
	})
	a.withParams("_monkeyai/session/generate-title", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		prompt, err := p.requireString("prompt")
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(prompt) == "" {
			return nil, jsonrpc.InvalidParams("missing_prompt")
		}
		if p["contentOnly"] == true {
			title, err := a.sessions.GenerateContentTitle(ctx, id, prompt)
			return map[string]any{"title": title}, err
		}
		return map[string]any{}, a.sessions.GenerateTitle(ctx, id, prompt)
	})
	// 手动命名优先于引擎后续自动生成的标题；传空标题则恢复最近一次自动标题
	a.withParams("_monkeyai/session/rename", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		titleValue, err := p.optionalString("title")
		if err != nil {
			return nil, err
		}
		if err := a.requireSession(id); err != nil {
			return nil, err
		}
		manual := ""
		if titleValue != nil {
			manual = text.TruncateCodePoints(strings.TrimSpace(*titleValue), 120)
		}
		title := manual
		var source any = "user"
		if manual == "" {
			generated, generatedSource, ok := a.store.GeneratedTitle(id)
			if ok {
				title = generated
				source = generatedSource
			} else {
				source = nil
			}
		}
		patch := store.StatePatch{"title": title}
		state := map[string]any{"title": title}
		if source != nil {
			patch["titleSource"] = source
			state["titleSource"] = source
		} else {
			patch["titleSource"] = store.Delete
		}
		eventSeq, err := a.sessions.SetState(id, patch, false)
		if err != nil {
			return nil, err
		}
		a.broadcast("_monkeyai/session/state", map[string]any{"sessionId": id, "state": state, "finish": false, "eventSeq": eventSeq})
		result := map[string]any{"title": title}
		if source != nil {
			result["titleSource"] = source
		}
		return result, nil
	})
	// 置顶只改本机 meta；归档先停止会话和后台任务，再写 meta。取消时去掉键，通知里用 false / null 表示。
	a.withParams("_monkeyai/session/flags", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		pinned, err := p.optionalBool("pinned")
		if err != nil {
			return nil, err
		}
		archived, err := p.optionalBool("archived")
		if err != nil {
			return nil, err
		}
		stored, err := a.store.Get(id)
		if err != nil {
			return nil, err
		}
		if stored == nil {
			return nil, jsonrpc.ResourceNotFound(id)
		}
		patch := store.StatePatch{}
		state := map[string]any{}
		if pinned != nil {
			if *pinned {
				patch["pinned"] = true
			} else {
				patch["pinned"] = store.Delete
			}
			state["pinned"] = *pinned
		}
		if archived != nil {
			if *archived {
				if err := a.sessions.StopForArchive(ctx, id); err != nil {
					return nil, err
				}
				archivedAt := stored.ArchivedAt
				if archivedAt == "" {
					archivedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
				}
				patch["archivedAt"] = archivedAt
				state["archivedAt"] = archivedAt
				patch["pinned"] = store.Delete
				state["pinned"] = false
			} else {
				patch["archivedAt"] = store.Delete
				state["archivedAt"] = nil
			}
		}
		eventSeq, err := a.sessions.SetState(id, patch, false)
		if err != nil {
			return nil, err
		}
		a.broadcast("_monkeyai/session/state", map[string]any{"sessionId": id, "state": state, "finish": false, "eventSeq": eventSeq})
		current, _ := a.store.Get(id)
		var archivedAt any
		if current != nil && current.ArchivedAt != "" {
			archivedAt = current.ArchivedAt
		}
		return map[string]any{"pinned": current != nil && current.Pinned, "archivedAt": archivedAt}, nil
	})
	a.withParams("_monkeyai/session/queue", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		request, err := parseQueueRequest(p)
		if err != nil {
			return nil, err
		}
		return a.sessions.Queue(ctx, request, conn)
	})
	a.withParams("_monkeyai/session/compact", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		return a.sessions.Compact(ctx, id)
	})
	a.withParams("_monkeyai/session/task", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		taskID, err := p.requireString("taskId")
		if err != nil {
			return nil, err
		}
		action, err := p.requireEnum("action", "get", "cancel")
		if err != nil {
			return nil, err
		}
		return a.sessions.Task(ctx, id, taskID, action)
	})
	a.withParams("_monkeyai/session/model/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		model, err := p.requireString("model")
		if err != nil {
			return nil, err
		}
		thinking, present, err := p.optionalThinking("thinking", true)
		if err != nil {
			return nil, err
		}
		return a.sessions.SetModel(ctx, id, model, thinking, present, conn)
	})
	// 会话选用的媒体模型：只改会话元数据，不通知引擎；生成时由 gateway/*-model 作为默认值读取。
	a.withParams("_monkeyai/session/media-models/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		patch := store.StatePatch{}
		if raw, present := p["image"]; present {
			value, err := a.mediaModelValue(raw, "image")
			if err != nil {
				return nil, err
			}
			patch["mediaImageModelId"] = value
		}
		if raw, present := p["video"]; present {
			value, err := a.mediaModelValue(raw, "video")
			if err != nil {
				return nil, err
			}
			patch["mediaVideoModelId"] = value
		}
		if len(patch) == 0 {
			return nil, jsonrpc.InvalidParams("missing_media_model")
		}
		if _, err := a.store.SetState(id, patch, false); err != nil {
			return nil, err
		}
		info, err := a.store.Get(id)
		if err != nil {
			return nil, err
		}
		if info == nil {
			return nil, jsonrpc.ResourceNotFound(id)
		}
		return map[string]any{"mediaImageModelId": info.MediaImageModelID, "mediaVideoModelId": info.MediaVideoModelID}, nil
	})
	a.withParams("_monkeyai/session/thinking/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		thinking, present, err := p.requireThinking("thinking", true)
		if err != nil {
			return nil, err
		}
		return a.sessions.SetThinking(ctx, id, present, thinking, conn)
	})
	a.withParams("_monkeyai/session/resources", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		return a.sessions.ResourceState(ctx, id)
	})
	a.withParams("_monkeyai/session/resources/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		raw, err := p.requireObject("change")
		if err != nil {
			return nil, err
		}
		var change store.PreferenceChange
		data, _ := json.Marshal(raw)
		_ = json.Unmarshal(data, &change)
		return a.sessions.ChangeResources(ctx, id, change)
	})
	a.withParams("_monkeyai/session/workspace", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		stored, err := a.store.Get(id)
		if err != nil {
			return nil, err
		}
		if stored == nil {
			return nil, jsonrpc.ResourceNotFound(id)
		}
		if !filepath.IsAbs(stored.Cwd) || !store.FolderAvailable(stored.Cwd) {
			return nil, jsonrpc.InvalidParams("invalid_workspace")
		}
		result := map[string]any{"cwd": stored.Cwd}
		if stored.Model != "" {
			result["model"] = stored.Model
			if config, _ := a.models.RuntimeConfig(stored.Model, stored.Thinking); config != nil {
				result["supportsImages"] = config.SupportsImages != nil && *config.SupportsImages
			}
		}
		if stored.Capabilities != nil {
			result["capabilities"] = *stored.Capabilities
		}
		if stored.MediaImageModelID != "" {
			result["mediaImageModelId"] = stored.MediaImageModelID
		}
		if stored.MediaVideoModelID != "" {
			result["mediaVideoModelId"] = stored.MediaVideoModelID
		}
		return result, nil
	})
}

// mediaModelValue 解析一次会话级媒体模型设置：null 表示清除（写 nil 让 applyPatch 删键），
// 字符串必须是目录里存在的对应类型模型；目录尚未就绪时不拦，读取时仍会回落。
func (a *App) mediaModelValue(raw any, kind string) (any, error) {
	if raw == nil {
		return nil, nil
	}
	value, ok := raw.(string)
	if !ok || strings.TrimSpace(value) == "" {
		return nil, jsonrpc.InvalidParams("invalid_media_model")
	}
	if a.configSync != nil {
		exists := false
		if kind == "image" {
			exists = a.configSync.ImageModelByID(value) != nil
		} else {
			exists = a.configSync.VideoModelByID(value) != nil
		}
		if !exists {
			return nil, jsonrpc.InvalidParams("unknown_model")
		}
	}
	return value, nil
}

// sessionMediaModel 读会话选定的媒体模型；会话缺失或读取失败时返回空串，交由目录第一个兜底。
func (a *App) sessionMediaModel(raw any, pick func(*store.SessionInfo) string) string {
	id, _ := raw.(string)
	if id == "" {
		return ""
	}
	info, err := a.store.Get(id)
	if err != nil || info == nil {
		return ""
	}
	return pick(info)
}

// parseQueueRequest 按 queueParams 的规则校验。
func parseQueueRequest(p params) (session.QueueRequest, error) {
	var request session.QueueRequest
	id, err := p.requireString("sessionId")
	if err != nil {
		return request, err
	}
	request.SessionID = id
	action, err := p.requireEnum("action", "get", "add", "update", "move", "remove", "resume", "sendNow", "beginEdit", "endEdit")
	if err != nil {
		return request, err
	}
	request.Action = action
	if action == "get" || action == "resume" {
		return request, nil
	}
	request.ID, err = p.requireString("id")
	if err != nil {
		return request, err
	}
	if !session.ValidateQueueID(request.ID) {
		return request, jsonrpc.InvalidParams("invalid_id")
	}
	if action == "move" {
		value, present := p["beforeId"]
		if !present {
			return request, jsonrpc.InvalidParams("missing_beforeId")
		}
		request.HasBeforeID = true
		if value != nil {
			before, ok := value.(string)
			if !ok {
				return request, jsonrpc.InvalidParams("invalid_beforeId")
			}
			request.BeforeID = &before
		}
	}
	if action == "add" {
		sendIfIdle, err := p.optionalBool("sendIfIdle")
		if err != nil {
			return request, err
		}
		request.SendIfIdle = sendIfIdle != nil && *sendIfIdle
	}
	if action == "beginEdit" || action == "endEdit" {
		request.EditID, err = p.requireString("editId")
		if err != nil {
			return request, err
		}
		request.HasEditID = true
	}
	if action == "add" || action == "update" {
		request.Text, err = p.requireString("text")
		if err != nil {
			return request, err
		}
		if value, present := p["attachments"]; present && value != nil {
			list, ok := value.([]any)
			if !ok {
				return request, jsonrpc.InvalidParams("invalid_attachments")
			}
			for _, item := range list {
				attachment, ok := item.(map[string]any)
				if !ok {
					return request, jsonrpc.InvalidParams("params_object_required")
				}
				uri, err := params(attachment).requireString("uri")
				if err != nil {
					return request, err
				}
				name, err := params(attachment).requireString("name")
				if err != nil {
					return request, err
				}
				input := session.QueueAttachmentInput{URI: uri, Name: name}
				if node, ok := attachment["canvasNodeId"].(string); ok {
					input.CanvasNodeID = node
				}
				request.Attachments = append(request.Attachments, input)
			}
		}
		if value, present := p["keepAttachments"]; present && value != nil {
			keep, err := p.requireStrings("keepAttachments")
			if err != nil {
				return request, err
			}
			request.KeepAttachments = keep
			request.HasKeep = true
		}
		if value, present := p["editId"]; present && value != nil {
			editID, ok := value.(string)
			if !ok {
				return request, jsonrpc.InvalidParams("invalid_editId")
			}
			request.EditID = editID
			request.HasEditID = true
		}
		if value, present := p["canvasNodes"]; present && value != nil {
			data, _ := json.Marshal(value)
			var nodes []store.CanvasNodeRef
			if json.Unmarshal(data, &nodes) != nil || len(nodes) > 32 {
				return request, jsonrpc.InvalidParams("invalid_canvas_nodes")
			}
			seen := map[string]bool{}
			for i := range nodes {
				node := &nodes[i]
				node.Title = strings.TrimSpace(node.Title)
				if node.ID == "" || len(node.ID) > 256 || node.Title == "" || text.CodePointLength(node.Title) > 256 || (node.NodeType != "image" && node.NodeType != "html" && node.NodeType != "video" && node.NodeType != "audio" && node.NodeType != "text" && node.NodeType != "media-project") || seen[node.ID] {
					return request, jsonrpc.InvalidParams("invalid_canvas_nodes")
				}
				seen[node.ID] = true
			}
			request.CanvasNodes = nodes
			request.HasCanvasNodes = true
		}
	}
	if request.HasEditID && request.EditID != "" && !session.ValidateQueueID(request.EditID) {
		return request, jsonrpc.InvalidParams("invalid_editId")
	}
	return request, nil
}

func (a *App) registerConfig() {
	a.withParams("_monkeyai/config/get", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.configView(), nil
	})
	a.withParams("_monkeyai/config/sync", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.configSync == nil {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "需要登录服务器后管理资源"}
		}
		_ = a.configSync.Refresh(ctx)
		a.sessions.Resources().RefreshCatalogs()
		go a.sessions.Resources().Apply(context.Background())
		return a.configView(), nil
	})
	a.withParams("_monkeyai/runtime/status", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		var serverURL any
		if a.configSync != nil {
			serverURL = a.configSync.ServerURL()
		}
		var info any
		if current := a.engine.Info(); current != nil {
			info = current
		}
		return map[string]any{"serverUrl": serverURL, "engine": info, "engineBin": a.engine.Bin, "engineDir": engine.EngineDir(a.opts.ProfileDir), "profileDir": a.opts.ProfileDir, "sessions": a.sessions.Status()}, nil
	})
	a.withParams("_monkeyai/runtime/restart", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if err := a.restartEngine(ctx); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/resources/preferences/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := p.requireObject("enabled"); err != nil {
			return nil, err
		}
		if _, err := p.requireObject("tool_states"); err != nil {
			return nil, err
		}
		if value, present := p["builtin_tools"]; present && value != nil {
			if _, ok := value.(map[string]any); !ok {
				return nil, jsonrpc.InvalidParams("invalid_builtin_tools")
			}
		}
		if _, err := p.requireObject("connector_bindings"); err != nil {
			return nil, err
		}
		data, _ := json.Marshal(p)
		var preferences store.ResourcePreferences
		if err := json.Unmarshal(data, &preferences); err != nil {
			return nil, jsonrpc.InvalidParams("invalid_enabled")
		}
		if preferences.Enabled == nil {
			preferences.Enabled = map[string]bool{}
		}
		if preferences.ToolStates == nil {
			preferences.ToolStates = map[string]map[string]bool{}
		}
		if preferences.ConnectorBindings == nil {
			preferences.ConnectorBindings = map[string]string{}
		}
		previous := a.local.ResourcePreferences()
		if _, err := a.local.SetResourcePreferences(preferences); err != nil {
			return nil, err
		}
		a.prepareDefaultSkills(previous, preferences)
		a.broadcast("_monkeyai/config/changed", map[string]any{})
		return a.configView(), nil
	})
	a.withParams("_monkeyai/config/display/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		toolSummaries, err := p.optionalBool("tool_summaries")
		if err != nil {
			return nil, err
		}
		if _, err := a.local.SetDisplayPreferences(toolSummaries); err != nil {
			return nil, err
		}
		a.sessions.RefreshDisplayPreferences()
		a.broadcast("_monkeyai/config/changed", map[string]any{})
		return a.configView(), nil
	})
	a.withParams("_monkeyai/preferences/model-thinking/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		model, err := p.requireString("model")
		if err != nil {
			return nil, err
		}
		thinking, _, err := p.requireThinking("thinking", false)
		if err != nil {
			return nil, err
		}
		for _, m := range a.models.ChatModels() {
			if m.ID != model {
				continue
			}
			base := ""
			if a.configSync != nil && a.configSync.Gateway() != nil {
				base = a.configSync.Gateway().BaseURL
			}
			normalized, err := modelsValidateThinking(m.Protocol, thinking, m.Model, base)
			if err != nil {
				return nil, err
			}
			if err := a.local.RememberThinking(m.ID, normalized); err != nil {
				return nil, err
			}
			return map[string]any{"model": m.ID, "thinking": normalized}, nil
		}
		return nil, jsonrpc.ResourceNotFound(model)
	})
	a.withParams("_monkeyai/draft/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		target, err := p.requireObject("target")
		if err != nil {
			return nil, err
		}
		draftValue, present := p["draft"]
		if !present {
			return nil, jsonrpc.InvalidParams("missing_draft")
		}
		var draft *draftInput
		if draftValue != nil {
			object, ok := draftValue.(map[string]any)
			if !ok {
				return nil, jsonrpc.InvalidParams("invalid_draft")
			}
			draft = &draftInput{}
			draft.Text = object["text"]
			if files, ok := object["files"].([]any); ok {
				draft.Files = files
			}
		}
		if sessionID, ok := target["sessionId"].(string); ok {
			if err := a.requireSession(sessionID); err != nil {
				return nil, err
			}
			return a.setDraft(sessionID, "", draft)
		}
		newSession, ok := target["newSession"].(string)
		if !ok || newSession == "" {
			return nil, jsonrpc.InvalidParams("invalid_target")
		}
		return a.setDraft("", newSession, draft)
	})
	a.registerReporting()
	a.withParams("_monkeyai/auth/logout", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		a.reporting.Pause()
		if a.configSync != nil {
			// 网关密钥的撤销要用 access token，先撤它再撤 token
			a.configSync.RevokeKey(ctx)
		}
		if a.identity != nil {
			a.identity.Logout(ctx)
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/auth/credentials", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
		}
		if _, err := p.requireString("server"); err != nil {
			return nil, err
		}
		for _, key := range []string{"tokens", "gatewayKey"} {
			if value, present := p[key]; present && value != nil {
				if _, ok := value.(map[string]any); !ok {
					return nil, jsonrpc.InvalidParams("invalid_" + key)
				}
			}
		}
		data, _ := json.Marshal(p)
		handoff := identity.ParseHandoff(data)
		if handoff == nil {
			return nil, jsonrpc.InvalidParams("invalid_credentials")
		}
		if a.identity == nil {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "unsupported"}}
		}
		if handoff.Server != a.opts.ServerURL {
			return nil, jsonrpc.InvalidParams("server_mismatch")
		}
		if handoff.Tokens == nil && handoff.GatewayKey == nil {
			// 只给 server：宿主刚用 login 子命令替这个账号登录，凭据在文件里，重读并入
			if err := a.identity.Reload(); err != nil {
				a.log("credentials reload failed: " + err.Error())
				return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "credentials_unavailable"}}
			}
		} else if err := a.identity.Adopt(handoff); err != nil {
			// 内存里已经换上，这次运行能用；没落盘要让宿主知道，它那份不能删
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInternalError, Message: "Internal error", Data: map[string]any{"reason": "credentials_write_failed"}}
		}
		if a.configSync != nil {
			_ = a.configSync.Refresh(ctx)
		}
		a.mu.Lock()
		a.closing = false
		a.mu.Unlock()
		a.reporting.Resume()
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/gateway/image-model", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
		}
		if a.configSync == nil {
			return nil, nil
		}
		modelID, _ := p["modelId"].(string)
		// 未显式指定时用本会话选定的生图模型
		if modelID == "" {
			modelID = a.sessionMediaModel(p["sessionId"], func(info *store.SessionInfo) string { return info.MediaImageModelID })
		}
		model := a.configSync.ImageModelByID(modelID)
		gateway := a.configSync.Gateway()
		key := a.configSync.Key()
		if model == nil || gateway == nil || key == nil {
			_ = a.configSync.Refresh(ctx)
			model, gateway, key = a.configSync.ImageModelByID(modelID), a.configSync.Gateway(), a.configSync.Key()
		}
		if model == nil || gateway == nil || key == nil {
			return nil, nil
		}
		headers := map[string]string{}
		if id, _ := p["sessionId"].(string); id != "" {
			info, err := a.store.Get(id)
			if err != nil || info == nil {
				return nil, jsonrpc.ResourceNotFound(id)
			}
			if a.reporting.Enabled() && a.reporting.Enrolled(id) {
				headers["X-MAI-Session-ID"] = id
				if info.Parent != nil {
					headers["X-MAI-Parent-Session-ID"] = info.Parent.SessionID
				}
			}
		}
		return map[string]any{"id": model.ID, "baseUrl": gateway.BaseURL, "apiKey": key.APIKey, "model": model.Model, "imageConfig": model.ImageConfig, "headers": headers}, nil
	})
	a.withParams("_monkeyai/gateway/video-model", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
		}
		if a.configSync == nil {
			return nil, nil
		}
		modelID, _ := p["modelId"].(string)
		// 未显式指定时用本会话选定的生视频模型
		if modelID == "" {
			modelID = a.sessionMediaModel(p["sessionId"], func(info *store.SessionInfo) string { return info.MediaVideoModelID })
		}
		model := a.configSync.VideoModelByID(modelID)
		gateway := a.configSync.Gateway()
		key := a.configSync.Key()
		if model == nil || gateway == nil || key == nil {
			_ = a.configSync.Refresh(ctx)
			model, gateway, key = a.configSync.VideoModelByID(modelID), a.configSync.Gateway(), a.configSync.Key()
		}
		if model == nil || gateway == nil || key == nil {
			return nil, nil
		}
		headers := map[string]string{}
		if id, _ := p["sessionId"].(string); id != "" {
			info, err := a.store.Get(id)
			if err != nil || info == nil {
				return nil, jsonrpc.ResourceNotFound(id)
			}
			if a.reporting.Enabled() && a.reporting.Enrolled(id) {
				headers["X-MAI-Session-ID"] = id
				if info.Parent != nil {
					headers["X-MAI-Parent-Session-ID"] = info.Parent.SessionID
				}
			}
		}
		return map[string]any{"id": model.ID, "baseUrl": gateway.BaseURL, "apiKey": key.APIKey, "model": model.Model, "videoConfig": model.VideoConfig, "headers": headers}, nil
	})
	a.withParams("_monkeyai/capabilities/register", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		manifest, err := capability.Parse(p["manifest"])
		if err != nil {
			var invalid *capability.Error
			if errors.As(err, &invalid) {
				return nil, jsonrpc.InvalidParams(invalid.Reason)
			}
			return nil, err
		}
		if err := a.capabilityRegistry.Register(manifest, conn); err != nil {
			var conflict *capability.ConflictError
			if errors.As(err, &conflict) {
				return nil, jsonrpc.InvalidParams("capability_server_conflict")
			}
			return nil, err
		}
		a.capabilities.Registered(manifest.ID)
		return a.capabilitiesSnapshot(), nil
	})
	a.withParams("_monkeyai/capabilities/unregister", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id := p["id"].(string)
		if a.capabilityRegistry.Owns(id, conn) {
			// 先撤专家包再注销：注销会触发资源刷新，刷新时专家包得已经不在了
			a.capabilities.Unregistered(id)
			a.capabilityRegistry.Unregister(id, conn)
		}
		return a.capabilitiesSnapshot(), nil
	})
	a.withParams("_monkeyai/capabilities/list", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.capabilitiesSnapshot(), nil
	})
}

type draftInput struct {
	Text  any
	Files []any
}

func (a *App) setDraft(sessionID, newSession string, draft *draftInput) (any, error) {
	var raw *store.RawDraft
	if draft != nil {
		raw = &store.RawDraft{Text: draft.Text, Files: draft.Files}
	}
	return a.local.SetDraft(sessionID, newSession, raw)
}

func modelsValidateThinking(protocol string, thinking *engine.Thinking, model, baseURL string) (engine.Thinking, error) {
	return models.ValidateThinking(protocol, thinking, model, baseURL)
}

// capabilitiesSnapshot 是在线能力及各自此刻是否生效。
func (a *App) capabilitiesSnapshot() map[string]any {
	snapshot := a.capabilityRegistry.Snapshot()
	availability := a.capabilities.Summary()
	list := []map[string]any{}
	for _, status := range snapshot.Capabilities {
		entry := map[string]any{"id": status.ID, "version": status.Version, "servers": status.Servers, "state": status.State}
		if status.Missing != nil {
			entry["missing"] = status.Missing
		}
		current, known := availability[status.ID]
		entry["available"] = known && current.Available
		if known && current.Reason != "" {
			entry["reason"] = current.Reason
		}
		list = append(list, entry)
	}
	return map[string]any{"revision": snapshot.Revision, "capabilities": list}
}

// capabilityMeta 是 initialize 应答里按 id 索引的能力状态。
func (a *App) capabilityMeta() map[string]any {
	out := map[string]any{}
	for _, status := range a.capabilityRegistry.Snapshot().Capabilities {
		entry := map[string]any{"version": status.Version, "servers": status.Servers, "state": status.State}
		if status.Missing != nil {
			entry["missing"] = status.Missing
		}
		out[status.ID] = entry
	}
	return out
}

// CapabilityTarget 给 /cap/<server>/mcp 找转发目标；没有注册这个服务或注册它的连接已断开时为空。
func (a *App) CapabilityTarget(server string) http.Handler {
	entry, found := a.capabilityRegistry.Server(server)
	if entry == nil || !a.clients.Alive(entry.Owner) {
		return nil
	}
	return httpserver.ProxyCapability(httpserver.CapabilityTarget{URL: found.URL, Headers: found.Headers})
}
