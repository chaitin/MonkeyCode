/**
 * [INPUT]: 依赖会话资源、原始日志游标与上报服务。
 * [OUTPUT]: 提供轮次上报的生命周期适配。
 * [POS]: 会话包与统计包的窄接口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (m *Manager) beginReport(s *LiveSession, input reporting.Input, command string) error {
	reporter := m.deps.Reporting
	if reporter == nil || !reporter.Capturing(s.stored.ID) || reporter.HasPending(s.stored.ID) {
		return nil
	}
	seq, offset, err := m.deps.Store.ReportingCursor(s.stored.ID)
	if err != nil {
		return err
	}
	resources := s.resourceSnapshot
	connectors := s.connectors
	info := s.stored
	if s.stored.Parent != nil {
		if parent := m.sessions[s.stored.Parent.SessionID]; parent != nil {
			resources = parent.resourceSnapshot
			connectors = parent.connectors
			// 复用父快照时沿用父专家的资源命名空间，不改变子会话登记元数据。
			copied := *s.stored
			copied.ExpertID = parent.stored.ExpertID
			info = &copied
		}
	}
	ids := map[string]string{}
	for _, connector := range connectors {
		if id, ok := connector["id"].(string); ok {
			ids[store.ConnectorName(id)] = id
		}
	}
	return reporter.Begin(reporting.Begin{Info: info, Resources: resources, Connectors: ids, Input: input, CommandName: command, Seq: seq, Offset: offset})
}
func (m *Manager) finishReport(s *LiveSession, info *engine.TurnStopped) error {
	if m.deps.Reporting == nil || !m.deps.Reporting.HasPending(s.stored.ID) {
		return nil
	}
	if _, _, err := m.deps.Store.ReportingCursor(s.stored.ID); err != nil {
		return err
	}
	return m.deps.Reporting.Finish(s.stored.ID, info)
}
