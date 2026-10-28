// [INPUT]: 依赖真实 PTY、内存终端、当前输入控制代次和有界队列。
// [OUTPUT]: 持续读取并应答输出；按权限和代次串行提交用户输入；解析失败记下字节数与耗时。
// [POS]: 网络断线不停止输出解析，协议应答不继承控制端权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

func (m *Manager) readOutput(t *instance) {
	defer close(t.readDone)
	data := make([]byte, MaxInputBytes)
	for {
		n, readErr := t.process.Read(data)
		if n > 0 {
			m.pace(t, n)
			t.render.Lock()
			var replies [][]byte
			var err error
			started := time.Now()
			if t.virtual != nil {
				replies, err = t.virtual.Write(data[:n])
			}
			if err == nil {
				m.mu.Lock()
				m.append(t, Event{Type: "output", Data: bytes.Clone(data[:n])})
				m.mu.Unlock()
			}
			t.render.Unlock()
			if err != nil {
				m.protocolFailed(t, fmt.Sprintf("vt write %d bytes after %dms", n, time.Since(started).Milliseconds()), err)
				return
			}
			if !m.queueReplies(t, replies) {
				return
			}
		}
		if readErr != nil {
			m.mu.Lock()
			if !errors.Is(readErr, io.EOF) {
				t.truncated = true
			}
			m.mu.Unlock()
			if t.virtual != nil {
				t.render.Lock()
				replies, err := t.virtual.Flush()
				t.render.Unlock()
				if err == nil {
					m.queueReplies(t, replies)
				}
			}
			return
		}
	}
}

func (m *Manager) queueReplies(t *instance, replies [][]byte) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t.state == "closing" || t.released {
		return true
	}
	for _, data := range replies {
		if len(data) > 4096 || len(t.replies) >= MaxQueueItems || t.replyBytes+len(data) > MaxReplyBytes {
			m.logProtocolFailure(fmt.Sprintf("reply queue items=%d bytes=%d next=%d", len(t.replies), t.replyBytes, len(data)), nil)
			t.lastError = "terminal_protocol_failed"
			m.closeLocked(t, "closed")
			return false
		}
		t.replies = append(t.replies, &input{data: data, done: make(chan struct{})})
		t.replyBytes += len(data)
	}
	m.wakeWriter(t)
	return true
}

func (m *Manager) writeInput(t *instance) {
	defer close(t.writeDone)
	for {
		m.mu.Lock()
		if t.ctx.Err() != nil {
			pending := append(t.users, t.replies...)
			t.users = nil
			t.replies = nil
			t.userBytes = 0
			t.replyBytes = 0
			m.mu.Unlock()
			for _, request := range pending {
				if request.complete != nil {
					request.complete(0, failure("terminal_exited"))
				}
				close(request.done)
			}
			return
		}
		var request *input
		if len(t.replies) > 0 && (t.replyTurn || len(t.users) == 0) {
			request = t.replies[0]
			t.replies = t.replies[1:]
			t.replyBytes -= len(request.data)
			t.replyTurn = false
		} else if len(t.users) > 0 {
			request = t.users[0]
			t.users = t.users[1:]
			t.userBytes -= len(request.data)
			t.replyTurn = true
		}
		m.mu.Unlock()
		if request == nil {
			select {
			case <-t.wake:
			case <-t.ctx.Done():
			}
			continue
		}
		allowed := request.allowed == nil || request.allowed()
		m.mu.Lock()
		if request.source != "" && (t.controller == nil || t.controller.AttachmentID != request.source || t.generation != request.generation) {
			allowed = false
		}
		if t.ctx.Err() != nil {
			allowed = false
		}
		if allowed {
			t.flight = request
		}
		m.mu.Unlock()
		n := 0
		var err error
		if allowed {
			ctx, cancel := context.WithTimeout(t.ctx, pty.WriteTimeout)
			n, err = t.process.Write(ctx, request.data)
			cancel()
			if err == nil && n != len(request.data) {
				err = io.ErrShortWrite
			}
		} else {
			err = failure("terminal_control_changed")
		}
		m.mu.Lock()
		if t.flight == request {
			t.flight = nil
		}
		m.notify(t)
		close(request.done)
		m.mu.Unlock()
		if request.complete != nil {
			request.complete(n, err)
		}
		if err != nil && request.source == "" && t.ctx.Err() == nil {
			m.protocolFailed(t, "pty write", err)
		}
	}
}
