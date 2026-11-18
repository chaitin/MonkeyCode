/**
 * [INPUT]: 依赖会话生命周期、上报服务和宿主连接身份。
 * [OUTPUT]: 提供统计状态与退出准备的 ACP 请求。
 * [POS]: app 的统计接口；退出准备取消凭据重读并暂停设备，排空会话统计后才撤销凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package app

import (
	"context"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func (a *App) registerReporting() {
	a.withParams("_monkeyai/reporting/status", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) { return a.reporting.Status(), nil })
	a.withParams("_monkeyai/auth/logout/prepare", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidParams("capability_only")
		}
		a.authMu.Lock()
		defer a.authMu.Unlock()
		a.beginLogout()
		a.mu.Lock()
		a.closing = true
		a.mu.Unlock()
		closeCtx, cancel := context.WithTimeout(ctx, closeSessionsTimeout)
		done := make(chan struct{})
		go func() { a.sessions.CloseAll(closeCtx); close(done) }()
		select {
		case <-done:
		case <-closeCtx.Done():
		}
		cancel()
		drainCtx, stop := context.WithTimeout(ctx, 3*time.Second)
		a.reporting.Drain(drainCtx)
		stop()
		return a.reporting.Status(), nil
	})
}
