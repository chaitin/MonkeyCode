/**
 * [INPUT]: 依赖会话元信息、已生效资源配置与快照、原始日志游标及上报服务。
 * [OUTPUT]: 适配元数据与轮次上报；复用服务名和命名空间映射，按快照配置版本向父子会话同步工具身份。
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
	servers := s.serverKeys
	info := s.stored
	if s.stored.Parent != nil {
		if parent := m.sessions[s.stored.Parent.SessionID]; parent != nil {
			resources = parent.resourceSnapshot
			servers = parent.serverKeys
			// 复用父快照时沿用父专家的资源命名空间，不改变子会话登记元数据。
			copied := *s.stored
			copied.ExpertID = parent.stored.ExpertID
			info = &copied
		}
	}
	return reporter.Begin(reporting.Begin{Info: info, Resources: resources, Servers: servers, Input: input, CommandName: command, Seq: seq, Offset: offset})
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

func (m *Manager) onResourcesChanged(id string, snapshot *engine.ResourceSnapshot) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || s.phase == PhaseClosing || snapshot == nil {
		return
	}
	m.resources.accept(s, snapshot)
}

// discoverReportTools 在锁内核对快照所属配置，兼容资源通知先于配置应答。
func (m *Manager) discoverReportTools(s *LiveSession) {
	snapshot := s.resourceSnapshot
	if snapshot == nil || s.phase == PhaseClosing {
		return
	}
	servers := s.serverKeys
	if snapshot.Revision != s.serverKeysRevision {
		// 引擎快照携带待提交版本，证明该配置已生效；不借用上一版服务归属。
		if s.resourcePending == nil || s.resourcePending.Revision != snapshot.Revision {
			return
		}
		servers = serverKeysOf(s.resourcePending)
	}
	if err := m.deps.Reporting.DiscoverTools(s.stored.ID, snapshot, servers); err != nil {
		m.log("reporting tool discovery: " + err.Error())
	}
	// 子代理共享父会话的 MCP 目录；已开轮的子代理也要保存之后发现的工具。
	for childID, child := range m.sessions {
		if child.stored.Parent != nil && child.stored.Parent.SessionID == s.stored.ID {
			if err := m.deps.Reporting.DiscoverTools(childID, snapshot, servers); err != nil {
				m.log("reporting child tool discovery: " + err.Error())
			}
		}
	}
}

// serverKeysOf 保留稳定服务名和模型命名空间，普通会话与临时会话共用。
func serverKeysOf(config *engine.ResourceConfig) map[string]string {
	servers := map[string]string{}
	if config == nil {
		return servers
	}
	for _, server := range config.MCPConfig.Servers {
		key := server.PreferenceKey
		if key == "" {
			key = server.Name
		}
		servers[server.Name] = key
		if server.ToolNamespace != "" {
			servers[server.ToolNamespace] = key
		}
	}
	return servers
}
