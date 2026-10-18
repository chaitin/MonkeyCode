// [INPUT]: 依赖已验证设备身份、存活能力注册与会话存储。
// [OUTPUT]: 装配远程只读 MCP 代理，能力变更时撤回旧提供方的连接。
// [POS]: 能力读取的业务边界；只有显式声明的界面服务可经隧道访问。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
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
	if entry == nil || !a.clients.Alive(entry.Owner) || found.Agent || !found.RemoteRead {
		return nil
	}
	encoded, _ := json.Marshal(found)
	key := fmt.Sprintf("%p:%x", entry.Owner, sha256.Sum256(encoded))
	return &httpserver.RemoteCapabilityTarget{
		CapabilityTarget: httpserver.CapabilityTarget{URL: found.URL, Headers: found.Headers},
		Key:              key, Tools: found.Tools,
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
