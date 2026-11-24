package session

import (
	"context"
	"sync"
)

// 一个名额绑定一次定时轮次，不绑定聊天。等待输入不占名额，也不释放计划的数据库占位。
type ScheduledSlot struct {
	pool                                     chan struct{}
	done                                     chan struct{}
	mu                                       sync.Mutex
	held, closed, answering, parkAfterAnswer bool
	answers                                  sync.Mutex
}

func TryScheduledSlot(pool chan struct{}) *ScheduledSlot {
	select {
	case pool <- struct{}{}:
		return &ScheduledSlot{pool: pool, done: make(chan struct{}), held: true}
	default:
		return nil
	}
}

func (s *ScheduledSlot) releaseLocked() {
	if s.held {
		<-s.pool
		s.held = false
	}
}

func (s *ScheduledSlot) park() {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.answering {
		s.parkAfterAnswer = true
	} else {
		s.releaseLocked()
	}
}

func (s *ScheduledSlot) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closed {
		s.closed = true
		close(s.done)
		s.releaseLocked()
	}
}

// 先重新取得名额才把已受理的人工答案送给引擎。等名额时不持有审批队列或引擎事件锁。
func (s *ScheduledSlot) answer(ctx context.Context, send func() (bool, error)) error {
	if s == nil {
		_, err := send()
		return err
	}
	s.answers.Lock()
	defer s.answers.Unlock()
	s.mu.Lock()
	newlyAcquired := !s.held
	if !s.held && !s.closed {
		s.mu.Unlock()
		select {
		case s.pool <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		case <-s.done:
			return context.Canceled
		}
		s.mu.Lock()
		s.held = true
	}
	if s.closed {
		s.releaseLocked()
		s.mu.Unlock()
		return context.Canceled
	}
	if err := ctx.Err(); err != nil {
		if newlyAcquired {
			s.releaseLocked()
		}
		s.mu.Unlock()
		return err
	}
	s.answering = true
	s.mu.Unlock()
	dispatched := false
	defer func() {
		s.mu.Lock()
		s.answering = false
		if s.parkAfterAnswer || (newlyAcquired && !dispatched) {
			s.parkAfterAnswer = false
			s.releaseLocked()
		}
		s.mu.Unlock()
	}()
	var err error
	dispatched, err = send()
	return err
}
