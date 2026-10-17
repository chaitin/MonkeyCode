// [INPUT]: 依赖会话存储、客户端协商与文件引用投影。
// [OUTPUT]: 读取大状态字段快照，并将超大状态通知替换为字段修订提示。
// [POS]: 状态详情的数据通道边界；执行标识、结束语义和后台任务摘要继续走控制通道。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"maps"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

var stateDetailFields = []string{"files", "tasks", "plan", "resourceIds", "resourcePreferences"}

func (m *Manager) StateDetails(ctx context.Context, id string) (any, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	info, err := m.deps.Store.Get(id)
	if err != nil {
		return nil, err
	}
	if info == nil {
		return nil, jsonrpc.ResourceNotFound(id)
	}
	state := map[string]any{"files": info.Files, "tasks": []store.Task{}, "plan": []store.PlanItem{}, "resourceIds": []string{}}
	if info.Tasks != nil {
		state["tasks"] = *info.Tasks
	}
	if info.Plan != nil {
		state["plan"] = *info.Plan
	}
	if info.ResourceIDs != nil {
		state["resourceIds"] = *info.ResourceIDs
	}
	if info.ResourcePreferences != nil {
		state["resourcePreferences"] = info.ResourcePreferences
	} else {
		state["resourcePreferences"] = store.ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	}
	return clientFilePayload(ctx, id, info.Cwd, map[string]any{"sessionId": id, "state": state, "eventSeq": m.deps.Store.Sequence(id), "finish": false}), nil
}

func (m *Manager) notifyState(s *LiveSession, client Client, params map[string]any) {
	if !m.deps.Clients.StateHTTP(client) {
		client.Notify("_monkeyai/session/state", clientFilePayload(client.Context(), s.stored.ID, s.stored.Cwd, params))
		return
	}
	value := maps.Clone(params)
	state, _ := value["state"].(map[string]any)
	if _, changed := state["tasks"]; changed {
		running, settled := false, false
		if s.stored.Tasks != nil {
			for _, task := range *s.stored.Tasks {
				if task.Status != "running" {
					settled = true
				}
				if task.Type == "agent" && task.Status == "running" {
					running = true
				}
			}
		}
		value["taskSummary"] = map[string]any{"agentsRunning": running, "settled": settled}
	}
	if client.NotifyWithin("_monkeyai/session/state", clientFilePayload(client.Context(), s.stored.ID, s.stored.Cwd, value), inlineContentBytes) {
		return
	}
	state = maps.Clone(state)
	deferred := []string{}
	for _, field := range stateDetailFields {
		if _, present := state[field]; present {
			delete(state, field)
			deferred = append(deferred, field)
		}
	}
	value["state"], value["stateDeferred"] = state, deferred
	client.Notify("_monkeyai/session/state", clientFilePayload(client.Context(), s.stored.ID, s.stored.Cwd, value))
}
