// [INPUT]: 依赖平台启动、runtime 生命周期和每会话删除标记。
// [OUTPUT]: 执行创建、关闭、删除前收尾与全局退出，确认后才释放配额；启动失败写入日志；协议失败时记下阶段与原因，不记终端内容。
// [POS]: 终端状态机；迟到的创建结果不能越过关闭或删除。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package terminal

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/terminal/pty"
)

func (m *Manager) start(t *instance) {
	var config pty.Config
	err := t.ctx.Err()
	if err == nil {
		config, err = m.options.Config(t.session, t.request.Size)
	}
	m.mu.Lock()
	t.config = config
	m.mu.Unlock()
	var virtual emulator
	code := "terminal_unavailable"
	if err == nil {
		err = t.ctx.Err()
	}
	if err == nil {
		virtual, err = m.options.virtual(t.ctx, t.request.Size)
		code = "terminal_protocol_failed"
	}
	var process pty.Process
	if err == nil {
		err = t.ctx.Err()
	}
	if err == nil {
		code = "terminal_unavailable"
		process, err = m.options.Backend.Start(t.ctx, t.config)
	}
	if err != nil && t.ctx.Err() == nil && m.options.Log != nil {
		m.options.Log("terminal start failed: " + err.Error())
	}
	m.mu.Lock()
	t.virtual, t.process = virtual, process
	if err != nil && t.ctx.Err() == nil {
		t.lastError = code
		if t.reason == "" {
			t.reason = "failed"
		}
	}
	if process != nil {
		go m.readOutput(t)
		go m.writeInput(t)
		go func() {
			code, waitErr := process.Wait()
			m.mu.Lock()
			t.exitCode = &code
			if waitErr != nil {
				t.lastError = "terminal_unavailable"
			}
			close(t.waitDone)
			m.closeLocked(t, "exited")
			m.mu.Unlock()
		}()
	} else {
		close(t.readDone)
		close(t.waitDone)
		close(t.writeDone)
	}
	close(t.started)
	if err != nil || t.ctx.Err() != nil || m.closed || m.slots[slotKey(t.session.ID, t.request.Slot)].deleting || t.state == "closing" {
		reason := t.reason
		if reason == "" {
			reason = "closed"
		}
		m.closeLocked(t, reason)
	} else {
		t.state = "running"
		m.notify(t)
	}
	m.mu.Unlock()
}

func (m *Manager) closeLocked(t *instance, reason string) {
	if t.released {
		return
	}
	if t.state != "closing" {
		m.slots[slotKey(t.session.ID, t.request.Slot)].revision++
		t.state = "closing"
	}
	if t.reason == "" {
		t.reason = reason
	}
	t.cancel()
	if t.controller != nil {
		t.controller = nil
		t.generation++
	}
	m.notify(t)
	m.wakeWriter(t)
	if t.cleaning {
		return
	}
	t.cleaning = true
	t.cleanupErr = nil
	if t.lastError == "terminal_cleanup_failed" {
		t.lastError = ""
	}
	t.cleanupDone = make(chan struct{})
	go m.cleanup(t, t.cleanupDone)
}

func (m *Manager) cleanup(t *instance, attempt chan struct{}) {
	ctx, cancel := context.WithTimeout(context.Background(), pty.CloseTimeout)
	defer cancel()
	select {
	case <-t.started:
	case <-ctx.Done():
		m.finishCleanup(t, attempt, ctx.Err())
		return
	}
	m.mu.Lock()
	resize := t.resizeFlight
	m.mu.Unlock()
	var err error
	if t.process != nil {
		err = t.process.Close(ctx)
	}
	draining := []<-chan struct{}{t.readDone, t.waitDone, t.writeDone}
	if resize != nil {
		draining = append(draining, resize.done)
	}
	for _, done := range draining {
		select {
		case <-done:
		case <-ctx.Done():
			err = errors.Join(err, ctx.Err())
		}
	}
	if t.virtual != nil {
		t.virtual.Close()
	}
	m.finishCleanup(t, attempt, err)
}

func (m *Manager) finishCleanup(t *instance, attempt chan struct{}, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t.cleaning = false
	if err != nil {
		t.cleanupErr = err
		t.lastError = "terminal_cleanup_failed"
		m.notify(t)
		close(attempt)
		return
	}
	t.cleanupErr = nil
	// 原生调用和 I/O 已退出；槽位摘要不继续持有进程句柄、环境和解析堆。
	t.process, t.virtual, t.config.Env = nil, nil, nil
	t.released = true
	t.ended = m.options.now()
	m.active--
	t.state = t.reason
	if t.state != "failed" && t.state != "exited" {
		t.state = "closed"
	}
	if t.lastError == "terminal_cleanup_failed" {
		t.lastError = ""
	}
	m.slots[slotKey(t.session.ID, t.request.Slot)].revision++
	m.append(t, Event{Type: "exit", ExitCode: t.exitCode, Reason: t.reason, OutputTruncated: t.truncated})
	close(attempt)
	m.expire()
}

func (m *Manager) Close(identity Identity) (State, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if identity.RuntimeInstanceID == m.id {
		for i := uint32(0); i < MaxTerminals; i++ {
			if s := m.slots[slotKey(identity.SessionID, i)]; s != nil && s.last != nil && s.last.request.TerminalID == identity.TerminalID {
				return s.retiredState(), nil
			}
		}
	}
	t, err := m.find(identity)
	if err != nil {
		return State{}, err
	}
	m.closeLocked(t, "closed")
	return m.state(t), nil
}

// BeginDelete 的标记在失败后仍保留；调用方只能在回收确认后删除目录和会话记录。
func (m *Manager) BeginDelete(ctx context.Context, sessionID string) error {
	m.mu.Lock()
	s := m.slots[sessionID]
	if s == nil {
		m.mu.Unlock()
		_, err := m.options.Lookup(sessionID)
		m.mu.Lock()
		s = m.slots[sessionID]
		if s == nil && err != nil {
			m.mu.Unlock()
			return nil
		}
		if s == nil {
			s = &slot{}
			m.slots[sessionID] = s
		}
	}
	s.deleting = true
	for i := uint32(1); i < MaxTerminals; i++ {
		if other := m.slots[slotKey(sessionID, i)]; other != nil {
			other.deleting = true
		}
	}
	var attempts []struct {
		t    *instance
		done <-chan struct{}
	}
	for _, t := range m.instances {
		if t.session.ID == sessionID && !t.released {
			m.closeLocked(t, "closed")
			attempts = append(attempts, struct {
				t    *instance
				done <-chan struct{}
			}{t, t.cleanupDone})
		}
	}
	m.mu.Unlock()
	for _, attempt := range attempts {
		select {
		case <-attempt.done:
		case <-ctx.Done():
			return failure("terminal_cleanup_failed")
		}
		m.mu.Lock()
		released := attempt.t.released
		m.mu.Unlock()
		if !released {
			return failure("terminal_cleanup_failed")
		}
	}
	return nil
}

func (m *Manager) Forget(sessionID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, t := range m.instances {
		if t.session.ID == sessionID && t.released {
			m.cacheBytes -= t.cacheBytes
			m.cacheEvents -= len(t.cache)
			delete(m.instances, id)
		}
	}
	for i := uint32(0); i < MaxTerminals; i++ {
		if s := m.slots[slotKey(sessionID, i)]; s != nil {
			s.current = nil
			s.last = nil
			s.deleting = true
			s.revision++
		}
	}
}

func (m *Manager) Shutdown(ctx context.Context) error {
	m.mu.Lock()
	m.closed = true
	m.cancel()
	var attempts []<-chan struct{}
	for _, t := range m.instances {
		if !t.released {
			m.closeLocked(t, "closed")
			attempts = append(attempts, t.cleanupDone)
		}
	}
	m.mu.Unlock()
	for _, done := range attempts {
		select {
		case <-done:
		case <-ctx.Done():
			return failure("terminal_cleanup_failed")
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active != 0 {
		return failure("terminal_cleanup_failed")
	}
	return nil
}

// protocolFailed 关闭终端并记下判定依据：只写阶段、错误类别与耗时，不写终端内容。
func (m *Manager) protocolFailed(t *instance, stage string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !t.released {
		m.logProtocolFailure(stage, err)
		t.lastError = "terminal_protocol_failed"
		t.truncated = true
		m.closeLocked(t, "closed")
	}
}

func (m *Manager) logProtocolFailure(stage string, err error) {
	if m.options.Log == nil {
		return
	}
	cause := "unknown"
	switch {
	case err == nil:
	case errors.Is(err, context.DeadlineExceeded):
		cause = "deadline exceeded"
	default:
		// errors.Join 的首行是 terminal_protocol_failed，第二行才是具体原因；只取一行，不带解析器调用栈
		lines := strings.Split(err.Error(), "\n")
		cause = lines[min(1, len(lines)-1)]
	}
	m.options.Log("[terminal] protocol failure: " + stage + ": " + cause)
}

func (m *Manager) pace(t *instance, bytes int) {
	m.mu.Lock()
	now := m.options.now()
	terminalStart, profileStart := now, now
	if t.nextOutput.After(terminalStart) {
		terminalStart = t.nextOutput
	}
	if m.nextOutput.After(profileStart) {
		profileStart = m.nextOutput
	}
	start := terminalStart
	if profileStart.After(start) {
		start = profileStart
	}
	viewers := 0
	for _, connection := range m.connections {
		if connection.term == t && !connection.invalid && !connection.finishing {
			viewers++
		}
	}
	t.nextOutput = terminalStart.Add(time.Duration(bytes) * time.Second / TerminalOutputRate)
	m.nextOutput = profileStart.Add(time.Duration(bytes*max(viewers, 1)) * time.Second / ProfileOutputRate)
	m.mu.Unlock()
	if delay := start.Sub(now); delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-t.ctx.Done():
		}
	}
}

// reserveDelivery 限制实际发送，包括历史重放；等待由 socket 事件循环承担。
func (m *Manager) reserveDelivery(c *Connection, bytes int) time.Time {
	m.mu.Lock()
	defer m.mu.Unlock()
	start := m.options.now()
	if bytes == 0 {
		return start
	}
	if c.nextDelivery.After(start) {
		start = c.nextDelivery
	}
	if m.nextDelivery.After(start) {
		start = m.nextDelivery
	}
	c.nextDelivery = start.Add(time.Duration(bytes) * time.Second / TerminalOutputRate)
	m.nextDelivery = start.Add(time.Duration(bytes) * time.Second / ProfileOutputRate)
	return start
}
