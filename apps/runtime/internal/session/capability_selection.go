// [INPUT]: 依赖已准备的设计能力和当前消息持久保存的画布节点。
// [OUTPUT]: 在发送引擎输入前冻结本轮选区，界面点击不改写正在执行的轮次。
// [POS]: 消息输入与设计能力生命周期之间的适配。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (c *Capabilities) InputSelection(ctx context.Context, sessionID string, nodes []store.CanvasNodeRef) error {
	ids := make([]string, 0, len(nodes))
	for _, node := range nodes {
		ids = append(ids, node.ID)
	}
	return c.inputSelectionIDs(ctx, sessionID, ids)
}

func (c *Capabilities) inputSelectionIDs(ctx context.Context, sessionID string, ids []string) error {
	entry, server := c.deps.Registry.Server("monkeyai-design")
	// 旧提供方保持原行为；新提供方以显式策略声明输入快照支持。
	if entry == nil || server.Remote == nil {
		return nil
	}
	key := capabilityKey(entry.Manifest.ID, sessionID)
	c.mu.Lock()
	old := c.registrations[key]
	context, ok := c.contexts[key]
	if old == nil || !ok || !anyEnabled(old) {
		c.mu.Unlock()
		return nil
	}
	next := *old
	c.mu.Unlock()
	if ids == nil {
		ids = []string{}
	}
	params := map[string]any{"capability": entry.Manifest.ID, "sessionId": sessionID, "cwd": context.cwd, "phase": "input", "mode": next.Mode, "model": map[string]bool{"supportsImages": next.SupportsImages}, "stopped": next.Stopped, "servers": next.Servers, "payload": context.payload, "selection": map[string]any{"nodeIds": ids}}
	_, err := c.request(ctx, entry, "_monkeyai/capability/session", params, c.deps.Timeout)
	return err
}
