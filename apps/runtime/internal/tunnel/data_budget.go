// [INPUT]: 依赖数据通道关闭信号和请求类别。
// [OUTPUT]: 在开流前保留终端重连名额；旧流关闭时优先将候选转为常规流。
// [POS]: 数据流配额；不解析终端帧，不代替执行端的身份和视图代次校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"context"
	"errors"
	"sync"
	"time"
)

var ErrStreamLimit = errors.New("terminal_limit_reached")

const terminalStreams = 8
const CandidateTimeout = 5 * time.Second

type streamClass byte

const (
	dataStream streamClass = iota
	terminalStream
	candidateStream
)

type dataBudget struct {
	mu                 sync.Mutex
	regular, terminals int
	candidate          *streamPermit
	changed            chan struct{}
	done               <-chan struct{}
}
type streamPermit struct {
	budget   *dataBudget
	class    streamClass
	promoted chan struct{}
	created  time.Time
	released bool
	once     sync.Once
}

func newDataBudget(done <-chan struct{}) *dataBudget {
	return &dataBudget{changed: make(chan struct{}), done: done}
}

func (b *dataBudget) acquire(ctx context.Context, class streamClass) (*streamPermit, error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		b.mu.Lock()
		allowed := b.regular < DataStreams-1 && (class != terminalStream || b.terminals < terminalStreams)
		if class == candidateStream {
			allowed = b.candidate == nil
		}
		if allowed {
			p := &streamPermit{budget: b, class: class, promoted: make(chan struct{}), created: time.Now()}
			if class == candidateStream {
				b.candidate = p
				b.promote()
			} else {
				b.regular++
				if class == terminalStream {
					b.terminals++
				}
				close(p.promoted)
			}
			b.mu.Unlock()
			return p, nil
		}
		changed := b.changed
		b.mu.Unlock()
		if class != dataStream {
			return nil, ErrStreamLimit
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-b.done:
			return nil, ErrClosed
		case <-changed:
		}
	}
}

func (b *dataBudget) promote() {
	if p := b.candidate; p != nil && b.regular < DataStreams-1 && b.terminals < terminalStreams {
		b.candidate = nil
		b.regular++
		b.terminals++
		p.class = terminalStream
		close(p.promoted)
	}
}

func (p *streamPermit) release() {
	p.once.Do(func() {
		b := p.budget
		b.mu.Lock()
		defer b.mu.Unlock()
		p.released = true
		if p.class == candidateStream {
			if b.candidate == p {
				b.candidate = nil
			}
			close(p.promoted)
		} else {
			b.regular--
			if p.class == terminalStream {
				b.terminals--
			}
		}
		b.promote()
		close(b.changed)
		b.changed = make(chan struct{})
	})
}
