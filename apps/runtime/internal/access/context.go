// [INPUT]: 依赖已应用的签名租约与调用方 context。
// [OUTPUT]: 提供不可伪造的远程访问上下文、权限查询与连接取消传播。
// [POS]: HTTP、ACP 和会话模块读取的授权边界；零值不具备权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"context"
	"slices"
)

type Context struct {
	manager *Manager
	lease   *lease
}

func (c *Context) Issuer() string {
	if c == nil || c.manager == nil {
		return ""
	}
	return c.manager.opts.Verifier.issuer
}

// Allows 每次同时检查权限和本地期限，不能仅检查建连时的签名。
func (c *Context) Allows(scope string) bool {
	if c == nil || c.manager == nil || c.lease == nil {
		return false
	}
	m := c.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sweep(m.opts.Now())
	return !m.closed && c.lease.ctx.Err() == nil && slices.Contains(c.lease.auth.Scopes, scope)
}

func (c *Context) Authority() Authority {
	if c == nil || c.lease == nil {
		return Authority{}
	}
	return c.lease.auth.clone()
}

// Attach 保留请求本身的期限，同时让租约撤销/到期取消请求与 WebSocket。
func (c *Context) Attach(parent context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(parent)
	if c == nil || c.lease == nil {
		cancel()
		return ctx, cancel
	}
	stop := context.AfterFunc(c.lease.ctx, cancel)
	if c.lease.ctx.Err() != nil {
		cancel()
	}
	return context.WithValue(ctx, contextKey{}, c), func() { stop(); cancel() }
}

type contextKey struct{}

func FromContext(ctx context.Context) *Context {
	value, _ := ctx.Value(contextKey{}).(*Context)
	return value
}
