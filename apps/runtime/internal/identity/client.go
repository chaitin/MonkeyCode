// [INPUT]: 依赖凭据记录和既有 Desktop OAuth client 标识。
// [OUTPUT]: 定义独立 runtime client、授权归属和旧凭据兼容规则。
// [POS]: identity 的授权隔离边界；不把未知或独立授权当成 Desktop 授权使用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import "errors"

const RuntimeClientID = "monkeyai-runtime"

var errCredentialClient = errors.New("credentials_client_mismatch")

// DeviceGrant 保存设备授权回执，密钥和 token 仍由原凭据信封保管。
type DeviceGrant struct {
	ServerID  string `json:"serverId"`
	MachineID string `json:"machineId"`
	GrantID   string `json:"grantId"`
	Scope     string `json:"scope"`
}

func oauthClient(value string) string {
	if value == "" {
		return ClientID
	}
	return value
}

func validClient(value string) bool {
	return oauthClient(value) == ClientID || value == RuntimeClientID
}

func copyGrant(value *DeviceGrant) *DeviceGrant {
	if value == nil {
		return nil
	}
	copy := *value
	return &copy
}

func sameCredentialAuthority(a, b *Credentials) bool {
	if a == nil || b == nil || a.Server != b.Server || oauthClient(a.ClientID) != oauthClient(b.ClientID) || a.UserID != "" && b.UserID != "" && a.UserID != b.UserID {
		return false
	}
	if oauthClient(a.ClientID) == RuntimeClientID {
		return a.DeviceGrant != nil && b.DeviceGrant != nil && *a.DeviceGrant == *b.DeviceGrant
	}
	return true
}
