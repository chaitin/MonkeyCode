// [INPUT]: 已加载的引擎会话、会话级摘要接口与设备生成偏好。
// [OUTPUT]: 逐会话实时切换两类摘要，核对回执，失败回滚，并补齐并发创建的偏好。
// [POS]: 客户端摘要热更新适配器；不修改引擎配置文件，不为切换启动引擎。
// [PROTOCOL]: 变更时检查 guidelines.md。
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
)

func (e *OhMyAgent) summarySessions(current *rpc) {
	if e.toolSummaryRPC != current || e.toolSummarySessions == nil {
		e.toolSummaryRPC = current
		e.toolSummarySessions = map[string]bool{}
	}
}

func setSessionToolSummaries(ctx context.Context, current *rpc, id string, enabled bool) error {
	result, err := current.call(ctx, "session/setToolUseSummaries", map[string]any{"session_id": id, "enabled": enabled}, id, callOptions{timeout: quickTimeout})
	if err != nil {
		return err
	}
	var reply struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.Unmarshal(result, &reply); err != nil || reply.Enabled == nil || *reply.Enabled != enabled {
		return errors.New("引擎未确认摘要开关状态")
	}
	return nil
}

func (e *OhMyAgent) SetToolSummaries(ctx context.Context, enabled bool) error {
	e.toolSummaryMu.Lock()
	defer e.toolSummaryMu.Unlock()
	e.mu.Lock()
	current, info := e.rpc, e.info
	e.mu.Unlock()
	e.summarySessions(current)
	if current == nil {
		e.toolSummaryOverride = &enabled
		return nil
	}
	if !info.Has("session/setToolUseSummaries") {
		return errors.New("引擎不支持实时切换摘要，请更新引擎")
	}
	ids := make([]string, 0, len(e.toolSummarySessions))
	for id := range e.toolSummarySessions {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	previous := make(map[string]bool, len(ids))
	for i, id := range ids {
		previous[id] = e.toolSummarySessions[id]
		if err := setSessionToolSummaries(ctx, current, id, enabled); err != nil {
			// A lost or malformed receipt can follow a successful write, so restore
			// the failed target too, independently of the canceled caller.
			rollbackCtx, cancel := context.WithTimeout(context.Background(), quickTimeout)
			defer cancel()
			for j := i; j >= 0; j-- {
				target := ids[j]
				if rollbackErr := setSessionToolSummaries(rollbackCtx, current, target, previous[target]); rollbackErr != nil {
					err = errors.Join(err, fmt.Errorf("回滚会话 %s 的摘要设置: %w", target, rollbackErr))
				} else {
					e.toolSummarySessions[target] = previous[target]
				}
			}
			return fmt.Errorf("更新会话 %s 的摘要设置: %w", id, err)
		}
		e.toolSummarySessions[id] = enabled
	}
	if !e.isCurrent(current) {
		return errors.New("切换摘要期间引擎已退出")
	}
	e.toolSummaryOverride = &enabled
	return nil
}

// finishSummaryCreation closes the window between an in-flight create and a
// global preference update before exposing the new session to its caller.
func (e *OhMyAgent) finishSummaryCreation(ctx context.Context, current *rpc, id string, actual bool) error {
	e.toolSummaryMu.Lock()
	defer e.toolSummaryMu.Unlock()
	if !e.isCurrent(current) {
		return errors.New("创建会话期间引擎已退出")
	}
	e.summarySessions(current)
	if desired := e.toolSummaryOverride; desired != nil && *desired != actual {
		if err := setSessionToolSummaries(ctx, current, id, *desired); err != nil {
			return err
		}
		actual = *desired
	}
	e.toolSummarySessions[id] = actual
	return nil
}
