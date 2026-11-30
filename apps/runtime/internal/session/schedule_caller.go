// [INPUT]: 依赖持久会话的活动轮次与 Composer 保存的资源偏好。
// [OUTPUT]: 提供设备定时服务名和调用方校验，下发配置与调用入口共用会话开关。
// [POS]: 设备定时 MCP 的会话边界，app 提供工具目录和后台轮次限制。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import "github.com/chaitin/MonkeyAI/runtime/internal/store"

const ScheduleServerName = "desktop_schedules"

func schedulePreferences(p *store.ResourcePreferences) (bool, map[string]bool) {
	if p == nil {
		return true, nil
	}
	enabled, set := p.Enabled["mcp/"+ScheduleServerName]
	return !set || enabled, p.ToolStates[ScheduleServerName]
}

// ScheduleCaller 只认可运行中的持久会话；后台轮次只可决定自身的下一次唤醒。
func (m *Manager) ScheduleCaller(id, tool string) (mode, adaptiveRun string, unattended, ok bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || s.turn == nil || s.stored.Parent != nil || s.phase == PhaseClosing {
		return
	}
	enabled, states := schedulePreferences(s.stored.ResourcePreferences)
	if on, set := states[tool]; !enabled || (set && !on) {
		return
	}
	return s.stored.Mode, s.turn.adaptiveRun, s.turn.unattended, true
}
