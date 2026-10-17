// [INPUT]: 依赖签名租约夹具和可推进的时钟。
// [OUTPUT]: 验证墙钟偏差、往返不确定度、授时年龄及重新核验。
// [POS]: 文件凭据时间窗口与 fresh 授权的安全边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestFileTimeUsesSignedClockAndCapsTicketLifetime(t *testing.T) {
	f := fixture(t, FilesRead, SessionRead)
	request, err := f.manager.Prepare(f.assertion(t, f.auth))
	if err != nil {
		t.Fatal(err)
	}
	update := f.update(request)
	server := f.clock.now().Add(-24 * time.Hour)
	update.ServerTime = server.UTC().Format(time.RFC3339Nano)
	update.TicketRemainingMS = 10_000
	update.TTLMS = 10_000
	f.clock.advance(2 * time.Second)
	ctx, err := f.manager.Apply(request.Nonce, f.signed(t, update))
	if err != nil {
		t.Fatal(err)
	}
	estimate, issued, expires, err := ctx.IssueWindow(5 * time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if estimate.RTTMS != 2000 || estimate.UncertaintyMS != 1001 || estimate.OffsetMS > -23*time.Hour.Milliseconds() {
		t.Fatalf("clock diagnostic: %+v", estimate)
	}
	if diagnostics := f.manager.ClockDiagnostics(); diagnostics == nil || !diagnostics.Usable || diagnostics.RTTMS != 2000 {
		t.Fatalf("clock diagnostics missing: %+v", diagnostics)
	}
	if !issued.Before(server.Add(time.Second)) || expires.Sub(issued) != 8*time.Second {
		t.Fatalf("unsafe expiry: %s %s", issued, expires)
	}
	f.clock.advance(7 * time.Second)
	_, _, expiresLater, err := ctx.IssueWindow(5 * time.Minute)
	if err != nil || expiresLater.After(expires) {
		t.Fatalf("ticket lifetime extended: %s %v", expiresLater, err)
	}
}

func TestUncertainOrOldClockCannotIssueGrants(t *testing.T) {
	now := time.Now()
	for _, reference := range []clockReference{{server: now, local: now, rtt: 11 * time.Second}, {server: now, local: now.Add(-MaxClockAge - time.Millisecond)}, {server: now, local: now.Add(time.Second)}} {
		if _, err := reference.estimate(now); !errors.Is(err, ErrClock) {
			t.Fatalf("unsafe clock accepted: %v", err)
		}
	}
}

func TestFreshAccessRechecksCurrentConnectionAndRejectsGrace(t *testing.T) {
	f := fixture(t, FilesRead, SessionRead)
	request, err := f.manager.Prepare(f.assertion(t, f.auth))
	if err != nil {
		t.Fatal(err)
	}
	current, err := f.manager.Apply(request.Nonce, f.signed(t, f.update(request)))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	fresh, err := f.manager.Fresh(context.Background(), current, FilesRead, func(_ context.Context, r LeaseRequest) (string, error) {
		calls++
		if !r.RequireFresh {
			t.Fatal("cached renewal used for file signing")
		}
		return f.signed(t, f.update(r)), nil
	})
	if err != nil || calls != 1 {
		t.Fatalf("fresh check: %d %v", calls, err)
	}
	if _, _, _, err := fresh.IssueWindow(time.Minute); err != nil {
		t.Fatal(err)
	}
	_, err = f.manager.Fresh(context.Background(), current, FilesRead, func(_ context.Context, r LeaseRequest) (string, error) {
		u := f.update(r)
		u.VerificationState = "grace"
		return f.signed(t, u), nil
	})
	if !errors.Is(err, ErrFreshRequired) {
		t.Fatalf("grace issued a new grant: %v", err)
	}
	f.clock.advance(LeaseTTL)
	_, err = f.manager.Fresh(context.Background(), current, FilesRead, func(context.Context, LeaseRequest) (string, error) {
		t.Fatal("expired context reached control plane")
		return "", nil
	})
	if err == nil {
		t.Fatal("expired context reactivated")
	}
}
