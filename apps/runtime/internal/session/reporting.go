/**
 * [INPUT]: 依赖会话元信息、已生效资源配置与快照、原始日志游标及上报服务。
 * [OUTPUT]: 为普通与临时会话共用登记及父元数据补齐；按已生效资源修订识别切换回执前的执行专家；借用父资源只覆盖技能命名空间，按配置版本同步工具身份。
 * [POS]: 会话包与统计包的窄接口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"errors"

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

// registerReportSession 供普通开轮及临时会话创建、开轮共用；父会话只登记元数据。
func registerReportSession(reporter *reporting.Service, sessions *store.Store, info *store.SessionInfo, transient bool) error {
	// 先由统计服务判断策略；关闭或暂停时不读取、补建父会话。
	err := reporter.Register(info, transient)
	if err != nil && !errors.Is(err, reporting.ErrParentNotRegistered) {
		return err
	}
	if err == nil && !reporter.Capturing(info.ID) {
		return nil
	}
	if info.Parent != nil && !reporter.Enrolled(info.Parent.SessionID) {
		parent, err := sessions.Get(info.Parent.SessionID)
		if err != nil {
			return err
		}
		if parent == nil {
			return errors.New("reporting_parent_not_found")
		}
		if err := reporter.Register(parent, false); err != nil {
			return err
		}
	}
	if errors.Is(err, reporting.ErrParentNotRegistered) {
		return reporter.Register(info, transient)
	}
	return nil
}

// reportExpertID 在管理器锁内读取。引擎提交新专家后先发布资源，随后即可自动开轮；
// 此时切换回执与本机状态提交可能尚未完成，只有匹配的资源修订才能证明目标已生效。
func reportExpertID(s *LiveSession) string {
	if intent := s.stored.PendingExpertSwitch; intent != nil && s.resourceSnapshot != nil && s.resourceSnapshot.Revision == intent.ResourceRevision {
		return intent.TargetID
	}
	return s.stored.ExpertID
}

func (m *Manager) beginReport(s *LiveSession, input reporting.Input, command string) error {
	reporter := m.deps.Reporting
	if reporter == nil || reporter.HasPending(s.stored.ID) {
		return nil
	}
	if err := registerReportSession(reporter, m.deps.Store, s.stored, false); err != nil {
		return err
	}
	if !reporter.Capturing(s.stored.ID) {
		return nil
	}
	// 旧会话也会产生新轮次；登记不回放历史，下面的游标固定本轮起点。
	seq, offset, err := m.deps.Store.ReportingCursor(s.stored.ID)
	if err != nil {
		return err
	}
	resources := s.resourceSnapshot
	servers := s.serverKeys
	info := *s.stored
	info.ExpertID = reportExpertID(s)
	var resourceExpertID *string
	if s.stored.Parent != nil {
		if parent := m.sessions[s.stored.Parent.SessionID]; parent != nil {
			resources = parent.resourceSnapshot
			servers = parent.serverKeys
			// 复用父快照时沿用父专家的技能命名空间，不改变子会话的执行专家。
			expertID := reportExpertID(parent)
			resourceExpertID = &expertID
		}
	}
	return reporter.Begin(reporting.Begin{Info: &info, Resources: resources, ResourceExpertID: resourceExpertID, Servers: servers, Input: input, CommandName: command, Seq: seq, Offset: offset})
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
