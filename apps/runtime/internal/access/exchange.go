// [INPUT]: 依赖访问断言、连接租约与中转的控制消息交换回调。
// [OUTPUT]: 提供有界且按 connection_id 串行的首次授权和后台续租。
// [POS]: 请求租约的生产入口；防止同一连接的并发 HTTP 与续租相互挤掉序号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"context"
	"slices"
)

type Exchange func(context.Context, LeaseRequest) (string, error)

func (m *Manager) Authorize(ctx context.Context, encoded, required string, exchange Exchange) (*Context, error) {
	assertion, err := m.opts.Verifier.Assertion(encoded)
	if err != nil {
		return nil, err
	}
	if err := m.checkTarget(assertion.Auth); err != nil {
		return nil, err
	}
	if !slices.Contains(assertion.Auth.Scopes, required) {
		return nil, ErrPermission
	}
	m.mu.Lock()
	record, err := m.observe(assertion.Auth)
	var gate chan struct{}
	if err == nil {
		gate = record.exchange
	}
	m.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return m.exchange(ctx, gate, func() (LeaseRequest, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.begin(assertion.Auth, true, assertion.ExpiresAt)
	}, exchange)
}

func (m *Manager) Refresh(ctx context.Context, connectionID string, exchange Exchange) error {
	m.mu.Lock()
	record := m.connections[connectionID]
	var gate chan struct{}
	if record != nil {
		gate = record.exchange
	}
	m.mu.Unlock()
	if gate == nil {
		return ErrLease
	}
	_, err := m.exchange(ctx, gate, func() (LeaseRequest, error) { return m.Renew(connectionID) }, exchange)
	return err
}

// Fresh 复核已认证连接，不能从过期或其他 manager 的上下文恢复授权。
func (m *Manager) Fresh(ctx context.Context, current *Context, scope string, exchange Exchange) (*Context, error) {
	if current == nil || current.manager != m || current.lease == nil {
		return nil, ErrLease
	}
	if !current.Allows(scope) {
		return nil, ErrPermission
	}
	m.mu.Lock()
	record := m.connections[current.lease.auth.ConnectionID]
	var gate chan struct{}
	if record != nil && record.lease == current.lease {
		gate = record.exchange
	}
	m.mu.Unlock()
	if gate == nil {
		return nil, ErrLease
	}
	return m.exchange(ctx, gate, func() (LeaseRequest, error) {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.sweep(m.opts.Now())
		if m.closed || current.lease.ctx.Err() != nil || record.lease != current.lease {
			return LeaseRequest{}, ErrLease
		}
		return m.begin(current.lease.auth, true, "")
	}, exchange)
}

func (m *Manager) exchange(ctx context.Context, gate chan struct{}, begin func() (LeaseRequest, error), exchange Exchange) (*Context, error) {
	if exchange == nil {
		return nil, ErrFreshRequired
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case m.exchanges <- struct{}{}:
	default:
		return nil, ErrLimit
	}
	defer func() { <-m.exchanges }()
	select {
	case gate <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-gate }()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	request, err := begin()
	if err != nil {
		return nil, err
	}
	defer m.CancelRequest(request.Nonce)
	encoded, err := exchange(ctx, request)
	if err != nil {
		return nil, ErrFreshRequired
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return m.Apply(request.Nonce, encoded)
}
