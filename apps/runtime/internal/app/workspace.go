// [INPUT]: 依赖工作区路径校验、文件服务和 JSON-RPC 请求上下文。
// [OUTPUT]: 工作区浏览、文件读取、Git 查询、批量文件引用验证和受限链接路由；HTTP 就绪时绑定文件与知识库范围入口。
// [POS]: runtime 的工作区接口边界；会话确定目录，HTTP 文件服务提供签名访问地址。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// 工作区文件（docs/LOCAL-STORAGE.md）：列目录、读文件、模糊搜索、git 改动与 diff，以及 /files 签名地址。
// 浏览只访问会话工作区；越界、缺失等由 workspace 包以普通错误返回，这里原样包成 Internal error，与 TS 一致。

// AttachHTTP：本机 HTTP 面起来后绑定文件与知识库范围入口。
func (a *App) AttachHTTP(httpBase string, files *httpserver.WorkspaceFiles) {
	if a.knowledge != nil {
		a.knowledge.Attach(httpBase)
	}
	a.mu.Lock()
	a.files = &attachedFiles{base: httpBase, service: files}
	a.mu.Unlock()
}

type attachedFiles struct {
	base    string
	service *httpserver.WorkspaceFiles
}

// WorkspaceCwd 给 /files 查会话的工作目录；没有这个会话时为空。
func (a *App) WorkspaceCwd(sessionID string) string {
	stored, err := a.store.Get(sessionID)
	if err != nil || stored == nil {
		return ""
	}
	return stored.Cwd
}

func (a *App) requireFiles() (*attachedFiles, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.files == nil {
		return nil, jsonrpc.InvalidRequest("files_unavailable")
	}
	return a.files, nil
}

// workspaceRoot 是会话工作区的原始路径与真实路径；会话不存在时与 TS 一样是普通错误。
func (a *App) workspaceRoot(id string) (*store.SessionInfo, string, error) {
	stored, err := a.store.Get(id)
	if err != nil {
		return nil, "", err
	}
	if stored == nil {
		return nil, "", jsonrpc.Internal("Session not found")
	}
	root, err := workspace.Root(stored.Cwd)
	if err != nil {
		return nil, "", jsonrpc.Internal(err.Error())
	}
	return stored, root, nil
}

func folderAvailable(cwd string) bool {
	info, err := os.Stat(cwd)
	return err == nil && info.IsDir()
}

func (a *App) registerWorkspace() {
	a.withParams("_monkeyai/workspace/resolve", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		paths, err := p.requireStrings("paths")
		if err != nil {
			return nil, err
		}
		if len(paths) == 0 || len(paths) > workspace.ReferenceBatchMax {
			return nil, jsonrpc.InvalidParams("invalid_paths")
		}
		for _, path := range paths {
			if path == "" || len(path) > workspace.ReferencePathMax || strings.ContainsAny(path, "\x00\r\n") {
				return nil, jsonrpc.InvalidParams("invalid_paths")
			}
		}
		id := p["sessionId"].(string)
		stored, root, err := a.workspaceRoot(id)
		if err != nil {
			return nil, err
		}
		type item struct {
			workspace.Reference
			FileRef *device.FileRef `json:"fileRef,omitempty"`
		}
		items := make([]item, 0, len(paths))
		for _, path := range paths {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			entry := item{Reference: workspace.ResolveReference(stored.Cwd, root, path)}
			if auth := access.FromContext(ctx); auth != nil && entry.Status == "resolved" && entry.Kind == "file" {
				entry.FileRef = &device.FileRef{Identity: auth.Authority().Identity(), SessionID: id, Path: entry.Path}
			}
			items = append(items, entry)
		}
		return map[string]any{"sessionId": id, "items": items}, nil
	})
	a.withParams("_monkeyai/workspace/list", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id := p["sessionId"].(string)
		input, _ := p["path"].(string)
		offset := 0
		if value, ok := p["offset"].(float64); ok {
			if value != float64(int(value)) || value < 0 {
				return nil, jsonrpc.Internal("Invalid directory offset")
			}
			offset = int(value)
		}
		stored, root, err := a.workspaceRoot(id)
		if err != nil {
			return nil, err
		}
		return workspace.List(stored.Cwd, root, input, offset)
	})
	a.withParams("_monkeyai/workspace/read", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		stored, root, err := a.workspaceRoot(p["sessionId"].(string))
		if err != nil {
			return nil, err
		}
		return workspace.Read(stored.Cwd, root, p["path"].(string))
	})
	a.withParams("_monkeyai/workspace/stat", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		stored, root, err := a.workspaceRoot(p["sessionId"].(string))
		if err != nil {
			return nil, err
		}
		return workspace.Stat(stored.Cwd, root, p["path"].(string))
	})
	a.withParams("_monkeyai/workspace/changes", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		_, root, err := a.workspaceRoot(p["sessionId"].(string))
		if err != nil {
			return nil, err
		}
		return workspace.GitChanges(root)
	})
	a.withParams("_monkeyai/workspace/diff", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		stored, root, err := a.workspaceRoot(p["sessionId"].(string))
		if err != nil {
			return nil, err
		}
		return workspace.FileDiff(stored.Cwd, root, p["path"].(string))
	})
	a.withParams("_monkeyai/workspace/link", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id := p["sessionId"].(string)
		if err := a.requireSession(id); err != nil {
			return nil, err
		}
		stored, root, err := a.workspaceRoot(id)
		if err != nil {
			return nil, err
		}
		var ttl time.Duration
		value, hasTTL := p["ttl"].(float64)
		if hasTTL {
			ttl = time.Duration(value * float64(time.Millisecond))
		}
		// 附件在消息里是 file: URI，绝对路径也要能签：先归一到相对工作区的路径，与 read/stat 一致。
		rel, err := workspace.LinkPath(stored.Cwd, root, p["path"].(string))
		if err != nil {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		if authorization := access.FromContext(ctx); authorization != nil {
			purpose := filegrant.Resource
			if value, ok := p["purpose"].(string); ok {
				purpose = value
			}
			return a.remoteFileLink(ctx, device.FileRef{Identity: authorization.Authority().Identity(), SessionID: id, Path: rel}, purpose)
		}
		files, err := a.requireFiles()
		if err != nil {
			return nil, err
		}
		url, err := files.service.Link(id, rel, ttl, hasTTL)
		if err != nil {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		if p["purpose"] == "download" {
			url += "?download=1"
		}
		/*
			顺带回大小与修改时间：客户端用它们做本地缓存键，同一份文件不必
			反复下载。stat 失败不影响签发 —— 缺这两个字段时客户端退化成
			每次都下载，与改动前的行为一致。
		*/
		response := map[string]any{"url": files.base + url}
		if info, err := workspace.Stat(stored.Cwd, root, p["path"].(string)); err == nil && info.Exists {
			response["size"] = info.Size
			response["mtimeMs"] = info.MtimeMs
		}
		return response, nil
	})
	a.withParams("_monkeyai/workspace/publish", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		id := p["sessionId"].(string)
		if err := a.requireSession(id); err != nil {
			return nil, err
		}
		files, err := a.requireFiles()
		if err != nil {
			return nil, err
		}
		url, err := files.service.Publish(id, p["path"].(string), p["content"].(string))
		if err != nil {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		return map[string]any{"url": files.base + url}, nil
	})
	// 输入框 @ 引用文件的候选；首页还没有会话，只能给选好的文件夹，校验与 session/new 的 cwd 一致
	a.withParams("_monkeyai/workspace/search", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		sessionID, hasSession := p["sessionId"].(string)
		cwd, hasCwd := p["cwd"].(string)
		if hasSession == hasCwd {
			return nil, jsonrpc.InvalidParams("invalid_scope")
		}
		query := p["query"].(string)
		if text.CodePointLength(strings.TrimSpace(query)) > workspace.SearchQueryMax || strings.ContainsRune(query, 0) {
			return nil, jsonrpc.InvalidParams("invalid_query")
		}
		limit := workspace.SearchLimitDefault
		if value, ok := p["limit"].(float64); ok {
			if value != float64(int(value)) || value < 1 || value > workspace.SearchLimitMax {
				return nil, jsonrpc.InvalidParams("invalid_limit")
			}
			limit = int(value)
		}
		var root string
		if hasSession {
			if err := a.requireSession(sessionID); err != nil {
				return nil, err
			}
			_, resolved, err := a.workspaceRoot(sessionID)
			if err != nil {
				return nil, err
			}
			root = resolved
		} else {
			if !filepath.IsAbs(cwd) || !folderAvailable(cwd) {
				return nil, jsonrpc.InvalidParams("invalid_cwd")
			}
			resolved, err := workspace.Root(cwd)
			if err != nil {
				return nil, jsonrpc.Internal(err.Error())
			}
			root = resolved
		}
		return workspace.Search(root, query, limit)
	})
}
