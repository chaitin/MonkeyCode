/**
 * [INPUT]: 依赖控制面模型目录、identity 网关密钥和资源同步接口。
 * [OUTPUT]: 标识由账号鉴权或暂时连接故障造成的同步失败，提供配置同步、模型视图、网关密钥与品牌身份。登录触发后台刷新，显式同步可等待同一任务。退出取消目录读取并撤销已保存的密钥。
 * [POS]: sync 的配置生命周期入口。忽略无法识别的档位提示，从完整目录识别有效声明，再向模型注册表和客户端投影能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package sync 把控制面的目录同步到内存：模型目录与网关调用密钥（ConfigSync），账号资源目录（ResourceSync）。
// 配置目录只在内存中；个人模型增删改同步请求服务端，没有本地模型库或待上传队列。
package sync

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	gosync "sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
)

const pollInterval = 5 * time.Minute
const rotateBefore = 14 * 24 * time.Hour

// Keys 是网关密钥的保管处（Identity）。
type Keys interface {
	Key() *identity.GatewayKey
	SetKey(key *identity.GatewayKey)
}

// Resources 是账号资源目录的同步（可为 nil）。
type Resources interface {
	RefreshAll(ctx context.Context) error
	Stop()
}

// Status 是配置同步的状态视图。
type Status struct {
	State           string  `json:"state"`
	Version         *string `json:"version"`
	FetchedAt       *string `json:"fetchedAt"`
	GatewayBaseURL  *string `json:"gatewayBaseUrl"`
	KeyPrefix       *string `json:"keyPrefix"`
	KeyExpiresAt    *string `json:"keyExpiresAt"`
	Error           *string `json:"error"`
	ConnectionError bool    `json:"connectionError,omitempty"`
}

// Options 配置同步。
type Options struct {
	API        *controlplane.API
	UserID     string
	DeviceName string
	Keys       Keys
	Resources  Resources
	Log        func(line string)
}

// ConfigSync 维护模型目录与网关密钥。
type ConfigSync struct {
	o                  Options
	reads              context.Context
	cancelReads        context.CancelFunc
	directory          controlplane.Catalog
	mu                 gosync.Mutex
	state              string
	errText            string
	connectionError    bool
	stopped            bool
	keyInvalid         bool
	skipped            map[string]bool
	running            chan struct{}
	modelsRun          chan struct{}
	ticker             *time.Ticker
	stopPoll           chan struct{}
	cachedKey          string
	cached             []models.AgentModel
	cachedGate         *models.Gateway
	hasReasoningConfig bool // 当前账号服务曾返回有效的档位声明。
	branding           *controlplane.Branding
	brandingRun        chan struct{}

	// OnChanged：目录或密钥变化；OnStatus：状态变化。由组合根登记
	OnChanged func()
	OnStatus  func()
}

// New 建同步器。
func New(o Options) *ConfigSync {
	reads, cancel := context.WithCancel(context.Background())
	return &ConfigSync{o: o, reads: reads, cancelReads: cancel, state: "idle", skipped: map[string]bool{}}
}

// UserID 是当前用户。
func (c *ConfigSync) UserID() string { return c.o.UserID }

// ServerURL 是脱敏后的服务器地址。
func (c *ConfigSync) ServerURL() string { return controlplane.DiagnosticURL(c.o.API.ServerURL) }

func (c *ConfigSync) log(line string) {
	if c.o.Log != nil {
		c.o.Log(line)
	}
}

func (c *ConfigSync) parsed() ([]models.AgentModel, *models.Gateway) {
	c.mu.Lock()
	defer c.mu.Unlock()
	value := c.directory.Current()
	if value == nil {
		return nil, nil
	}
	version, _ := value["version"].(string)
	if c.cachedKey == version && c.cached != nil {
		return c.cached, c.cachedGate
	}
	raw, _ := controlplaneMarshal(value["models"])
	var list []models.AgentModel
	_ = controlplaneUnmarshal(raw, &list)
	if list == nil {
		list = []models.AgentModel{}
	}
	// 关闭最后一个启用推理的模型后，服务端仍然支持档位配置。
	c.hasReasoningConfig = c.hasReasoningConfig || slices.ContainsFunc(list, func(m models.AgentModel) bool { return m.IsChat() && m.Reasoning != nil })
	if !c.hasReasoningConfig {
		for i := range list {
			if list[i].IsChat() && list[i].SupportsReasoning != nil && !*list[i].SupportsReasoning {
				list[i].SupportsReasoning = nil
			}
		}
	}
	var gateway *models.Gateway
	if rawGateway, _ := controlplaneMarshal(value["model_gateway"]); len(rawGateway) > 0 {
		var g models.Gateway
		if controlplaneUnmarshal(rawGateway, &g) == nil && g.BaseURL != "" {
			gateway = &g
		}
	}
	c.cachedKey = version
	c.cached = list
	c.cachedGate = gateway
	return list, gateway
}

// Models 是目录里的全部模型。
func (c *ConfigSync) Models() []models.AgentModel {
	list, _ := c.parsed()
	return list
}

// ImageModel 是目录里的生图模型（第一个）。
func (c *ConfigSync) ImageModel() *models.AgentModel {
	for _, m := range c.Models() {
		if m.Kind == "image" {
			copied := m
			return &copied
		}
	}
	return nil
}

// ImageModelByID 返回目录中指定的生图模型；空 ID 使用第一个生图模型。
func (c *ConfigSync) ImageModelByID(id string) *models.AgentModel {
	if id == "" {
		return c.ImageModel()
	}
	for _, m := range c.Models() {
		if m.Kind == "image" && m.ID == id {
			copied := m
			return &copied
		}
	}
	return nil
}

// VideoModel 是目录里的视频模型（第一个）。
func (c *ConfigSync) VideoModel() *models.AgentModel {
	for _, m := range c.Models() {
		if m.Kind == "video" {
			copied := m
			return &copied
		}
	}
	return nil
}

// VideoModelByID 返回目录中指定的视频模型；空 ID 使用第一个视频模型。
func (c *ConfigSync) VideoModelByID(id string) *models.AgentModel {
	if id == "" {
		return c.VideoModel()
	}
	for _, m := range c.Models() {
		if m.Kind == "video" && m.ID == id {
			copied := m
			return &copied
		}
	}
	return nil
}

// Gateway 是模型网关。
func (c *ConfigSync) Gateway() *models.Gateway {
	_, gateway := c.parsed()
	return gateway
}

// Key 是当前有效的网关密钥；失效或过期时为 nil。
func (c *ConfigSync) Key() *identity.GatewayKey {
	c.mu.Lock()
	invalid := c.keyInvalid
	c.mu.Unlock()
	if invalid {
		return nil
	}
	key := c.o.Keys.Key()
	if key == nil {
		return nil
	}
	if key.ExpiresAt != nil {
		expires, err := time.Parse(time.RFC3339Nano, *key.ExpiresAt)
		if err != nil || !expires.After(time.Now()) {
			return nil
		}
	}
	return key
}

// Status 是同步状态。
func (c *ConfigSync) Status() Status {
	c.mu.Lock()
	state, errText, connectionError := c.state, c.errText, c.connectionError
	c.mu.Unlock()
	status := Status{State: state, ConnectionError: connectionError}
	if value := c.directory.Current(); value != nil {
		if version, ok := value["version"].(string); ok {
			status.Version = &version
		}
	}
	if fetched := c.directory.LastFetched(); fetched != "" {
		status.FetchedAt = &fetched
	}
	if gateway := c.Gateway(); gateway != nil {
		base := gateway.BaseURL
		status.GatewayBaseURL = &base
	}
	if key := c.Key(); key != nil {
		prefix := key.KeyPrefix
		status.KeyPrefix = &prefix
		status.KeyExpiresAt = key.ExpiresAt
	}
	if errText != "" {
		status.Error = &errText
	}
	return status
}

// Start 立即刷新一次并每五分钟刷一次。
func (c *ConfigSync) Start() {
	c.mu.Lock()
	if c.stopped || c.ticker != nil {
		c.mu.Unlock()
		return
	}
	c.ticker = time.NewTicker(pollInterval)
	c.stopPoll = make(chan struct{})
	ticker, stop := c.ticker, c.stopPoll
	c.mu.Unlock()
	c.RequestRefresh(context.Background())
	go func() {
		for {
			select {
			case <-ticker.C:
				_ = c.Refresh(context.Background())
			case <-stop:
				return
			}
		}
	}()
}

// Stop 停止刷新。
func (c *ConfigSync) Stop() {
	c.stopRefresh()
	c.o.API.Stop()
}

// 目录读取可以取消。已开始的密钥写入需先完成，退出才能撤销最终落盘的密钥。
func (c *ConfigSync) stopRefresh() (running, models <-chan struct{}) {
	c.mu.Lock()
	c.stopped = true
	c.cancelReads()
	if c.ticker != nil {
		c.ticker.Stop()
		c.ticker = nil
	}
	if c.stopPoll != nil {
		close(c.stopPoll)
		c.stopPoll = nil
	}
	running, models = c.running, c.modelsRun
	c.mu.Unlock()
	if c.o.Resources != nil {
		c.o.Resources.Stop()
	}
	return running, models
}

func (c *ConfigSync) readContext(ctx context.Context) (context.Context, func()) {
	read, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(c.reads, cancel)
	return read, func() { stop(); cancel() }
}

// Refresh 刷新模型目录与资源目录；并发调用共享同一次，取消只结束本次等待。
func (c *ConfigSync) Refresh(ctx context.Context) error {
	done := c.RequestRefresh(ctx)
	if done == nil {
		return ctx.Err()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-done:
		return ctx.Err()
	}
}

// RequestRefresh 启动或复用后台刷新，返回完成信号。同步器停止时不再启动任务。
func (c *ConfigSync) RequestRefresh(ctx context.Context) <-chan struct{} {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.stopped || ctx.Err() != nil {
		return nil
	}
	if c.running == nil {
		c.running = make(chan struct{})
		go c.runRefresh(context.WithoutCancel(ctx), c.running)
	}
	return c.running
}

func (c *ConfigSync) runRefresh(ctx context.Context, done chan struct{}) {
	defer func() {
		c.mu.Lock()
		c.running = nil
		c.mu.Unlock()
		close(done)
	}()
	var wg gosync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		c.refreshModels(ctx)
	}()
	wg.Add(1)
	go func() {
		defer wg.Done()
		c.RefreshBranding(ctx)
	}()
	if c.o.Resources != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = c.o.Resources.RefreshAll(ctx)
		}()
	}
	wg.Wait()
}

// 目录或调用密钥仅遇到这些故障时由连接提示承接，权限与目录数据错误仍在资源页解释。
func connectionFailure(err error) bool {
	var failure *controlplane.Error
	if !errors.As(err, &failure) {
		return false
	}
	switch failure.Status {
	case 0, 401, 408, 429, 500, 502, 503, 504:
		return true
	}
	return false
}

// RefreshModels 只刷新模型目录。
func (c *ConfigSync) RefreshModels(ctx context.Context) { c.refreshModels(ctx) }

func (c *ConfigSync) refreshModels(ctx context.Context) {
	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return
	}
	if c.modelsRun != nil {
		done := c.modelsRun
		c.mu.Unlock()
		<-done
		return
	}
	done := make(chan struct{})
	c.modelsRun = done
	c.state = "syncing"
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.modelsRun = nil
		c.mu.Unlock()
		close(done)
	}()
	changed := false
	var errs []string
	connectionOnly := true
	read, cancelRead := c.readContext(ctx)
	directoryChanged, err := c.directory.RefreshList(read, c.o.API, "/api/v1/models", "models", func(value controlplane.Document) (controlplane.Document, error) {
		return c.validateDirectory(value)
	})
	cancelRead()
	if err != nil {
		connectionOnly = connectionFailure(err)
		errs = append(errs, err.Error())
	} else {
		changed = directoryChanged
	}
	c.mu.Lock()
	stopped := c.stopped
	// 同一版本号下服务端也可能重发了不同内容（共享对象变了）：拉到就重新解析
	c.cachedKey = ""
	c.mu.Unlock()
	if !stopped && c.directory.Current() != nil {
		keyChanged, err := c.ensureKey(ctx)
		if err != nil {
			connectionOnly = connectionOnly && connectionFailure(err)
			errs = append(errs, "调用密钥："+err.Error())
		}
		changed = changed || keyChanged
	}
	c.mu.Lock()
	c.connectionError = len(errs) > 0 && connectionOnly
	c.errText = ""
	for i, e := range errs {
		if i > 0 {
			c.errText += "; "
		}
		c.errText += e
	}
	if c.errText != "" {
		c.state = "error"
	} else {
		c.state = "ok"
	}
	errText := c.errText
	stopped = c.stopped
	c.mu.Unlock()
	if errText != "" {
		c.log(errText)
	}
	if !stopped {
		if changed && c.OnChanged != nil {
			c.OnChanged()
		}
		if c.OnStatus != nil {
			c.OnStatus()
		}
	}
}

func (c *ConfigSync) reportSkipped(id, reason string) {
	key := id + ":" + reason
	c.mu.Lock()
	seen := c.skipped[key]
	c.skipped[key] = true
	c.mu.Unlock()
	if !seen {
		c.log(fmt.Sprintf("模型目录跳过 %s：%s", id, reason))
	}
}

func chatProtocol(protocol string) bool {
	for _, item := range models.ChatProtocols {
		if item == protocol {
			return true
		}
	}
	return false
}

// validateDirectory 校验模型目录；身份不对整份目录不提交，其余问题只跳过这一个模型。
// 只有文本模型配对话协议才是对话模型，要过容量校验；生图模型要求类型、协议与生图配置对得上；
// 其余类型（视频或将来新增的）桌面端还不会用，但照样保留在目录里，设置页按类型标注。
func (c *ConfigSync) validateDirectory(value controlplane.Document) (controlplane.Document, error) {
	if _, ok := value["version"].(string); !ok {
		return nil, errors.New("Invalid model directory")
	}
	rows, ok := value["models"].([]any)
	if !ok {
		return nil, errors.New("Invalid model directory")
	}
	gateway, _ := value["model_gateway"].(map[string]any)
	if gateway == nil || gateway["authentication"] != "api_key" {
		return nil, errors.New("Invalid model directory")
	}
	base, _ := gateway["base_url"].(string)
	parsed, err := url.Parse(base)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil {
		return nil, errors.New("Invalid model gateway")
	}
	ids := map[string]bool{}
	kept := []any{}
	for index, raw := range rows {
		m, _ := raw.(map[string]any)
		if m == nil {
			return nil, fmt.Errorf("Invalid model directory entry #%d: expected a model object", index+1)
		}
		id, _ := m["id"].(string)
		if id == "" || ids[id] {
			return nil, fmt.Errorf("Invalid model directory entry #%d: id (missing or duplicate)", index+1)
		}
		ids[id] = true
		var invalid []string
		if model, _ := m["model"].(string); model == "" {
			invalid = append(invalid, "model")
		}
		if _, ok := m["display_name"].(string); !ok {
			invalid = append(invalid, "display_name")
		}
		if ownership, _ := m["ownership_type"].(string); ownership == "" {
			invalid = append(invalid, "ownership_type")
		}
		if user, ok := m["user"].(map[string]any); ok && user != nil {
			if _, ok := user["id"].(string); !ok {
				invalid = append(invalid, "user.id")
			}
		}
		if len(invalid) > 0 {
			c.reportSkipped(id, joinStrings(invalid))
			continue
		}
		kind, _ := m["kind"].(string)
		protocol, _ := m["protocol"].(string)
		multiplier, hasMultiplier := m["credit_multiplier"].(float64)
		multiplierOK := hasMultiplier && multiplier >= 0
		switch {
		case (&models.AgentModel{Kind: kind, Protocol: protocol}).IsChat():
			var broken []string
			if window, ok := m["context_window_tokens"].(float64); !ok || window <= 0 || window != float64(int64(window)) {
				broken = append(broken, "context_window_tokens")
			}
			if output, ok := m["max_output_tokens"].(float64); !ok || output <= 0 || output != float64(int64(output)) {
				broken = append(broken, "max_output_tokens")
			}
			// 档位是可选的显示提示。服务端使用新格式时，仍保留可用的对话模型。
			enabled, hasFlag := m["supports_reasoning"].(bool)
			if flag := m["supports_reasoning"]; flag != nil && !hasFlag {
				m = maps.Clone(m)
				delete(m, "supports_reasoning")
			}
			if hint := m["reasoning"]; hint != nil {
				if _, valid := readReasoningConfig(hint); !valid || (hasFlag && !enabled) {
					m = maps.Clone(m)
					delete(m, "reasoning")
				}
			}
			raw = m
			if _, ok := m["supports_vision"].(bool); !ok {
				broken = append(broken, "supports_vision")
			}
			if !multiplierOK {
				broken = append(broken, "credit_multiplier")
			}
			if len(broken) > 0 {
				c.reportSkipped(id, "capabilities "+joinStrings(broken))
				continue
			}
		case kind == "image" || protocol == "image_generation":
			// 生图模式按 kind 取第一个生图模型，所以类型与协议必须成对
			if (kind != "" && kind != "image") || protocol != "image_generation" {
				c.reportSkipped(id, "kind/protocol "+kind+"/"+protocol)
				continue
			}
			window, _ := m["context_window_tokens"].(float64)
			output, _ := m["max_output_tokens"].(float64)
			if window != 0 || output != 0 || !multiplierOK || !validImageConfig(m["image_config"]) {
				c.reportSkipped(id, "capabilities")
				continue
			}
			if kind == "" {
				// 老服务端不带 kind：按协议归一成 image，生图模式和设置页才认得出它；不改服务端原样缓存的那一行
				normalized := make(map[string]any, len(m)+1)
				for k, v := range m {
					normalized[k] = v
				}
				normalized["kind"] = "image"
				raw = normalized
			}
		case kind == "video" || protocol == "video_generation":
			// 视频模式同样要求类型与协议成对，并在进入生成流程前校验目录能力。
			if kind != "video" || protocol != "video_generation" {
				c.reportSkipped(id, "kind/protocol "+kind+"/"+protocol)
				continue
			}
			if !multiplierOK {
				c.reportSkipped(id, "credit_multiplier")
				continue
			}
			window, _ := m["context_window_tokens"].(float64)
			output, _ := m["max_output_tokens"].(float64)
			if window != 0 || output != 0 || !validVideoConfig(m["video_config"]) {
				c.reportSkipped(id, "capabilities")
				continue
			}
		default:
			// 对话之外的其他类型：只要求积分倍率合法，能力细节留给将来对应的模式在使用时核对
			if !multiplierOK {
				c.reportSkipped(id, "credit_multiplier")
				continue
			}
		}
		kept = append(kept, raw)
	}
	out := controlplane.Document{}
	for k, v := range value {
		out[k] = v
	}
	out["models"] = kept
	return out, nil
}

func validVideoConfig(value any) bool {
	config, ok := value.(map[string]any)
	if !ok {
		return false
	}
	modes, ok := config["modes"].([]any)
	if !ok || len(modes) == 0 {
		return false
	}
	for _, mode := range modes {
		if value, ok := mode.(string); !ok || value == "" {
			return false
		}
	}
	if _, ok := config["defaults"].(map[string]any); !ok {
		return false
	}
	params, ok := config["params"].([]any)
	if !ok || len(params) == 0 {
		return false
	}
	for _, raw := range params {
		param, ok := raw.(map[string]any)
		name, nameOK := param["name"].(string)
		kind, kindOK := param["type"].(string)
		if !ok || !nameOK || name == "" || !kindOK || kind == "" {
			return false
		}
	}
	if _, ok := config["references"].([]any); !ok {
		return false
	}
	if _, ok := config["reference_modes"].([]any); !ok {
		return false
	}
	limit, ok := config["prompt_max_characters"].(float64)
	return ok && limit > 0 && limit == float64(int64(limit))
}

func validImageConfig(value any) bool {
	if value == nil {
		return true
	}
	config, ok := value.(map[string]any)
	if !ok {
		return false
	}
	for _, key := range []string{"qualities", "operations"} {
		if raw, present := config[key]; present {
			items, ok := raw.([]any)
			if !ok {
				return false
			}
			for _, item := range items {
				if _, ok := item.(string); !ok {
					return false
				}
			}
		}
	}
	if raw, present := config["aspect_ratios"]; present {
		if _, ok := raw.([]any); !ok {
			return false
		}
	}
	return true
}

func joinStrings(items []string) string {
	out := ""
	for i, item := range items {
		if i > 0 {
			out += ", "
		}
		out += item
	}
	return out
}

func (c *ConfigSync) ensureKey(ctx context.Context) (bool, error) {
	c.mu.Lock()
	invalid := c.keyInvalid
	c.mu.Unlock()
	var key *identity.GatewayKey
	if !invalid {
		key = c.o.Keys.Key()
	}
	if key != nil {
		if key.ExpiresAt == nil {
			return false, nil
		}
		if expires, err := time.Parse(time.RFC3339Nano, *key.ExpiresAt); err == nil && time.Until(expires) >= rotateBefore {
			return false, nil
		}
	}
	var created identity.GatewayKey
	var err error
	if key != nil {
		err = c.o.API.Request(ctx, "/api/v1/api-keys/"+url.PathEscape(key.ID)+"/rotate", "POST", nil, &created)
	} else {
		err = c.o.API.Request(ctx, "/api/v1/api-keys", "POST", map[string]any{"name": "MonkeyAI Desktop · " + c.o.DeviceName, "scopes": []string{"model:invoke", "mcp:invoke"}, "expires_in_days": 365}, &created)
	}
	if err != nil {
		// 404：密钥已被删除；401 / 403：密钥被服务端撤销或无权轮换。都当作本地密钥失效，清掉后重新创建一把
		if key != nil && (controlplane.IsStatus(err, 404) || controlplane.IsStatus(err, 401) || controlplane.IsStatus(err, 403)) {
			c.mu.Lock()
			c.keyInvalid = true
			c.mu.Unlock()
			c.o.Keys.SetKey(nil)
			return c.ensureKey(ctx)
		}
		return false, err
	}
	if created.ID == "" || created.APIKey == "" {
		return false, errors.New("Invalid gateway key response")
	}
	c.o.Keys.SetKey(&created)
	c.mu.Lock()
	c.keyInvalid = false
	c.mu.Unlock()
	return true, nil
}

// RevokeKey 先停止刷新并等待当前请求结束，再清除本地凭据，避免退出期间重新创建密钥。
func (c *ConfigSync) RevokeKey(ctx context.Context) {
	running, models := c.stopRefresh()
	if models != nil {
		<-models
	}
	if running != nil {
		<-running
	}
	key := c.o.Keys.Key()
	c.mu.Lock()
	c.keyInvalid = true
	c.mu.Unlock()
	c.o.Keys.SetKey(nil)
	if key != nil {
		// 同离线退出：用当前 OAuth 撤销本人已保存的密钥，服务端校验归属。
		_ = c.o.API.AfterReady(nil).Request(ctx, "/api/v1/api-keys/"+url.PathEscape(key.ID), "DELETE", nil, nil)
	}
}
