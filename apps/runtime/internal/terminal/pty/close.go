// [INPUT]: 依赖平台回收函数与调用方等待期限。
// [OUTPUT]: 串行化回收尝试；等待取消不取消回收，失败后可再次确认。
// [POS]: 平台生命周期共用边界，避免重复释放和失败终端永远无法重试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"sync"
)

type closeResult struct {
	done chan struct{}
	err  error
}
type closeTracker struct {
	mu     sync.Mutex
	result *closeResult
}

func (c *closeTracker) wait(ctx context.Context, closeResources func() error) error {
	c.mu.Lock()
	r := c.result
	if r != nil {
		select {
		case <-r.done:
			if r.err != nil {
				r = nil
			}
		default:
		}
	}
	if r == nil {
		r = &closeResult{done: make(chan struct{})}
		c.result = r
		go func() { r.err = closeResources(); close(r.done) }()
	}
	c.mu.Unlock()
	select {
	case <-r.done:
		return r.err
	case <-ctx.Done():
		return errors.Join(ErrCleanup, ctx.Err())
	}
}

// 部分启动后无法确认回收时，把进程连同错误交回管理器，继续占用活动配额。
func abortStart(p Process, cause error) (Process, error) {
	ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout)
	defer cancel()
	if err := p.Close(ctx); err != nil {
		return p, errors.Join(cause, err)
	}
	return nil, cause
}
