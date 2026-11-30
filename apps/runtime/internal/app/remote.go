// [INPUT]: 依赖已验证访问上下文、现有 ACP 路由与客户端登记表。
// [OUTPUT]: 展示回执与默认凭证写入要求会话控制权限；独立设备的计划写入要求会话控制及计划页面权限；远程 ACP、正文读取、文件、上传、逐工具 MCP 和持久能力命令；专家切换要求会话控制权限，文件和交互分别核验读取与控制权限。允许经已有会话授权边界调用目标控制，设备默认预算与默认资源写入要求资源管理权限。
// [POS]: 隧道授权到会话业务的边界；缺少权限时不能退回本机角色。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/coder/websocket"
)

func denied() error {
	return jsonrpc.InvalidRequest("permission_denied")
}

// RemoteHandlers 装配远程 ACP、上传、文件、能力读取与命令；相同授权的通道重建保留 MCP 会话绑定。
func (a *App) RemoteHandlers() httpserver.RemoteOptions {
	a.setupRemoteCapabilities()
	return httpserver.RemoteOptions{Log: a.log, Terminal: a.terminalHTTP, Uploads: a.uploadHTTP, Files: a.remoteFileHTTP, SessionRead: a.sessionReadHTTP, ConfigRead: a.configReadHTTP, InteractionRead: a.interactionReadHTTP, ResourceWrite: a.resourceWriteHTTP, Capability: a.remoteCapabilityHTTP, ACP: func(ctx context.Context, socket *websocket.Conn, authorization *access.Context) {
		client, err := a.ConnectRemote(ctx, &httpserver.WebSocketTransport{Conn: socket}, authorization)
		if err != nil {
			return
		}
		<-client.Closed()
	}}
}

// ConnectRemote 只能由已经验签、实时取得租约的隧道入口调用。
func (a *App) ConnectRemote(ctx context.Context, transport jsonrpc.Transport, authorization *access.Context) (*jsonrpc.Conn, error) {
	if authorization == nil || !authorization.Allows(access.SessionRead) {
		return nil, denied()
	}
	auth := authorization.Authority()
	if auth.OwnerID != a.opts.UserID || auth.MachineID != a.opts.MachineID || authorization.Issuer() != a.opts.ServerURL {
		return nil, denied()
	}
	ctx, release := authorization.Attach(ctx)
	a.mu.Lock()
	if a.remoteWrites == nil {
		a.remoteWrites = jsonrpc.NewWriteBudget(16 << 20)
	}
	budget := a.remoteWrites
	a.mu.Unlock()
	transport = jsonrpc.QueueWrites(ctx, transport, jsonrpc.WriteQueueOptions{
		MaxMessages: 256, MaxBytes: 2 << 20, MaxDelay: 5 * time.Second, Budget: budget,
		Failure: func(err error) {
			reason := "write_failed"
			if errors.Is(err, jsonrpc.ErrWriteQueueFull) {
				reason = "outbound_queue_full"
			} else if errors.Is(err, context.DeadlineExceeded) {
				reason = "write_timeout"
			}
			a.log("remote ACP closed: " + reason + " connection=" + auth.ConnectionID)
		},
	})
	router := a.router.Guarded(func(ctx context.Context, _ *jsonrpc.Conn, method string, params json.RawMessage) error {
		if ctx.Err() != nil {
			return denied()
		}
		scope, allowed := remoteScope(method, params)
		if !allowed || !authorization.Allows(scope) {
			return denied()
		}
		return nil
	})
	return jsonrpc.ServePrepared(ctx, transport, router, func(closed *jsonrpc.Conn) { release(); a.clients.Remove(closed) }, a.clients.Add), nil
}

// 只列可代理的业务方法。宿主、能力登记、账号管理和未知方法默认拒绝。
// 远程文件只走设备签名；本机页面发布和路径导入入口不能直接开放。
var remoteScopes = func() map[string]string {
	out := map[string]string{}
	for scope, methods := range map[string]string{
		access.SessionRead: `initialize authenticate session/list session/load
_monkeyai/capabilities/list _monkeyai/projects/list _monkeyai/session/messages
_monkeyai/session/outline _monkeyai/session/tool_output _monkeyai/session/state/get _monkeyai/session/resources _monkeyai/drafts _monkeyai/operations/get`,
		access.SessionControl: `_monkeyai/schedules/save _monkeyai/schedules/remove _monkeyai/schedules/run _monkeyai/schedules/review _monkeyai/schedules/removeRun _monkeyai/schedules/takeRecoveredNotices
session/new session/prompt session/cancel session/set_mode session/close session/delete _monkeyai/directories/list
_monkeyai/terminal/get _monkeyai/terminal/list _monkeyai/terminal/open _monkeyai/terminal/close
_monkeyai/projects/create _monkeyai/projects/update _monkeyai/projects/remove _monkeyai/projects/move
_monkeyai/session/rename _monkeyai/sessions/delete _monkeyai/session/compact _monkeyai/session/flags _monkeyai/session/subscribe
_monkeyai/session/resources/set _monkeyai/session/expert/set _monkeyai/session/model/set _monkeyai/session/media-models/set _monkeyai/session/thinking/set _monkeyai/draft/set
_monkeyai/preferences/model-thinking/set _monkeyai/preferences/connector-credential/set _monkeyai/session/interaction/answer`,
		access.FilesRead: `_monkeyai/workspace/list _monkeyai/workspace/read _monkeyai/workspace/stat _monkeyai/workspace/resolve
_monkeyai/workspace/changes _monkeyai/workspace/diff _monkeyai/workspace/search _monkeyai/session/quote-files/check
_monkeyai/session/workspace _monkeyai/session/files/preview _monkeyai/workspace/link _monkeyai/files/link`,
		access.FilesWrite: `_monkeyai/directories/create _monkeyai/uploads/create _monkeyai/uploads/status _monkeyai/uploads/complete _monkeyai/uploads/cancel`,
		access.ResourcesManage: `_monkeyai/config/get _monkeyai/config/sync _monkeyai/resources/preferences/change _monkeyai/resources/preferences/set
_monkeyai/resources/get _monkeyai/resources/experts/details _monkeyai/resources/skills/content
_monkeyai/resources/skills/tags _monkeyai/resources/experts/tags _monkeyai/resources/connectors/tags _monkeyai/resources/image _monkeyai/resources/skills/packages _monkeyai/resources/skills/manifest
_monkeyai/config/models/get _monkeyai/config/models/save _monkeyai/config/models/discover
_monkeyai/config/models/create-many _monkeyai/config/models/test _monkeyai/config/models/delete
_monkeyai/config/models/default _monkeyai/config/mcp/set _monkeyai/config/mcp/test
_monkeyai/config/rules/set _monkeyai/config/workspace/set _monkeyai/config/display/set _monkeyai/config/goals/set
_monkeyai/config/experts/set _monkeyai/config/skills/remove _monkeyai/resources/save
_monkeyai/resources/delete _monkeyai/resources/skills/prepare _monkeyai/resources/skills/retry
_monkeyai/resources/skills/create`,
	} {
		for _, method := range strings.Fields(methods) {
			out[method] = scope
		}
	}
	return out
}()

func remoteScope(method string, raw json.RawMessage) (string, bool) {
	if method == "_monkeyai/session/delivery/result" {
		return access.SessionControl, true
	}
	if method == "_monkeyai/session/queue" || method == "_monkeyai/session/task" || method == "_monkeyai/session/goal" {
		var params struct {
			Action string `json:"action"`
		}
		if json.Unmarshal(raw, &params) == nil && params.Action == "get" {
			return access.SessionRead, true
		}
		return access.SessionControl, true
	}
	scope, ok := remoteScopes[method]
	return scope, ok
}
