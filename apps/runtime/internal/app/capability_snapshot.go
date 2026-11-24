// [INPUT]: 依赖目标注册表及会话引擎的能力状态。
// [OUTPUT]: 握手、列表与变化通知按同一注册表声明公开远程工具。
// [POS]: App 的能力发现投影。仅传工具名和状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

// 登记状态和引擎就绪状态来源不同。列表与握手必须展示同一组合。
func (a *App) capabilityAvailability() map[string]session.CapabilityAvailability {
	if a.capabilities == nil {
		return nil
	}
	return a.capabilities.Summary()
}

func capabilityFields(status capability.Status, available map[string]session.CapabilityAvailability) map[string]any {
	entry := map[string]any{"version": status.Version, "servers": status.Servers, "state": status.State}
	if status.RemoteTools != nil {
		entry["remoteTools"] = status.RemoteTools
	}
	if status.Missing != nil {
		entry["missing"] = status.Missing
	}
	if current, known := available[status.ID]; known {
		entry["available"] = current.Available
		if current.Reason != "" {
			entry["reason"] = current.Reason
		}
	}
	return entry
}

func (a *App) capabilitiesSnapshot() map[string]any {
	snapshot := a.capabilityRegistry.Snapshot()
	available := a.capabilityAvailability()
	list := make([]map[string]any, 0, len(snapshot.Capabilities))
	for _, status := range snapshot.Capabilities {
		entry := capabilityFields(status, available)
		entry["id"] = status.ID
		list = append(list, entry)
	}
	return map[string]any{"revision": snapshot.Revision, "capabilities": list}
}

func (a *App) capabilityMeta() map[string]any {
	snapshot := a.capabilityRegistry.Snapshot()
	available := a.capabilityAvailability()
	out := map[string]any{}
	for _, status := range snapshot.Capabilities {
		out[status.ID] = capabilityFields(status, available)
	}
	return out
}
