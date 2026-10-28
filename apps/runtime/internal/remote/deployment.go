// [INPUT]: 依赖部署方式、OAuth client 及可信服务端能力。
// [OUTPUT]: 统一构造设备状态参数与发布能力判断。
// [POS]: 托管和独立模式的差异边界；两者复用相同的设备证明和隧道生命周期。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

const (
	DesktopManaged = "desktop_managed"
	Standalone     = "standalone"
)

func (o BindingOptions) deploymentMode() string {
	if o.DeploymentMode == "" {
		return DesktopManaged
	}
	return o.DeploymentMode
}

func (o BindingOptions) supports(metadata *controlplane.RuntimeMetadata) bool {
	if metadata == nil || !metadata.Features["runtime_relay"] {
		return false
	}
	switch o.deploymentMode() {
	case DesktopManaged:
		return metadata.Features["desktop_managed"]
	case Standalone:
		return metadata.Features["device_grant"]
	default:
		return false
	}
}

func (o BindingOptions) stateOptions(serverID string) StateOptions {
	clientID := identity.ClientID
	if o.deploymentMode() == Standalone {
		clientID = identity.RuntimeClientID
	}
	return StateOptions{ProfileDir: o.ProfileDir, CredentialsDir: o.CredentialsDir, ClientID: clientID,
		ServerURL: o.ServerURL, Identity: device.Identity{ServerID: serverID, UserID: o.UserID, MachineID: o.MachineID},
		DataKey: o.DataKey, ExecutionSeed: o.ExecutionSeed}
}
