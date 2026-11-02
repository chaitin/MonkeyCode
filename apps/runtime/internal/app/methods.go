/**
 * [INPUT]: 依赖协议方法表与运行时子系统。
 * [OUTPUT]: 提供 ACP 初始化、当前界面语言提取、会话配置和同任务专家切换路由；切换请求核对观察版本并拒绝远程进入设计执行，容器提示词支持独立标题。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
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
		p, err := checkedParams(method, raw)
		if err != nil {
			return nil, err
		}
		language, err := takeClientLanguage(p)
		if err != nil {
			return nil, err
		}
		if language != "" {
			a.clients.SetLanguage(conn, language)
		}
		return run(ctx, conn, p)
	})
}

// 界面语言是连接展示状态，不属于持久操作负载；重试时切换语言不应造成摘要冲突。
func takeClientLanguage(p params) (string, error) {
	meta, ok := p["_meta"].(map[string]any)
	if !ok {
		return "", nil
	}
	value, exists := meta["clientLanguage"]
	if !exists {
		return "", nil
	}
	language, ok := value.(string)
	if !ok || len(language) == 0 || len(language) > 64 {
		return "", jsonrpc.InvalidParams("invalid_client_language")
	}
	delete(meta, "clientLanguage")
	return language, nil
}

func checkedParams(method string, raw json.RawMessage) (params, error) {
	p, err := parseParams(raw)
	if err != nil {
		return nil, err
	}
	if err := validateShape(method, p); err != nil {
		return nil, err
	}
	return p, nil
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
	a.registerTerminals()
	a.registerACP()
	a.registerSessionReads()
	a.registerSessionWrites()
	a.registerWorkspace()
	a.registerDirectories()
	a.registerConfig()
	a.registerResources()
	a.registerDesignResources()
	a.registerDeviceService()
	a.registerPairing()
	a.registerOperations()
	a.registerInteractionOperations()
	a.registerUploads()
	a.registerFileLinks()
}

type initializeParams struct {
	ProtocolVersion    int `json:"protocolVersion"`
	ClientCapabilities struct {
		Meta struct {
			Role               string `json:"role"`
			MessageSnapshots   bool   `json:"messageSnapshots"`
			InteractionReplies bool   `json:"interactionReplies"`
			HistoryHTTP        bool   `json:"historyHTTP"`
			QueueHTTP          bool   `json:"queueHTTP"`
			HistoryRefresh     bool   `json:"historyRefresh"`
			ConfigHTTP         bool   `json:"configHTTP"`
			StateHTTP          bool   `json:"stateHTTP"`
			InteractionHTTP    bool   `json:"interactionHTTP"`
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
		a.clients.SetInteractionReplies(conn, p.ClientCapabilities.Meta.InteractionReplies)
		a.clients.SetHistoryHTTP(conn, p.ClientCapabilities.Meta.HistoryHTTP && access.FromContext(ctx) != nil && a.sessionReaders["_monkeyai/session/messages"] != nil)
		a.clients.SetQueueHTTP(conn, p.ClientCapabilities.Meta.QueueHTTP && access.FromContext(ctx) != nil && a.sessionReaders["_monkeyai/session/queue"] != nil)
		a.clients.SetHistoryRefresh(conn, p.ClientCapabilities.Meta.HistoryRefresh && p.ClientCapabilities.Meta.MessageSnapshots && a.clients.HistoryHTTP(conn))
		a.clients.SetConfigHTTP(conn, p.ClientCapabilities.Meta.ConfigHTTP && access.FromContext(ctx) != nil && a.configReads)
		a.clients.SetStateHTTP(conn, p.ClientCapabilities.Meta.StateHTTP && access.FromContext(ctx) != nil && a.sessionReaders["_monkeyai/session/state/get"] != nil)
		a.clients.SetInteractionHTTP(conn, p.ClientCapabilities.Meta.InteractionHTTP && p.ClientCapabilities.Meta.InteractionReplies && access.FromContext(ctx) != nil && a.operations != nil)
		capability := p.ClientCapabilities.Meta.Role == "capability"
		// 隧道连接即使没有 Origin，也只能使用已核验的普通客户端权限。
		if capability && (a.clients.IsPage(conn) || access.FromContext(ctx) != nil) {
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_role_not_allowed"})
		}
		a.clients.SetCapability(conn, capability)
		meta := map[string]any{"capabilities": a.capabilityMeta()}
		if !capability {
			if terminal := a.terminalCapabilities(ctx); terminal != nil {
				meta["terminal"] = terminal
			}
		}
		if access.FromContext(ctx) != nil && a.resourceWritesAvailable() {
			meta["resourceWrites"] = map[string]any{"version": 1, "maxBytes": resourceWriteMaxBytes, "kinds": []string{"rule", "skill", "expert"}}
		}
		if access.FromContext(ctx) != nil && a.operations != nil {
			meta["interactionReads"] = map[string]any{"version": 1, "maxBytes": readMaxBytes}
		}
		if access.FromContext(ctx) != nil && len(a.sessionReaders) != 0 {
			meta["sessionReads"] = map[string]any{"version": 1, "maxBytes": readMaxBytes, "queue": a.sessionReaders["_monkeyai/session/queue"] != nil, "refresh": true, "state": 1}
		}
		if access.FromContext(ctx) != nil && a.configReads {
			meta["configReads"] = map[string]any{"version": 1, "maxBytes": readMaxBytes, "resources": 1}
		}
		if operations := a.operationCapabilities(ctx); operations != nil {
			meta["operations"] = operations
		}
		if uploads := a.uploadCapabilities(ctx); uploads != nil {
			meta["uploads"] = uploads
		}
		if files := a.fileCapabilities(ctx); files != nil {
			meta["fileLinks"] = files
		}
		if directories := a.directoryCapabilities(ctx); directories != nil {
			meta["directories"] = directories
		}
		return map[string]any{
			"protocolVersion": ProtocolVersion,
			"agentCapabilities": map[string]any{
				"loadSession":         true,
				"promptCapabilities":  map[string]any{"image": false, "embeddedContext": true},
				"sessionCapabilities": map[string]any{"list": map[string]any{}, "delete": map[string]any{}, "close": map[string]any{}},
				// 在线能力：界面据此决定显示哪些入口
				"_meta": meta,
			},
			"agentInfo": map[string]any{"name": "monkeyai-runtime", "version": Version},
		}, nil
	})
	a.router.Handle("authenticate", func(ctx context.Context, conn *jsonrpc.Conn, raw json.RawMessage) (any, error) {
		return map[string]any{}, nil
	})
	a.withParams("session/new", a.newSessionOperation)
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
					uri, _ := block["uri"].(string)
					if access.FromContext(ctx) != nil && block["type"] == "resource_link" && strings.HasPrefix(uri, "file:") {
						return nil, jsonrpc.InvalidParams("remote_upload_required")
					}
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
		return a.cancelOperation(ctx, p, id)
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
		revision, err := configurationRevision(ctx, p)
		if err != nil {
			return nil, err
		}
		return a.sessions.SetMode(ctx, id, mode, conn, revision)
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
		deleteWorkspace, err := deleteWorkspaceOption(p)
		if err != nil {
			return nil, err
		}
		return a.deleteOperation(ctx, p, id, deleteWorkspace)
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
		return a.deleteManyOperation(ctx, p, unique, deleteWorkspace)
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
		return a.queueOperation(ctx, conn, p, request)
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
	a.withParams("_monkeyai/session/expert/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("sessionId")
		if err != nil {
			return nil, err
		}
		expertID, ok := p["expertId"].(string)
		if !ok {
			return nil, jsonrpc.InvalidParams("expert_id_required")
		}
		revision, err := configurationRevision(ctx, p)
		if err != nil {
			return nil, err
		}
		if access.FromContext(ctx) != nil && expertID == "monkeyai-design" {
			return nil, jsonrpc.InvalidParams("remote_host_unsupported")
		}
		return a.sessions.SetExpert(ctx, id, expertID, conn, revision)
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
		revision, err := configurationRevision(ctx, p)
		if err != nil {
			return nil, err
		}
		return a.sessions.SetModel(ctx, id, model, thinking, present, conn, revision)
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
		revision, err := configurationRevision(ctx, p)
		if err != nil {
			return nil, err
		}
		return a.sessions.SetMediaModels(ctx, id, patch, conn, revision)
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
		revision, err := configurationRevision(ctx, p)
		if err != nil {
			return nil, err
		}
		return a.sessions.SetThinking(ctx, id, present, thinking, conn, revision)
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
		revision, err := configurationRevision(ctx, p)
		if err != nil {
			return nil, err
		}
		return a.sessions.ChangeResources(ctx, id, change, revision)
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

func (a *App) registerConfig() {
	a.initReadHTTP()
	a.configReads = true
	a.withParams("_monkeyai/config/get", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.configReply(ctx, conn), nil
	})
	a.withParams("_monkeyai/config/sync", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.configSync == nil {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "需要登录服务器后管理资源"}
		}
		_ = a.configSync.Refresh(ctx)
		a.sessions.Resources().RefreshCatalogs()
		go a.sessions.Resources().Apply(context.Background())
		return a.configReply(ctx, conn), nil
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
		return a.configReply(ctx, conn), nil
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
		return a.configReply(ctx, conn), nil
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
	a.registerDrafts()
	a.registerReporting()
	a.registerAuth()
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

// mediaModelValue 解析一次会话级媒体模型设置：null 写为空串，状态广播明确清除观察端的选择。
// 字符串必须是目录里存在的对应类型模型；目录尚未就绪时不拦，读取时仍会回落。
func (a *App) mediaModelValue(raw any, kind string) (string, error) {
	if raw == nil {
		return "", nil
	}
	value, ok := raw.(string)
	if !ok || strings.TrimSpace(value) == "" {
		return "", jsonrpc.InvalidParams("invalid_media_model")
	}
	if a.configSync != nil {
		exists := false
		if kind == "image" {
			exists = a.configSync.ImageModelByID(value) != nil
		} else {
			exists = a.configSync.VideoModelByID(value) != nil
		}
		if !exists {
			return "", jsonrpc.InvalidParams("unknown_model")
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
