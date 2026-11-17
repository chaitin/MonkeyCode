// [INPUT]: 依赖已确认设备身份、当前连接地址、独立凭据路径、数据密钥及可选安装执行密钥。
// [OUTPUT]: 按 server/user/machine 复用设备密钥和开关；历史地址不参与身份判定，联网打开仍核对当前凭据；状态代次隔离开关变更前的回执，登记与授权版本不得回退。
// [POS]: 执行设备的本机身份边界；不保存 OAuth、boot 或临时恢复意图。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

const (
	StateFile     = "device.enc.json"
	stateLock     = "device.lock"
	stateLimit    = 16 * 1024
	stateLockWait = 5 * time.Second
)

var (
	ErrState         = errors.New("device_state_unavailable")
	ErrIdentity      = errors.New("device_identity_mismatch")
	ErrCredentials   = errors.New("device_identity_required")
	ErrStateChanged  = errors.New("device_state_changed")
	ErrDisabled      = errors.New("device_access_disabled")
	ErrRevokePending = errors.New("device_revocation_pending")
)

// stateError 只记录固定阶段；格式和解密失败不附带原文，I/O 错误保留系统原因。
// Unwrap 供调用方判断重试：损坏状态停止恢复，暂时文件故障可重试。
type stateError struct {
	stage string
	cause error
}

func (e *stateError) Error() string { return StateFile + " stage=" + e.stage + ": " + e.cause.Error() }
func (e *stateError) Unwrap() error { return e.cause }

// StateOptions 只能来自本机确认的账号和该 issuer 的发现结果。
type StateOptions struct {
	ProfileDir     string
	CredentialsDir string
	ClientID       string
	ServerURL      string
	Identity       device.Identity
	DataKey        []byte
	ExecutionSeed  []byte
}

// Snapshot 不含私钥或长期凭据；Generation 用于拒绝开关切换前的迟到回应。
type Snapshot struct {
	Identity            device.Identity `json:"identity"`
	PublicKey           string          `json:"publicKey"`
	Enabled             bool            `json:"enabled"`
	PendingRevoke       bool            `json:"pendingRevoke"`
	Generation          uint64          `json:"generation"`
	RegistrationVersion uint64          `json:"registrationVersion"`
	GrantVersion        uint64          `json:"grantVersion"`
}

type storedState struct {
	Version             uint64          `json:"version"`
	ServerURL           string          `json:"server_url"` // 保留旧文件格式；不参与身份或连接地址判定。
	Identity            device.Identity `json:"identity"`
	Seed                string          `json:"seed"`
	Enabled             bool            `json:"enabled"`
	PendingRevoke       bool            `json:"pending_revoke"`
	Generation          uint64          `json:"generation"`
	RegistrationVersion uint64          `json:"registration_version"`
	GrantVersion        uint64          `json:"grant_version"`
}

type sealedState struct {
	Version    uint64 `json:"version"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

// State 每次事务重读磁盘；多个持有者通过同一文件锁串行修改。
type State struct {
	file   string
	lock   string
	server string
	id     device.Identity
	key    []byte
	seed   []byte
	write  func(string, []byte) error
}

func OpenState(options StateOptions) (*State, error) {
	s, err := stateStorage(options, false)
	if err != nil {
		return nil, err
	}
	id, server := s.id, s.server
	// 当前凭据必须属于已确认的服务器地址和账号；设备文件还须匹配完整 server/user/machine。
	credentialsDir := options.CredentialsDir
	if credentialsDir == "" {
		credentialsDir = options.ProfileDir
	}
	credentials, err := identity.ReadStoredCredentials(credentialsDir, s.key)
	if err != nil || credentials == nil || credentials.UserID != id.UserID {
		return nil, ErrCredentials
	}
	credentialServer, err := identity.NormalizeServerURL(credentials.Server)
	if err != nil || credentialServer != server {
		return nil, ErrCredentials
	}
	client := credentials.ClientID
	if client == "" {
		client = identity.ClientID
	}
	expected := options.ClientID
	if expected == "" {
		expected = identity.ClientID
	}
	if client != expected || expected == identity.RuntimeClientID &&
		(credentials.DeviceGrant == nil || credentials.DeviceGrant.ServerID != id.ServerID ||
			credentials.DeviceGrant.MachineID != id.MachineID || len(s.seed) != ed25519.SeedSize) {
		return nil, ErrCredentials
	}
	lock, err := filelock.Acquire(s.lock, stateLockWait)
	if err != nil {
		return nil, &stateError{"lock", err}
	}
	defer lock.Release()
	if _, err := s.read(); err == nil {
		return s, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	seed := bytes.Clone(s.seed)
	if len(seed) == 0 {
		seed = make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(seed); err != nil {
			return nil, &stateError{"generate_seed", err}
		}
	}
	value := storedState{Version: 1, ServerURL: server, Identity: id, Seed: base64.RawURLEncoding.EncodeToString(seed), Generation: 1}
	if err := s.save(value); err != nil {
		return nil, err
	}
	return s, nil
}

// LoadStoredState 在断网或退出登录时读取已有身份，不请求发现、不生成替代密钥。
// ServerID 可省略；读取后采用本机记录的完整身份，联网操作仍须用发现结果调用 OpenState。
func LoadStoredState(options StateOptions) (*State, error) {
	if _, err := os.Stat(filepath.Join(options.ProfileDir, StateFile)); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, &stateError{"stat", err}
	}
	s, err := stateStorage(options, true)
	if err != nil {
		return nil, err
	}
	value, err := s.read()
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	s.id = value.Identity
	return s, nil
}

func stateStorage(options StateOptions, storedOnly bool) (*State, error) {
	id := options.Identity
	var err error
	if storedOnly && id.ServerID == "" {
		id.UserID, id.MachineID = strings.ToLower(id.UserID), strings.ToLower(id.MachineID)
		if !tunnel.ValidUUID(id.UserID) || !tunnel.ValidUUID(id.MachineID) {
			return nil, ErrIdentity
		}
	} else if id, err = id.Normalized(); err != nil {
		return nil, ErrIdentity
	}
	server, err := identity.NormalizeServerURL(options.ServerURL)
	if err != nil || options.ProfileDir == "" || len(options.DataKey) != 32 ||
		len(options.ExecutionSeed) != 0 && len(options.ExecutionSeed) != ed25519.SeedSize {
		return nil, ErrIdentity
	}
	return &State{file: filepath.Join(options.ProfileDir, StateFile), lock: filepath.Join(options.ProfileDir, stateLock), server: server, id: id, key: bytes.Clone(options.DataKey), seed: bytes.Clone(options.ExecutionSeed), write: store.WriteDurable}, nil
}

func (s *State) Snapshot() (Snapshot, error) {
	value, err := s.transaction(nil)
	if err != nil {
		return Snapshot{}, err
	}
	return value.snapshot(), nil
}

// SetEnabled 只记录本机明确意图；启用不等于上线。调用者先停止入口，再写入关闭状态。
func (s *State) SetEnabled(enabled bool) (Snapshot, error) {
	value, err := s.transaction(func(value *storedState) error {
		if enabled && value.PendingRevoke {
			return ErrRevokePending
		}
		if enabled == value.Enabled {
			return nil
		}
		if value.Generation == tunnel.MaxSafeInteger {
			return &stateError{"generation_exhausted", ErrState}
		}
		value.Generation++
		value.Enabled = enabled
		value.PendingRevoke = !enabled
		return nil
	})
	if err != nil {
		return Snapshot{}, err
	}
	return value.snapshot(), nil
}

// ConfirmRevoked 只清除本次关闭的待同步状态，不恢复访问。
func (s *State) ConfirmRevoked(generation uint64) error {
	_, err := s.transaction(func(value *storedState) error {
		if value.Generation != generation || value.Enabled || !value.PendingRevoke {
			return ErrStateChanged
		}
		value.PendingRevoke = false
		return nil
	})
	return err
}

type ConnectionOptions struct {
	BridgeURL  string
	Token      string
	Hello      tunnel.Hello
	HTTPClient *http.Client
	// 在 ready 校验并持久化后同步调用，早于 ready_ack 和后续通道创建。
	OnReady func()
}

// Dial 从已落盘的种子生成证明；任何迟到或不能落盘的 ready 都不能获得 ready_ack。
func (s *State) Dial(ctx context.Context, options ConnectionOptions) (*tunnel.Connection, error) {
	value, err := s.transaction(nil)
	if err != nil {
		return nil, err
	}
	hello := options.Hello
	hello.MachineID, hello.PublicKey = s.id.MachineID, value.snapshot().PublicKey
	hello.Protocols = tunnel.SupportedProtocols()
	if hello.Platform == "darwin" {
		hello.Platform = "macos"
	}
	if hello.Validate() != nil {
		return nil, tunnel.ErrMessage
	}
	if hello.Intent != "bind_identity" && !value.Enabled {
		return nil, ErrDisabled
	}
	return tunnel.Dial(ctx, tunnel.DialConfig{
		BridgeURL: options.BridgeURL, Token: options.Token, Identity: s.id, Hello: hello,
		PrivateKey: value.privateKey(), HTTPClient: options.HTTPClient,
		Persist: func(ready tunnel.Ready) error {
			if err := s.acceptReady(value, hello, ready); err != nil {
				return err
			}
			if options.OnReady != nil {
				options.OnReady()
			}
			return nil
		},
	})
}

func (s *State) acceptReady(attempt storedState, hello tunnel.Hello, ready tunnel.Ready) error {
	_, err := s.transaction(func(value *storedState) error {
		if value.Generation != attempt.Generation || value.Seed != attempt.Seed || (hello.Intent != "bind_identity" && !value.Enabled) {
			return ErrStateChanged
		}
		if !ready.Bound || ready.ServerID != s.id.ServerID || ready.MachineID != s.id.MachineID || ready.RegistrationVersion < value.RegistrationVersion || ready.GrantVersion < value.GrantVersion || (hello.Intent != "bind_identity" && ready.GrantVersion == 0) || ready.RegistrationVersion > tunnel.MaxSafeInteger || ready.GrantVersion > tunnel.MaxSafeInteger {
			return ErrStateChanged
		}
		value.RegistrationVersion, value.GrantVersion = ready.RegistrationVersion, ready.GrantVersion
		return nil
	})
	return err
}

func (v storedState) privateKey() ed25519.PrivateKey {
	seed, _ := base64.RawURLEncoding.Strict().DecodeString(v.Seed)
	return ed25519.NewKeyFromSeed(seed)
}
func (v storedState) snapshot() Snapshot {
	return Snapshot{Identity: v.Identity, PublicKey: base64.RawURLEncoding.EncodeToString(v.privateKey().Public().(ed25519.PublicKey)), Enabled: v.Enabled, PendingRevoke: v.PendingRevoke, Generation: v.Generation, RegistrationVersion: v.RegistrationVersion, GrantVersion: v.GrantVersion}
}

func (s *State) transaction(update func(*storedState) error) (storedState, error) {
	lock, err := filelock.Acquire(s.lock, stateLockWait)
	if err != nil {
		return storedState{}, &stateError{"lock", err}
	}
	defer lock.Release()
	value, err := s.read()
	if err != nil {
		return storedState{}, err
	}
	if update != nil {
		before := value
		if err := update(&value); err != nil {
			return storedState{}, err
		}
		if value != before {
			if err := s.save(value); err != nil {
				return storedState{}, err
			}
		}
	}
	return value, nil
}

func decodeState(data []byte, out any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(out) != nil || decoder.Decode(new(any)) != io.EOF {
		return ErrState
	}
	return nil
}

func (s *State) read() (storedState, error) {
	file, err := os.Open(s.file)
	if err != nil {
		return storedState{}, &stateError{"read_file", err}
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, stateLimit+1))
	if err != nil {
		return storedState{}, &stateError{"read_file", err}
	}
	if len(data) > stateLimit {
		return storedState{}, &stateError{"size", ErrState}
	}
	var sealed sealedState
	if err := decodeState(data, &sealed); err != nil {
		return storedState{}, &stateError{"decode_envelope", err}
	}
	if sealed.Version != 1 {
		return storedState{}, &stateError{"envelope_version", ErrState}
	}
	nonce, err := base64.StdEncoding.Strict().DecodeString(sealed.Nonce)
	if err != nil {
		return storedState{}, &stateError{"decode_nonce", ErrState}
	}
	ciphertext, err := base64.StdEncoding.Strict().DecodeString(sealed.Ciphertext)
	if err != nil {
		return storedState{}, &stateError{"decode_ciphertext", ErrState}
	}
	plain, err := identity.Open(s.key, ciphertext, nonce)
	if err != nil {
		return storedState{}, &stateError{"decrypt", ErrState}
	}
	var value storedState
	if err := decodeState(plain, &value); err != nil {
		return storedState{}, &stateError{"decode_payload", err}
	}
	if value.Version != 1 {
		return storedState{}, &stateError{"payload_version", ErrState}
	}
	normalized, idErr := value.Identity.Normalized()
	if idErr != nil || normalized != value.Identity || value.Identity.UserID != s.id.UserID || value.Identity.MachineID != s.id.MachineID || (s.id.ServerID != "" && value.Identity.ServerID != s.id.ServerID) {
		return storedState{}, &stateError{"identity", ErrIdentity}
	}
	seed, err := base64.RawURLEncoding.Strict().DecodeString(value.Seed)
	if err != nil || len(seed) != ed25519.SeedSize || base64.RawURLEncoding.EncodeToString(seed) != value.Seed {
		return storedState{}, &stateError{"seed", ErrState}
	}
	if value.Generation == 0 || value.Generation > tunnel.MaxSafeInteger || value.RegistrationVersion > tunnel.MaxSafeInteger || value.GrantVersion > tunnel.MaxSafeInteger || (value.Enabled && value.PendingRevoke) {
		return storedState{}, &stateError{"state_values", ErrState}
	}
	if len(s.seed) != 0 && !bytes.Equal(s.seed, seed) {
		return storedState{}, &stateError{"execution_seed", ErrIdentity}
	}
	return value, nil
}

func (s *State) save(value storedState) error {
	plain, err := json.Marshal(value)
	if err != nil {
		return &stateError{"encode_payload", ErrState}
	}
	ciphertext, nonce, err := identity.Seal(s.key, plain)
	if err != nil {
		return &stateError{"encrypt", ErrState}
	}
	data, err := json.Marshal(sealedState{Version: 1, Nonce: base64.StdEncoding.EncodeToString(nonce), Ciphertext: base64.StdEncoding.EncodeToString(ciphertext)})
	if err != nil {
		return &stateError{"encode_envelope", ErrState}
	}
	if err := s.write(s.file, append(data, '\n')); err != nil {
		return &stateError{"write", err}
	}
	return nil
}
