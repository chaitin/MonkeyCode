// [INPUT]: 依赖已验证设备身份、存活能力注册与会话存储。
// [OUTPUT]: 装配逐工具远程 MCP 与持久命令受理；共享设计权限检查并判断执行准入，能力变更时撤回旧提供方的连接。
// [POS]: 能力访问的业务边界；只有显式声明的界面服务可经隧道访问。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

func (a *App) setupRemoteCapabilities() {
	a.remoteCapsOnce.Do(func() {
		a.remoteCaps = httpserver.NewRemoteCapabilities(a.remoteCapabilityTarget)
		a.capabilityRegistry.OnChanged(a.remoteCaps.Refresh)
	})
}

func (a *App) remoteCapabilityTarget(server string) *httpserver.RemoteCapabilityTarget {
	entry, found := a.capabilityRegistry.Server(server)
	if entry == nil || !a.clients.Alive(entry.Owner) || found.Agent || (!found.RemoteRead && found.Remote == nil) {
		return nil
	}
	encoded, _ := json.Marshal(found)
	key := fmt.Sprintf("%p:%x", entry.Owner, sha256.Sum256(encoded))
	return &httpserver.RemoteCapabilityTarget{
		CapabilityTarget: httpserver.CapabilityTarget{URL: found.URL, Headers: found.Headers},
		Operation:        a.capabilityWriteHTTP,
		Key:              key, Tools: found.Tools, Policy: found.Remote,
		SessionExists: func(id string) bool {
			if !session.ValidateQueueID(id) || a.store == nil {
				return false
			}
			info, err := a.store.Get(id)
			return err == nil && info != nil
		},
	}
}

func (a *App) remoteCapabilityHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context, server string) {
	if auth == nil || access.FromContext(r.Context()) != auth || auth.Issuer() != a.opts.ServerURL || auth.Authority().OwnerID != a.opts.UserID || auth.Authority().MachineID != a.opts.MachineID {
		http.Error(w, "permission_denied", http.StatusForbidden)
		return
	}
	a.remoteCaps.Serve(w, r, auth, server)
}

// 设计上传与命令共用权限；上传恢复不依赖提供方仍在线。
func designPermissionsAllowed(ctx context.Context) bool {
	auth := access.FromContext(ctx)
	if auth == nil {
		return true
	}
	for _, permission := range []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite} {
		if !auth.Allows(permission) {
			return false
		}
	}
	return true
}

// 设计准入必须同时具备持久命令与所需权限；旧提供方保持历史只读。
func (a *App) remoteDesignAllowed(ctx context.Context) bool {
	if access.FromContext(ctx) == nil {
		return true
	}
	if !designPermissionsAllowed(ctx) {
		return false
	}
	entry, server := a.capabilityRegistry.Server("monkeyai-design")
	if a.operations == nil || entry == nil || entry.Manifest.ID != "design" || !a.clients.Alive(entry.Owner) || server.Agent || server.Remote == nil {
		return false
	}
	internal, command := a.capabilityRegistry.Server(server.Remote.OperationServer)
	if internal != entry || command == nil || command.Agent || command.Remote != nil || command.RemoteRead {
		return false
	}
	if required := entry.Manifest.Requires; required != nil {
		for _, id := range required.Capabilities {
			if a.capabilityRegistry.Get(id) == nil {
				return false
			}
		}
	}
	state, known := a.capabilityAvailability()["design"]
	return !known || state.Available || state.Reason == "engine_not_started"
}
