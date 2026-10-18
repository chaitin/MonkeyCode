// [INPUT]: 依赖已认证执行通道、当前连接权限、签名私钥与故障状态。
// [OUTPUT]: 提供反向控制 HTTP、签名租约、有界撤销事件及心跳。
// [POS]: 测试中转的权威授权替身；只有成功核验才能推进授权年龄。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

const signingKeyID = "fixture-access"

type controlPeer struct {
	server                      *Server
	owner, machine, boot, grant string
	epoch                       uint64
	streams                     *tunnel.Streams
	events                      chan tunnel.ControlEvent
	cancelEvents                context.CancelFunc
}

func (s *Server) SigningKeys() []access.SigningKey {
	return []access.SigningKey{{ID: signingKeyID, Algorithm: "Ed25519", PublicKey: base64.RawURLEncoding.EncodeToString(s.signingKey.Public().(ed25519.PublicKey))}}
}
func (s *Server) grantByID(id string) *Grant {
	for _, g := range s.grants {
		if g.ID == id {
			return g
		}
	}
	return nil
}
func (s *Server) authority(c *clientConnection, epoch uint64) access.Authority {
	return access.Authority{ServerID: s.id, OwnerID: c.owner, MachineID: c.machine, ConnectionID: c.id, ClientGrantID: c.grant, GrantVersion: c.grantVersion, AccessVersion: c.accessVersion, Epoch: epoch, Scopes: slices.Clone(c.scopes)}
}
func (p *controlPeer) current() *deviceState {
	s := p.server
	d := s.devices[key(p.owner, p.machine)]
	g := s.grantByID(p.grant)
	if s.shutdown || g == nil || g.revoked || d == nil || d.revoked || d.control != p.streams || !open(p.streams) || d.epoch != p.epoch || d.boot != p.boot || d.activeGrant != p.grant {
		return nil
	}
	return d
}

func (p *controlPeer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != tunnel.ControlHost {
		reject(w, 403, "permission_denied")
		return
	}
	if r.URL.Path == tunnel.ControlEventsPath && r.Method == http.MethodGet {
		p.serveEvents(w, r)
		return
	}
	s := p.server
	if r.URL.Path == tunnel.ControlStatusPath && r.Method == http.MethodGet {
		s.mu.Lock()
		defer s.mu.Unlock()
		d := p.current()
		if d == nil {
			reject(w, 403, "device_revoked")
			return
		}
		reply(w, 200, tunnel.ControlStatus{Epoch: p.epoch, DataOnline: open(d.data)})
		return
	}
	if r.URL.Path != tunnel.ControlLeasePath || r.Method != http.MethodPost {
		reject(w, 404, "not_found")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, tunnel.HandshakeLimit))
	var request access.LeaseRequest
	if err != nil || tunnel.Decode(data, &request) != nil || request.Validate() != nil {
		reply(w, 400, tunnel.ControlReply{Code: "invalid_access_message"})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d := p.current()
	if d == nil || request.BootID != p.boot || request.Auth.ServerID != s.id || request.Auth.OwnerID != p.owner || request.Auth.MachineID != p.machine || request.Auth.Epoch != p.epoch || request.Auth.GrantVersion != d.version {
		reply(w, 403, tunnel.ControlReply{Code: "access_identity_mismatch"})
		return
	}
	c := s.connections[request.Auth.ConnectionID]
	if c == nil || c.owner != p.owner || c.machine != p.machine || c.grant != request.Auth.ClientGrantID {
		reply(w, 403, tunnel.ControlReply{Code: "access_identity_mismatch"})
		return
	}
	now := time.Now()
	g := s.grantByID(c.grant)
	invalid := c.revoked || !now.Before(c.expires) || c.grantVersion != d.version || c.accessVersion != request.Auth.AccessVersion || !slices.Equal(c.scopes, request.Auth.Scopes) || g == nil || g.revoked
	if !invalid {
		for _, scope := range c.scopes {
			if !has(g.Scopes, scope) {
				invalid = true
				break
			}
		}
	}
	if invalid {
		signed := s.revocation(p, c.id, request.Auth.AccessVersion)
		reply(w, 403, tunnel.ControlReply{Revocation: signed})
		return
	}
	state := "fresh"
	if s.unavailable {
		if request.RequireFresh || c.verified.IsZero() || c.verifiedVersion != c.accessVersion || c.verifiedEpoch != p.epoch {
			reply(w, 503, tunnel.ControlReply{Code: "authorization_state_unavailable"})
			return
		}
		state = "grace"
	} else {
		c.verified, c.verifiedTicket = now, c.expires
		c.verifiedVersion, c.verifiedEpoch = c.accessVersion, p.epoch
	}
	age, remaining := now.Sub(c.verified), c.verifiedTicket.Sub(now)
	if age >= access.MaxAuthAge || remaining <= 0 {
		reply(w, 403, tunnel.ControlReply{Revocation: s.revocation(p, c.id, c.accessVersion)})
		return
	}
	ttl := min(s.leaseTTL, remaining, access.MaxAuthAge-age)
	if ttl.Milliseconds() <= 0 {
		reply(w, 403, tunnel.ControlReply{Revocation: s.revocation(p, c.id, c.accessVersion)})
		return
	}
	signed, err := access.Sign(access.LeaseUpdate{Type: access.LeaseType, Issuer: s.base, Audience: access.Audience, KeyID: signingKeyID, Auth: s.authority(c, p.epoch), Nonce: request.Nonce, Sequence: request.Sequence, BootID: p.boot, TTLMS: uint64(ttl.Milliseconds()), TicketRemainingMS: uint64(min(remaining, access.MaxTicketTTL).Milliseconds()), AuthAgeMS: uint64(age.Milliseconds()), ServerTime: now.UTC().Format(time.RFC3339Nano), VerificationState: state}, s.signingKey)
	if err != nil {
		reply(w, 503, tunnel.ControlReply{Code: "authorization_state_unavailable"})
		return
	}
	reply(w, 200, tunnel.ControlReply{Signed: signed})
}

func (s *Server) revocation(p *controlPeer, connection string, version uint64) string {
	signed, _ := access.Sign(access.Revocation{Type: access.RevocationType, Issuer: s.base, Audience: access.Audience, KeyID: signingKeyID, ServerID: s.id, OwnerID: p.owner, MachineID: p.machine, Epoch: p.epoch, BootID: p.boot, ConnectionID: connection, AccessVersion: version}, s.signingKey)
	return signed
}
func (s *Server) notify(owner, machine string, event tunnel.ControlEvent) {
	p := s.peers[key(owner, machine)]
	if p == nil || p.events == nil {
		return
	}
	select {
	case p.events <- event:
	default:
		p.cancelEvents()
	}
}
func (s *Server) notifyRevocation(c *clientConnection, version uint64) {
	p := s.peers[key(c.owner, c.machine)]
	if p != nil {
		s.notify(c.owner, c.machine, tunnel.ControlEvent{Type: "revocation", Signed: s.revocation(p, c.id, version)})
	}
}
func (s *Server) revokeConnection(c *clientConnection) {
	c.revoked = true
	c.cancel()
	s.notifyRevocation(c, c.accessVersion)
}

func (p *controlPeer) serveEvents(w http.ResponseWriter, r *http.Request) {
	s := p.server
	s.mu.Lock()
	if p.current() == nil || p.events != nil {
		s.mu.Unlock()
		reject(w, 409, "control_stream_conflict")
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	events := make(chan tunnel.ControlEvent, 64)
	p.events, p.cancelEvents = events, cancel
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		if p.events == events {
			p.events, p.cancelEvents = nil, nil
		}
		s.mu.Unlock()
	}()
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	writer := http.NewResponseController(w)
	write := func(event tunnel.ControlEvent) error {
		if err := writer.SetWriteDeadline(time.Now().Add(tunnel.ControlTimeout)); err != nil {
			return err
		}
		if err := json.NewEncoder(w).Encode(event); err != nil {
			return err
		}
		return writer.Flush()
	}
	if write(tunnel.ControlEvent{Type: "ready"}) != nil {
		return
	}
	heartbeat := time.NewTicker(tunnel.HeartbeatInterval)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-p.streams.Done():
			return
		case event := <-events:
			if write(event) != nil {
				return
			}
		case <-heartbeat.C:
			if write(tunnel.ControlEvent{Type: "heartbeat"}) != nil {
				return
			}
		}
	}
}
