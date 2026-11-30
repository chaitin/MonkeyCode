// [INPUT]: 本机专家 ZIP 路径、预检摘要、连接器映射及个人资源客户端。
// [OUTPUT]: 预检与提交均核对只能复用的个人依赖。向发起连接报告进度，进度模式在后台刷新相关目录。
// [POS]: 仅本机路径入口，不开放远程 ACP，不自动重放跨资源写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (a *App) registerExpertImports() {
	a.withParams("_monkeyai/resources/experts/discover", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		kinds, err := expertReuseOnly(p)
		if err != nil {
			return nil, err
		}
		pkg, err := store.ReadExpertPackage(p["path"].(string))
		if err != nil {
			return nil, err
		}
		preview := pkg.Preview()
		if len(kinds) == 0 {
			return preview, nil
		}
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		return struct {
			store.ExpertImportPreview
			DependencyCheck controlplane.ExpertDependencyCheck `json:"dependencyCheck"`
		}{preview, a.resourceClient.CheckExpertDependencies(ctx, pkg, kinds)}, nil
	})
	a.withParams("_monkeyai/resources/experts/import", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
		}
		progressID, tracksProgress := p["progressId"].(string)
		kinds, err := expertReuseOnly(p)
		if err != nil {
			return nil, err
		}
		if tracksProgress {
			if _, err := store.ResourceID(progressID); err != nil {
				return nil, jsonrpc.InvalidParams("invalid_progress_id")
			}
		}
		mapping := map[string]string{}
		for slug, value := range objectOf(p["connectors"]) {
			id, ok := value.(string)
			if !ok {
				return nil, jsonrpc.InvalidParams("invalid_connectors")
			}
			mapping[slug] = id
		}
		pkg, err := store.ReadExpertPackage(p["path"].(string))
		if err != nil {
			return nil, err
		}
		if pkg.SHA256 != p["sha256"].(string) {
			return nil, errors.New("专家 ZIP 已发生变化，请重新选择并预览后导入")
		}
		books := objectOf(p["knowledgeBases"])
		if len(books) != len(pkg.KnowledgeBases) {
			return nil, jsonrpc.InvalidParams("invalid_knowledge_mapping")
		}
		for _, ref := range pkg.KnowledgeBases {
			raw, _ := books[ref].(string)
			id, err := store.ResourceID(raw)
			if err != nil {
				return nil, jsonrpc.InvalidParams("invalid_knowledge_mapping")
			}
			pkg.BoundKnowledgeIDs = append(pkg.BoundKnowledgeIDs, id)
		}
		// 所有资源都从同一份内存快照创建，不在上传途中重新读取来源 ZIP。
		var progress controlplane.ExpertImportObserver
		if progressID != "" {
			progress = func(step controlplane.ExpertImportProgress) {
				conn.Notify("_monkeyai/resources/experts/import_progress", map[string]any{"progressId": progressID, "progress": step})
			}
		}
		result, err := a.resourceClient.ImportExpertWithProgress(ctx, pkg, mapping, progress, kinds...)
		if err != nil {
			return nil, err
		}
		if a.resources != nil {
			kinds := []string{}
			// 回执未知时可能已经创建首个资源，不能只刷新已确认成功的类别。
			if len(result.Skills) > 0 || result.OutcomeUnknown {
				kinds = append(kinds, "skills")
			}
			if len(result.Rules) > 0 || result.OutcomeUnknown {
				kinds = append(kinds, "rules")
			}
			if len(kinds) > 0 || result.Expert != nil || result.OutcomeUnknown {
				kinds = append(kinds, "experts")
				if progressID != "" {
					go a.resources.RefreshAfterMutation(context.Background(), kinds)
				} else {
					a.refreshResourceDirectories(ctx, kinds)
				}
			}
		}
		return map[string]any{"result": result, "config": a.configReply(ctx, conn)}, nil
	})
}

func expertReuseOnly(p params) ([]string, error) {
	kinds := stringList(p["reuseOnly"])
	for _, kind := range kinds {
		if kind != "skill" && kind != "rule" {
			return nil, jsonrpc.InvalidParams("invalid_reuse_only")
		}
	}
	return kinds, nil
}
