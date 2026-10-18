// [INPUT]: 依赖真实 Ed25519 签名和可推进的租约时钟。
// [OUTPUT]: 验证在途耗时、宽限硬截止、撤销、权限收窄、防重放和容量。
// [POS]: 访问生命周期的安全回归；不等待真实三分钟或修改系统时钟。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

type leaseClock struct {
	mu    sync.Mutex
	value time.Time
}

func (c *leaseClock) now() time.Time          { c.mu.Lock(); defer c.mu.Unlock(); return c.value }
func (c *leaseClock) advance(d time.Duration) { c.mu.Lock(); c.value = c.value.Add(d); c.mu.Unlock() }

type accessFixture struct {
	clock    *leaseClock
	manager  *Manager
	key      ed25519.PrivateKey
	verifier *Verifier
	auth     Authority
}

func fixture(t *testing.T, scopes ...string) *accessFixture {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	v, err := NewVerifier("https://control.example.test", []SigningKey{{ID: "test-key", Algorithm: "Ed25519", PublicKey: base64.RawURLEncoding.EncodeToString(pub)}})
	if err != nil {
		t.Fatal(err)
	}
	if len(scopes) == 0 {
		scopes = []string{SessionRead}
	}
	slices.Sort(scopes)
	auth := Authority{ServerID: uuid.NewString(), OwnerID: uuid.NewString(), MachineID: uuid.NewString(), ConnectionID: uuid.NewString(), ClientGrantID: uuid.NewString(), GrantVersion: 3, AccessVersion: 1, Epoch: 7, Scopes: scopes}
	clock := &leaseClock{value: time.Now()}
	m, err := NewManager(ManagerOptions{Identity: auth.Identity(), BootID: uuid.NewString(), Epoch: auth.Epoch, GrantVersion: auth.GrantVersion, Verifier: v, Now: clock.now})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Close)
	return &accessFixture{clock: clock, manager: m, key: key, verifier: v, auth: auth}
}
func (f *accessFixture) signed(t *testing.T, value signedPayload) string {
	t.Helper()
	encoded, err := Sign(value, f.key)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}
func (f *accessFixture) assertion(t *testing.T, auth Authority) string {
	return f.signed(t, Assertion{Type: AssertionType, Issuer: f.verifier.issuer, Audience: Audience, KeyID: "test-key", Auth: auth, ExpiresAt: f.clock.now().Add(MaxTicketTTL).UTC().Format(time.RFC3339Nano)})
}
func (f *accessFixture) prepare(t *testing.T) LeaseRequest {
	t.Helper()
	request, err := f.manager.Prepare(f.assertion(t, f.auth))
	if err != nil {
		t.Fatal(err)
	}
	return request
}
func (f *accessFixture) update(request LeaseRequest) LeaseUpdate {
	return LeaseUpdate{Type: LeaseType, Issuer: f.verifier.issuer, Audience: Audience, KeyID: "test-key", Auth: request.Auth, Nonce: request.Nonce, Sequence: request.Sequence, BootID: request.BootID, TTLMS: 60_000, TicketRemainingMS: 900_000, ServerTime: f.clock.now().UTC().Format(time.RFC3339Nano), VerificationState: "fresh"}
}
func (f *accessFixture) apply(t *testing.T, update LeaseUpdate) *Context {
	t.Helper()
	value, err := f.manager.Apply(update.Nonce, f.signed(t, update))
	if err != nil {
		t.Fatal(err)
	}
	return value
}
func (f *accessFixture) revoke(connection string, version uint64) Revocation {
	return Revocation{Type: RevocationType, Issuer: f.verifier.issuer, Audience: Audience, KeyID: "test-key", ServerID: f.auth.ServerID, OwnerID: f.auth.OwnerID, MachineID: f.auth.MachineID, BootID: f.manager.opts.BootID, Epoch: f.auth.Epoch, ConnectionID: connection, AccessVersion: version}
}

func TestLeaseStartsWhenRequestedAndIgnoresPeerWallClock(t *testing.T) {
	f := fixture(t)
	request := f.prepare(t)
	update := f.update(request)
	update.ServerTime = f.clock.now().Add(-24 * time.Hour).UTC().Format(time.RFC3339Nano)
	f.clock.advance(55 * time.Second)
	authorized := f.apply(t, update)
	if !authorized.Allows(SessionRead) || authorized.Allows(SessionControl) {
		t.Fatal("incorrect permissions")
	}
	ctx, cancel := authorized.Attach(context.Background())
	defer cancel()
	f.clock.advance(5 * time.Second)
	f.manager.Sweep()
	if authorized.Allows(SessionRead) {
		t.Fatal("received time restarted the lease")
	}
	select {
	case <-ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("expired lease did not close observer")
	}
	request = f.prepare(t)
	update = f.update(request)
	update.TTLMS = 5_000
	f.clock.advance(6 * time.Second)
	if _, err := f.manager.Apply(update.Nonce, f.signed(t, update)); !errors.Is(err, ErrLease) {
		t.Fatalf("late lease accepted: %v", err)
	}
}

func TestGraceCannotMoveThe180SecondDeadline(t *testing.T) {
	f := fixture(t)
	authorized := f.apply(t, f.update(f.prepare(t)))
	previous := time.Duration(0)
	for _, elapsed := range []time.Duration{20, 60, 100, 140, 179} {
		elapsed *= time.Second
		f.clock.advance(elapsed - previous)
		previous = elapsed
		request, err := f.manager.Renew(f.auth.ConnectionID)
		if err != nil {
			t.Fatal(err)
		}
		update := f.update(request)
		update.VerificationState = "grace"
		// 即使缓存错误地报告核验年龄为零，也不能延长本地保存的硬截止。
		f.apply(t, update)
		if !authorized.Allows(SessionRead) {
			t.Fatal("grace prematurely closed observer")
		}
	}
	f.clock.advance(time.Second)
	if authorized.Allows(SessionRead) {
		t.Fatal("grace survived 180 seconds")
	}
	if _, err := f.manager.Renew(f.auth.ConnectionID); !errors.Is(err, ErrLease) {
		t.Fatal(err)
	}
}

func TestGraceCannotExtendOriginalTicketOrAuthorizeNewAccess(t *testing.T) {
	f := fixture(t)
	update := f.update(f.prepare(t))
	update.TicketRemainingMS = 90_000
	authorized := f.apply(t, update)
	newRequest := f.prepare(t)
	grace := f.update(newRequest)
	grace.VerificationState = "grace"
	if _, err := f.manager.Apply(grace.Nonce, f.signed(t, grace)); !errors.Is(err, ErrFreshRequired) {
		t.Fatalf("new access used cache: %v", err)
	}
	for _, elapsed := range []time.Duration{20, 40} {
		f.clock.advance(elapsed * time.Second)
		request, err := f.manager.Renew(f.auth.ConnectionID)
		if err != nil {
			t.Fatal(err)
		}
		update := f.update(request)
		update.VerificationState = "grace"
		f.apply(t, update)
	}
	f.clock.advance(30 * time.Second)
	if authorized.Allows(SessionRead) {
		t.Fatal("cached ticket lifetime extended authorization")
	}
	other := fixture(t)
	first := other.update(other.prepare(t))
	first.VerificationState = "grace"
	if _, err := other.manager.Apply(first.Nonce, other.signed(t, first)); !errors.Is(err, ErrFreshRequired) {
		t.Fatal("first lease accepted grace", err)
	}
}

func TestLeasesRejectReplayedReorderedAndDifferentTargetMessages(t *testing.T) {
	f := fixture(t)
	first, second := f.prepare(t), f.prepare(t)
	secondMessage := f.signed(t, f.update(second))
	authorized, err := f.manager.Apply(second.Nonce, secondMessage)
	if err != nil {
		t.Fatal(err)
	}
	for _, message := range []string{secondMessage, f.signed(t, f.update(first))} {
		if _, err := f.manager.Apply(first.Nonce, message); !errors.Is(err, ErrReplay) {
			t.Fatalf("replay accepted: %v", err)
		}
	}
	wrong := f.update(f.prepare(t))
	wrong.Auth.MachineID = uuid.NewString()
	if _, err := f.manager.Apply(wrong.Nonce, f.signed(t, wrong)); !errors.Is(err, ErrIdentity) {
		t.Fatal(err)
	}
	wrong = f.update(f.prepare(t))
	wrong.BootID = uuid.NewString()
	if _, err := f.manager.Apply(wrong.Nonce, f.signed(t, wrong)); !errors.Is(err, ErrIdentity) {
		t.Fatal(err)
	}
	if !authorized.Allows(SessionRead) {
		t.Fatal("invalid response destroyed a valid lease")
	}
	request := f.prepare(t)
	request.Auth.Scopes[0] = SessionControl
	if _, err := f.manager.Apply(request.Nonce, f.signed(t, f.update(request))); !errors.Is(err, ErrReplay) {
		t.Fatal("mutable request changed stored permissions", err)
	}
}

func TestRevocationStopsObserversAndConsumesPendingRenewals(t *testing.T) {
	f := fixture(t)
	authorized := f.apply(t, f.update(f.prepare(t)))
	request, err := f.manager.Renew(f.auth.ConnectionID)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.manager.Revoke(f.signed(t, f.revoke(f.auth.ConnectionID, 1))); err != nil {
		t.Fatal(err)
	}
	if authorized.Allows(SessionRead) {
		t.Fatal("revoked observer remains authorized")
	}
	if _, err := f.manager.Apply(request.Nonce, f.signed(t, f.update(request))); err == nil {
		t.Fatal("late renewal restored revoked access")
	}
	if _, err := f.manager.Prepare(f.assertion(t, f.auth)); !errors.Is(err, ErrRevoked) {
		t.Fatal(err)
	}
	// 撤销先于首次业务访问到达，也必须留下版本记录。
	unknown := uuid.NewString()
	if err := f.manager.Revoke(f.signed(t, f.revoke(unknown, 1))); err != nil {
		t.Fatal(err)
	}
	f.auth.ConnectionID = unknown
	if _, err := f.manager.Prepare(f.assertion(t, f.auth)); !errors.Is(err, ErrRevoked) {
		t.Fatal(err)
	}
	f.auth.AccessVersion = 2
	f.apply(t, f.update(f.prepare(t)))
	if err := f.manager.Revoke(f.signed(t, f.revoke("", 0))); err != nil {
		t.Fatal(err)
	}
	if _, err := f.manager.Prepare(f.assertion(t, f.auth)); !errors.Is(err, ErrRevoked) {
		t.Fatal("closed device revived", err)
	}
}

func TestPermissionVersionChangeImmediatelyInvalidatesOldContext(t *testing.T) {
	f := fixture(t, SessionControl, SessionRead)
	old := f.apply(t, f.update(f.prepare(t)))
	oldRequest, err := f.manager.Renew(f.auth.ConnectionID)
	if err != nil {
		t.Fatal(err)
	}
	f.auth.AccessVersion++
	f.auth.Scopes = []string{SessionRead}
	request := f.prepare(t)
	if old.Allows(SessionControl) {
		t.Fatal("old write permission survived newer signed version")
	}
	if _, err := f.manager.Apply(oldRequest.Nonce, f.signed(t, f.update(oldRequest))); err == nil {
		t.Fatal("older permission version restored")
	}
	current := f.apply(t, f.update(request))
	if !current.Allows(SessionRead) || current.Allows(SessionControl) {
		t.Fatal("scope narrowing failed")
	}
	auth := current.Authority()
	auth.Scopes[0] = SessionControl
	if current.Allows(SessionControl) {
		t.Fatal("caller mutated granted scopes")
	}
	// 同一权限版本不能改变权限集合。
	f.auth.Scopes = []string{SessionControl, SessionRead}
	if _, err := f.manager.Prepare(f.assertion(t, f.auth)); !errors.Is(err, ErrIdentity) {
		t.Fatal(err)
	}
	if current.Allows(SessionRead) {
		t.Fatal("conflicting signed authority did not fail closed")
	}
}

func TestPendingRequestsAndActiveConnectionsAreBounded(t *testing.T) {
	f := fixture(t)
	for range MaxPendingLeases {
		f.prepare(t)
	}
	if _, err := f.manager.Prepare(f.assertion(t, f.auth)); !errors.Is(err, ErrLimit) {
		t.Fatal(err)
	}
	f.clock.advance(LeaseTTL)
	var first string
	for i := 0; i < MaxConnections; i++ {
		f.auth.ConnectionID = uuid.NewString()
		if i == 0 {
			first = f.auth.ConnectionID
		}
		f.apply(t, f.update(f.prepare(t)))
	}
	f.auth.ConnectionID = uuid.NewString()
	overflow := f.prepare(t)
	if _, err := f.manager.Apply(overflow.Nonce, f.signed(t, f.update(overflow))); !errors.Is(err, ErrLimit) {
		t.Fatal(err)
	}
	if err := f.manager.Revoke(f.signed(t, f.revoke(first, 1))); err != nil {
		t.Fatal(err)
	}
	f.apply(t, f.update(f.prepare(t)))
}

func TestConcurrentRenewAndRevokeNeverRestoresAuthority(t *testing.T) {
	f := fixture(t)
	authorized := f.apply(t, f.update(f.prepare(t)))
	request, err := f.manager.Renew(f.auth.ConnectionID)
	if err != nil {
		t.Fatal(err)
	}
	update, revoke := f.signed(t, f.update(request)), f.signed(t, f.revoke(f.auth.ConnectionID, 1))
	var done sync.WaitGroup
	done.Add(2)
	go func() { defer done.Done(); _, _ = f.manager.Apply(request.Nonce, update) }()
	go func() { defer done.Done(); _ = f.manager.Revoke(revoke) }()
	done.Wait()
	if authorized.Allows(SessionRead) {
		t.Fatal("revocation lost race with renewal")
	}
}

func TestLeaseCompletionCannotUseAnotherRequestsValidReply(t *testing.T) {
	f := fixture(t)
	reader := f.prepare(t)
	f.auth.ConnectionID = uuid.NewString()
	f.auth.Scopes = []string{SessionControl, SessionRead}
	controller := f.prepare(t)
	encoded := f.signed(t, f.update(controller))
	if _, err := f.manager.Apply(reader.Nonce, encoded); !errors.Is(err, ErrReplay) {
		t.Fatal("another controller's response authorized the reader", err)
	}
	if _, err := f.manager.Apply(controller.Nonce, encoded); err != nil {
		t.Fatal("mismatched response consumed its legitimate pending request", err)
	}
	f.manager.CancelRequest(reader.Nonce)
	if _, err := f.manager.Apply(reader.Nonce, f.signed(t, f.update(reader))); !errors.Is(err, ErrReplay) {
		t.Fatal("cancelled request accepted a response", err)
	}
}
