// [INPUT]: 依赖数据密钥、profile 文件、filelock 与控制面 OAuth HTTP 端点。
// [OUTPUT]: 提供 Identity、凭据读写与加解密、OAuth 端点发现及 token 续期撤销。
// [POS]: runtime 的身份与凭据边界；login.go 复用此处的网络请求和文件封装。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
//
// Package identity 保管身份（docs/RUNTIME-ARCHITECTURE.md 第 7 节）：OAuth token 与网关调用密钥由 runtime 保管、续期、撤销。
// 凭据文件 <profile>/credentials.enc.json 用数据密钥封装（AES-256-GCM，与本机 MCP 配置密文同一个信封）；
// 凭据记着属于哪台服务器，和当前服务器不一致的一律不用，免得把 token 发给别的主机。
package identity

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
)

// CredentialsFile 是 profile 下的凭据文件名。
const CredentialsFile = "credentials.enc.json"

// CredentialsLockFile 是凭据文件的跨进程锁（与凭据文件同目录）。serve、login、logout 三个进程改写凭据文件前都拿它，
// 锁内只做"读一眼文件→决定→写或删"，网络请求都在锁外，所以别的进程最多占几毫秒。
const CredentialsLockFile = "credentials.lock"

// credentialsLockWait 是等凭据锁的上限：等这么久还拿不到，说明持有者卡住了
const credentialsLockWait = 5 * time.Second

// lockCredentials 拿凭据文件的跨进程锁，返回放锁函数。拿不到（持有者卡在锁里、目录不可写）就记一笔照常往下做：
// 退回没有锁时的行为，也不让续期结果丢掉或退出登录卡死。
func lockCredentials(profileDir string, log func(string)) func() {
	lock, err := filelock.Acquire(filepath.Join(profileDir, CredentialsLockFile), credentialsLockWait)
	if err != nil {
		if log != nil {
			log("credentials lock unavailable (" + err.Error() + "); going on without it")
		}
		return func() {}
	}
	return lock.Release
}

// ClientID 是 OAuth 公开客户端。
const ClientID = "monkeyai-desktop"

const (
	refreshBeforeMs = 5 * 60_000
	staleGraceMs    = 30_000
	httpTimeout     = 15 * time.Second
)

// TokenSet 是 OAuth 的一套 token；ExpiresAt 是 access token 到期时刻（ISO）。
type TokenSet struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	ExpiresAt    string `json:"expiresAt"`
}

// GatewayKey 是网关调用密钥；只在 main ↔ runtime 传递，不进 renderer。
type GatewayKey struct {
	ID        string   `json:"id"`
	APIKey    string   `json:"api_key"`
	KeyPrefix string   `json:"key_prefix"`
	Scopes    []string `json:"scopes"`
	ExpiresAt *string  `json:"expires_at"`
}

// Credentials 是凭据文件的内容；也是宿主交来的凭据的形状。UserID 由 login 记下，serve 据此拒绝别的用户留下的文件。
type Credentials struct {
	Server     string      `json:"server"`
	UserID     string      `json:"userId,omitempty"`
	Tokens     *TokenSet   `json:"tokens,omitempty"`
	GatewayKey *GatewayKey `json:"gatewayKey,omitempty"`
}

// NormalizeServerURL 把控制面地址归一成 scheme://host[:port][/path]：小写 scheme 与主机，去掉末尾斜杠，
// 不接受用户名密码、查询串与片段。login、logout 与 serve 的 init 都经它，凭据文件里记的地址才对得上。
func NormalizeServerURL(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", errors.New("server must be an http(s) URL")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if (scheme != "http" && scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("server must be an http(s) URL without credentials, query or fragment")
	}
	host := strings.ToLower(parsed.Host)
	if (scheme == "https" && strings.HasSuffix(host, ":443")) || (scheme == "http" && strings.HasSuffix(host, ":80")) {
		host = host[:strings.LastIndex(host, ":")]
	}
	path := strings.TrimRight(parsed.Path, "/")
	return scheme + "://" + host + path, nil
}

// ParseHandoff 校验宿主交来的凭据；不合法返回 nil。
func ParseHandoff(raw json.RawMessage) *Credentials {
	if len(raw) == 0 {
		return nil
	}
	var value struct {
		Server     any             `json:"server"`
		Tokens     json.RawMessage `json:"tokens"`
		GatewayKey json.RawMessage `json:"gatewayKey"`
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil
	}
	server, ok := value.Server.(string)
	if !ok || server == "" {
		return nil
	}
	out := &Credentials{Server: server}
	if len(value.Tokens) > 0 && string(value.Tokens) != "null" {
		tokens := parseTokenSet(value.Tokens)
		if tokens == nil {
			return nil
		}
		out.Tokens = tokens
	}
	if len(value.GatewayKey) > 0 && string(value.GatewayKey) != "null" {
		var key GatewayKey
		var probe struct {
			ID     any `json:"id"`
			APIKey any `json:"api_key"`
		}
		if json.Unmarshal(value.GatewayKey, &probe) != nil || json.Unmarshal(value.GatewayKey, &key) != nil {
			return nil
		}
		if _, ok := probe.ID.(string); !ok {
			return nil
		}
		if _, ok := probe.APIKey.(string); !ok {
			return nil
		}
		out.GatewayKey = &key
	}
	return out
}

func parseTokenSet(raw json.RawMessage) *TokenSet {
	var probe struct {
		AccessToken  any `json:"accessToken"`
		RefreshToken any `json:"refreshToken"`
		ExpiresAt    any `json:"expiresAt"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil
	}
	access, ok1 := probe.AccessToken.(string)
	refresh, ok2 := probe.RefreshToken.(string)
	expires, ok3 := probe.ExpiresAt.(string)
	if !ok1 || !ok2 || !ok3 || parseTime(expires).IsZero() {
		return nil
	}
	return &TokenSet{AccessToken: access, RefreshToken: refresh, ExpiresAt: expires}
}

func parseTime(value string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return t
}

// Seal 用数据密钥封装明文：AES-256-GCM，密文 = GCM 输出 + 16 字节 tag，nonce 单独存。
func Seal(key []byte, plaintext []byte) (ciphertext, nonce []byte, err error) {
	if len(key) != 32 {
		return nil, nil, errors.New("data key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, err
	}
	nonce = make([]byte, 12)
	if _, err := rand.Read(nonce); err != nil {
		return nil, nil, err
	}
	return gcm.Seal(nil, nonce, plaintext, nil), nonce, nil
}

// Open 解开 Seal 的信封。
func Open(key, ciphertext, nonce []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	// 随机数长度不对时 gcm.Open 会 panic；文件坏了只能算解不开
	if len(nonce) != gcm.NonceSize() {
		return nil, errors.New("invalid nonce")
	}
	return gcm.Open(nil, nonce, ciphertext, nil)
}

type envelope struct {
	Version    int    `json:"version"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

// ReadCredentials 读凭据文件；没有返回 nil，格式不对或解不开报错。
func ReadCredentials(file string, dataKey []byte) (*Credentials, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var stored envelope
	if err := json.Unmarshal(data, &stored); err != nil || stored.Version != 1 || stored.Nonce == "" || stored.Ciphertext == "" {
		return nil, errors.New("unsupported format")
	}
	nonce, err := base64.StdEncoding.DecodeString(stored.Nonce)
	if err != nil {
		return nil, errors.New("unsupported format")
	}
	ciphertext, err := base64.StdEncoding.DecodeString(stored.Ciphertext)
	if err != nil {
		return nil, errors.New("unsupported format")
	}
	plaintext, err := Open(dataKey, ciphertext, nonce)
	if err != nil {
		return nil, errors.New("cannot decrypt")
	}
	var value struct {
		Server     any             `json:"server"`
		UserID     any             `json:"userId"`
		Tokens     json.RawMessage `json:"tokens"`
		GatewayKey *GatewayKey     `json:"gatewayKey"`
	}
	if err := json.Unmarshal(plaintext, &value); err != nil {
		return nil, errors.New("unsupported format")
	}
	server, ok := value.Server.(string)
	if !ok {
		return nil, errors.New("unsupported format")
	}
	out := &Credentials{Server: server, GatewayKey: value.GatewayKey}
	// TS 内核写的文件没有 userId；Go 的 login 记下它，serve 据此拒绝别的用户留下的文件
	if userID, ok := value.UserID.(string); ok {
		out.UserID = userID
	}
	if len(value.Tokens) > 0 {
		out.Tokens = parseTokenSet(value.Tokens)
	}
	return out, nil
}

func writeCredentials(file string, dataKey []byte, value *Credentials) error {
	plaintext, err := json.Marshal(value)
	if err != nil {
		return err
	}
	ciphertext, nonce, err := Seal(dataKey, plaintext)
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(envelope{Version: 1, Nonce: base64.StdEncoding.EncodeToString(nonce), Ciphertext: base64.StdEncoding.EncodeToString(ciphertext)}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	temporary := fmt.Sprintf("%s.%s.tmp", file, uuid.NewString())
	defer os.Remove(temporary)
	if err := os.WriteFile(temporary, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(temporary, file)
}

// Endpoints 是登录、续期与撤销用到的 OAuth 端点；Settled 表示服务器明确答复过。
type Endpoints struct {
	Authorize string
	Token     string
	Revoke    string
	Settled   bool
}

// OAuthError 是 token 端点的失败，只留错误码。
type OAuthError struct {
	Code    string
	Message string
}

func (e *OAuthError) Error() string { return e.Message }

// 跨源的跳转不跟：token 端点的表单（授权码、code_verifier、refresh token）不能被 3xx 带到别的主机
var httpClient = &http.Client{Timeout: httpTimeout, CheckRedirect: sameOriginRedirect}

func sameOriginRedirect(request *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	if originOf(request.URL.String()) != originOf(via[0].URL.String()) {
		return http.ErrUseLastResponse
	}
	return nil
}

var oauthCodePattern = regexp.MustCompile(`^[a-z0-9_.-]{1,64}$`)

// oauthCode 只放行形如错误码的字符串：服务端给的任意文本不进 stdout 与日志。
func oauthCode(value string) string {
	if oauthCodePattern.MatchString(value) {
		return value
	}
	return "oauth_error"
}

// DiscoverEndpoints 从 /.well-known/oauth-authorization-server 发现端点；只接受同源地址，配错时退回约定路径。
func DiscoverEndpoints(ctx context.Context, serverURL string) Endpoints {
	fallback := Endpoints{Authorize: serverURL + "/oauth/authorize", Token: serverURL + "/oauth/token", Revoke: serverURL + "/oauth/revoke", Settled: true}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, serverURL+"/.well-known/oauth-authorization-server", nil)
	if err != nil {
		return fallback
	}
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		fallback.Settled = false
		return fallback
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fallback
	}
	var metadata map[string]any
	if err := json.NewDecoder(response.Body).Decode(&metadata); err != nil {
		return fallback
	}
	origin := originOf(serverURL)
	sameOrigin := func(value any) (string, bool) {
		s, ok := value.(string)
		if !ok {
			return "", false
		}
		parsed, err := url.Parse(s)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" || originOf(s) != origin {
			return "", false
		}
		return s, true
	}
	token, ok := sameOrigin(metadata["token_endpoint"])
	if !ok {
		return fallback
	}
	out := Endpoints{Authorize: fallback.Authorize, Token: token, Revoke: fallback.Revoke, Settled: true}
	if revoke, ok := sameOrigin(metadata["revocation_endpoint"]); ok {
		out.Revoke = revoke
	}
	if authorize, ok := sameOrigin(metadata["authorization_endpoint"]); ok {
		out.Authorize = authorize
	}
	return out
}

// originOf 是 scheme://host 的小写形式；默认端口视同没写，https://h:443 与 https://h 同源。
func originOf(value string) string {
	parsed, err := url.Parse(value)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Host)
	if (scheme == "https" && strings.HasSuffix(host, ":443")) || (scheme == "http" && strings.HasSuffix(host, ":80")) {
		host = host[:strings.LastIndex(host, ":")]
	}
	return scheme + "://" + host
}

// RefreshTokens 用 refresh token 换一套新 token。
func RefreshTokens(ctx context.Context, endpoints Endpoints, refreshToken string) (*TokenSet, error) {
	return tokenRequest(ctx, endpoints.Token, url.Values{"grant_type": {"refresh_token"}, "client_id": {ClientID}, "refresh_token": {refreshToken}})
}

// tokenRequest 向 token 端点换一套 token；失败只留错误码，服务端的错误描述不进日志。
func tokenRequest(ctx context.Context, endpoint string, form url.Values) (*TokenSet, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: err.Error()}
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: "token endpoint unreachable"}
	}
	defer response.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(response.Body).Decode(&body)
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		code := fmt.Sprintf("http_%d", response.StatusCode)
		if raw, ok := body["error"].(string); ok && raw != "" {
			code = oauthCode(raw)
		}
		return nil, &OAuthError{Code: code, Message: fmt.Sprintf("token endpoint returned %d", response.StatusCode)}
	}
	access, ok1 := body["access_token"].(string)
	refresh, ok2 := body["refresh_token"].(string)
	if !ok1 || !ok2 {
		return nil, &OAuthError{Code: "invalid_token_response", Message: "token response is missing access_token or refresh_token"}
	}
	expiresIn := 1800.0
	if value, ok := body["expires_in"].(float64); ok && value > 0 {
		// 离谱的到期时间按十年算：溢出会让到期时刻落到过去，每次调用都去续期
		expiresIn = math.Min(value, 10*365*24*3600)
	}
	return &TokenSet{AccessToken: access, RefreshToken: refresh, ExpiresAt: time.Now().Add(time.Duration(expiresIn * float64(time.Second))).UTC().Format("2006-01-02T15:04:05.000Z")}, nil
}

// RevokeToken 撤销一个 token；失败不影响本地退出。
func RevokeToken(ctx context.Context, endpoints Endpoints, token string) {
	form := url.Values{"token": {token}, "client_id": {ClientID}}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoints.Revoke, strings.NewReader(form.Encode()))
	if err != nil {
		return
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := httpClient.Do(request)
	if err != nil {
		return
	}
	response.Body.Close()
}

func revokeTokens(ctx context.Context, endpoints Endpoints, tokens *TokenSet) {
	RevokeToken(ctx, endpoints, tokens.RefreshToken)
	RevokeToken(ctx, endpoints, tokens.AccessToken)
}

// Options 配置身份保管。
type Options struct {
	ProfileDir string
	DataKey    []byte
	ServerURL  string
	// UserID 是宿主启动时给的账号；凭据文件记着别的用户就不用
	UserID string
	Log    func(line string)
	// Ephemeral：密钥只在内存里，不读也不写凭据文件
	Ephemeral bool
	// AccessToken：固定的 access token（stdio 模式），不续期
	AccessToken string
}

// Identity 保管并续期一台服务器的凭据。
type Identity struct {
	o         Options
	file      string
	mu        sync.Mutex
	state     *Credentials
	endpoints *Endpoints
	refresh   *refreshing
	// signedOut 每退出一次登录加一：锁外读文件再锁内采用的路径（adoptFile、Reload）据此发现中途退出过，不把删掉的凭据又装回来
	signedOut uint64
	// rejected 是服务端刚以 401 拒掉的 access token：下一次要 token 时当作已到期，先看文件再续期
	rejected string
	// renewedAfterReject 是上一次因 401 而换 token 的时刻：换来的又被拒就不再反复续期，交给用户重新登录
	renewedAfterReject time.Time
}

type refreshing struct {
	done  chan struct{}
	token string
}

// New 读取已有凭据。
func New(options Options) *Identity {
	identity := &Identity{o: options, file: filepath.Join(options.ProfileDir, CredentialsFile)}
	if !options.Ephemeral {
		stored, err := readCredentialsLocked(options.ProfileDir, identity.file, options.DataKey, options.Log)
		if err != nil {
			reason := "cannot decrypt"
			if err.Error() == "unsupported format" {
				reason = "unsupported format"
			}
			options.Log("credentials unreadable: " + reason)
		}
		if stored != nil && stored.UserID != "" && options.UserID != "" && stored.UserID != options.UserID {
			options.Log("stored credentials belong to another user; ignoring them")
			stored = nil
		}
		identity.state = stored
		if stored != nil && stored.Server != options.ServerURL {
			options.Log("stored credentials belong to another server; ignoring them")
		}
	}
	return identity
}

func newer(a, b *TokenSet) *TokenSet {
	if a == nil || b == nil {
		if a != nil {
			return a
		}
		return b
	}
	if parseTime(b.ExpiresAt).After(parseTime(a.ExpiresAt)) {
		return b
	}
	return a
}

// Adopt 并入宿主交来的凭据；同一台服务器上已有的网关密钥保留，两套 token 都在时留到期晚的那套。
// 内存里总是换上；写不进凭据文件时返回错误，宿主据此保留自己那份副本。
func (i *Identity) Adopt(handoff *Credentials) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	defer i.lockFile()()
	var previous *Credentials
	if i.state != nil && i.state.Server == handoff.Server {
		previous = i.state
	}
	next := &Credentials{Server: handoff.Server, UserID: handoff.UserID}
	var previousTokens *TokenSet
	var previousKey *GatewayKey
	if previous != nil {
		previousTokens = previous.Tokens
		previousKey = previous.GatewayKey
		if next.UserID == "" {
			next.UserID = previous.UserID
		}
	}
	next.Tokens = newer(handoff.Tokens, previousTokens)
	next.GatewayKey = handoff.GatewayKey
	if next.GatewayKey == nil {
		next.GatewayKey = previousKey
	}
	return i.saveLocked(next)
}

// readCredentialsLocked 在凭据锁里读文件。写入是临时文件加 rename，读到的总是完整的一份；拿锁是为了 Windows：
// 那里打开着的文件不许别人改名覆盖，锁外的读会让另一个进程此刻的写回失败（login 报 credentials_write_failed、serve 续期结果只留在内存）。
func readCredentialsLocked(profileDir, file string, dataKey []byte, log func(string)) (*Credentials, error) {
	defer lockCredentials(profileDir, log)()
	return ReadCredentials(file, dataKey)
}

// lockFile 拿凭据文件的跨进程锁（只存内存时不用）；调用方已经拿着 i.mu，顺序总是先 i.mu 后文件锁。
func (i *Identity) lockFile() func() {
	if i.o.Ephemeral {
		return func() {}
	}
	return lockCredentials(i.o.ProfileDir, i.o.Log)
}

func (i *Identity) current() *Credentials {
	if i.state != nil && i.state.Server == i.o.ServerURL {
		return i.state
	}
	return nil
}

// Key 是当前的网关密钥。
func (i *Identity) Key() *GatewayKey {
	i.mu.Lock()
	defer i.mu.Unlock()
	if current := i.current(); current != nil {
		return current.GatewayKey
	}
	return nil
}

// SetKey 保存或清除网关密钥。
func (i *Identity) SetKey(key *GatewayKey) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.o.ServerURL == "" {
		return
	}
	defer i.lockFile()()
	next := &Credentials{Server: i.o.ServerURL}
	var known *TokenSet
	if current := i.current(); current != nil {
		known = current.Tokens
	}
	next.Tokens = known
	// 写之前看一眼文件：login 子命令刚写了另一套 token、这边还没采用，就把密钥加在它上面，不拿内存里的旧 token 盖掉
	if stored := i.loginWrote(known); stored != nil {
		i.o.Log("adopting credentials written by a login")
		next.Tokens, next.UserID = stored.Tokens, stored.UserID
	}
	next.GatewayKey = key
	_ = i.saveLocked(next)
	if key != nil && i.o.Ephemeral {
		i.o.Log("gateway credential created but not persisted: set MONKEYAI_DATA_KEY to keep it across restarts")
	}
}

// HasTokens 判断当前服务器是否有 token。
func (i *Identity) HasTokens() bool {
	i.mu.Lock()
	defer i.mu.Unlock()
	current := i.current()
	return current != nil && current.Tokens != nil
}

// AccessToken 是当前可用的 access token：快到期就先换新；拿不到返回空，调用方提示重新登录。
func (i *Identity) AccessToken(ctx context.Context) (string, error) {
	if i.o.AccessToken != "" {
		return i.o.AccessToken, nil
	}
	i.mu.Lock()
	if i.refresh != nil {
		pending := i.refresh
		i.mu.Unlock()
		select {
		case <-pending.done:
			return pending.token, nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	pending := &refreshing{done: make(chan struct{})}
	i.refresh = pending
	i.mu.Unlock()
	token := i.fresh(ctx)
	i.mu.Lock()
	pending.token = token
	i.refresh = nil
	i.mu.Unlock()
	close(pending.done)
	return token, nil
}

func (i *Identity) endpointsOf(ctx context.Context, server string) Endpoints {
	i.mu.Lock()
	cached := i.endpoints
	i.mu.Unlock()
	if cached != nil {
		return *cached
	}
	found := DiscoverEndpoints(ctx, server)
	if found.Settled {
		i.mu.Lock()
		i.endpoints = &found
		i.mu.Unlock()
	}
	return found
}

// loginWrote 在写回之前（拿着凭据锁）再看一眼文件：login 子命令可能趁续期在途时替这个账号写了另一套 token，
// 文件为准，旧 lineage 续出来的结果不能盖掉它。known 为空表示内存里没有 token，文件里有可用的就算。
func (i *Identity) loginWrote(known *TokenSet) *Credentials {
	if i.o.Ephemeral || i.o.AccessToken != "" {
		return nil
	}
	stored, err := ReadCredentials(i.file, i.o.DataKey)
	if err != nil || !i.usable(stored) || (known != nil && stored.Tokens.RefreshToken == known.RefreshToken) {
		return nil
	}
	return stored
}

// Rejected 由控制面客户端在拿到 401 时调用：这把 access token 服务端不认了（服务端撤销、重新登录换了一套而这边还没重读）。
// 把它记成已到期，再按常规路径取一次 token：先看文件（login 可能换了新的），再续期；返回新的 access token，拿不到返回空。
// 一分钟内换来的 token 又被拒就不再换，交给用户重新登录，免得每个请求都去续期。
func (i *Identity) Rejected(ctx context.Context, token string) (string, error) {
	if i.o.AccessToken != "" || token == "" {
		return "", nil
	}
	i.mu.Lock()
	current := i.current()
	if current == nil || current.Tokens == nil || current.Tokens.AccessToken != token {
		// 已经不是这把了：返回现在这把（可能别的请求已经换过）
		i.mu.Unlock()
		next, err := i.AccessToken(ctx)
		if err != nil || next == token {
			return "", err
		}
		return next, nil
	}
	if time.Since(i.renewedAfterReject) < time.Minute {
		i.mu.Unlock()
		i.o.Log("access token rejected again right after a renewal; sign in again")
		return "", nil
	}
	i.rejected = token
	i.mu.Unlock()
	next, err := i.AccessToken(ctx)
	if err != nil || next == "" || next == token {
		return "", err
	}
	return next, nil
}

func (i *Identity) fresh(ctx context.Context) string {
	i.mu.Lock()
	server := i.o.ServerURL
	current := i.current()
	var tokens *TokenSet
	if current != nil {
		tokens = current.Tokens
	}
	rejected := i.rejected
	i.mu.Unlock()
	if server == "" {
		return ""
	}
	if tokens == nil {
		// 内存里没有 token（没登录过，或 refresh token 失效后丢掉了）：看一眼文件，login 子命令可能刚替这个账号登录过
		if tokens = i.adoptFile(); tokens == nil {
			return ""
		}
	}
	left := time.Until(parseTime(tokens.ExpiresAt)).Milliseconds()
	if left > refreshBeforeMs && tokens.AccessToken != rejected {
		return tokens.AccessToken
	}
	// 续期前先看一眼文件：login 子命令可能刚写了新 token，logout 可能刚删了文件，都以文件为准
	if replaced, ok := i.reloadLocked(tokens); ok {
		return replaced
	}
	i.mu.Lock()
	current = i.current()
	if current == nil || current.Tokens == nil {
		i.mu.Unlock()
		return ""
	}
	tokens = current.Tokens
	i.mu.Unlock()
	endpoints := i.endpointsOf(ctx, server)
	renewed, err := RefreshTokens(ctx, endpoints, tokens.RefreshToken)
	if err != nil {
		code := "network_error"
		var oauthErr *OAuthError
		if errors.As(err, &oauthErr) {
			code = oauthErr.Code
		}
		i.o.Log("access token refresh failed: " + code)
		i.mu.Lock()
		defer i.mu.Unlock()
		// refresh token 已失效，再试也没用：丢掉 token，等用户重新登录；续期在途时 login 写了新一套就换上它，不能把它删掉
		if code == "invalid_grant" && i.current() != nil && i.current().Tokens == tokens {
			// 看文件和丢 token 在凭据锁里一起做：看完之后 login 再写的那套不会被这次删掉
			defer i.lockFile()()
			if stored := i.loginWrote(tokens); stored != nil {
				i.o.Log("adopting credentials written by a login")
				i.state = stored
				i.rejected = ""
				return stored.Tokens.AccessToken
			}
			rest := &Credentials{Server: i.current().Server, GatewayKey: i.current().GatewayKey}
			_ = i.saveLocked(rest)
			return ""
		}
		if time.Until(parseTime(tokens.ExpiresAt)).Milliseconds() > staleGraceMs {
			return tokens.AccessToken
		}
		return ""
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	latest := i.current()
	// 续期期间退出了登录（或换了新登录）：新 token 不写回去，也不能留在服务端
	if latest == nil || latest.Tokens != tokens {
		go revokeTokens(context.Background(), endpoints, renewed)
		if latest != nil && latest.Tokens != nil {
			return latest.Tokens.AccessToken
		}
		return ""
	}
	// 续期在途时 login 写了新一套：以文件为准，续出来的这套撤销。看文件和写回在凭据锁里一起做，中间别的进程插不进来
	defer i.lockFile()()
	if stored := i.loginWrote(tokens); stored != nil {
		go revokeTokens(context.Background(), endpoints, renewed)
		i.o.Log("adopting credentials written by a login")
		if stored.GatewayKey == nil {
			stored.GatewayKey = latest.GatewayKey
		}
		i.state = stored
		i.rejected = ""
		return stored.Tokens.AccessToken
	}
	if rejected != "" {
		// 这次续期是 401 逼出来的：换来的又被拒就不再换
		i.renewedAfterReject = time.Now()
	}
	_ = i.saveLocked(&Credentials{Server: latest.Server, Tokens: renewed, GatewayKey: latest.GatewayKey})
	return renewed.AccessToken
}

// reloadLocked 在续期前重读凭据文件：文件没了视为已退出登录；文件里有另一套 token 就换成它。
// 返回 (token, true) 表示不必续期了：文件给出的 access token 还新鲜，或者已经没有 token 可用。
func (i *Identity) reloadLocked(known *TokenSet) (string, bool) {
	if i.o.Ephemeral || i.o.AccessToken != "" {
		return "", false
	}
	stored, err := readCredentialsLocked(i.o.ProfileDir, i.file, i.o.DataKey, i.o.Log)
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.current() == nil || i.current().Tokens != known {
		return "", false
	}
	if err != nil {
		return "", false
	}
	if stored == nil {
		i.o.Log("credentials file is gone; treating the account as signed out")
		i.state = nil
		i.rejected = ""
		return "", true
	}
	if stored.Server != i.o.ServerURL || (stored.UserID != "" && i.o.UserID != "" && stored.UserID != i.o.UserID) || stored.Tokens == nil || stored.Tokens.RefreshToken == known.RefreshToken {
		return "", false
	}
	i.state = stored
	i.rejected = ""
	if time.Until(parseTime(stored.Tokens.ExpiresAt)).Milliseconds() > refreshBeforeMs {
		return stored.Tokens.AccessToken, true
	}
	return "", false
}

// usable 判断文件里的凭据是不是这台服务器、这个账号的，而且带着 token。
func (i *Identity) usable(stored *Credentials) bool {
	if stored == nil || stored.Tokens == nil || stored.Server != i.o.ServerURL {
		return false
	}
	return stored.UserID == "" || i.o.UserID == "" || stored.UserID == i.o.UserID
}

// readFile 锁外读凭据文件，连同读之前的退出计数一起返回；采用时在锁内核对计数，中途退出过就作废。
func (i *Identity) readFile() (*Credentials, uint64, error) {
	i.mu.Lock()
	generation := i.signedOut
	i.mu.Unlock()
	stored, err := readCredentialsLocked(i.o.ProfileDir, i.file, i.o.DataKey, i.o.Log)
	return stored, generation, err
}

// adoptFile 在内存里没有 token 时读文件：login 子命令写的新凭据直接采用，不改写文件。
func (i *Identity) adoptFile() *TokenSet {
	if i.o.Ephemeral || i.o.AccessToken != "" {
		return nil
	}
	stored, generation, err := i.readFile()
	if err != nil || !i.usable(stored) {
		return nil
	}
	return i.adoptRead(stored, generation)
}

// adoptRead 把锁外读到的文件内容装进内存；读之后退出过登录就作废。
func (i *Identity) adoptRead(stored *Credentials, generation uint64) *TokenSet {
	i.mu.Lock()
	defer i.mu.Unlock()
	if generation != i.signedOut {
		return nil
	}
	if current := i.current(); current != nil && current.Tokens != nil {
		return current.Tokens
	}
	i.o.Log("adopting credentials written by a login")
	i.state = stored
	i.rejected = ""
	return stored.Tokens
}

// Reload 由宿主在 login 子命令完成后调用：重读凭据文件并换上。登录刚写的文件就是准数，不按到期时间和内存里的合并，
// 也不改写文件；文件里没有网关密钥而内存里有（登录读文件之后 serve 才建的）就留着内存里的。
// 文件没有、属于别的服务器或别的用户、没有 token 时报错，内存里的凭据不动。
func (i *Identity) Reload() error {
	if i.o.Ephemeral || i.o.AccessToken != "" {
		return errors.New("credentials are not stored")
	}
	stored, generation, err := i.readFile()
	if err != nil {
		return err
	}
	if stored == nil {
		return errors.New("no credentials file")
	}
	if !i.usable(stored) {
		return errors.New("credentials file is not usable by this runtime")
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	if generation != i.signedOut {
		return errors.New("signed out meanwhile")
	}
	if stored.GatewayKey == nil {
		if current := i.current(); current != nil {
			stored.GatewayKey = current.GatewayKey
		}
	}
	i.state = stored
	i.rejected = ""
	return nil
}

// Logout 删掉本地凭据，再去服务端撤销 token；网关密钥要在这之前由 ConfigSync 撤销。
// 文件里若有另一套 token（login 子命令写了、serve 还没采用的），一并撤销，不能让它在服务端留成孤儿。
func (i *Identity) Logout(ctx context.Context) {
	i.mu.Lock()
	current := i.current()
	var sets []*TokenSet
	if current != nil && current.Tokens != nil {
		sets = append(sets, current.Tokens)
	}
	// 读文件和删文件在凭据锁里一起做：读到的那套会被撤销，读完之后 login 再写的不会被这次删掉
	release := i.lockFile()
	if !i.o.Ephemeral {
		if stored, err := ReadCredentials(i.file, i.o.DataKey); err == nil && i.usable(stored) && (len(sets) == 0 || stored.Tokens.RefreshToken != sets[0].RefreshToken) {
			sets = append(sets, stored.Tokens)
		}
	}
	i.signedOut++
	_ = i.saveLocked(nil)
	release()
	server := i.o.ServerURL
	i.mu.Unlock()
	if len(sets) == 0 || server == "" {
		return
	}
	endpoints := i.endpointsOf(ctx, server)
	for _, tokens := range sets {
		revokeTokens(ctx, endpoints, tokens)
	}
}

// saveLocked 换上并落盘；写失败记日志并返回错误（内存里已经换上）。
func (i *Identity) saveLocked(value *Credentials) error {
	// 凭据换了，被拒的那把就不再算数
	i.rejected = ""
	if value != nil && value.UserID == "" {
		// 文件要一直记着属于谁：续期、建网关密钥时写回的新内容沿用之前的用户，没有就是宿主启动时给的账号
		if i.state != nil {
			value.UserID = i.state.UserID
		}
		if value.UserID == "" {
			value.UserID = i.o.UserID
		}
	}
	i.state = value
	if i.o.Ephemeral {
		return nil
	}
	if value == nil {
		if err := os.Remove(i.file); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := writeCredentials(i.file, i.o.DataKey, value); err != nil {
		i.o.Log("credentials write failed: " + err.Error())
		return err
	}
	return nil
}

// RevokeStoredCredentials 由宿主或 logout 子命令调用：access token 快到期就先续一次，用它删这台设备的网关密钥，
// 再撤销两个 token，最后删文件。撤销失败也删文件——服务端那边到期自会失效，本机不能留着凭据。
// 撤销走网络、可能要好几秒，凭据锁不拿着它：最后在锁里核对文件还是开头读到的那份再删，这期间一次新登录写进来的凭据留着。
func RevokeStoredCredentials(ctx context.Context, profileDir string, dataKey []byte, log func(string)) {
	file := filepath.Join(profileDir, CredentialsFile)
	stored, err := readCredentialsLocked(profileDir, file, dataKey, log)
	defer deleteUnlessReplaced(profileDir, dataKey, stored, log)
	if err != nil {
		log("stored credentials unreadable; deleting them without revocation")
		return
	}
	if stored == nil {
		return
	}
	if stored.Tokens == nil {
		if stored.GatewayKey != nil {
			log("no tokens left to revoke the gateway key with; it expires on its own")
		}
		return
	}
	endpoints := DiscoverEndpoints(ctx, stored.Server)
	tokens := stored.Tokens
	var replaced *TokenSet
	if time.Until(parseTime(tokens.ExpiresAt)).Milliseconds() <= refreshBeforeMs {
		if renewed, err := RefreshTokens(ctx, endpoints, tokens.RefreshToken); err == nil {
			replaced, tokens = stored.Tokens, renewed
		} else {
			log("access token refresh before logout failed; trying with the stored token")
		}
	}
	if stored.GatewayKey != nil {
		request, err := http.NewRequestWithContext(ctx, http.MethodDelete, strings.TrimRight(stored.Server, "/")+"/api/v1/api-keys/"+url.PathEscape(stored.GatewayKey.ID), nil)
		if err == nil {
			request.Header.Set("Authorization", "Bearer "+tokens.AccessToken)
			if response, err := httpClient.Do(request); err != nil {
				log("gateway key revocation failed; it expires on its own")
			} else {
				response.Body.Close()
				if (response.StatusCode < 200 || response.StatusCode >= 300) && response.StatusCode != http.StatusNotFound {
					log(fmt.Sprintf("gateway key revocation returned %d; it expires on its own", response.StatusCode))
				}
			}
		}
	}
	revokeTokens(ctx, endpoints, tokens)
	if replaced != nil {
		revokeTokens(ctx, endpoints, replaced)
	}
}

// deleteUnlessReplaced 在凭据锁里删凭据文件，除非它已经换成了另一套 token（开头读的时候没有 token 或读不出来，现在却有了）。
func deleteUnlessReplaced(profileDir string, dataKey []byte, read *Credentials, log func(string)) {
	file := filepath.Join(profileDir, CredentialsFile)
	defer lockCredentials(profileDir, log)()
	now, err := ReadCredentials(file, dataKey)
	if err == nil && now != nil && now.Tokens != nil && (read == nil || read.Tokens == nil || now.Tokens.RefreshToken != read.Tokens.RefreshToken) {
		log("credentials were replaced by a new login during logout; keeping them")
		return
	}
	_ = os.Remove(file)
}
