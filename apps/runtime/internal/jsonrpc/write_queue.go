// [INPUT]: 依赖帧传输、连接 context 和共享字节预算。
// [OUTPUT]: 提供按连接顺序发送的有界队列，慢读或超限时关闭该连接。
// [POS]: 远程传输的背压边界；业务锁内只入队，不等待网络写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package jsonrpc

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"
)

var ErrWriteQueueFull = errors.New("outbound_queue_full")

type WriteBudget struct {
	mu          sync.Mutex
	limit, used int
}

func NewWriteBudget(limit int) *WriteBudget { return &WriteBudget{limit: limit} }
func (b *WriteBudget) reserve(size int) bool {
	if b == nil {
		return true
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if size > b.limit-b.used {
		return false
	}
	b.used += size
	return true
}
func (b *WriteBudget) release(size int) {
	if b == nil {
		return
	}
	b.mu.Lock()
	b.used -= size
	b.mu.Unlock()
}

type WriteQueueOptions struct {
	MaxMessages int
	MaxBytes    int
	MaxDelay    time.Duration
	Budget      *WriteBudget
	// Failure 只接收错误分类，不包含业务内容；在关闭协程中调用。
	Failure func(error)
}

type queuedFrame struct {
	data     []byte
	deadline time.Time
}

type queuedTransport struct {
	base            Transport
	ctx             context.Context
	cancel          context.CancelFunc
	opts            WriteQueueOptions
	mu              sync.Mutex
	queue           []queuedFrame
	bytes, messages int
	err             error
	wake            chan struct{}
}

// QueueWrites 不改变帧格式和顺序；预算包含正在写出的帧。
// Write 成功仅表示进入内存队列，业务受理仍以 RPC 回执为准。
func QueueWrites(parent context.Context, base Transport, options WriteQueueOptions) Transport {
	ctx, cancel := context.WithCancel(parent)
	q := &queuedTransport{base: base, ctx: ctx, cancel: cancel, opts: options, wake: make(chan struct{}, 1)}
	context.AfterFunc(ctx, func() { q.stop(ctx.Err()) })
	go q.run()
	return q
}

func (q *queuedTransport) Read(ctx context.Context) ([]byte, error) {
	read, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(q.ctx, cancel)
	defer func() { stop(); cancel() }()
	return q.base.Read(read)
}

func (q *queuedTransport) Write(ctx context.Context, data []byte) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := q.ctx.Err(); err != nil {
		return err
	}
	q.mu.Lock()
	if q.err != nil {
		err := q.err
		q.mu.Unlock()
		return err
	}
	if q.messages >= q.opts.MaxMessages || len(data) > q.opts.MaxBytes-q.bytes || !q.opts.Budget.reserve(len(data)) {
		q.mu.Unlock()
		q.stop(ErrWriteQueueFull)
		return ErrWriteQueueFull
	}
	q.queue = append(q.queue, queuedFrame{data: append([]byte(nil), data...), deadline: time.Now().Add(q.opts.MaxDelay)})
	q.bytes += len(data)
	q.messages++
	q.mu.Unlock()
	select {
	case q.wake <- struct{}{}:
	default:
	}
	return nil
}

func (q *queuedTransport) stop(cause error) {
	q.mu.Lock()
	if q.err != nil {
		q.mu.Unlock()
		return
	}
	if cause == nil {
		cause = io.ErrClosedPipe
	}
	q.err = cause
	for _, frame := range q.queue {
		q.bytes -= len(frame.data)
		q.messages--
		q.opts.Budget.release(len(frame.data))
	}
	q.queue = nil
	q.mu.Unlock()
	q.cancel()
	// Close 不参与业务锁；每条连接最多创建一个关闭协程。
	go func() {
		_ = q.base.Close()
		if q.opts.Failure != nil && !errors.Is(cause, context.Canceled) && !errors.Is(cause, io.ErrClosedPipe) {
			q.opts.Failure(cause)
		}
	}()
}

func (q *queuedTransport) Close() error { q.stop(nil); return nil }

func (q *queuedTransport) run() {
	for {
		q.mu.Lock()
		if q.err != nil {
			q.mu.Unlock()
			return
		}
		if len(q.queue) == 0 {
			q.mu.Unlock()
			select {
			case <-q.wake:
				continue
			case <-q.ctx.Done():
				q.stop(q.ctx.Err())
				return
			}
		}
		frame := q.queue[0]
		q.queue[0] = queuedFrame{}
		q.queue = q.queue[1:]
		q.mu.Unlock()
		ctx, cancel := context.WithDeadline(q.ctx, frame.deadline)
		err := q.base.Write(ctx, frame.data)
		cancel()
		q.mu.Lock()
		q.bytes -= len(frame.data)
		q.messages--
		q.opts.Budget.release(len(frame.data))
		q.mu.Unlock()
		if err != nil {
			q.stop(err)
			return
		}
	}
}
