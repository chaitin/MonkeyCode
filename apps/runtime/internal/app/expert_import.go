// [INPUT]: 本机专家 ZIP 路径、预检摘要、连接器映射及个人资源客户端。
// [OUTPUT]: 注册专家包预检和导入 RPC；依赖创建后一次刷新相关目录。
// [POS]: 仅本机路径入口，不开放远程 ACP，不自动重放跨资源写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (a *App) registerExpertImports() {
	a.withParams("_monkeyai/resources/experts/discover", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		pkg, err := store.ReadExpertPackage(p["path"].(string))
		if err != nil {
			return nil, err
		}
		return pkg.Preview(), nil
	})
	a.withParams("_monkeyai/resources/experts/import", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if _, err := a.requireCatalog(); err != nil {
			return nil, err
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
		// 所有资源都从同一份内存快照创建，不在上传途中重新读取来源 ZIP。
		result, err := a.resourceClient.ImportExpert(ctx, pkg, mapping)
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
				a.resources.RefreshAfterMutation(ctx, kinds)
				a.sessions.Resources().RefreshCatalogs()
				go a.sessions.Resources().Apply(context.Background())
			}
		}
		return map[string]any{"result": result, "config": a.configReply(ctx, conn)}, nil
	})
}
