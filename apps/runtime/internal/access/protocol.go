// [INPUT]: 依赖已确认设备身份、严格消息解码和 Ed25519。
// [OUTPUT]: 提供访问断言、相对租约、撤销及签名公钥的消息契约。
// [POS]: 中转与执行设备共用的访问授权结构；issuer 保留 HTTP/HTTPS 协议，不同用途不能互相替代。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package access

import (
	"encoding/base64"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

const (
	Header                   = "X-MonkeyAI-Access"
	Audience                 = "monkeyai-runtime"
	AssertionType            = "monkeyai.access.assertion.v1"
	LeaseType                = "monkeyai.access.lease.v1"
	RevocationType           = "monkeyai.access.revocation.v1"
	LeaseTTL                 = 60 * time.Second
	RenewInterval            = 20 * time.Second
	MaxAuthAge               = 180 * time.Second
	MaxTicketTTL             = 15 * time.Minute
	MaxConnections           = 8
	MaxRememberedConnections = 1024
	MaxPendingLeases         = 64
	SessionRead              = "session:read"
	SessionControl           = "session:control"
	FilesRead                = "files:read"
	FilesWrite               = "files:write"
	ResourcesManage          = "resources:manage"
)

var (
	ErrMessage       = errors.New("invalid_access_message")
	ErrSignature     = errors.New("invalid_access_signature")
	ErrIdentity      = errors.New("access_identity_mismatch")
	ErrLease         = errors.New("access_lease_expired")
	ErrReplay        = errors.New("access_lease_replayed")
	ErrRevoked       = errors.New("access_revoked")
	ErrFreshRequired = errors.New("authorization_state_unavailable")
	ErrLimit         = errors.New("access_limit_reached")
	ErrPermission    = errors.New("permission_denied")
	keyIDPattern     = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
)

type SigningKey struct {
	ID        string `json:"kid"`
	Algorithm string `json:"algorithm"`
	PublicKey string `json:"public_key"`
}

// Authority 不含本机角色；access_version 仅在连接权限变更时增加，独立于 ticket 轮换。
type Authority struct {
	ServerID      string   `json:"server_id"`
	OwnerID       string   `json:"owner_user_id"`
	MachineID     string   `json:"machine_id"`
	ConnectionID  string   `json:"connection_id"`
	ClientGrantID string   `json:"client_grant_id"`
	GrantVersion  uint64   `json:"grant_version"`
	AccessVersion uint64   `json:"access_version"`
	Epoch         uint64   `json:"lease_epoch"`
	Scopes        []string `json:"scopes"`
}

type Assertion struct {
	Type      string    `json:"type"`
	Issuer    string    `json:"issuer"`
	Audience  string    `json:"audience"`
	KeyID     string    `json:"kid"`
	Auth      Authority `json:"authorization"`
	ExpiresAt string    `json:"expires_at"`
}

type LeaseRequest struct {
	Type         string    `json:"type"`
	Auth         Authority `json:"authorization"`
	Nonce        string    `json:"nonce"`
	Sequence     uint64    `json:"lease_seq"`
	BootID       string    `json:"boot_id"`
	RequireFresh bool      `json:"require_fresh"`
}

type LeaseUpdate struct {
	Type              string    `json:"type"`
	Issuer            string    `json:"issuer"`
	Audience          string    `json:"audience"`
	KeyID             string    `json:"kid"`
	Auth              Authority `json:"authorization"`
	Nonce             string    `json:"nonce"`
	Sequence          uint64    `json:"lease_seq"`
	BootID            string    `json:"boot_id"`
	TTLMS             uint64    `json:"ttl_ms"`
	TicketRemainingMS uint64    `json:"ticket_remaining_ms"`
	AuthAgeMS         uint64    `json:"auth_age_ms"`
	ServerTime        string    `json:"server_time"`
	VerificationState string    `json:"verification_state"`
}

type Revocation struct {
	Type          string `json:"type"`
	Issuer        string `json:"issuer"`
	Audience      string `json:"audience"`
	KeyID         string `json:"kid"`
	ServerID      string `json:"server_id"`
	OwnerID       string `json:"owner_user_id"`
	MachineID     string `json:"machine_id"`
	Epoch         uint64 `json:"lease_epoch"`
	BootID        string `json:"boot_id"`
	ConnectionID  string `json:"connection_id,omitempty"`
	AccessVersion uint64 `json:"access_version,omitempty"`
}

func (a Authority) Validate() error {
	for _, id := range []string{a.ServerID, a.OwnerID, a.MachineID, a.ConnectionID, a.ClientGrantID} {
		if !tunnel.ValidUUID(id) {
			return ErrMessage
		}
	}
	for _, n := range []uint64{a.GrantVersion, a.AccessVersion, a.Epoch} {
		if n == 0 || n > tunnel.MaxSafeInteger {
			return ErrMessage
		}
	}
	if len(a.Scopes) == 0 || len(a.Scopes) > 5 {
		return ErrMessage
	}
	for i, scope := range a.Scopes {
		if !slices.Contains([]string{SessionRead, SessionControl, FilesRead, FilesWrite, ResourcesManage}, scope) || (i > 0 && a.Scopes[i-1] >= scope) {
			return ErrMessage
		}
	}
	return nil
}
func (a Authority) Identity() device.Identity {
	return device.Identity{ServerID: a.ServerID, UserID: a.OwnerID, MachineID: a.MachineID}
}
func (a Authority) clone() Authority { a.Scopes = slices.Clone(a.Scopes); return a }
func (a Authority) equal(b Authority) bool {
	return a.ServerID == b.ServerID && a.OwnerID == b.OwnerID && a.MachineID == b.MachineID && a.ConnectionID == b.ConnectionID && a.ClientGrantID == b.ClientGrantID && a.GrantVersion == b.GrantVersion && a.AccessVersion == b.AccessVersion && a.Epoch == b.Epoch && slices.Equal(a.Scopes, b.Scopes)
}
func validIssuer(value string) bool {
	u, err := url.Parse(value)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" && !strings.Contains(value, "#") && !strings.HasSuffix(value, "/")
}
func validTime(value string) bool {
	_, err := time.Parse(time.RFC3339Nano, value)
	return err == nil && strings.HasSuffix(value, "Z")
}
func rawBase64(value string, size int) ([]byte, bool) {
	data, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return data, err == nil && len(data) == size && base64.RawURLEncoding.EncodeToString(data) == value
}
func validateHeader(kind, expected, issuer, audience, keyID string) error {
	if kind != expected || !validIssuer(issuer) || audience != Audience || !keyIDPattern.MatchString(keyID) {
		return ErrMessage
	}
	return nil
}
func (a Assertion) Validate() error {
	if validateHeader(a.Type, AssertionType, a.Issuer, a.Audience, a.KeyID) != nil || a.Auth.Validate() != nil || !validTime(a.ExpiresAt) {
		return ErrMessage
	}
	return nil
}
func (r LeaseRequest) Validate() error {
	_, nonceOK := rawBase64(r.Nonce, 32)
	if r.Type != "access_lease_request" || r.Auth.Validate() != nil || !nonceOK || !tunnel.ValidUUID(r.BootID) || r.Sequence == 0 || r.Sequence > tunnel.MaxSafeInteger {
		return ErrMessage
	}
	return nil
}
func (u LeaseUpdate) Validate() error {
	request := LeaseRequest{Type: "access_lease_request", Auth: u.Auth, Nonce: u.Nonce, Sequence: u.Sequence, BootID: u.BootID}
	if validateHeader(u.Type, LeaseType, u.Issuer, u.Audience, u.KeyID) != nil || request.Validate() != nil || !validTime(u.ServerTime) || u.TTLMS == 0 || u.TTLMS > uint64(LeaseTTL.Milliseconds()) || u.TicketRemainingMS == 0 || u.TicketRemainingMS > uint64(MaxTicketTTL.Milliseconds()) || u.AuthAgeMS >= uint64(MaxAuthAge.Milliseconds()) || u.TTLMS > u.TicketRemainingMS || u.TTLMS > uint64(MaxAuthAge.Milliseconds())-u.AuthAgeMS || (u.VerificationState != "fresh" && u.VerificationState != "grace") {
		return ErrMessage
	}
	return nil
}
func (r Revocation) Validate() error {
	if validateHeader(r.Type, RevocationType, r.Issuer, r.Audience, r.KeyID) != nil || !tunnel.ValidUUID(r.ServerID) || !tunnel.ValidUUID(r.OwnerID) || !tunnel.ValidUUID(r.MachineID) || !tunnel.ValidUUID(r.BootID) || r.Epoch == 0 || r.Epoch > tunnel.MaxSafeInteger {
		return ErrMessage
	}
	if r.ConnectionID == "" {
		if r.AccessVersion != 0 {
			return ErrMessage
		}
	} else if !tunnel.ValidUUID(r.ConnectionID) || r.AccessVersion == 0 || r.AccessVersion > tunnel.MaxSafeInteger {
		return ErrMessage
	}
	return nil
}
