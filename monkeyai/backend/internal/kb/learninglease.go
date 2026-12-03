package kb

import (
	"context"
	"time"
)

// Cancel work when its lease cannot be renewed. Join the heartbeat before job
// completion so it cannot race with a succeeded/failed status transition.
func withLearningLease(ctx context.Context, interval time.Duration, run func(context.Context) error, renew func(context.Context) error) error {
	work, cancel := context.WithCancelCause(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-work.Done():
				return
			case <-ticker.C:
				refresh, stop := context.WithTimeout(work, 10*time.Second)
				err := renew(refresh)
				stop()
				if err != nil {
					cancel(err)
					return
				}
			}
		}
	}()
	err := run(work)
	cancel(nil)
	<-done
	if cause := context.Cause(work); cause != nil && cause != context.Canceled {
		return cause
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}
