// [INPUT]: 依赖本机能力连接、控制面设备 API、凭据重读和设备服务状态。
// [OUTPUT]: 注册账号云电脑入口、设备目录、改名与移除、本机远程状态与开关，并提供独立 CLI 状态。
// [POS]: 宿主到执行设备服务的边界。宿主主动刷新可重试凭据重读，状态通知只查询快照。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
)

// RemoteStatus 返回进程实际发布状态；安装成功或本机 ready 不等于隧道在线。
func (a *App) RemoteStatus() remote.ServiceStatus {
	if a.deviceService == nil {
		return remote.ServiceStatus{Phase: "unsupported"}
	}
	return a.deviceService.Status()
}

func (a *App) registerDeviceService() {
	a.registerEnvironments()
	a.withParams("_monkeyai/devices/list", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return controlplane.DeviceDirectory{Devices: []controlplane.RemoteDevice{}}, nil
		}
		metadata, err := a.api.DiscoverRuntime(ctx)
		if err != nil {
			return nil, deviceAPIError(err)
		}
		result, err := a.api.ListDevices(ctx, metadata, a.opts.UserID)
		if err != nil {
			return nil, deviceAPIError(err)
		}
		return result, nil
	})
	a.withParams("_monkeyai/devices/rename", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if err := a.checkDeviceDirectoryWrite(ctx, conn, p); err != nil {
			return nil, err
		}
		if err := a.api.RenameDevice(ctx, p["machineId"].(string), p["alias"].(string)); err != nil {
			return nil, deviceAPIError(err)
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/devices/remove", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if err := a.checkDeviceDirectoryWrite(ctx, conn, p); err != nil {
			return nil, err
		}
		machineID := p["machineId"].(string)
		if a.opts.MachineID == "" || strings.EqualFold(machineID, a.opts.MachineID) {
			return nil, jsonrpc.InvalidRequest("invalid_device_target")
		}
		if err := a.api.RemoveDevice(ctx, machineID); err != nil {
			return nil, deviceAPIError(err)
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/devices/connect", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		metadata, err := a.api.DiscoverRuntime(ctx)
		if err != nil {
			return nil, deviceAPIError(err)
		}
		if metadata == nil || !metadata.Features["runtime_relay"] {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		if metadata.ServerID != p["serverId"] {
			return nil, jsonrpc.InvalidRequest("device_target_changed")
		}
		connection, _ := p["connectionId"].(string)
		result, err := a.api.ConnectDevice(ctx, p["machineId"].(string), connection)
		if err != nil {
			return nil, deviceAPIError(err)
		}
		// 文件域名来自本机身份层已经核验的发现结果，不采信目标 runtime 自报的 URL。
		result.FilesOrigin = metadata.FilesOrigin
		return result, nil
	})
	a.withParams("_monkeyai/device/remote/status", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.deviceService == nil {
			return remote.ServiceStatus{Phase: "unsupported"}, nil
		}
		if p["refresh"] == true && !a.retryCredentialReload(ctx) {
			a.deviceService.Refresh()
		}
		status := a.deviceService.Status()
		if a.reloadPending.Load() {
			status.Reason = "credentials_unavailable"
		}
		return status, nil
	})
	a.withParams("_monkeyai/device/remote/set", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.deviceService == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		status, err := a.deviceService.SetEnabled(ctx, p["enabled"].(bool))
		if err != nil {
			reason := status.Reason
			if reason == "" {
				reason = "remote_access_unavailable"
			}
			return nil, jsonrpc.InvalidRequest(reason)
		}
		return status, nil
	})
	a.withParams("_monkeyai/device/remote/power", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.deviceService != nil {
			if p["state"] == "suspend" {
				a.deviceService.Pause()
			} else {
				a.deviceService.Start()
			}
		}
		return map[string]any{}, nil
	})
}

func (a *App) checkDeviceDirectoryWrite(ctx context.Context, conn *jsonrpc.Conn, p params) error {
	if !a.clients.IsCapability(conn) {
		return jsonrpc.InvalidRequest("capability_only")
	}
	if a.api == nil {
		return jsonrpc.InvalidRequest("remote_access_unsupported")
	}
	if p["userId"] != a.opts.UserID {
		return jsonrpc.InvalidRequest("device_target_changed")
	}
	metadata, err := a.api.DiscoverRuntime(ctx)
	if err != nil {
		return deviceAPIError(err)
	}
	if metadata == nil || !metadata.Features["runtime_relay"] {
		return jsonrpc.InvalidRequest("remote_access_unsupported")
	}
	if p["serverId"] != metadata.ServerID {
		return jsonrpc.InvalidRequest("device_target_changed")
	}
	return nil
}

func deviceAPIError(err error) error {
	var api *controlplane.Error
	if errors.As(err, &api) {
		switch api.Code {
		case "device_offline", "device_revoked", "permission_denied", "upgrade_required", "authorization_state_unavailable", "connection_expired", "device_connection_limit":
			return jsonrpc.InvalidRequest(api.Code)
		}
	}
	for _, known := range []error{controlplane.ErrDeviceDirectory, controlplane.ErrDeviceTicket, controlplane.ErrDeviceAlias, controlplane.ErrRuntimeMetadata, controlplane.ErrRuntimeUpgrade} {
		if errors.Is(err, known) {
			return jsonrpc.InvalidRequest(known.Error())
		}
	}
	return jsonrpc.InvalidRequest("remote_access_unavailable")
}
