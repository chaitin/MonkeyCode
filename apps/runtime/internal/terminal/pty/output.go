// [INPUT]: 依赖平台字节读取器与关闭方的排空期限。
// [OUTPUT]: 提供有界输出队列，保留退出尾部并明确报告强制截断。
// [POS]: 三种 PTY 后端共用；平台关闭不能先丢输出再声称完整退出。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"io"
	"sync"
)

var ErrOutputTruncated = errors.New("terminal output truncated during shutdown")

type outputStream struct {
	mu                        sync.Mutex
	changed                   *sync.Cond
	buffer                    [128 * 1024]byte
	head, size                int
	done                      chan struct{}
	discard, truncated, ended bool
	err                       error
}

func newOutput(reader io.Reader) *outputStream {
	s := &outputStream{done: make(chan struct{})}
	s.changed = sync.NewCond(&s.mu)
	go func() {
		defer close(s.done)
		data := make([]byte, 16*1024)
		for {
			n, err := reader.Read(data)
			if n > 0 {
				s.append(data[:n])
			}
			if err != nil {
				s.mu.Lock()
				s.err, s.ended = err, true
				s.changed.Broadcast()
				s.mu.Unlock()
				return
			}
		}
	}()
	return s
}

func (s *outputStream) append(data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for len(data) > 0 {
		for s.size == len(s.buffer) && !s.discard {
			s.changed.Wait()
		}
		if s.discard {
			s.truncated = true
			return
		}
		end := (s.head + s.size) % len(s.buffer)
		n := min(len(data), len(s.buffer)-s.size, len(s.buffer)-end)
		copy(s.buffer[end:end+n], data[:n])
		s.size += n
		data = data[n:]
		s.changed.Broadcast()
	}
}

func (s *outputStream) Read(data []byte) (int, error) {
	if len(data) == 0 {
		return 0, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.size == 0 && !s.ended {
		s.changed.Wait()
	}
	if s.size == 0 {
		if s.truncated {
			return 0, ErrOutputTruncated
		}
		if s.err != nil {
			return 0, s.err
		}
		return 0, io.EOF
	}
	n := min(len(data), s.size, len(s.buffer)-s.head)
	copy(data, s.buffer[s.head:s.head+n])
	s.head = (s.head + n) % len(s.buffer)
	s.size -= n
	s.changed.Broadcast()
	return n, nil
}

func (s *outputStream) discardUnread() {
	s.mu.Lock()
	s.discard = true
	s.changed.Broadcast()
	s.mu.Unlock()
}

func (s *outputStream) finish(ctx context.Context, closeSource func()) {
	select {
	case <-s.done:
		closeSource()
		return
	default:
	}
	select {
	case <-s.done:
		closeSource()
	case <-ctx.Done():
		s.mu.Lock()
		s.truncated = true
		s.mu.Unlock()
		s.discardUnread()
		closeSource()
		<-s.done
	}
}

type readerFunc func([]byte) (int, error)

func (r readerFunc) Read(data []byte) (int, error) { return r(data) }
