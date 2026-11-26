// [INPUT]: 依赖账号 OAuth、已确认服务端身份、设备目录、别名与连接接口。
// [OUTPUT]: 提供含可选 runtime 版本的设备目录、别名写入、移除远程登记、目标票据申请与续期结果校验。
// [POS]: 控制端的设备访问 API；代理基址固定到所选 server 的协议、地址和设备路径。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

var (
	ErrDeviceDirectory = errors.New("invalid_device_directory")
	ErrDeviceTicket    = errors.New("invalid_device_ticket")
	ErrDeviceOffline   = errors.New("device_offline")
	ErrDeviceAlias     = errors.New("invalid_device_alias")
)

type RemoteDevice struct {
	Target             device.Target `json:"target"`
	Platform           string        `json:"platform"`
	Arch               string        `json:"arch"`
	DeploymentMode     string        `json:"deploymentMode"`
	RuntimeVersion     string        `json:"runtimeVersion,omitempty"`
	Status             string        `json:"status"`
	AccessState        string        `json:"accessState"`
	ExecutionSupported bool          `json:"executionSupported"`
	Compatible         bool          `json:"compatible"`
}
type DeviceDirectory struct {
	Supported bool           `json:"supported"`
	ServerID  string         `json:"serverId,omitempty"`
	Devices   []RemoteDevice `json:"devices"`
}

type rawRemoteDevice struct {
	MachineID      string          `json:"machine_id"`
	OwnerID        string          `json:"owner_user_id"`
	Name           string          `json:"display_name"`
	Platform       string          `json:"platform"`
	Arch           string          `json:"arch"`
	Mode           string          `json:"deployment_mode"`
	RuntimeVersion json.RawMessage `json:"runtime_version"`
	Status         string          `json:"status"`
	AccessState    string          `json:"remote_access_state"`
	Execution      *bool           `json:"execution_supported"`
	Protocols      struct {
		ACP        []int `json:"acp"`
		RuntimeAPI []int `json:"runtime_api"`
	} `json:"protocols"`
}
type devicePage struct {
	Items    []rawRemoteDevice `json:"items"`
	Total    *int              `json:"total"`
	Page     int               `json:"page"`
	PageSize int               `json:"page_size"`
	Version  json.RawMessage   `json:"version"`
}

func deviceText(value string, limit int) bool {
	return value != "" && utf8.ValidString(value) && utf8.RuneCountInString(value) <= limit && !strings.ContainsFunc(value, func(r rune) bool { return r < 32 || r == 127 })
}

func (a *API) ListDevices(ctx context.Context, metadata *RuntimeMetadata, userID string) (DeviceDirectory, error) {
	out := DeviceDirectory{Devices: []RemoteDevice{}}
	if metadata == nil {
		return out, nil
	}
	out.ServerID = metadata.ServerID
	if !metadata.Features["runtime_relay"] {
		return out, nil
	}
	if !tunnel.ValidUUID(userID) {
		return out, ErrDeviceDirectory
	}
	out.Supported = true
	seen := map[string]bool{}
	var version string
	total := -1
	for page := 1; page <= 10; page++ {
		response, err := a.Fetch(ctx, "/api/v1/endpoints?capability=execute&page="+strconv.Itoa(page)+"&page_size=100", RequestOptions{NoRedirect: true, Headers: http.Header{"X-MAI-Runtime-API": {strconv.Itoa(tunnel.RuntimeAPIVersion)}}})
		if err != nil {
			return DeviceDirectory{}, err
		}
		data, readErr := io.ReadAll(io.LimitReader(response.Body, tunnel.HandshakeLimit+1))
		response.Body.Close()
		var value devicePage
		if readErr != nil || len(data) > tunnel.HandshakeLimit || json.Unmarshal(data, &value) != nil || value.Items == nil || value.Total == nil || value.Page != page || value.PageSize != 100 || *value.Total < 0 || *value.Total > 1000 || len(value.Items) > 100 {
			return DeviceDirectory{}, ErrDeviceDirectory
		}
		var normalized bytes.Buffer
		if len(value.Version) == 0 || len(value.Version) > 128 || json.Compact(&normalized, value.Version) != nil {
			return DeviceDirectory{}, ErrDeviceDirectory
		}
		if normalized.Bytes()[0] == '"' {
			var name string
			if json.Unmarshal(value.Version, &name) != nil || name == "" {
				return DeviceDirectory{}, ErrDeviceDirectory
			}
		} else {
			versionNumber, err := strconv.ParseUint(normalized.String(), 10, 64)
			if err != nil || versionNumber > tunnel.MaxSafeInteger {
				return DeviceDirectory{}, ErrDeviceDirectory
			}
		}
		if page == 1 {
			version = normalized.String()
			total = *value.Total
		} else if version != normalized.String() || total != *value.Total {
			return DeviceDirectory{}, ErrDeviceDirectory
		}
		for _, row := range value.Items {
			if !tunnel.ValidUUID(row.MachineID) || seen[row.MachineID] || (row.OwnerID != "" && row.OwnerID != userID) || !deviceText(row.Name, 128) || !deviceText(row.Platform, 32) || !deviceText(row.Arch, 32) || row.Execution == nil {
				return DeviceDirectory{}, ErrDeviceDirectory
			}
			if !slices.Contains([]string{"online", "offline", "auth_required", "draining", "updating", "incompatible", "revoked"}, row.Status) || !slices.Contains([]string{"enabled", "disabled", "revoked"}, row.AccessState) || !slices.Contains([]string{"", "desktop_managed", "standalone"}, row.Mode) {
				return DeviceDirectory{}, ErrDeviceDirectory
			}
			seen[row.MachineID] = true
			// --- 可选的展示字段异常时，设备仍可按原协议打开。 ---
			var runtimeVersion string
			if len(row.RuntimeVersion) > 0 && (json.Unmarshal(row.RuntimeVersion, &runtimeVersion) != nil || !deviceText(runtimeVersion, 64)) {
				runtimeVersion = ""
			}
			out.Devices = append(out.Devices, RemoteDevice{Target: device.Target{Identity: device.Identity{ServerID: metadata.ServerID, UserID: userID, MachineID: row.MachineID}, Transport: "relay", Name: row.Name},
				Platform: row.Platform, Arch: row.Arch, DeploymentMode: row.Mode, RuntimeVersion: runtimeVersion,
				Status: row.Status, AccessState: row.AccessState, ExecutionSupported: *row.Execution,
				Compatible: slices.Contains(row.Protocols.ACP, 1) && slices.Contains(row.Protocols.RuntimeAPI, 1)})
		}
		if len(out.Devices) > total {
			return DeviceDirectory{}, ErrDeviceDirectory
		}
		if len(out.Devices) == total {
			return out, nil
		}
		if len(value.Items) != 100 {
			return DeviceDirectory{}, ErrDeviceDirectory
		}
	}
	return DeviceDirectory{}, ErrDeviceDirectory
}

type DeviceTicket struct {
	ConnectionID string   `json:"connectionId"`
	MachineID    string   `json:"machineId"`
	HTTPBase     string   `json:"httpBase"`
	FilesOrigin  string   `json:"filesOrigin,omitempty"`
	Token        string   `json:"token"`
	Version      uint64   `json:"version"`
	RemainingMS  int64    `json:"remainingMs"`
	Scopes       []string `json:"scopes"`
}

// RenameDevice 只写入账号下的设备别名，不依赖目标在线或远程访问开关。
func (a *API) RenameDevice(ctx context.Context, machineID, alias string) error {
	if !tunnel.ValidUUID(machineID) {
		return ErrDeviceDirectory
	}
	if len(alias) > 128 || strings.TrimSpace(alias) == "" || !utf8.ValidString(alias) || strings.ContainsFunc(alias, unicode.IsControl) {
		return ErrDeviceAlias
	}
	body, _ := json.Marshal(map[string]string{"alias": alias})
	response, err := a.Fetch(ctx, "/api/v1/endpoints/"+machineID, RequestOptions{Method: http.MethodPatch, Body: body, NoRedirect: true})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, tunnel.HandshakeLimit+1))
	var result struct {
		MachineID   string `json:"machine_id"`
		Alias       string `json:"alias"`
		DisplayName string `json:"display_name"`
	}
	if err != nil || response.StatusCode != http.StatusOK || len(data) > tunnel.HandshakeLimit || json.Unmarshal(data, &result) != nil || result.MachineID != machineID || result.Alias != alias || result.DisplayName != alias {
		return ErrDeviceDirectory
	}
	return nil
}

// RemoveDevice 从控制端移除账号内的远程登记，目标设备可离线。
func (a *API) RemoveDevice(ctx context.Context, machineID string) error {
	if !tunnel.ValidUUID(machineID) {
		return ErrDeviceDirectory
	}
	response, err := a.Fetch(ctx, "/api/v1/endpoints/"+machineID, RequestOptions{Method: http.MethodDelete, NoRedirect: true})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNoContent {
		return ErrDeviceDirectory
	}
	return nil
}

// ConnectDevice 只在已协商设备协议后调用；续期使用原 connection_id，不自动补建第二条连接。
func (a *API) ConnectDevice(ctx context.Context, machineID, connectionID string) (DeviceTicket, error) {
	if !tunnel.ValidUUID(machineID) || (connectionID != "" && !tunnel.ValidUUID(connectionID)) {
		return DeviceTicket{}, ErrDeviceTicket
	}
	input := map[string]any{"supported_protocols": map[string][]int{"acp": {1}, "runtime_api": {1}}}
	if connectionID != "" {
		input["connection_id"] = connectionID
	} else {
		input["scopes"] = []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite, access.ResourcesManage}
	}
	data, _ := json.Marshal(input)
	started := time.Now()
	response, err := a.Fetch(ctx, "/api/v1/endpoints/"+machineID+"/connections", RequestOptions{Method: http.MethodPost, Body: data, NoRedirect: true})
	if err != nil {
		return DeviceTicket{}, err
	}
	defer response.Body.Close()
	data, err = io.ReadAll(io.LimitReader(response.Body, tunnel.HandshakeLimit+1))
	var raw struct {
		ID        string   `json:"connection_id"`
		MachineID string   `json:"machine_id"`
		Base      string   `json:"http_base"`
		Token     string   `json:"ticket"`
		Version   uint64   `json:"ticket_version"`
		ExpiresIn int64    `json:"expires_in"`
		Scopes    []string `json:"scopes"`
		Protocol  struct {
			ACP        int `json:"acp"`
			RuntimeAPI int `json:"runtime_api"`
		} `json:"protocol"`
	}
	if err != nil || len(data) > tunnel.HandshakeLimit || json.Unmarshal(data, &raw) != nil {
		return DeviceTicket{}, ErrDeviceTicket
	}
	base, err := identity.NormalizeServerURL(a.ServerURL)
	if err != nil || raw.Base != base+"/api/v1/endpoints/"+machineID+"/proxy/" || raw.MachineID != machineID || !tunnel.ValidUUID(raw.ID) || (connectionID != "" && raw.ID != connectionID) || raw.Version == 0 || raw.Version > tunnel.MaxSafeInteger || raw.Protocol.ACP != 1 || raw.Protocol.RuntimeAPI != 1 || raw.ExpiresIn <= 0 || raw.ExpiresIn > 900 {
		return DeviceTicket{}, ErrDeviceTicket
	}
	if len(raw.Token) < 32 || len(raw.Token) > 256 || strings.IndexFunc(raw.Token, func(r rune) bool {
		return !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '-')
	}) >= 0 {
		return DeviceTicket{}, ErrDeviceTicket
	}
	seen := map[string]bool{}
	for _, scope := range raw.Scopes {
		if seen[scope] || !slices.Contains([]string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite, access.ResourcesManage}, scope) {
			return DeviceTicket{}, ErrDeviceTicket
		}
		seen[scope] = true
	}
	remaining := raw.ExpiresIn*1000 - time.Since(started).Milliseconds()
	if remaining <= 0 || !seen[access.SessionRead] {
		return DeviceTicket{}, ErrDeviceTicket
	}
	return DeviceTicket{ConnectionID: raw.ID, MachineID: machineID, HTTPBase: raw.Base, Token: raw.Token, Version: raw.Version, RemainingMS: remaining, Scopes: slices.Clone(raw.Scopes)}, nil
}
