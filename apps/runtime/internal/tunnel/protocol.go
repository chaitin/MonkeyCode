// [INPUT]: 依赖 UUID、UTF-8 与标准时间格式。
// [OUTPUT]: 提供上线消息、实际协议能力与传输预算；可选 runtime_version 仅描述运行中的二进制。
// [POS]: runtime 与中转的设备握手协议；业务授权另由访问上下文承担。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	Version             = 1
	HandshakeLimit      = 64 * 1024
	FrameLimit          = 1024 * 1024
	HandshakeTimeout    = 60 * time.Second
	ControlStreams      = 64
	DataStreams         = 16
	MaxSafeInteger      = uint64(1<<53 - 1)
	ACPVersion          = 1
	RuntimeAPIVersion   = 1
	MaxProtocolVersions = 8
	MaxProtocolVersion  = 65535
)

var ErrMessage = errors.New("invalid_tunnel_message")
var canonicalUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
var utcTimestamp = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$`)

type ProtocolVersions struct {
	ACP        []uint64 `json:"acp"`
	RuntimeAPI []uint64 `json:"runtime_api"`
}

// SupportedProtocols 每次返回独立切片；运行时不能借调用方输入自报额外能力。
func SupportedProtocols() ProtocolVersions {
	return ProtocolVersions{ACP: []uint64{ACPVersion}, RuntimeAPI: []uint64{RuntimeAPIVersion}}
}

func (p ProtocolVersions) clone() ProtocolVersions {
	return ProtocolVersions{ACP: slices.Clone(p.ACP), RuntimeAPI: slices.Clone(p.RuntimeAPI)}
}

func (p ProtocolVersions) Validate() error {
	for _, versions := range [][]uint64{p.ACP, p.RuntimeAPI} {
		if len(versions) == 0 || len(versions) > MaxProtocolVersions {
			return ErrMessage
		}
		for i, version := range versions {
			if version == 0 || version > MaxProtocolVersion || i > 0 && versions[i-1] >= version {
				return ErrMessage
			}
		}
	}
	return nil
}

// 所有握手 UUID 使用小写；签名字段按原值保留，不在收到消息后隐式改写。
type Hello struct {
	Type           string           `json:"type"`
	Version        uint64           `json:"tunnel_version"`
	Channel        string           `json:"channel_kind"`
	Intent         string           `json:"intent"`
	MachineID      string           `json:"machine_id"`
	PublicKey      string           `json:"execution_public_key"`
	BootID         string           `json:"boot_id"`
	DisplayName    string           `json:"display_name"`
	Platform       string           `json:"platform"`
	Arch           string           `json:"arch"`
	DeploymentMode string           `json:"deployment_mode"`
	RuntimeVersion string           `json:"runtime_version,omitempty"`
	LeaseEpoch     uint64           `json:"lease_epoch,omitempty"`
	RestoreRevoked bool             `json:"restore_revoked,omitempty"`
	Protocols      ProtocolVersions `json:"protocols"`
}

type Challenge struct {
	Type                string `json:"type"`
	ServerID            string `json:"server_id"`
	OwnerID             string `json:"owner_user_id"`
	ID                  string `json:"challenge_id"`
	Nonce               string `json:"nonce"`
	TTLMS               uint64 `json:"ttl_ms"`
	ServerTime          string `json:"server_time"`
	GrantID             string `json:"grant_id"`
	RegistrationVersion uint64 `json:"registration_version"`
}

type Proof struct {
	Type        string `json:"type"`
	ChallengeID string `json:"challenge_id"`
	Signature   string `json:"signature"`
}

type Addresses struct {
	HTTPBase  string `json:"http_base"`
	FilesBase string `json:"files_base"`
}

type Ready struct {
	Type                string     `json:"type"`
	ServerID            string     `json:"server_id"`
	MachineID           string     `json:"machine_id"`
	RegistrationVersion uint64     `json:"registration_version"`
	GrantVersion        uint64     `json:"grant_version"`
	LeaseEpoch          uint64     `json:"lease_epoch,omitempty"`
	Bound               bool       `json:"bound"`
	Addresses           *Addresses `json:"public_addresses,omitempty"`
}

type Acknowledge struct {
	Type                string `json:"type"`
	RegistrationVersion uint64 `json:"registration_version"`
	LeaseEpoch          uint64 `json:"lease_epoch,omitempty"`
}

type Failure struct {
	Type string `json:"type"`
	Code string `json:"code"`
}

func (e *Failure) Error() string { return e.Code }

func ValidUUID(value string) bool { return canonicalUUID.MatchString(value) }
func text(value string, limit int) bool {
	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > limit {
		return false
	}
	return !strings.ContainsFunc(value, func(r rune) bool { return r < 32 || r == 127 })
}
func base64Bytes(value string, n int) ([]byte, bool) {
	data, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return data, err == nil && len(data) == n && base64.RawURLEncoding.EncodeToString(data) == value
}
func (h Hello) Validate() error {
	_, keyOK := base64Bytes(h.PublicKey, 32)
	if h.Type != "hello" || h.Version != Version || !ValidUUID(h.MachineID) || !ValidUUID(h.BootID) || !keyOK || !text(h.DisplayName, 128) || !text(h.Platform, 32) || !text(h.Arch, 32) || h.Protocols.Validate() != nil {
		return ErrMessage
	}
	if h.DeploymentMode != "desktop_managed" && h.DeploymentMode != "standalone" {
		return ErrMessage
	}
	switch h.Channel {
	case "control":
		if (h.Intent != "publish" && h.Intent != "bind_identity") || h.LeaseEpoch != 0 || (h.Intent == "bind_identity" && h.RestoreRevoked) {
			return ErrMessage
		}
	case "data":
		if h.Intent != "attach" || h.LeaseEpoch == 0 || h.LeaseEpoch > MaxSafeInteger || h.RestoreRevoked {
			return ErrMessage
		}
	default:
		return ErrMessage
	}
	return nil
}
func (c Challenge) Validate() error {
	_, nonceOK := base64Bytes(c.Nonce, 32)
	_, timeErr := time.Parse(time.RFC3339Nano, c.ServerTime)
	if c.Type != "challenge" || !ValidUUID(c.ServerID) || !ValidUUID(c.OwnerID) || !ValidUUID(c.ID) || !ValidUUID(c.GrantID) || !nonceOK || !utcTimestamp.MatchString(c.ServerTime) || timeErr != nil || c.TTLMS == 0 || c.TTLMS > uint64(HandshakeTimeout.Milliseconds()) || c.RegistrationVersion > MaxSafeInteger {
		return ErrMessage
	}
	return nil
}
func (r Ready) Validate(h Hello, c Challenge) error {
	if r.Type != "ready" || !r.Bound || r.ServerID != c.ServerID || r.MachineID != h.MachineID || r.RegistrationVersion < c.RegistrationVersion || r.RegistrationVersion > MaxSafeInteger || r.GrantVersion > MaxSafeInteger || r.LeaseEpoch > MaxSafeInteger {
		return ErrMessage
	}
	if h.Intent == "bind_identity" {
		if r.LeaseEpoch != 0 || r.Addresses != nil {
			return ErrMessage
		}
	} else if r.GrantVersion == 0 || r.LeaseEpoch == 0 || r.Addresses == nil || (h.Channel == "data" && r.LeaseEpoch != h.LeaseEpoch) {
		return ErrMessage
	}
	return nil
}
func failure(code string) *Failure { return &Failure{Type: "error", Code: code} }
func wrapMessage(err error) error  { return fmt.Errorf("%w: %v", ErrMessage, err) }
