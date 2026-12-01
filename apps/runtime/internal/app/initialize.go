// [INPUT]: 消息引用版本、随包计划样例清单、ACP 初始化参数、连接身份和各子系统的能力声明。
// [OUTPUT]: 声明显式交付版本；协商当前连接的读取、写入和头像保存、ZIP 导入支持；区分 runtime 能力与服务端可用性，并声明 Goal 模式、云电脑计划读写和旧会话提醒读取能力。
// [POS]: App 的握手边界；methods.go 注册入口，业务请求继续核对权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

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

func (a *App) registerInitialize() {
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
		meta := map[string]any{"fileSelections": 1, "browserAnnotations": map[string]any{"version": 1}, "capabilities": a.capabilityMeta(), "resourceSupport": map[string]any{"expertAvatar": 1}, "goalMode": map[string]any{"version": 1}, "messageQuotes": map[string]any{"version": 1, "multiple": true, "attachments": true, "fileVersions": 1, "maxQuotes": store.MaxMessageQuotes}, "deliverables": map[string]any{"version": 1}}
		if a.schedules != nil && !capability && a.scheduleClient(conn) {
			meta["schedules"] = map[string]any{
				"recoveredNotices": true,
				"version": 1, "httpReads": access.FromContext(ctx) != nil, "calendar": true, "planFields": true,
				"customColors": true, "attachments": true, "copyAttachments": true, "onboardingSamples": true,
				"onboardingSampleFiles": schedule.OnboardingSampleNames(), "intervals": true, "timeRanges": true, "mediaModels": true,
			}
		}
		if access.FromContext(ctx) == nil {
			meta["resourceSupport"].(map[string]any)["expertImportAvatar"] = 1
		}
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
		if auth := access.FromContext(ctx); auth.Allows(access.SessionRead) && a.sessionReaders[sessionRemindersMethod] != nil {
			meta["sessionReminders"] = map[string]any{"version": 1}
		}
		if access.FromContext(ctx) != nil && len(a.sessionReaders) != 0 {
			meta["sessionReads"] = map[string]any{"version": 1, "maxBytes": readMaxBytes, "queue": a.sessionReaders["_monkeyai/session/queue"] != nil, "refresh": true, "state": 1}
		}
		if access.FromContext(ctx) != nil && a.configReads {
			meta["configReads"] = map[string]any{"version": 1, "maxBytes": readMaxBytes, "resources": 1}
		}
		if support := a.capabilityWriteSupport(ctx); support != nil {
			meta["capabilityWrites"] = support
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
}
