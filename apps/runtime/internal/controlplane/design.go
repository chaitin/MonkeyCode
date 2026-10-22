// [INPUT]: 依赖控制面 OAuth 传输、配置与短期 token 服务端契约。
// [OUTPUT]: 提供设计资源 config 读取、token 申请与内存缓存；config 用固定路径，token 与资源请求用 config 返回的 base。
// [POS]: 设计资源的控制面边界；不缓存 secret，切换账号即整体失效。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// designConfigPath 是唯一用固定路径拼接的控制面请求：它要返回 base_url，不能用 base_url 自己拼。
const designConfigPath = "/api/v1/design-resources/config"

// designSkew 是 token 提前刷新的窗口。
const designSkew = 30 * time.Second

// 设计资源响应都很小，限制读取量避免被异常页面撑爆。
const designBodyLimit = 1 << 20

var (
	ErrDesignUnauthorized = errors.New("design_unauthorized")
	ErrDesignUnavailable  = errors.New("design_unavailable")
	// ErrDesignUnsupported 表示这台服务端没有设计资源接口（404）；结论按账号缓存，不再重复请求。
	ErrDesignUnsupported = errors.New("design_unsupported")
)

// DesignSnapshotRef 是本地已导入快照的标识。
type DesignSnapshotRef struct {
	PublisherID   string `json:"publisher_id"`
	ReleaseID     string `json:"release_id"`
	SchemaVersion int    `json:"schema_version"`
	DigestSchema  string `json:"digest_schema"`
}

// DesignLocalAccess 是本地资源 API 的 base 与快照状态。
type DesignLocalAccess struct {
	BaseURL   string             `json:"base_url"`
	Available bool               `json:"available"`
	Snapshot  *DesignSnapshotRef `json:"snapshot"`
}

// DesignRespubAccess 是 hub 的完整 base。
type DesignRespubAccess struct {
	BaseURL string `json:"base_url"`
}

// DesignConfig 是 config 接口的应答；不含任何 secret。
type DesignConfig struct {
	SchemaVersion int                 `json:"schema_version"`
	PublisherID   string              `json:"publisher_id,omitempty"`
	Respub        *DesignRespubAccess `json:"respub"`
	MonkeyAI      DesignLocalAccess   `json:"monkeyai"`
}

// DesignToken 是短期 token 及其到期时间。
type DesignToken struct {
	Token     string `json:"token"`
	ExpiresAt string `json:"expires_at"`
}

type designTokenState struct {
	token     string
	expiresAt time.Time
}

// DesignResources 是设计资源的控制面客户端与缓存。
type DesignResources struct {
	api       *API
	machineID string
	client    *http.Client

	mu sync.Mutex
	// config 成功结果；unsupported 表示服务端明确没有这个接口，两者互斥
	config      *DesignConfig
	unsupported bool
	tokens      map[string]designTokenState
	refreshing  map[string]*designRefresh
	generation  uint64
}

type designRefresh struct {
	done  chan struct{}
	token DesignToken
	err   error
}

// NewDesignResources 建设计资源客户端；machineID 取自 runtime 启动参数。
func NewDesignResources(api *API, machineID string) *DesignResources {
	return &DesignResources{api: api, machineID: machineID, client: &http.Client{}, tokens: map[string]designTokenState{}, refreshing: map[string]*designRefresh{}}
}

// Reset 在账号、服务端或凭据变化时清空全部缓存；在途刷新结果按 generation 丢弃。
func (d *DesignResources) Reset() {
	if d == nil {
		return
	}
	d.mu.Lock()
	d.config = nil
	d.unsupported = false
	d.tokens = map[string]designTokenState{}
	d.generation++
	d.mu.Unlock()
}

// Config 读取并校验服务端配置；refresh 为真时跳过缓存。
func (d *DesignResources) Config(ctx context.Context, refresh bool) (*DesignConfig, error) {
	if d == nil || d.api == nil {
		return nil, ErrDesignUnavailable
	}
	if !refresh {
		d.mu.Lock()
		cached, unsupported := d.config, d.unsupported
		d.mu.Unlock()
		if cached != nil {
			return cached, nil
		}
		// 老服务端没有这个接口：整个会话周期内不再请求，避免每次刷新都打一次 404。
		if unsupported {
			return nil, ErrDesignUnsupported
		}
	}
	response, err := d.api.Fetch(ctx, designConfigPath, RequestOptions{Timeout: 20 * time.Second})
	if err != nil {
		var failure *Error
		if errors.As(err, &failure) && failure.Status == http.StatusNotFound && !refresh {
			d.mu.Lock()
			d.unsupported = true
			d.mu.Unlock()
			return nil, ErrDesignUnsupported
		}
		return nil, err
	}
	defer response.Body.Close()
	var config DesignConfig
	if err := json.NewDecoder(io.LimitReader(response.Body, designBodyLimit)).Decode(&config); err != nil {
		return nil, ErrDesignUnavailable
	}
	if err := validateDesignConfig(&config); err != nil {
		return nil, err
	}
	d.mu.Lock()
	d.config = &config
	d.mu.Unlock()
	return &config, nil
}

// BaseURL 返回已缓存的本地资源 base；没有配置时返回空串。
func (d *DesignResources) BaseURL() string {
	if d == nil {
		return ""
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.config == nil {
		return ""
	}
	return d.config.MonkeyAI.BaseURL
}

// Token 申请短期 token：距到期 ≤30 秒时主动刷新，同 target 并发刷新合并。
func (d *DesignResources) Token(ctx context.Context, target string, refresh bool) (DesignToken, error) {
	if d == nil || d.api == nil {
		return DesignToken{}, ErrDesignUnavailable
	}
	if target != "respub" && target != "monkeyai-media" {
		return DesignToken{}, errors.New("invalid_design_target")
	}
	config, err := d.Config(ctx, false)
	if err != nil {
		return DesignToken{}, err
	}
	base, err := normalizeDesignBase(config.MonkeyAI.BaseURL)
	if err != nil {
		return DesignToken{}, ErrDesignUnavailable
	}
	now := time.Now()
	d.mu.Lock()
	if !refresh {
		if state, ok := d.tokens[target]; ok && state.token != "" && state.expiresAt.Sub(now) > designSkew {
			d.mu.Unlock()
			return DesignToken{Token: state.token, ExpiresAt: state.expiresAt.UTC().Format(time.RFC3339)}, nil
		}
	}
	if pending, ok := d.refreshing[target]; ok {
		d.mu.Unlock()
		select {
		case <-pending.done:
			return pending.token, pending.err
		case <-ctx.Done():
			return DesignToken{}, ctx.Err()
		}
	}
	pending := &designRefresh{done: make(chan struct{})}
	d.refreshing[target] = pending
	generation := d.generation
	d.mu.Unlock()

	token, err := d.fetchToken(ctx, base, target)

	d.mu.Lock()
	delete(d.refreshing, target)
	if err == nil && generation == d.generation {
		if expiresAt, parseErr := time.Parse(time.RFC3339, token.ExpiresAt); parseErr == nil && expiresAt.After(time.Now()) {
			d.tokens[target] = designTokenState{token: token.Token, expiresAt: expiresAt}
		}
	}
	pending.token, pending.err = token, err
	close(pending.done)
	d.mu.Unlock()
	return token, err
}

func (d *DesignResources) fetchToken(ctx context.Context, base, target string) (DesignToken, error) {
	body, err := json.Marshal(map[string]string{"machine_id": d.machineID, "target": target})
	if err != nil {
		return DesignToken{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/token", strings.NewReader(string(body)))
	if err != nil {
		return DesignToken{}, ErrDesignUnavailable
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	token, err := d.api.token(ctx)
	if err != nil {
		return DesignToken{}, err
	}
	if token == "" {
		return DesignToken{}, ErrDesignUnauthorized
	}
	request.Header.Set("Authorization", "Bearer "+token)
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	response, err := d.client.Do(request.WithContext(ctx))
	if err != nil {
		return DesignToken{}, ErrDesignUnavailable
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized {
		return DesignToken{}, ErrDesignUnauthorized
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return DesignToken{}, ErrDesignUnavailable
	}
	var short DesignToken
	if err := json.NewDecoder(io.LimitReader(response.Body, designBodyLimit)).Decode(&short); err != nil {
		return DesignToken{}, ErrDesignUnavailable
	}
	if short.Token == "" || short.ExpiresAt == "" {
		return DesignToken{}, ErrDesignUnavailable
	}
	if _, err := time.Parse(time.RFC3339, short.ExpiresAt); err != nil {
		return DesignToken{}, ErrDesignUnavailable
	}
	return short, nil
}

// validateDesignConfig 校验 base 形态与 snapshot 组合，避免把异常配置带进后续请求。
func validateDesignConfig(config *DesignConfig) error {
	if config.SchemaVersion != 1 {
		return ErrDesignUnavailable
	}
	if _, err := normalizeDesignBase(config.MonkeyAI.BaseURL); err != nil {
		return ErrDesignUnavailable
	}
	if config.Respub != nil {
		if _, err := normalizeDesignBase(config.Respub.BaseURL); err != nil {
			return ErrDesignUnavailable
		}
	}
	if config.MonkeyAI.Available && config.MonkeyAI.Snapshot == nil {
		return ErrDesignUnavailable
	}
	if snapshot := config.MonkeyAI.Snapshot; snapshot != nil {
		if snapshot.PublisherID == "" || snapshot.ReleaseID == "" || snapshot.SchemaVersion != 1 || snapshot.DigestSchema != "design-content-v1" {
			return ErrDesignUnavailable
		}
	}
	return nil
}

// normalizeDesignBase 要求绝对 http(s) URL、非空 path，且不带 userinfo、query、fragment。
func normalizeDesignBase(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", fmt.Errorf("invalid design base")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if (scheme != "http" && scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Path == "" || parsed.Path == "/" {
		return "", fmt.Errorf("invalid design base")
	}
	return scheme + "://" + parsed.Host + strings.TrimRight(parsed.Path, "/"), nil
}
