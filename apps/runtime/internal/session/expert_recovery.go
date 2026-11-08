// [INPUT]: 依赖引擎持久专家身份、会话配置锁和本机临时资源包。
// [OUTPUT]: 为用户显式切换恢复失活会话；保留原专家 ID，仅装入无工具、无依赖的临时定义。
// [POS]: 专家切换的恢复桥接；不发送消息、不发布临时角色，调用方在失败时销毁实例并清理临时包。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// resumeUnavailableExpert 仅由持有配置锁的 SetExpert 调用。
// 引擎恢复要求旧身份；临时定义只满足身份校验，不能执行旧专家或连接其已失效依赖。
func (m *Manager) resumeUnavailableExpert(ctx context.Context, s *LiveSession, model *Configuration) (*engine.Session, func(), error) {
	m.mu.Lock()
	id, expertID, cwd, mode := s.stored.ID, s.stored.ExpertID, s.stored.Cwd, s.stored.Mode
	revision := m.resources.nextRevision(s)
	m.mu.Unlock()
	state, err := m.deps.Engine.ExpertState(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	if *state.ExpertID != expertID {
		return nil, nil, errors.New("expert_switch_state_conflict")
	}
	// 上次切换前恢复可能已落到引擎、尚未落到宿主；重试不能倒退资源修订。
	if revision <= *state.ResourceRevision {
		revision = *state.ResourceRevision + 1
	}
	dir, err := os.MkdirTemp("", "monkeyai-expert-switch-")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() {
		if err := os.RemoveAll(dir); err != nil {
			m.log("expert switch recovery cleanup: " + err.Error())
		}
	}
	keep := false
	defer func() {
		if !keep {
			cleanup()
		}
	}()
	manifest := map[string]any{
		"schema_version": 1, "id": expertID, "name": expertID, "prompt_file": "prompt.md",
		"builtin_tools": engine.ToolFilter{Whitelist: []string{}},
		"rules":         []any{}, "skills": []any{}, "connector_providers": []any{},
	}
	if err := store.WriteJSON(filepath.Join(dir, "expert.json"), manifest); err != nil {
		return nil, nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "prompt.md"), nil, 0600); err != nil {
		return nil, nil, err
	}
	config := &engine.ResourceConfig{
		Revision: revision, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{},
		Experts:      []engine.ResourceRef{{ID: expertID, Path: dir, Version: "recovery", Enabled: true}},
		BuiltinTools: engine.ToolFilter{Whitelist: []string{}}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}},
	}
	params := engine.CreateSessionParams{GoalMode: true, Resume: id, Cwd: cwd, PermissionMode: mode,
		Model: model.Model, ModelConfig: model.ModelConfig, ExpertID: expertID, ResourceConfig: config}
	created, err := m.deps.Engine.CreateSession(ctx, params)
	if engine.IsStrayInstance(err) {
		if err := m.deps.Engine.DestroySession(ctx, id); err != nil {
			return nil, nil, err
		}
		created, err = m.deps.Engine.CreateSession(ctx, params)
	}
	if err != nil {
		return nil, nil, err
	}
	m.mu.Lock()
	m.resources.instanceSeq++
	s.resourceInstance = m.resources.instanceSeq
	s.resourceSnapshot = nil
	s.resourceAttempt = revision
	m.mu.Unlock()
	keep = true
	return created, cleanup, nil
}
