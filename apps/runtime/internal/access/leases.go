// [INPUT]: 依赖已验证断言、匹配 nonce 的签名租约和本地单调时钟。
// [OUTPUT]: 提供有界租约请求、续租、撤销和随授权失效的访问上下文。
// [POS]: 执行端访问寿命的唯一判定方；控制面墙钟不参与本地到期比较。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

type ManagerOptions struct {
	Identity     device.Identity
	BootID       string
	Epoch        uint64
	GrantVersion uint64
	Verifier     *Verifier
	Now          func() time.Time
}

type pendingLease struct {
	request          LeaseRequest
	started          time.Time
	assertionExpires string
}
type lease struct {
	auth              Authority
	ctx               context.Context
	cancel            context.CancelCauseFunc
	deadline          time.Time
	verified          time.Time
	ticketDeadline    time.Time
	verificationState string
	clock             clockReference
	timer             *time.Timer
}
type connectionRecord struct {
	auth           Authority
	revokedThrough uint64
	sequence       uint64
	lease          *lease
	exchange       chan struct{}
}

type Manager struct {
	opts        ManagerOptions
	mu          sync.Mutex
	sequence    uint64
	pending     map[string]pendingLease
	connections map[string]*connectionRecord
	closed      bool
	done        chan struct{}
	exchanges   chan struct{}
}

func NewManager(options ManagerOptions) (*Manager, error) {
	id, err := options.Identity.Normalized()
	if err != nil || !tunnel.ValidUUID(options.BootID) || options.Epoch == 0 || options.Epoch > tunnel.MaxSafeInteger || options.GrantVersion == 0 || options.GrantVersion > tunnel.MaxSafeInteger || options.Verifier == nil {
		return nil, ErrIdentity
	}
	options.Identity = id
	if options.Now == nil {
		options.Now = time.Now
	}
	return &Manager{opts: options, pending: map[string]pendingLease{}, connections: map[string]*connectionRecord{}, exchanges: make(chan struct{}, MaxPendingLeases), done: make(chan struct{})}, nil
}

func (m *Manager) checkTarget(auth Authority) error {
	if auth.Validate() != nil || auth.Identity() != m.opts.Identity || auth.Epoch != m.opts.Epoch || auth.GrantVersion != m.opts.GrantVersion {
		return ErrIdentity
	}
	return nil
}

// Prepare 为每次新业务访问要求实时核验，即使 connection_id 已有有效租约。
func (m *Manager) Prepare(encodedAssertion string) (LeaseRequest, error) {
	assertion, err := m.opts.Verifier.Assertion(encodedAssertion)
	if err != nil {
		return LeaseRequest{}, err
	}
	if err := m.checkTarget(assertion.Auth); err != nil {
		return LeaseRequest{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.begin(assertion.Auth, true, assertion.ExpiresAt)
}

// Renew 只延续仍有效的既有连接；失效后重新进入 Prepare。
func (m *Manager) Renew(connectionID string) (LeaseRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sweep(m.opts.Now())
	record := m.connections[connectionID]
	if record == nil || record.lease == nil || record.lease.ctx.Err() != nil {
		return LeaseRequest{}, ErrLease
	}
	return m.begin(record.auth, false, "")
}

// CancelRequest 回收已取消或交换失败的请求，不改变既有连接的租约。
func (m *Manager) CancelRequest(nonce string) { m.mu.Lock(); delete(m.pending, nonce); m.mu.Unlock() }

// begin 的调用方持有 mu；网络交换在锁外执行。
func (m *Manager) begin(auth Authority, fresh bool, assertionExpires string) (LeaseRequest, error) {
	if m.closed {
		return LeaseRequest{}, ErrRevoked
	}
	now := m.opts.Now()
	m.sweep(now)
	if len(m.pending) >= MaxPendingLeases || m.sequence == tunnel.MaxSafeInteger {
		return LeaseRequest{}, ErrLimit
	}
	_, err := m.observe(auth)
	if err != nil {
		return LeaseRequest{}, err
	}
	nonce := make([]byte, 32)
	if _, err := rand.Read(nonce); err != nil {
		return LeaseRequest{}, err
	}
	m.sequence++
	request := LeaseRequest{Type: "access_lease_request", Auth: auth.clone(), Nonce: base64.RawURLEncoding.EncodeToString(nonce), Sequence: m.sequence, BootID: m.opts.BootID, RequireFresh: fresh}
	saved := request
	saved.Auth = auth.clone()
	m.pending[request.Nonce] = pendingLease{request: saved, started: now, assertionExpires: assertionExpires}
	return request, nil
}

func (m *Manager) observe(auth Authority) (*connectionRecord, error) {
	if m.closed {
		return nil, ErrRevoked
	}
	record := m.connections[auth.ConnectionID]
	if record == nil {
		if len(m.connections) >= MaxRememberedConnections {
			return nil, ErrLimit
		}
		record = &connectionRecord{auth: auth.clone()}
		m.connections[auth.ConnectionID] = record
	} else {
		if auth.AccessVersion <= record.revokedThrough {
			return nil, ErrRevoked
		}
		if auth.AccessVersion < record.auth.AccessVersion {
			return nil, ErrReplay
		}
		if record.auth.ConnectionID == "" {
			record.auth = auth.clone()
		}
		if record.auth.ClientGrantID != auth.ClientGrantID {
			return nil, ErrIdentity
		}
		if auth.AccessVersion == record.auth.AccessVersion && !auth.equal(record.auth) {
			m.revoke(record, auth.AccessVersion)
			return nil, ErrIdentity
		}
		if auth.AccessVersion > record.auth.AccessVersion {
			// 真实签名已声明权限代次变化，旧流立即停止，不等待新租约成功。
			m.end(record.lease, ErrRevoked)
			record.auth = auth.clone()
		}
	}
	if record.exchange == nil {
		record.exchange = make(chan struct{}, 1)
	}
	return record, nil
}

// Apply 必须关联调用方正在等待的 nonce，不能把另一并发请求的合法回应交给它。
func (m *Manager) Apply(expectedNonce, encodedUpdate string) (*Context, error) {
	update, err := m.opts.Verifier.Lease(encodedUpdate)
	if err != nil {
		return nil, err
	}
	if update.Nonce != expectedNonce {
		return nil, ErrReplay
	}
	if m.checkTarget(update.Auth) != nil || update.BootID != m.opts.BootID {
		return nil, ErrIdentity
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, ErrRevoked
	}
	now := m.opts.Now()
	m.sweep(now)
	pending, exists := m.pending[update.Nonce]
	if !exists || pending.request.Sequence != update.Sequence || !pending.request.Auth.equal(update.Auth) {
		return nil, ErrReplay
	}
	delete(m.pending, update.Nonce)
	if pending.request.RequireFresh && pending.assertionExpires != "" {
		// 两个时刻均来自控制面签名；不与执行设备墙钟比较。
		expires, expiryErr := time.Parse(time.RFC3339Nano, pending.assertionExpires)
		issued, issueErr := time.Parse(time.RFC3339Nano, update.ServerTime)
		if expiryErr != nil || issueErr != nil || !issued.Before(expires) {
			return nil, ErrLease
		}
	}
	record := m.connections[update.Auth.ConnectionID]
	if record == nil || update.Auth.AccessVersion <= record.revokedThrough {
		return nil, ErrRevoked
	}
	if update.Sequence <= record.sequence || !record.auth.equal(update.Auth) {
		return nil, ErrReplay
	}
	deadline := pending.started.Add(time.Duration(update.TTLMS) * time.Millisecond)
	verified := pending.started.Add(-time.Duration(update.AuthAgeMS) * time.Millisecond)
	ticketDeadline := pending.started.Add(time.Duration(update.TicketRemainingMS) * time.Millisecond)
	current := record.lease
	active := current != nil && current.ctx.Err() == nil
	if update.VerificationState == "grace" {
		if pending.request.RequireFresh || !active || !current.auth.equal(update.Auth) {
			return nil, ErrFreshRequired
		}
		// 缓存回应永远不能推进最后成功核验时间或原票据期限。
		verified = earlier(verified, current.verified)
		ticketDeadline = earlier(ticketDeadline, current.ticketDeadline)
	}
	deadline = earlier(deadline, earlier(ticketDeadline, verified.Add(MaxAuthAge)))
	if !now.Before(deadline) {
		return nil, ErrLease
	}
	if !active || !current.auth.equal(update.Auth) {
		if !pending.request.RequireFresh {
			return nil, ErrFreshRequired
		}
		if m.activeCount() >= MaxConnections {
			return nil, ErrLimit
		}
		m.end(current, ErrRevoked)
		ctx, cancel := context.WithCancelCause(context.Background())
		current = &lease{auth: update.Auth.clone(), ctx: ctx, cancel: cancel}
		record.lease = current
	}
	current.deadline, current.verified, current.ticketDeadline = deadline, verified, ticketDeadline
	current.verificationState = update.VerificationState
	serverTime, _ := time.Parse(time.RFC3339Nano, update.ServerTime)
	current.clock = clockReference{server: serverTime, local: now, rtt: now.Sub(pending.started)}
	record.sequence = update.Sequence
	if current.timer != nil {
		current.timer.Stop()
	}
	current.timer = time.AfterFunc(deadline.Sub(now), func() { m.Sweep() })
	return &Context{manager: m, lease: current}, nil
}

func earlier(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
func (m *Manager) activeCount() int {
	count := 0
	for _, record := range m.connections {
		if record.lease != nil && record.lease.ctx.Err() == nil {
			count++
		}
	}
	return count
}
func (m *Manager) end(value *lease, reason error) {
	if value == nil {
		return
	}
	if value.timer != nil {
		value.timer.Stop()
	}
	value.cancel(reason)
}
func (m *Manager) sweep(now time.Time) {
	for nonce, pending := range m.pending {
		if !now.Before(pending.started.Add(LeaseTTL)) {
			delete(m.pending, nonce)
		}
	}
	for _, record := range m.connections {
		if record.lease != nil && !now.Before(record.lease.deadline) {
			m.end(record.lease, ErrLease)
		}
	}
}

// Sweep 也供休眠/时钟诊断触发；生产计时器会在每次租约截止时调用。
func (m *Manager) Sweep() { m.mu.Lock(); defer m.mu.Unlock(); m.sweep(m.opts.Now()) }

func (m *Manager) Revoke(encodedMessage string) error {
	message, err := m.opts.Verifier.Revocation(encodedMessage)
	if err != nil {
		return err
	}
	id := device.Identity{ServerID: message.ServerID, UserID: message.OwnerID, MachineID: message.MachineID}
	if id != m.opts.Identity || message.Epoch != m.opts.Epoch || message.BootID != m.opts.BootID {
		return ErrIdentity
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if message.ConnectionID == "" {
		m.close()
		return nil
	}
	record := m.connections[message.ConnectionID]
	if record == nil {
		if len(m.connections) >= MaxRememberedConnections {
			m.close()
			return ErrLimit
		}
		record = &connectionRecord{}
		m.connections[message.ConnectionID] = record
	}
	m.revoke(record, message.AccessVersion)
	for nonce, pending := range m.pending {
		if pending.request.Auth.ConnectionID == message.ConnectionID && pending.request.Auth.AccessVersion <= message.AccessVersion {
			delete(m.pending, nonce)
		}
	}
	return nil
}

func (m *Manager) revoke(record *connectionRecord, version uint64) {
	if version > record.revokedThrough {
		record.revokedThrough = version
	}
	if record.lease != nil && record.lease.auth.AccessVersion <= version {
		m.end(record.lease, ErrRevoked)
	}
}
func (m *Manager) close() {
	if m.closed {
		return
	}
	m.closed = true
	close(m.done)
	for _, record := range m.connections {
		m.end(record.lease, ErrRevoked)
	}
	clear(m.pending)
}

// Close 用于隧道、账号或休眠生命周期变化。旧 epoch 的上下文不能恢复。
func (m *Manager) Close() { m.mu.Lock(); defer m.mu.Unlock(); m.close() }

func (m *Manager) Done() <-chan struct{} { return m.done }

// ActiveConnections 返回仍有有效租约的连接，供控制通道按预算续租。
func (m *Manager) ActiveConnections() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sweep(m.opts.Now())
	var ids []string
	for id, record := range m.connections {
		if record.lease != nil && record.lease.ctx.Err() == nil {
			ids = append(ids, id)
		}
	}
	return ids
}
