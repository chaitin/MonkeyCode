// [INPUT]: 依赖已认证授权、生产设备证明和双通道流实现。
// [OUTPUT]: 提供冻结挑战、发布、绑定及数据通道附着的测试实现；记录发布的 runtime 版本，首次发布才增加执行授权版本。
// [POS]: 中转替身的执行设备入口；仅在 ready 确认后开放路由。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func open(streams *tunnel.Streams) bool {
	if streams == nil {
		return false
	}
	select {
	case <-streams.Done():
		return false
	default:
		return true
	}
}
func (s *Server) bridge(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || r.Header.Get("Origin") != "" {
		reject(w, 403, "permission_denied")
		return
	}
	channel := r.URL.Query().Get("channel_kind")
	if (channel != "control" && channel != "data") || r.URL.Query().Get("tunnel_version") != strconv.Itoa(tunnel.Version) {
		reject(w, 409, "upgrade_required")
		return
	}
	s.mu.Lock()
	grant := s.grant(r)
	unavailable := s.unavailable || s.shutdown
	s.mu.Unlock()
	if grant == nil {
		reject(w, 401, "invalid_token")
		return
	}
	if unavailable {
		reject(w, 503, "authorization_state_unavailable")
		return
	}
	socket, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	s.mu.Lock()
	if s.shutdown {
		s.mu.Unlock()
		_ = socket.CloseNow()
		return
	}
	s.bridges[socket] = struct{}{}
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.bridges, socket); s.mu.Unlock(); _ = socket.CloseNow() }()
	socket.SetReadLimit(tunnel.HandshakeLimit)
	handshake, cancel := context.WithTimeout(r.Context(), tunnel.HandshakeTimeout)
	defer cancel()
	fail := func(code string) { _ = tunnel.Write(handshake, socket, tunnel.Failure{Type: "error", Code: code}) }
	var hello tunnel.Hello
	if tunnel.Read(handshake, socket, &hello) != nil || hello.Validate() != nil || hello.Channel != channel {
		fail("invalid_tunnel_message")
		return
	}
	permission := "device:publish"
	if hello.Intent == "bind_identity" {
		permission = "device:bind"
	}
	if !has(grant.Scopes, permission) {
		fail("permission_denied")
		return
	}
	s.mu.Lock()
	d := s.devices[key(grant.UserID, hello.MachineID)]
	registration := uint64(0)
	if d != nil {
		registration = d.registration
	}
	s.mu.Unlock()
	challenge := tunnel.Challenge{Type: "challenge", ServerID: s.id, OwnerID: grant.UserID, ID: uuid.NewString(), Nonce: token(), TTLMS: uint64(tunnel.HandshakeTimeout.Milliseconds()), ServerTime: time.Now().UTC().Format(time.RFC3339Nano), GrantID: grant.ID, RegistrationVersion: registration}
	if tunnel.Write(handshake, socket, challenge) != nil {
		return
	}
	var proof tunnel.Proof
	if tunnel.Read(handshake, socket, &proof) != nil || tunnel.Verify(hello, challenge, proof) != nil {
		fail("invalid_device_proof")
		return
	}
	ready, err := s.acceptProof(grant, hello, challenge)
	if err != nil {
		fail(err.Error())
		return
	}
	// 未确认的 publish 也保留代次，关闭时只能释放本次预约，不碰新的重连。
	epoch := ready.LeaseEpoch
	defer func() {
		if hello.Intent != "publish" {
			return
		}
		s.mu.Lock()
		d := s.devices[key(grant.UserID, hello.MachineID)]
		if d != nil && d.epoch == epoch && d.control == nil {
			d.pendingUntil = time.Time{}
		}
		s.mu.Unlock()
	}()
	if tunnel.Write(handshake, socket, ready) != nil {
		return
	}
	var ack tunnel.Acknowledge
	if tunnel.Read(handshake, socket, &ack) != nil || ack.Type != "ready_ack" || ack.RegistrationVersion != ready.RegistrationVersion || ack.LeaseEpoch != epoch {
		fail("invalid_tunnel_message")
		return
	}
	if hello.Intent == "bind_identity" {
		return
	}
	streams, err := tunnel.NewStreams(r.Context(), socket, false, channel)
	if err != nil {
		return
	}
	defer streams.Close()
	s.mu.Lock()
	d = s.devices[key(grant.UserID, hello.MachineID)]
	valid := !s.shutdown && !s.unavailable && d != nil && !d.revoked && d.epoch == epoch && d.boot == hello.BootID && d.activeGrant == grant.ID && d.version == ready.GrantVersion
	if channel == "data" {
		valid = valid && open(d.control)
	}
	if valid {
		if channel == "control" {
			d.control = streams
			d.pendingUntil = time.Time{}
		} else {
			old := d.data
			d.data = streams
			if old != nil {
				go old.Close()
			}
		}
	}
	s.mu.Unlock()
	if !valid {
		return
	}
	if channel == "control" {
		peer := &controlPeer{server: s, owner: grant.UserID, machine: hello.MachineID, boot: hello.BootID, grant: grant.ID, epoch: epoch, streams: streams}
		s.mu.Lock()
		s.peers[key(peer.owner, peer.machine)] = peer
		s.mu.Unlock()
		internal := &http.Server{Handler: peer, ReadHeaderTimeout: tunnel.ControlTimeout, MaxHeaderBytes: 32 * 1024}
		go func() { _ = internal.Serve(streams) }()
		defer func() {
			_ = internal.Close()
			s.mu.Lock()
			defer s.mu.Unlock()
			if peer.cancelEvents != nil {
				peer.cancelEvents()
			}
			if s.peers[key(peer.owner, peer.machine)] == peer {
				delete(s.peers, key(peer.owner, peer.machine))
			}
		}()
	}
	<-streams.Done()
	s.mu.Lock()
	d = s.devices[key(grant.UserID, hello.MachineID)]
	if d != nil && d.epoch == epoch {
		if channel == "control" && d.control == streams {
			d.control = nil
			data := d.data
			d.data = nil
			if data != nil {
				go data.Close()
			}
		}
		if channel == "data" && d.data == streams {
			d.data = nil
		}
	}
	s.mu.Unlock()
}
func (s *Server) acceptProof(g *Grant, h tunnel.Hello, c tunnel.Challenge) (tunnel.Ready, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	bad := func(code string) (tunnel.Ready, error) { return tunnel.Ready{}, errors.New(code) }
	if s.unavailable || s.shutdown || g.revoked {
		return bad("authorization_state_unavailable")
	}
	d := s.devices[key(g.UserID, h.MachineID)]
	version := uint64(0)
	if d != nil {
		version = d.registration
	}
	if version != c.RegistrationVersion {
		return bad("device_registration_changed")
	}
	if g.machineID != "" && g.machineID != h.MachineID {
		return bad("device_registration_conflict")
	}
	if d != nil && d.key != h.PublicKey {
		return bad("device_registration_conflict")
	}
	if h.Channel == "data" {
		if d == nil || d.revoked || !open(d.control) || d.boot != h.BootID || d.epoch != h.LeaseEpoch || d.activeGrant != g.ID {
			return bad("device_process_conflict")
		}
	} else if h.Intent == "publish" && d != nil {
		if d.revoked && !h.RestoreRevoked {
			return bad("device_revoked")
		}
		if (open(d.control) || time.Now().Before(d.pendingUntil)) && d.boot != h.BootID {
			return bad("device_process_conflict")
		}
	}
	if d == nil {
		d = &deviceState{owner: g.UserID, machine: h.MachineID, key: h.PublicKey, registration: 1, name: h.DisplayName, platform: h.Platform, arch: h.Arch}
		s.devices[key(g.UserID, h.MachineID)] = d
	}
	g.machineID = h.MachineID
	if h.Intent == "publish" {
		if !d.enabled || d.revoked || d.activeGrant != g.ID {
			d.version++
			d.registration++
		}
		oldControl, oldData := d.control, d.data
		d.control = nil
		d.data = nil
		if oldControl != nil {
			go oldControl.Close()
		}
		if oldData != nil {
			go oldData.Close()
		}
		d.enabled = true
		d.revoked = false
		d.boot = h.BootID
		d.activeGrant = g.ID
		d.epoch++
		d.pendingUntil = time.Now().Add(tunnel.HandshakeTimeout)
		d.runtimeVersion = h.RuntimeVersion
		d.mode = h.DeploymentMode
		d.name = h.DisplayName
		d.platform = h.Platform
		d.arch = h.Arch
	}
	ready := tunnel.Ready{Type: "ready", ServerID: s.id, MachineID: d.machine, RegistrationVersion: d.registration, GrantVersion: d.version, Bound: true}
	if h.Intent != "bind_identity" {
		ready.LeaseEpoch = d.epoch
		ready.Addresses = &tunnel.Addresses{HTTPBase: s.base + "/api/v1/endpoints/" + d.machine + "/proxy/", FilesBase: s.base + "/endpoints/" + d.machine + "/files/"}
	}
	return ready, nil
}
