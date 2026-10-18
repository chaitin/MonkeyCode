// [INPUT]: 依赖已完成认证的控制通道。
// [OUTPUT]: 提供隧道内部控制路径、响应和事件消息。
// [POS]: runtime 主动打开的反向流协议；业务代理不得公开这些路径。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import "time"

const (
	ControlHost       = "relay.internal"
	ControlLeasePath  = "/_control/access-lease"
	ControlEventsPath = "/_control/events"
	ControlStatusPath = "/_control/status"
	ControlTimeout    = 10 * time.Second
	HeartbeatInterval = 15 * time.Second
	HeartbeatTimeout  = 45 * time.Second
)

type ControlReply struct {
	Signed     string `json:"signed,omitempty"`
	Revocation string `json:"revocation,omitempty"`
	Code       string `json:"code,omitempty"`
}
type ControlEvent struct {
	Type         string `json:"type"`
	ConnectionID string `json:"connection_id,omitempty"`
	Signed       string `json:"signed,omitempty"`
}
type ControlStatus struct {
	Epoch      uint64 `json:"lease_epoch"`
	DataOnline bool   `json:"data_online"`
}

func (e ControlEvent) Validate() error {
	switch e.Type {
	case "ready", "heartbeat":
		if e.ConnectionID != "" || e.Signed != "" {
			return ErrMessage
		}
	case "refresh":
		if !ValidUUID(e.ConnectionID) || e.Signed != "" {
			return ErrMessage
		}
	case "revocation":
		if e.ConnectionID != "" || e.Signed == "" || len(e.Signed) > 16*1024 {
			return ErrMessage
		}
	default:
		return ErrMessage
	}
	return nil
}
