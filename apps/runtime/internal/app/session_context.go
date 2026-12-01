// [INPUT]: 依赖会话存储、活动消息投影、模型目录与工作区 Git 元信息。
// [OUTPUT]: 注册工作区上下文查询，返回已消费消息的画布引用；提供会话存在性与媒体模型读取。
// [POS]: app 的会话上下文读取边界；输入选区每次来自 runtime 投影，不新增持久状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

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

func (a *App) registerSessionContext() {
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
		result := map[string]any{"cwd": stored.Cwd, "branch": nil, "projectId": stored.ProjectID,
			"isDefaultWorkspace": stored.IsDefaultWorkspace != nil && *stored.IsDefaultWorkspace}
		git, branch := workspace.GitMetadata(stored.Cwd)
		result["git"] = git
		if p["checkForkWorktree"] == true && git {
			if e := workspace.CheckChatWorktree(stored.Cwd); e != nil {
				result["forkWorktreeReason"] = e.Error()
			} else {
				result["forkWorktree"] = true
			}
		}
		if branch != "" {
			result["branch"] = branch
		}
		if stored.ProjectID != "" {
			if projects, err := store.Projects(a.opts.ProfileDir); err == nil {
				for _, project := range projects {
					if project.ID == stored.ProjectID {
						result["projectName"] = project.Name
						break
					}
				}
			}
		}
		if stored.Model != "" {
			result["model"] = stored.Model
			if config, _ := a.models.RuntimeConfig(stored.Model, models.SavedThinking(stored.Thinking)); config != nil {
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
		ids, err := a.store.InputSelection(id)
		if err != nil {
			return nil, err
		}
		if ids != nil {
			result["inputSelection"] = map[string]any{"nodeIds": ids}
		}
		return result, nil
	})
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
