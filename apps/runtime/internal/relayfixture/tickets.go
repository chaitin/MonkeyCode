// [INPUT]: 依赖已认证控制端、设备绑定和当前票据期限。
// [OUTPUT]: 提供有界连接、票据轮换及既有流的续期和权限收窄回收。
// [POS]: 中转替身的访问生命周期，测试定时续期不会强制断开长连接。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/google/uuid"
)

type ticketState struct {
	connection *clientConnection
	until      time.Time
}
type clientConnection struct {
	id, owner, machine, grant      string
	version, grantVersion          uint64
	accessVersion                  uint64
	revoked                        bool
	verified                       time.Time
	verifiedTicket                 time.Time
	verifiedVersion, verifiedEpoch uint64
	expires                        time.Time
	scopes                         []string
	ctx                            context.Context
	cancel                         context.CancelFunc
	timer                          *time.Timer
	current                        [32]byte
}

func (s *Server) connection(w http.ResponseWriter, r *http.Request, g *Grant, d *deviceState) {
	if !has(g.Scopes, "device:connect") {
		reject(w, 403, "permission_denied")
		return
	}
	if d.revoked {
		reject(w, 403, "device_revoked")
		return
	}
	if !open(d.control) {
		reject(w, 503, "device_offline")
		return
	}
	var input struct {
		ConnectionID string           `json:"connection_id"`
		Scopes       []string         `json:"scopes"`
		Protocols    map[string][]int `json:"supported_protocols"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, tunnel.HandshakeLimit))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil {
		reject(w, 400, "invalid_request")
		return
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		reject(w, 400, "invalid_request")
		return
	}
	if input.Protocols != nil {
		for _, name := range []string{"acp", "runtime_api"} {
			supported := false
			for _, v := range input.Protocols[name] {
				if v == 1 {
					supported = true
				}
			}
			if !supported {
				reject(w, 409, "upgrade_required")
				return
			}
		}
	}
	allowed := []string{"session:read", "session:control", "files:read", "files:write", "resources:manage"}
	scopes := input.Scopes
	var c *clientConnection
	if input.ConnectionID != "" {
		c = s.connections[input.ConnectionID]
		if c == nil || c.revoked || c.owner != g.UserID || c.machine != d.machine || c.grant != g.ID || !time.Now().Before(c.expires) || c.grantVersion != d.version {
			reject(w, 401, "connection_expired")
			return
		}
		if scopes == nil {
			scopes = c.scopes
		}
	} else {
		count := 0
		for _, existing := range s.connections {
			if !existing.revoked && existing.owner == g.UserID && existing.machine == d.machine && existing.grantVersion == d.version && time.Now().Before(existing.expires) {
				count++
			}
		}
		if count >= 8 {
			reject(w, 429, "device_connection_limit")
			return
		}
		if scopes == nil {
			for _, scope := range allowed {
				if has(g.Scopes, scope) {
					scopes = append(scopes, scope)
				}
			}
		}
	}
	if len(scopes) == 0 {
		reject(w, 400, "invalid_scope")
		return
	}
	seen := map[string]bool{}
	for _, scope := range scopes {
		if !has(allowed, scope) || seen[scope] {
			reject(w, 400, "invalid_scope")
			return
		}
		seen[scope] = true
		if !has(g.Scopes, scope) || (c != nil && !has(c.scopes, scope)) {
			reject(w, 403, "permission_denied")
			return
		}
	}
	now := time.Now()
	narrowed := c != nil && len(scopes) != len(c.scopes)
	if c == nil {
		ctx, cancel := context.WithCancel(context.Background())
		c = &clientConnection{id: uuid.NewString(), owner: g.UserID, machine: d.machine, grant: g.ID, grantVersion: d.version, accessVersion: 1, ctx: ctx, cancel: cancel}
		s.connections[c.id] = c
	} else if old := s.tickets[c.current]; old != nil {
		until := now.Add(30 * time.Second)
		if old.until.After(until) {
			old.until = until
		}
		if narrowed {
			s.notifyRevocation(c, c.accessVersion)
			c.accessVersion++
			c.verified = time.Time{}
			delete(s.tickets, c.current)
			c.cancel()
			c.ctx, c.cancel = context.WithCancel(context.Background())
		}
	}
	// 更早版本已在自己的宽限期内，连续续期不能反复推迟其有效期。
	for hash, ticket := range s.tickets {
		if !now.Before(ticket.until) || (narrowed && ticket.connection == c) {
			delete(s.tickets, hash)
		}
	}
	c.version++
	c.expires = now.Add(s.ticketTTL)
	c.scopes = append([]string(nil), scopes...)
	slices.Sort(c.scopes)
	value := token()
	c.current = sha256.Sum256([]byte(value))
	s.tickets[c.current] = &ticketState{connection: c, until: c.expires}
	if c.timer == nil {
		c.timer = time.AfterFunc(s.ticketTTL, func() { s.expire(c) })
	} else {
		c.timer.Reset(s.ticketTTL)
	}
	s.notify(c.owner, c.machine, tunnel.ControlEvent{Type: "refresh", ConnectionID: c.id})
	reply(w, 200, map[string]any{"connection_id": c.id, "machine_id": d.machine, "http_base": s.base + "/api/v1/endpoints/" + d.machine + "/proxy/", "ticket": value, "ticket_version": c.version, "expires_at": c.expires.UTC().Format(time.RFC3339Nano), "expires_in": int(s.ticketTTL.Seconds()), "server_time": now.UTC().Format(time.RFC3339Nano), "scopes": c.scopes, "protocol": map[string]int{"acp": 1, "runtime_api": 1}})
}
func (s *Server) expire(c *clientConnection) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.shutdown || !time.Now().Before(c.expires) {
		c.cancel()
		if !s.shutdown {
			s.notifyRevocation(c, c.accessVersion)
		}
		return
	}
	c.timer.Reset(time.Until(c.expires))
}
