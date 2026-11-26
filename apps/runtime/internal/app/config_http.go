// [INPUT]: 依赖配置视图、资源查询、参数表和资源管理权限。
// [OUTPUT]: 写入广播前生成配置回执，提供资源正文读取；本机设置页可在写入后按修订后台取视图，ACP 和 HTTP 共用参数校验。
// [POS]: 配置传输边界；查询可准备缓存，设置写入、主动重试和测试命令不能走此入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func (a *App) registerConfigRead() {
	a.initReadHTTP()
	a.configReads = true
	a.withParams("_monkeyai/config/get", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		return a.configReply(ctx, conn), nil
	})
}

func (a *App) configReply(ctx context.Context, conn *jsonrpc.Conn) map[string]any {
	if access.FromContext(ctx) != nil && a.clients.ConfigHTTP(conn) {
		return a.configReference()
	}
	return a.configView()
}

// 先分配回执修订，使收到通知后立即读取的快照也能满足这次写入。
func (a *App) notifyConfigWrite(ctx context.Context, conn *jsonrpc.Conn) map[string]any {
	reply := a.configReply(ctx, conn)
	a.broadcast("_monkeyai/config/changed", map[string]any{})
	return reply
}

func (a *App) configReference() map[string]any {
	return map[string]any{"_meta": map[string]any{"configRead": map[string]any{"version": 1, "viewRevision": a.nextConfigRevision()}}}
}

func (a *App) catalogWriteReply(ctx context.Context, conn *jsonrpc.Conn, p params) map[string]any {
	mode := catalogRefreshMode(p)
	if access.FromContext(ctx) == nil && (mode == "background" || mode == "afterCredential") {
		return a.configReference()
	}
	return a.configReply(ctx, conn)
}

func (a *App) configReadHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context) {
	readers := maps.Clone(a.resourceReaders)
	if readers == nil {
		readers = map[string]readonlyQuery{}
	}
	if a.configReads {
		readers["_monkeyai/config/get"] = func(_ context.Context, raw json.RawMessage) (any, error) {
			if _, err := parseParams(raw); err != nil {
				return nil, err
			}
			return a.configView(), nil
		}
	}
	a.readHTTP(w, r, auth, access.ResourcesManage, "config", readers)
}

// withConfigReadParams 不改变用户配置；查询可沿用既有缓存准备，两个入口共用校验与实现。
func (a *App) withConfigReadParams(method string, run func(context.Context, params) (any, error)) {
	if a.resourceReaders == nil {
		a.resourceReaders = map[string]readonlyQuery{}
	}
	a.initReadHTTP()
	a.resourceReaders[method] = func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := checkedParams(method, raw)
		if err != nil {
			return nil, err
		}
		return run(ctx, p)
	}
	a.withParams(method, func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) { return run(ctx, p) })
}
