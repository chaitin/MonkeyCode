// [INPUT]: 依赖存储历史、任务和资源快照。
// [OUTPUT]: 读取历史与任务，确认并广播用户手动停止的时间，提交会话资源变更。
// [POS]: 既有会话的查询和资源入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"strings"
	"time"
)

// ---------- 历史 ----------

// Page 分页历史：工具输出只带头部。
func (m *Manager) Page(id string, options store.PageOptions) (*store.HistoryPage, error) {
	page, err := m.deps.Store.Page(id, options)
	if err != nil {
		return nil, err
	}
	tools := map[string]*store.ToolCall{}
	for key, tool := range page.ToolCalls {
		tools[key] = m.clientTool(tool)
	}
	page.ToolCalls = tools
	return page, nil
}

// Task：后台命令的实时输出与停止。
func (m *Manager) Task(ctx context.Context, sessionID, taskID, action string) (map[string]any, error) {
	s, err := m.must(sessionID)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	var task *store.Task
	if s.stored.Tasks != nil {
		for i := range *s.stored.Tasks {
			if (*s.stored.Tasks)[i].ID == taskID {
				copied := (*s.stored.Tasks)[i]
				task = &copied
			}
		}
	}
	active := isActive(s)
	m.mu.Unlock()
	if task == nil {
		return nil, jsonrpc.ResourceNotFound(taskID)
	}
	if task.Type != "process" {
		return nil, jsonrpc.InvalidParams("not_a_process")
	}
	if action == "cancel" {
		if task.Status != "running" || !active {
			return map[string]any{"task": task, "stopped": false}, nil
		}
		stopped, err := m.deps.Engine.CancelTask(ctx, s.stored.ID, task.ID)
		if err != nil {
			var rpcErr *engine.RPCError
			if errors.As(err, &rpcErr) {
				return nil, &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
			}
			return nil, err
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		if stopped {
			if err := m.markTaskStoppedByUser(s, task.ID, task.StartedAt); err != nil {
				return nil, err
			}
		}
		for _, latest := range *s.stored.Tasks {
			if latest.Type == task.Type && latest.ID == task.ID {
				return map[string]any{"task": latest, "stopped": stopped}, nil
			}
		}
		return map[string]any{"task": task, "stopped": stopped}, nil
	}
	if !active {
		return map[string]any{"task": task}, nil
	}
	info, err := m.deps.Engine.GetTask(ctx, s.stored.ID, task.ID)
	if err != nil || info.Result == nil {
		return map[string]any{"task": task}, nil
	}
	return map[string]any{"task": task, "output": text.TailCodePoints(*info.Result, ToolOutputPreviewChars)}, nil
}

// markTaskStoppedByUser 在引擎确认停止后记录用户操作；调用方持有 m.mu。
func (m *Manager) markTaskStoppedByUser(s *LiveSession, taskID string, startedAt int64) error {
	if s.stored.Tasks == nil {
		return nil
	}
	tasks := append([]store.Task(nil), (*s.stored.Tasks)...)
	for i := range tasks {
		task := &tasks[i]
		if task.ID != taskID || task.StartedAt != startedAt {
			continue
		}
		at := time.Now().UnixMilli()
		if task.FinishedAt != nil {
			at = *task.FinishedAt
		}
		if len(task.UserStops) > 0 && task.UserStops[len(task.UserStops)-1] == at {
			return nil
		}
		task.UserStops = append(append([]int64(nil), task.UserStops...), at)
		return m.writeState(s, store.StatePatch{"tasks": tasks}, false)
	}
	return nil
}

// ResourceState 是会话的资源状态。
func (m *Manager) ResourceState(ctx context.Context, id string) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	return m.resources.refreshState(ctx, s)
}

// ChangeResources 在会话内改资源选择。
func (m *Manager) ChangeResources(ctx context.Context, id string, change store.PreferenceChange, expectedRevision *uint64) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var state map[string]any
	err = m.configureSession(ctx, s, true, expectedRevision, func() error {
		var err error
		state, err = m.changeResources(ctx, s, change, expectedRevision)
		return err
	})
	return state, err
}

func (m *Manager) changeResources(ctx context.Context, s *LiveSession, change store.PreferenceChange, expectedRevision *uint64) (map[string]any, error) {
	state, err := m.resources.change(ctx, s, change, expectedRevision)
	if err != nil {
		return nil, err
	}
	// 打开能力提供的服务：能力不可用要明说原因；可用但会话还没在引擎里，就恢复它，让访问立刻生效
	capabilityID := ""
	// 宿主能力的服务键就是服务名；服务端连接器的键是 server/<id>，不会是能力
	if key, ok := strings.CutPrefix(change.ID, "mcp/"); ok && change.Kind == "resource" && change.Enabled != nil && *change.Enabled {
		if _, connector := store.ConnectorIDOfKey(key); !connector {
			capabilityID = m.capabilityOf(key)
		}
	}
	if capabilityID == "" || m.deps.Capabilities == nil {
		return state, nil
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	availability, known := m.deps.Capabilities.Summary()[capabilityID]
	if !known || !availability.Available {
		if known && availability.Reason == "mcp_name_conflict" {
			return state, nil
		}
		reason := "capability_unavailable"
		if known && availability.Reason != "" {
			reason = availability.Reason
		}
		return nil, errors.New(reason)
	}
	m.mu.Lock()
	active := isActive(s)
	configuration, configErr := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
	m.mu.Unlock()
	if !active {
		if configErr != nil {
			return nil, configErr
		}
		if _, err := m.resources.activate(ctx, s, configuration); err != nil {
			return nil, err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.resources.state(s), nil
}

// LoadSession 载入会话：恢复引擎实例，回放一页历史。
