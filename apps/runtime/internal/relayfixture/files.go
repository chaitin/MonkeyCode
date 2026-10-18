// [INPUT]: 依赖设备执行公钥、文件凭据、当前授权和数据隧道。
// [OUTPUT]: 提供仅由精确文件 grant 授权的公开文件代理。
// [POS]: 本仓中转替身的文件契约；未验签字段只用于查找候选公钥。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/filegrant"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

func (s *Server) fileProxy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		reject(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	parts := strings.SplitN(strings.TrimPrefix(r.URL.EscapedPath(), "/endpoints/"), "/", 4)
	if len(parts) != 4 || !tunnel.ValidUUID(parts[0]) || parts[1] != "files" {
		reject(w, 404, "not_found")
		return
	}
	path, err := filegrant.DecodePath(parts[3])
	if err != nil {
		reject(w, 403, "invalid_file_grant")
		return
	}
	hint, err := filegrant.Inspect(parts[2])
	if err != nil || hint.Auth.ServerID != s.id || hint.Auth.MachineID != parts[0] {
		reject(w, 403, "invalid_file_grant")
		return
	}
	s.mu.Lock()
	if s.shutdown || s.unavailable {
		s.mu.Unlock()
		reject(w, 503, "authorization_state_unavailable")
		return
	}
	origin, _ := url.Parse(s.base)
	if origin == nil || r.Host != origin.Host {
		s.mu.Unlock()
		reject(w, 403, "invalid_file_origin")
		return
	}
	d := s.devices[key(hint.Auth.OwnerID, hint.Auth.MachineID)]
	if d == nil {
		s.mu.Unlock()
		reject(w, 403, "invalid_file_grant")
		return
	}
	public, decodeErr := base64.RawURLEncoding.Strict().DecodeString(d.key)
	claims, err := filegrant.Verify(parts[2], ed25519.PublicKey(public))
	if decodeErr != nil || err != nil {
		s.mu.Unlock()
		reject(w, 403, "invalid_file_grant")
		return
	}
	if err = claims.CheckTime(time.Now()); err != nil {
		s.mu.Unlock()
		if errors.Is(err, filegrant.ErrExpired) {
			reject(w, 410, "file_grant_expired")
		} else {
			reject(w, 403, "invalid_file_grant")
		}
		return
	}
	connection := s.connections[claims.Auth.ConnectionID]
	issuerGrant := s.grantByID(d.activeGrant)
	if d.revoked || !d.enabled || issuerGrant == nil || issuerGrant.revoked || connection == nil || connection.revoked || !time.Now().Before(connection.expires) {
		s.mu.Unlock()
		reject(w, 403, "access_revoked")
		return
	}
	controller := s.grantByID(connection.grant)
	if controller == nil || controller.revoked || !has(controller.Scopes, "device:connect") || !has(controller.Scopes, access.FilesRead) {
		s.mu.Unlock()
		reject(w, 403, "access_revoked")
		return
	}
	auth := s.authority(connection, d.epoch)
	if claims.Auth.Epoch != auth.Epoch {
		s.mu.Unlock()
		reject(w, 410, "file_grant_expired")
		return
	}
	if connection.grantVersion != d.version || !claims.Allows(auth, r.Method, path) {
		s.mu.Unlock()
		reject(w, 403, "file_grant_scope_mismatch")
		return
	}
	streams, connectionContext := d.data, connection.ctx
	assertion, err := access.Sign(access.Assertion{Type: access.AssertionType, Issuer: s.base, Audience: access.Audience, KeyID: signingKeyID, Auth: auth, ExpiresAt: connection.expires.UTC().Format(time.RFC3339Nano)}, s.signingKey)
	s.mu.Unlock()
	if err != nil {
		reject(w, 503, "authorization_state_unavailable")
		return
	}
	s.forward(w, r, "/files/"+parts[2]+"/"+path, streams, connectionContext, auth, assertion)
}
