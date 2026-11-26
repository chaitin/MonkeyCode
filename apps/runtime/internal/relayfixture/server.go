// [INPUT]: 依赖测试提供的授权、设备协议、时钟与回环公开地址。
// [OUTPUT]: 提供含已发布 runtime 版本的 items 平铺分页、连接票据及测试故障入口。
// [POS]: 本仓中转替身；测试状态仅驻内存，不作为生产授权实现。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/coder/websocket"
)

type Grant struct {
	Token     string   `json:"token"`
	ID        string   `json:"grant_id"`
	UserID    string   `json:"user_id"`
	Scopes    []string `json:"scopes"`
	machineID string
	revoked   bool
}
type Config struct {
	ServerID   string  `json:"server_id"`
	AdminToken string  `json:"admin_token"`
	Grants     []Grant `json:"grants"`
	LeaseTTLMS int64   `json:"lease_ttl_ms,omitempty"`
}
type deviceState struct {
	owner, machine, key, boot, name, platform, arch, mode, activeGrant string
	runtimeVersion                                                     string
	registration, version, epoch                                       uint64
	revoked                                                            bool
	enabled                                                            bool
	pendingUntil                                                       time.Time
	control, data                                                      *tunnel.Streams
}
type Server struct {
	mu              sync.Mutex
	id, admin, base string
	grants          map[[32]byte]*Grant
	devices         map[string]*deviceState
	tickets         map[[32]byte]*ticketState
	connections     map[string]*clientConnection
	bridges         map[*websocket.Conn]struct{}
	unavailable     bool
	dataOnControl   bool
	ticketTTL       time.Duration
	shutdown        bool
	signingKey      ed25519.PrivateKey
	peers           map[string]*controlPeer
	leaseTTL        time.Duration
}

func New(cfg Config) (*Server, error) {
	if !tunnel.ValidUUID(cfg.ServerID) || len(cfg.AdminToken) < 16 || len(cfg.Grants) == 0 {
		return nil, errors.New("invalid fixture config")
	}
	s := &Server{id: cfg.ServerID, admin: cfg.AdminToken, grants: map[[32]byte]*Grant{}, devices: map[string]*deviceState{}, tickets: map[[32]byte]*ticketState{}, connections: map[string]*clientConnection{}, bridges: map[*websocket.Conn]struct{}{}, ticketTTL: 15 * time.Minute}
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	s.signingKey, s.peers, s.leaseTTL = key, map[string]*controlPeer{}, access.LeaseTTL
	if cfg.LeaseTTLMS != 0 {
		if cfg.LeaseTTLMS < 1 || cfg.LeaseTTLMS > access.LeaseTTL.Milliseconds() {
			return nil, errors.New("invalid fixture lease TTL")
		}
		s.leaseTTL = time.Duration(cfg.LeaseTTLMS) * time.Millisecond
	}
	for _, grant := range cfg.Grants {
		if len(grant.Token) < 16 || !tunnel.ValidUUID(grant.UserID) || !tunnel.ValidUUID(grant.ID) {
			return nil, errors.New("invalid fixture grant")
		}
		hash := sha256.Sum256([]byte(grant.Token))
		if _, exists := s.grants[hash]; exists {
			return nil, errors.New("duplicate fixture token")
		}
		copy := grant
		copy.Token = ""
		copy.Scopes = append([]string(nil), grant.Scopes...)
		s.grants[hash] = &copy
	}
	return s, nil
}

// PublicURL 必须由监听器地址配置，不能取请求 Host 或转发头。
func (s *Server) SetPublicURL(value string) {
	s.mu.Lock()
	s.base = strings.TrimRight(value, "/")
	s.mu.Unlock()
}
func key(owner, machine string) string { return owner + ":" + machine }
func formatEpoch(epoch uint64) string  { return strconv.FormatUint(epoch, 10) }
func has(scopes []string, wanted string) bool {
	for _, scope := range scopes {
		if scope == wanted {
			return true
		}
	}
	return false
}
func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if value != nil {
		_ = json.NewEncoder(w).Encode(value)
	}
}
func reject(w http.ResponseWriter, status int, code string) {
	reply(w, status, map[string]any{"error": map[string]string{"code": code, "message": code}})
}
func bearer(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if strings.HasPrefix(auth, "Bearer ") {
		return strings.TrimPrefix(auth, "Bearer ")
	}
	return ""
}
func (s *Server) grant(r *http.Request) *Grant {
	g := s.grants[sha256.Sum256([]byte(bearer(r)))]
	if g == nil || g.revoked {
		return nil
	}
	return g
}
func token() string {
	data := make([]byte, 32)
	_, _ = rand.Read(data)
	return base64.RawURLEncoding.EncodeToString(data)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/endpoints/") {
		s.fileProxy(w, r)
		return
	}
	if r.URL.Path == "/_test/control" {
		s.testControl(w, r)
		return
	}
	if r.URL.Path == "/api/v1/endpoint-bridge" {
		s.bridge(w, r)
		return
	}
	if strings.Contains(r.URL.Path, "/proxy/") {
		s.proxy(w, r)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.shutdown {
		reject(w, 503, "relay_closed")
		return
	}
	if r.URL.Path == "/.well-known/oauth-authorization-server" && r.Method == http.MethodGet {
		reply(w, 200, map[string]any{"issuer": s.base, "monkeyai_runtime": map[string]any{"server_id": s.id, "bridge_url": strings.Replace(s.base, "http", "ws", 1) + "/api/v1/endpoint-bridge", "files_origin": s.base, "runtime_api": []int{1}, "tunnel_versions": []int{1}, "access_signing_keys": s.SigningKeys(), "features": map[string]bool{"device_binding": true, "runtime_relay": false, "desktop_managed": true, "terminal_ws": true}}})
		return
	}
	grant := s.grant(r)
	if grant == nil {
		reject(w, 401, "invalid_token")
		return
	}
	if s.unavailable {
		reject(w, 503, "authorization_state_unavailable")
		return
	}
	if r.URL.Path == "/api/v1/endpoints" && r.Method == http.MethodGet {
		devices := []any{}
		for _, d := range s.devices {
			if d.owner == grant.UserID && (has(grant.Scopes, "device:connect") || d.machine == grant.machineID) {
				status := "offline"
				if d.revoked {
					status = "revoked"
				} else if open(d.control) {
					status = "online"
				}
				devices = append(devices, map[string]any{"machine_id": d.machine, "display_name": d.name, "platform": d.platform, "arch": d.arch, "deployment_mode": d.mode, "runtime_version": d.runtimeVersion, "execution_supported": true, "status": status, "remote_access_state": remoteState(d), "lease_epoch": d.epoch, "protocols": map[string][]int{"acp": {1}, "runtime_api": {1}}})
			}
		}
		reply(w, 200, map[string]any{"items": devices, "total": len(devices), "page": 1, "page_size": 100, "version": 1})
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(parts) < 4 || parts[0] != "api" || parts[1] != "v1" || parts[2] != "endpoints" || !tunnel.ValidUUID(parts[3]) {
		reject(w, 404, "not_found")
		return
	}
	d := s.devices[key(grant.UserID, parts[3])]
	if d == nil {
		reject(w, 404, "device_not_found")
		return
	}
	if len(parts) == 4 && r.Method == http.MethodDelete {
		if !has(grant.Scopes, "device:manage") {
			reject(w, 403, "permission_denied")
			return
		}
		if !d.revoked {
			if match := r.Header.Get("If-Match"); match != "" && match != `"`+strconv.FormatUint(d.registration, 10)+`"` {
				reject(w, http.StatusPreconditionFailed, "device_registration_changed")
				return
			}
			d.revoked = true
			d.registration++
			d.version++
			control, data := d.control, d.data
			d.control = nil
			d.data = nil
			if control != nil {
				go control.Close()
			}
			if data != nil {
				go data.Close()
			}
		}
		reply(w, 204, nil)
		return
	}
	if len(parts) == 5 && parts[4] == "connections" && r.Method == http.MethodPost {
		s.connection(w, r, grant, d)
		return
	}
	reject(w, 404, "not_found")
}
func (s *Server) testControl(w http.ResponseWriter, r *http.Request) {
	if bearer(r) != s.admin || r.Method != http.MethodPost {
		reject(w, 403, "permission_denied")
		return
	}
	var input struct {
		Action       string `json:"action"`
		UserID       string `json:"user_id"`
		MachineID    string `json:"machine_id"`
		Channel      string `json:"channel_kind"`
		TTLMS        int64  `json:"ttl_ms"`
		ConnectionID string `json:"connection_id"`
		GrantID      string `json:"grant_id"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, tunnel.HandshakeLimit)).Decode(&input) != nil {
		reject(w, 400, "invalid_request")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch input.Action {
	case "authorization_unavailable":
		s.unavailable = true
	case "authorization_available":
		s.unavailable = false
	case "data_via_control":
		s.dataOnControl = true
	case "data_via_data":
		s.dataOnControl = false
	case "ticket_ttl":
		if input.TTLMS <= 0 || input.TTLMS > 900000 {
			reject(w, 400, "invalid_request")
			return
		}
		s.ticketTTL = time.Duration(input.TTLMS) * time.Millisecond
	case "revoke_connection":
		c := s.connections[input.ConnectionID]
		if c == nil {
			reject(w, 404, "connection_not_found")
			return
		}
		s.revokeConnection(c)
	case "revoke_grant":
		g := s.grantByID(input.GrantID)
		if g == nil {
			reject(w, 404, "grant_not_found")
			return
		}
		g.revoked = true
		for _, c := range s.connections {
			if c.grant == g.ID {
				s.revokeConnection(c)
			}
		}
		for _, d := range s.devices {
			if d.activeGrant == g.ID && d.control != nil {
				go d.control.Close()
			}
		}
	case "disconnect":
		d := s.devices[key(input.UserID, input.MachineID)]
		if d == nil {
			reject(w, 404, "device_not_found")
			return
		}
		c := d.control
		if input.Channel == "data" {
			c = d.data
		}
		if c != nil {
			go c.Close()
		}
	default:
		reject(w, 400, "invalid_request")
		return
	}
	reply(w, 204, nil)
}
func (s *Server) Close() {
	s.mu.Lock()
	s.shutdown = true
	for _, p := range s.peers {
		if p.cancelEvents != nil {
			p.cancelEvents()
		}
	}
	var sockets []*websocket.Conn
	for socket := range s.bridges {
		sockets = append(sockets, socket)
	}
	for _, c := range s.connections {
		c.cancel()
		if c.timer != nil {
			c.timer.Stop()
		}
	}
	s.mu.Unlock()
	for _, socket := range sockets {
		_ = socket.CloseNow()
	}
}

func remoteState(d *deviceState) string {
	if d.revoked {
		return "revoked"
	}
	if d.enabled {
		return "enabled"
	}
	return "disabled"
}
