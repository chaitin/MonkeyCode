package kb

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestLearningLeaseRenewalAndLoss(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	var calls atomic.Int32
	lost := errors.New("lease lost")
	err := withLearningLease(ctx, time.Millisecond, func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() }, func(context.Context) error {
		if calls.Add(1) == 2 {
			return lost
		}
		return nil
	})
	if !errors.Is(err, lost) || calls.Load() != 2 {
		t.Fatalf("err=%v calls=%d", err, calls.Load())
	}
}

func TestLearningLeaseStopsAfterWork(t *testing.T) {
	expected := errors.New("processing failed")
	err := withLearningLease(t.Context(), time.Hour, func(context.Context) error { return expected }, func(context.Context) error { t.Error("unexpected heartbeat"); return nil })
	if !errors.Is(err, expected) {
		t.Fatal(err)
	}
}
