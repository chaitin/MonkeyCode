// [INPUT]: 依赖引擎显式专家切换与持久专家状态协议。
// [OUTPUT]: 同一会话内切换专家，严格核对回执，并查询中断提交的最终身份。
// [POS]: 专家切换的引擎适配边界；不销毁任务运行时。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

type ExpertState struct {
	SessionID        string  `json:"session_id"`
	ExpertID         *string `json:"expert_id"`
	ResourceRevision *int64  `json:"resource_revision"`
}

const ExpertHandoffSource = "expert_handoff"

// A host event continues from the existing history; never submit a copy of
// the user's request or replay it after a lost acknowledgement.
func (e *OhMyAgent) ContinueExpertTask(ctx context.Context, id, eventID string) error {
	current, err := e.live()
	if err != nil {
		return err
	}
	raw, err := current.call(ctx, "session/publishEvent", map[string]any{"session_id": id, "event_id": eventID, "source": ExpertHandoffSource, "type": "expert_handoff", "message": "专家交接已完成。请以当前专家身份直接继续处理会话中用户刚才委托的任务，沿用已有素材，不要再次交接或要求用户重发。"}, "", callOptions{timeout: quickTimeout})
	if err != nil {
		return err
	}
	var result struct{ Status string }
	if err := json.Unmarshal(raw, &result); err != nil {
		return err
	}
	if result.Status != "accepted" {
		return fmt.Errorf("专家续办请求未受理：%s", result.Status)
	}
	return nil
}

func (e *OhMyAgent) ExpertState(ctx context.Context, id string) (*ExpertState, error) {
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	raw, err := current.call(ctx, "session/expert/status", map[string]any{"session_id": id}, "", callOptions{timeout: quickTimeout})
	if err != nil {
		return nil, err
	}
	var result ExpertState
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, err
	}
	if result.SessionID != id || result.ExpertID == nil || result.ResourceRevision == nil {
		return nil, errors.New("invalid_expert_state")
	}
	return &result, nil
}

func (e *OhMyAgent) SwitchExpert(ctx context.Context, id, expertID string, config *ResourceConfig, preload []string) (*ResourceSnapshot, error) {
	if !e.Info().Has("session/switchExpert") || !e.Info().Has("session/expert/status") {
		return nil, errors.New("expert_switch_unavailable")
	}
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	raw, err := current.call(ctx, "session/switchExpert", map[string]any{"session_id": id, "expert_id": expertID, "resource_config": config, "preload_tools": preload}, "", callOptions{timeout: sessionInitTimeout})
	if err != nil {
		return nil, err
	}
	var result struct {
		SessionID string            `json:"session_id"`
		ExpertID  *string           `json:"expert_id"`
		Resources *ResourceSnapshot `json:"resources"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, err
	}
	if result.SessionID != id || result.ExpertID == nil || *result.ExpertID != expertID || result.Resources == nil || result.Resources.Revision != config.Revision {
		return nil, errors.New("invalid_expert_switch_result")
	}
	return e.rememberResources(id, result.Resources), nil
}
