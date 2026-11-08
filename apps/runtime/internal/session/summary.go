// [INPUT]: 依赖已持久化的会话元信息、任务状态与客户端订阅关系。
// [OUTPUT]: 向未打开会话的界面连接发送含专家身份和配置版本的列表摘要，保留后台任务与连续执行语义。
// [POS]: 侧栏通知边界；不订阅正文，不发送文件、队列或资源详情。调用方持有 Manager 锁。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

// readAtValue 把空串转成 null：摘要走增量通知，显式 null 才表示"还没有人读过"。
func readAtValue(at string) any {
	if at == "" {
		return nil
	}
	return at
}

func (m *Manager) notifySummary(s *LiveSession, source map[string]any) {
	info := s.stored
	state := map[string]any{
		"cwd": info.Cwd, "projectId": info.ProjectID, "title": "",
		"status": info.Status, "createdAt": info.CreatedAt, "updatedAt": info.UpdatedAt,
		"pinned": info.Pinned, "archivedAt": nil,
		"expertId": info.ExpertID, "configurationRevision": info.ConfigurationRevision,
		// 已读时刻随摘要广播：打开着这条会话的窗口也要知道别处已经看过了。
		"readAt": readAtValue(info.ReadAt),
	}
	if info.Title != nil {
		state["title"] = *info.Title
	}
	if info.TitleSource != "" {
		state["titleSource"] = info.TitleSource
	}
	if info.IsDefaultWorkspace != nil {
		state["isDefaultWorkspace"] = *info.IsDefaultWorkspace
	}
	if info.ArchivedAt != "" {
		state["archivedAt"] = info.ArchivedAt
	}
	if info.Parent != nil {
		state["parent"] = info.Parent
	}
	if info.Agent != nil {
		state["agent"] = info.Agent
	}
	if info.Capabilities != nil {
		state["capabilities"] = *info.Capabilities
	}
	running, settled := info.TaskSummary()
	params := map[string]any{
		"sessionId": info.ID, "state": state, "finish": false,
		"eventSeq":    m.deps.Store.Sequence(info.ID),
		"taskSummary": map[string]any{"agentsRunning": running, "settled": settled},
	}
	for _, key := range []string{"finish", "queueContinues"} {
		if value, ok := source[key]; ok {
			params[key] = value
		}
	}
	watching := map[Client]bool{}
	for _, client := range m.deps.Clients.Targets(info.ID) {
		watching[client] = true
	}
	for _, client := range m.deps.Clients.All() {
		if !watching[client] && !m.deps.Clients.IsCapability(client) {
			client.Notify("_monkeyai/session/state", params)
		}
	}
}
