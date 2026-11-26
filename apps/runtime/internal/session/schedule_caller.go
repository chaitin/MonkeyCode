package session

// ScheduleCaller 只认可运行中的持久会话；后台轮次只可决定自身的下一次唤醒。
func (m *Manager) ScheduleCaller(id string) (mode, adaptiveRun string, unattended, ok bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || s.turn == nil || s.stored.Parent != nil || s.phase == PhaseClosing {
		return
	}
	return s.stored.Mode, s.turn.adaptiveRun, s.turn.unattended, true
}
