// [INPUT]: 依赖会话存储、队列与客户端订阅。
// [OUTPUT]: 保存状态和配置版本，返回落盘错误；输入确认、状态、任务和专家变化同步列表摘要，大正文通过修订补读。 目标清除以显式空值同步观察端。 目标变化也向未订阅正文的窗口广播摘要。
// [POS]: 内存会话与持久投影的同步边界。侧栏写入在管理器锁外加载，按缓存实例提交修改。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// ---------- 状态落盘与通知 ----------

func (m *Manager) notifyUser(s *LiveSession, queueMessageID string) {
	message := m.deps.Store.UserMessage(s.stored.ID)
	if message == nil || s.announcedUserID == message.ID {
		return
	}
	if message.QueueMessageID != "" {
		queueMessageID = message.QueueMessageID
	}
	s.announcedUserID = message.ID
	s.streamed = ""
	m.notifySummary(s, nil)
	targets := m.updateTargets(s, s.stored.Parent == nil)
	var legacy []Client
	var snapshots []Client
	for _, client := range targets {
		if m.deps.Clients.Snapshots(client) {
			snapshots = append(snapshots, client)
		} else {
			legacy = append(legacy, client)
		}
	}
	for _, client := range snapshots {
		seq := m.deps.Store.Sequence(s.stored.ID)
		m.notifyContent(s, client, "_monkeyai/session/message", clientFilePayload(client.Context(), s.stored.ID, s.stored.Cwd, map[string]any{"sessionId": s.stored.ID, "message": message, "eventSeq": seq}), seq, message)
	}
	if len(legacy) > 0 {
		canvasNodes := []store.Part{}
		for _, part := range message.Parts {
			if part.Type == "canvas_node" {
				canvasNodes = append(canvasNodes, part)
			}
		}
		for _, part := range message.Parts {
			if part.Type != "text" && part.Type != "file" {
				continue
			}
			var content map[string]any
			if part.Type == "text" {
				content = map[string]any{"type": "text", "text": *part.Text}
			} else {
				content = map[string]any{"type": "resource_link", "uri": part.URI, "name": part.Name}
			}
			extra := map[string]any{"messageId": message.ID, "messageAt": message.At, "messageCanvasNodes": canvasNodes}
			if message.Origin != nil {
				extra["messageOrigin"] = message.Origin
			}
			if queueMessageID != "" {
				extra["queueMessageId"] = queueMessageID
			}
			m.notifyClient(s, Update{"sessionUpdate": "user_message_chunk", "content": content}, extra, false, legacy)
		}
	}
	// 先让同一条消息进入历史投影，再移除提交占位，避免确认过程中短暂消失
	if queueMessageID != "" {
		queue, err := m.deps.Store.Queue(s.stored.ID)
		if err == nil {
			next := queue.Clone()
			next.Messages = []store.QueuedMessage{}
			for _, item := range queue.Messages {
				if item.ID != queueMessageID {
					next.Messages = append(next.Messages, item)
				}
			}
			if queue.DispatchingID == queueMessageID {
				next.DispatchingID = ""
			}
			m.saveQueue(s, next)
		}
	}
}

// SetState 替会话外的调用方改会话状态：会话记录与管理器里的实例共享同一个对象，写入要在管理器锁内。
func (m *Manager) SetState(id string, patch store.StatePatch, finish bool) (int64, error) {
	for {
		m.mu.Lock()
		seq, err := m.setState(id, patch, finish)
		m.mu.Unlock()
		if !errors.Is(err, store.ErrSessionNotLoaded) {
			return seq, err
		}
		if err := m.requireSession(id); err != nil {
			return 0, err
		}
	}
}

// writeState 落盘并通知打开本会话的连接。调用方持有管理器锁。
func (m *Manager) writeState(s *LiveSession, patch store.StatePatch, finish bool) error {
	eventSeq, err := m.setState(s.stored.ID, patch, finish)
	if err != nil {
		m.log("state write failed: " + err.Error())
		return err
	}
	snapshot := map[string]any{}
	for key, value := range patch {
		if (key == "executionId" || key == "goal") && (value == nil || value == store.Delete) {
			snapshot[key] = nil
			continue
		}
		if value == store.Delete || value == nil {
			continue
		}
		snapshot[key] = value
	}
	if store.ConfigurationChanged(patch) {
		snapshot["configurationRevision"] = s.stored.ConfigurationRevision
	}
	params := map[string]any{"sessionId": s.stored.ID, "state": snapshot, "finish": finish, "eventSeq": eventSeq}
	if finish {
		if s.turn != nil && s.turn.unattended {
			params["scheduleFinished"] = true
		}
		if queue, err := m.deps.Store.Queue(s.stored.ID); err == nil {
			continues := false
			for _, next := range queue.Messages {
				if s.submission != nil && next.ID == s.submission.id {
					continue
				}
				_, editing := s.queueEdits[next.ID]
				continues = !queue.Paused && !s.queueHeld && next.Steer == nil && !editing
				break
			}
			params["queueContinues"] = continues
		} else {
			m.log("queue read: " + err.Error())
		}
	}
	for _, client := range m.deps.Clients.Targets(s.stored.ID) {
		m.notifyState(s, client, params)
	}
	_, statusChanged := patch["status"]
	_, tasksChanged := patch["tasks"]
	_, expertChanged := patch["expertId"]
	_, goalChanged := patch["goal"]
	if finish || statusChanged || tasksChanged || expertChanged || goalChanged {
		m.notifySummary(s, params)
	}
	return nil
}
