package session

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func TestScheduledApprovalsReleaseAndReacquireCapacity(t *testing.T) {
	_, q, permission, calls := approvalFixture(t)
	pool := make(chan struct{}, 2)
	reserve := func() *ScheduledSlot {
		t.Helper()
		s := TryScheduledSlot(pool)
		if s == nil {
			t.Fatal("no available slot")
		}
		t.Cleanup(s.Close)
		return s
	}
	permission.slot = reserve()
	question := &Interaction{Kind: "question", RequestID: "q", slot: reserve()}
	if TryScheduledSlot(pool) != nil {
		t.Fatal("overcommitted running turns")
	}
	q.Enqueue("session", permission)
	q.Enqueue("other", question)
	t.Cleanup(func() { q.Clear("other") })
	third, fourth := reserve(), reserve()
	if calls.Load() != 0 {
		t.Fatal("waiting auto-answered")
	}
	answer := json.RawMessage(`{"outcome":{"outcome":"selected","optionId":"allow"}}`)
	ctx, stop := context.WithCancel(t.Context())
	stop()
	_, e := q.Answer(ctx, "session", permission.RequestID, permission.Version, uuid.NewString(), answer, nil)
	if !errors.Is(e, context.Canceled) || q.PendingKind("session") != "permission" || calls.Load() != 0 {
		t.Fatal("queued answer lost its review or exceeded capacity", e)
	}
	third.Close()
	_, e = q.Answer(t.Context(), "session", permission.RequestID, permission.Version, uuid.NewString(), answer, nil)
	if e != nil || calls.Load() != 1 || TryScheduledSlot(pool) != nil {
		t.Fatal("resumed outside budget", e)
	}
	fourth.Close()
	_, e = q.Answer(t.Context(), "other", "q", question.Version, uuid.NewString(), json.RawMessage(`{"answers":[{"selected":["yes"]}]}`), nil)
	if e != nil || calls.Load() != 2 || len(pool) != 2 {
		t.Fatal(e)
	}
}
