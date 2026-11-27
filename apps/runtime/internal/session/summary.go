// [INPUT]: 依赖已持久化的会话元信息、任务状态与客户端订阅关系。
// [OUTPUT]: 向未打开会话的界面连接发送含专家身份、配置版本和卡片预览的列表摘要，区分后台命令与子代理，保留连续执行语义。 同步目标状态、持久版本和当前标记，不发送目标正文。
// [POS]: 侧栏通知边界；新会话仅在创建时发布计划归属提示。不订阅正文，不发送文件、队列或资源详情。调用方持有 Manager 锁。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

// readAtValue 把空串转成 null：摘要走增量通知，显式 null 才表示"还没有人读过"。
func readAtValue(at string) any {
	if at == "" {
		return nil
	}
	return at
}

// pendingInteractionValue 把待决交互折成摘要里的单个字段。
//
// 列表只需要「有没有、是审批还是提问」，正文仍按引用单独读：
// 摘要在没有打开会话的端也会收到，塞进整份审批正文既浪费也不安全。
func pendingInteractionValue(kind string) any {
	if kind == "" {
		return nil
	}
	return kind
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
		// 等你确认：没有它，没打开过这条会话的端就只能靠"碰巧有 watcher"才知道。
		"pendingInteraction": pendingInteractionValue(m.PendingKind(info.ID)),
	}
	if info.Title != nil {
		state["title"] = *info.Title
	}
	// 仅新建时提示归属，后续分类以设备可见的计划记录为准。
	if source["scheduledSession"] == true {
		state["scheduledSession"] = true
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
	if info.Card != nil {
		state["card"] = info.Card
	}
	params := map[string]any{
		"sessionId": info.ID, "state": state, "finish": false,
		"goalSummary": info.GoalSummary(),
		"eventSeq":    m.deps.Store.Sequence(info.ID),
		"taskSummary": info.TaskSummary(),
	}
	for _, key := range []string{"finish", "queueContinues", "scheduleFinished"} {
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
