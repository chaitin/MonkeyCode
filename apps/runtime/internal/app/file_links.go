// [INPUT]: 依赖已认证文件提供方、完整设备引用与会话工作区。
// [OUTPUT]: 提供工作区和临时产物的文件链接签发及远程 HTTP 内容分派。
// [POS]: 文件业务的授权边界；本机链接继续使用原 HMAC，远程必须使用设备签名。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

func (a *App) fileCapabilities(ctx context.Context) map[string]any {
	provider := filegrant.FromContext(ctx)
	auth := access.FromContext(ctx)
	if provider == nil || !provider.Available() || auth == nil || !auth.Allows(access.FilesRead) {
		return nil
	}
	return map[string]any{"version": 1, "maxTtlSeconds": int(filegrant.MaxTTL.Seconds()), "purposes": []string{filegrant.Resource, filegrant.Download}, "scope": "file"}
}

func (a *App) registerFileLinks() {
	a.withParams("_monkeyai/files/link", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		data, err := json.Marshal(p["fileRef"])
		if err != nil {
			return nil, jsonrpc.InvalidParams("invalid_device_file_ref")
		}
		ref, err := device.ParseFileRef(data)
		if err != nil {
			return nil, jsonrpc.InvalidParams("invalid_device_file_ref")
		}
		purpose := filegrant.Resource
		if value, ok := p["purpose"].(string); ok {
			purpose = value
		}
		return a.remoteFileLink(ctx, ref, purpose)
	})
}

func (a *App) remoteFileLink(ctx context.Context, ref device.FileRef, purpose string) (filegrant.Link, error) {
	auth := access.FromContext(ctx)
	provider := filegrant.FromContext(ctx)
	if auth == nil || !auth.Allows(access.FilesRead) {
		return filegrant.Link{}, denied()
	}
	if provider == nil || !provider.Available() {
		return filegrant.Link{}, jsonrpc.InvalidRequest("files_unavailable")
	}
	if ref.Identity != auth.Authority().Identity() || ref.UserID != a.opts.UserID || ref.MachineID != a.opts.MachineID || auth.Issuer() != a.opts.ServerURL {
		return filegrant.Link{}, denied()
	}
	if purpose != filegrant.Resource && purpose != filegrant.Download {
		return filegrant.Link{}, jsonrpc.InvalidParams("invalid_file_purpose")
	}
	_, root, err := a.workspaceRoot(ref.SessionID)
	if err != nil {
		return filegrant.Link{}, jsonrpc.ResourceNotFound(ref.SessionID)
	}
	selected, relative, err := workspace.PreviewLocation(root, root, ref.Path)
	if err != nil {
		return filegrant.Link{}, jsonrpc.ResourceNotFound(ref.Path)
	}
	path, err := workspace.Path(selected, relative)
	if err != nil {
		return filegrant.Link{}, jsonrpc.ResourceNotFound(ref.Path)
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return filegrant.Link{}, jsonrpc.ResourceNotFound(ref.Path)
	}
	link, err := provider.Link(ctx, auth, ref, purpose)
	if err != nil {
		return filegrant.Link{}, jsonrpc.InvalidRequest(err.Error())
	}
	// 客户端用这两个字段做本地缓存键，避免同一份文件反复下载。
	// 上面的 Stat 已经拿到，不额外付一次系统调用。
	link.Size = info.Size()
	link.MtimeMs = info.ModTime().UnixMilli()
	return link, nil
}

func (a *App) remoteFileHTTP(w http.ResponseWriter, r *http.Request, authorization *access.Context, grant, rawPath string) {
	provider := filegrant.FromContext(r.Context())
	if provider == nil || !provider.Available() {
		http.Error(w, "files_unavailable", http.StatusServiceUnavailable)
		return
	}
	if authorization == nil || access.FromContext(r.Context()) != authorization || authorization.Issuer() != a.opts.ServerURL || authorization.Authority().OwnerID != a.opts.UserID || authorization.Authority().MachineID != a.opts.MachineID {
		httpserver.FileFailure(w, access.ErrPermission)
		return
	}
	path, err := filegrant.DecodePath(rawPath)
	if err != nil {
		httpserver.FileFailure(w, err)
		return
	}
	claims, err := provider.Verify(r.Context(), authorization, grant, r.Method, path)
	if err != nil {
		if errors.Is(err, access.ErrClock) {
			http.Error(w, "clock_sync_unavailable", http.StatusServiceUnavailable)
			return
		}
		httpserver.FileFailure(w, err)
		return
	}
	httpserver.ServeGrantedFile(w, r, a.WorkspaceCwd(claims.SessionID), claims.Path, claims.Purpose)
}
