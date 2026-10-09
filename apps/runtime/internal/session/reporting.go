/**
 * [INPUT]: 依赖会话元信息、资源、原始日志游标与上报服务。
 * [OUTPUT]: 提供会话标题、元数据同步及轮次上报的生命周期适配。
 * [POS]: 会话包与统计包的窄接口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// setState 在管理器锁内写入本机状态，再同步发生变化的会话元数据。
func (m *Manager) setState(id string, patch store.StatePatch, finish bool) (int64, error) {
	seq, err := m.deps.Store.SetState(id, patch, finish)
	if err != nil || m.deps.Reporting == nil {
		return seq, err
	}
	for _, key := range []string{"title", "titleSource", "model", "mode", "expertId"} {
		if _, changed := patch[key]; !changed {
			continue
		}
		info, readErr := m.deps.Store.Live(id)
		if readErr != nil {
			m.log("reporting metadata read: " + readErr.Error())
		} else if info != nil {
			m.updateReportMetadata(info)
		}
		break
	}
	return seq, nil
}

// updateReportMetadata 只更新已登记会话；不因改名或恢复会话而回填历史统计。
func (m *Manager) updateReportMetadata(info *store.SessionInfo) {
	if err := m.deps.Reporting.Update(info); err != nil {
		m.log("reporting metadata: " + err.Error())
	}
}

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
