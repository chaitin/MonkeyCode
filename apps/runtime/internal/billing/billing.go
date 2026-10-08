// Package billing 是账号级的只读查询（积分与计费状态）与反馈提交。
// 与原 TS 内核（已删除）的 packages/runtime/src/server/{billing-client,feedback-client}.ts 对应：失败放在 {data, error} 信封里，
// 服务端返回的正文可能含内部字段，格式不对的原因只进 runtime 日志。
package billing

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

const (
	accountTTL = 3 * time.Second
	policyTTL  = 5 * time.Minute
)

// 已知取值，用于筛选和文案；服务端以后新增的取值原样透传
var (
	billingCategories = []string{"model", "tool", "image", "other"}
	billingModes      = []string{"local", "remote"}
	creditEntryTypes  = []string{"charge", "refund"}
	creditAmount      = regexp.MustCompile(`^-?\d{1,18}(?:\.\d{1,6})?$`)
	billingTimestamp  = regexp.MustCompile(`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$`)
)

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func object(value any, failure string) (map[string]any, error) {
	record, ok := value.(map[string]any)
	if !ok {
		return nil, errors.New(failure)
	}
	return record, nil
}

func identifier(value any) (string, bool) {
	s, ok := value.(string)
	return s, ok && s != "" && len(s) <= 128
}

// 展示用的枚举：服务端新增的取值原样保留，不当作格式错误
func label(value any) (string, bool) {
	s, ok := value.(string)
	return s, ok && s != "" && len(s) <= 64
}

func isCreditAmount(value any) bool {
	s, ok := value.(string)
	return ok && creditAmount.MatchString(s)
}

// creditUnits 是百万分之一积分；仅用于精确比较，不经 JSON 传输。
func creditUnits(value string) *big.Int {
	negative := strings.HasPrefix(value, "-")
	body := strings.TrimPrefix(value, "-")
	whole, fraction, _ := strings.Cut(body, ".")
	for len(fraction) < 6 {
		fraction += "0"
	}
	units := new(big.Int)
	units.SetString(whole, 10)
	units.Mul(units, big.NewInt(1_000_000))
	part := new(big.Int)
	part.SetString(fraction, 10)
	units.Add(units, part)
	if negative {
		units.Neg(units)
	}
	return units
}

func parseTimestamp(value any) (time.Time, bool) {
	s, ok := value.(string)
	if !ok || !billingTimestamp.MatchString(s) {
		return time.Time{}, false
	}
	parsed, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, false
	}
	return parsed, true
}

func isBillingTimestamp(value any) bool {
	_, ok := parseTimestamp(value)
	return ok
}

func isSafeInteger(value any) (int64, bool) {
	f, ok := value.(float64)
	if !ok || f != float64(int64(f)) || f > 9007199254740991 || f < -9007199254740991 {
		return 0, false
	}
	return int64(f), true
}

func account(value any, userID string) (map[string]any, error) {
	v, err := object(value, "Invalid billing response")
	if err != nil {
		return nil, err
	}
	id, okID := identifier(v["id"])
	version, hasVersion := v["version"]
	_, versionString := version.(string)
	start, okStart := parseTimestamp(v["period_start_at"])
	end, okEnd := parseTimestamp(v["period_end_at"])
	if !okID || v["user_id"] != userID || (hasVersion && !versionString) ||
		!isCreditAmount(v["balance"]) || !isCreditAmount(v["frozen"]) || !isCreditAmount(v["available"]) || !isCreditAmount(v["quota"]) ||
		!okStart || !okEnd || !start.Before(end) {
		return nil, errors.New("Invalid credit account")
	}
	balance, frozen, available, quota := v["balance"].(string), v["frozen"].(string), v["available"].(string), v["quota"].(string)
	expected := new(big.Int).Sub(creditUnits(balance), creditUnits(frozen))
	if creditUnits(frozen).Sign() < 0 || creditUnits(quota).Sign() < 0 || creditUnits(available).Cmp(expected) != 0 {
		return nil, errors.New("Invalid credit balance")
	}
	out := map[string]any{"id": id, "user_id": userID, "balance": balance, "frozen": frozen, "available": available, "quota": quota, "period_start_at": v["period_start_at"], "period_end_at": v["period_end_at"]}
	if hasVersion {
		out["version"] = version
	}
	return out, nil
}

// entry：单条记录格式不对只丢这一条；影响整页可信度的问题（分页、重复记录）才整页失败。
func entry(raw any) (map[string]any, error) {
	e, err := object(raw, "Invalid billing response")
	if err != nil {
		return nil, err
	}
	id, ok := identifier(e["id"])
	if !ok {
		return nil, errors.New("Invalid credit entry id")
	}
	if !isCreditAmount(e["credit_delta"]) || !isCreditAmount(e["balance_after"]) {
		return nil, fmt.Errorf("Invalid credit entry %s: amount", id)
	}
	if !isBillingTimestamp(e["occurred_at"]) {
		return nil, fmt.Errorf("Invalid credit entry %s: occurred_at", id)
	}
	entryType, ok := label(e["entry_type"])
	if !ok {
		return nil, fmt.Errorf("Invalid credit entry %s: entry_type", id)
	}
	delta := creditUnits(e["credit_delta"].(string))
	if (entryType == "charge" && delta.Sign() > 0) || (entryType == "refund" && delta.Sign() < 0) {
		return nil, fmt.Errorf("Invalid credit entry %s: credit_delta sign", id)
	}
	out := map[string]any{"id": id, "transaction_id": nil, "entry_type": entryType, "category": "other", "item_name": "", "credit_delta": e["credit_delta"], "balance_after": e["balance_after"], "mode": "", "occurred_at": e["occurred_at"]}
	if transaction, ok := identifier(e["transaction_id"]); ok {
		out["transaction_id"] = transaction
	}
	if category, ok := label(e["category"]); ok {
		out["category"] = category
	}
	if name, ok := e["item_name"].(string); ok {
		out["item_name"] = name
	}
	if mode, ok := label(e["mode"]); ok {
		out["mode"] = mode
	}
	return out, nil
}

func (c *Client) entriesPage(value any, query map[string]any) (map[string]any, error) {
	v, err := object(value, "Invalid billing response")
	if err != nil {
		return nil, err
	}
	page := int64(1)
	if n, ok := query["page"].(int64); ok {
		page = n
	}
	pageSize := int64(20)
	if n, ok := query["page_size"].(int64); ok {
		pageSize = n
	}
	total, okTotal := isSafeInteger(v["total"])
	gotPage, okPage := isSafeInteger(v["page"])
	gotSize, okSize := isSafeInteger(v["page_size"])
	items, okItems := v["items"].([]any)
	if !okTotal || total < 0 || !okPage || gotPage != page || !okSize || gotSize != pageSize || !okItems || int64(len(items)) > gotSize || int64(len(items)) > total {
		return nil, errors.New("Invalid credit entries page")
	}
	seen := map[string]bool{}
	out := []map[string]any{}
	for _, raw := range items {
		item, err := entry(raw)
		if err != nil {
			c.log("[billing] skipped credit entry: " + err.Error())
			continue
		}
		id := item["id"].(string)
		if seen[id] {
			return nil, fmt.Errorf("Invalid credit entries page: duplicate entry %s", id)
		}
		seen[id] = true
		out = append(out, item)
	}
	return map[string]any{"items": out, "total": total, "page": gotPage, "page_size": gotSize}, nil
}

func (c *Client) issue(err error, path string) string {
	var apiErr *controlplane.Error
	if !errors.As(err, &apiErr) {
		// 原因只进 runtime 日志，不带到前端；服务端返回的正文可能含内部字段
		c.log(fmt.Sprintf("[billing] invalid response from %s: %v", path, err))
		return "invalid_response"
	}
	switch apiErr.Status {
	case 401:
		return "unauthorized"
	case 403:
		return "forbidden"
	case 404, 501:
		return "unsupported"
	}
	return "unavailable"
}

// Client 是账号级只读查询。实例随 runtime/profile 销毁，凭据由既有 API 提供。
type Client struct {
	api    *controlplane.API
	userID string
	logf   func(line string)

	mu         sync.Mutex
	stopped    bool
	cache      map[string]any
	cacheAt    time.Time
	pending    chan struct{}
	result     map[string]any
	policy     map[string]any
	hasPolicy  bool
	policyAt   time.Time
	policyEtag string
}

// NewClient 建查询客户端；log 可为空。
func NewClient(api *controlplane.API, userID string, log func(line string)) *Client {
	return &Client{api: api, userID: userID, logf: log}
}

func (c *Client) log(line string) {
	if c.logf != nil {
		c.logf(line)
	}
}

// Stop 停止查询并清掉缓存。
func (c *Client) Stop() {
	c.mu.Lock()
	c.stopped = true
	c.cache = nil
	c.policy = nil
	c.hasPolicy = false
	c.mu.Unlock()
}

func (c *Client) isStopped() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stopped
}

func (c *Client) json(ctx context.Context, path string) (any, error) {
	response, err := c.api.Fetch(ctx, path, controlplane.RequestOptions{Timeout: 10 * time.Second})
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var value any
	if err := json.NewDecoder(response.Body).Decode(&value); err != nil {
		return nil, errors.New("Invalid billing response")
	}
	return value, nil
}

// readPolicy 读计费策略；读不到时旧策略不用于低积分判断，下次正常轮询即可重试，失败不影响账户查询。
func (c *Client) readPolicy(ctx context.Context) (map[string]any, bool) {
	c.mu.Lock()
	if !c.policyAt.IsZero() && time.Since(c.policyAt) < policyTTL {
		policy, has := c.policy, c.hasPolicy
		c.mu.Unlock()
		return policy, has
	}
	etag := c.policyEtag
	c.mu.Unlock()
	headers := http.Header{}
	if etag != "" {
		headers.Set("If-None-Match", etag)
	}
	response, err := c.api.Fetch(ctx, "/api/v1/settings", controlplane.RequestOptions{Timeout: 5 * time.Second, Headers: headers})
	if err != nil {
		return c.forgetPolicy()
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNotModified {
		var raw any
		if err := json.NewDecoder(response.Body).Decode(&raw); err != nil {
			return c.forgetPolicy()
		}
		root, err := object(raw, "Invalid billing response")
		if err != nil {
			return c.forgetPolicy()
		}
		settings, err := object(root["settings"], "Invalid billing response")
		if err != nil {
			return c.forgetPolicy()
		}
		var policy map[string]any
		hasPolicy := false
		if billingValue, present := settings["billing"]; present {
			billing, err := object(billingValue, "Invalid billing response")
			if err != nil {
				return c.forgetPolicy()
			}
			enabled, hasEnabled := billing["enabled"]
			if _, isBool := enabled.(bool); hasEnabled && !isBool {
				return c.forgetPolicy()
			}
			policy = map[string]any{}
			if hasEnabled {
				policy["enabled"] = enabled
			}
			// 不认识的计费方式当作未知，不连累 enabled
			if mode, ok := billing["charging_mode"].(string); ok && contains(billingModes, mode) {
				policy["charging_mode"] = mode
			}
			hasPolicy = true
		}
		c.mu.Lock()
		c.policy, c.hasPolicy = policy, hasPolicy
		c.policyEtag = response.Header.Get("ETag")
		c.mu.Unlock()
	} else {
		_, _ = io.Copy(io.Discard, response.Body)
	}
	c.mu.Lock()
	c.policyAt = time.Now()
	policy, has := c.policy, c.hasPolicy
	c.mu.Unlock()
	return policy, has
}

func (c *Client) forgetPolicy() (map[string]any, bool) {
	c.mu.Lock()
	c.policy, c.hasPolicy = nil, false
	c.policyEtag = ""
	c.policyAt = time.Time{}
	c.mu.Unlock()
	return nil, false
}

// Overview 是账户与策略的概览：{data, error}。3 秒内的结果直接复用；并发的调用共享同一次请求。
func (c *Client) Overview(ctx context.Context, refresh bool) map[string]any {
	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return map[string]any{"data": nil, "error": "unavailable"}
	}
	if c.pending != nil {
		pending := c.pending
		c.mu.Unlock()
		<-pending
		c.mu.Lock()
		result := c.result
		c.mu.Unlock()
		return result
	}
	if !refresh && c.cache != nil && time.Since(c.cacheAt) < accountTTL {
		cache := c.cache
		c.mu.Unlock()
		return map[string]any{"data": cache, "error": nil}
	}
	pending := make(chan struct{})
	c.pending = pending
	c.mu.Unlock()
	// 概览是各连接共用的：发起的那条断开了，别人等的结果不能跟着失败
	result := c.readOverview(context.WithoutCancel(ctx))
	c.mu.Lock()
	c.result = result
	c.pending = nil
	c.mu.Unlock()
	close(pending)
	return result
}

func (c *Client) readOverview(ctx context.Context) map[string]any {
	var raw any
	var fetchErr error
	var policy map[string]any
	var hasPolicy bool
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		raw, fetchErr = c.json(ctx, "/api/v1/billing/account")
	}()
	go func() {
		defer wg.Done()
		policy, hasPolicy = c.readPolicy(ctx)
	}()
	wg.Wait()
	if c.isStopped() {
		return map[string]any{"data": nil, "error": "unavailable"}
	}
	var data map[string]any
	if fetchErr == nil {
		var parsed map[string]any
		parsed, fetchErr = account(raw, c.userID)
		if fetchErr == nil {
			data = map[string]any{"account": parsed, "policy": nil, "fetchedAt": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}
			if hasPolicy {
				data["policy"] = policy
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if fetchErr != nil {
		c.cache = nil
		return map[string]any{"data": nil, "error": c.issue(fetchErr, "/api/v1/billing/account")}
	}
	c.cache = data
	c.cacheAt = time.Now()
	return map[string]any{"data": data, "error": nil}
}

// validateEntriesQuery 只保留契约里的字段：page 整数 1–100000、page_size 整数 1–100；content 不超过 200 个 UTF-8 字节；
// category、mode、entry_type 取计费枚举；from、until 是计费时间戳且 from 早于 until。
// ValidateEntriesQuery 只校验参数：没登录服务器时也要像 TS 一样先拒绝不合法的查询。
func ValidateEntriesQuery(params map[string]any) error {
	_, err := validateEntriesQuery(params)
	return err
}

// ValidateFeedback 只校验参数：没登录服务器时也要像 TS 一样先拒绝不合法的反馈。
func ValidateFeedback(params map[string]any) error {
	_, err := validateFeedback(params)
	return err
}

// parseLooseTime 接受 Date.parse 认的常见写法：带不带时区、带不带毫秒、只有日期。
func parseLooseTime(value string) (time.Time, error) {
	layouts := []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05", "2006-01-02 15:04:05.999999999", "2006-01-02 15:04:05", "2006-01-02"}
	var last error
	for _, layout := range layouts {
		if parsed, err := time.Parse(layout, strings.TrimSpace(value)); err == nil {
			return parsed, nil
		} else {
			last = err
		}
	}
	return time.Time{}, last
}

func validateEntriesQuery(params map[string]any) (map[string]any, error) {
	out := map[string]any{}
	for _, field := range []struct {
		key string
		max int64
	}{{"page", 100_000}, {"page_size", 100}} {
		value, present := params[field.key]
		if !present {
			continue
		}
		n, ok := isSafeInteger(value)
		if _, isNumber := value.(float64); !isNumber || !ok || n < 1 || n > field.max {
			return nil, jsonrpc.InvalidParams("invalid_" + field.key)
		}
		out[field.key] = n
	}
	if value, present := params["content"]; present {
		content, ok := value.(string)
		if !ok || len(content) > 200 {
			return nil, jsonrpc.InvalidParams("invalid_content")
		}
		out["content"] = content
	}
	for _, field := range []struct {
		key    string
		values []string
	}{{"category", billingCategories}, {"mode", billingModes}, {"entry_type", creditEntryTypes}} {
		value, present := params[field.key]
		if !present {
			continue
		}
		s, ok := value.(string)
		if !ok || !contains(field.values, s) {
			return nil, jsonrpc.InvalidParams("invalid_" + field.key)
		}
		out[field.key] = s
	}
	for _, key := range []string{"from", "until"} {
		value, present := params[key]
		if !present {
			continue
		}
		if !isBillingTimestamp(value) {
			return nil, jsonrpc.InvalidParams("invalid_" + key)
		}
		out[key] = value
	}
	if from, ok := parseTimestamp(out["from"]); ok {
		if until, ok := parseTimestamp(out["until"]); ok && !from.Before(until) {
			return nil, jsonrpc.InvalidParams("invalid_time_range")
		}
	}
	return out, nil
}

// Entries 是积分消费与退款记录的一页：{data, error}；参数不合法时返回 *jsonrpc.Error。
func (c *Client) Entries(ctx context.Context, params map[string]any) (map[string]any, error) {
	query, err := validateEntriesQuery(params)
	if err != nil {
		return nil, err
	}
	values := url.Values{}
	for key, value := range query {
		switch typed := value.(type) {
		case int64:
			values.Set(key, strconv.FormatInt(typed, 10))
		default:
			values.Set(key, fmt.Sprint(typed))
		}
	}
	if c.isStopped() {
		return map[string]any{"data": nil, "error": "unavailable"}, nil
	}
	raw, fetchErr := c.json(ctx, "/api/v1/billing/entries?"+values.Encode())
	var data map[string]any
	if fetchErr == nil {
		data, fetchErr = c.entriesPage(raw, query)
	}
	if fetchErr != nil {
		return map[string]any{"data": nil, "error": c.issue(fetchErr, "/api/v1/billing/entries")}, nil
	}
	if c.isStopped() {
		return map[string]any{"data": nil, "error": "unavailable"}, nil
	}
	return map[string]any{"data": data, "error": nil}, nil
}

// ---------- 反馈 ----------

const (
	feedbackPath = "/api/v1/feedback"
	// 三张 5 MiB 的图片在慢网络下远超 API 默认的 20 秒
	uploadTimeout = 120 * time.Second
	// 服务端 client_version 的字符上限
	versionMax           = 64
	feedbackContentMax   = 5000
	feedbackImagesMax    = 3
	feedbackImageBytes   = 5 * 1024 * 1024
	feedbackImagesBytes  = 15 * 1024 * 1024
	feedbackRatingMin    = 1
	feedbackRatingMax    = 5
	feedbackIdempotency  = `^[A-Za-z0-9_-]{1,128}$`
	feedbackImageDataURL = `^data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$`
)

var (
	feedbackCategories    = []string{"bug", "feature", "experience", "other"}
	feedbackIdempotencyRe = regexp.MustCompile(feedbackIdempotency)
	feedbackDataURLRe     = regexp.MustCompile(feedbackImageDataURL)
)

type feedbackImage struct {
	mimeType string
	base64   string
	byteSize int
}

// parseFeedbackImage 拆开图片 dataUrl；类型不在白名单或 base64 不完整时为 nil。字节数由 base64 长度算出，不解码。
func parseFeedbackImage(dataURL string) *feedbackImage {
	match := feedbackDataURLRe.FindStringSubmatch(dataURL)
	if match == nil {
		return nil
	}
	encoded := match[2]
	if len(encoded)%4 != 0 {
		return nil
	}
	padding := 0
	if strings.HasSuffix(encoded, "==") {
		padding = 2
	} else if strings.HasSuffix(encoded, "=") {
		padding = 1
	}
	size := len(encoded)/4*3 - padding
	if size <= 0 {
		return nil
	}
	return &feedbackImage{mimeType: match[1], base64: encoded, byteSize: size}
}

// validateFeedback 与方法表的校验一致：category 取枚举；content 不超过 5000 个码点；rating 整数 1–5；
// images 至多 3 张 data URL，单张 5 MiB、合计 15 MiB；正文去空白后与图片至少一项；idempotencyKey 匹配 ^[A-Za-z0-9_-]{1,128}$。
func validateFeedback(params map[string]any) (map[string]any, error) {
	category, ok := params["category"].(string)
	if !ok || !contains(feedbackCategories, category) {
		return nil, jsonrpc.InvalidParams("invalid_category")
	}
	out := map[string]any{"category": category}
	if value, present := params["content"]; present {
		content, ok := value.(string)
		if !ok || text.CodePointLength(content) > feedbackContentMax {
			return nil, jsonrpc.InvalidParams("invalid_content")
		}
		out["content"] = content
	}
	if value, present := params["rating"]; present {
		rating, ok := value.(float64)
		if !ok || rating != float64(int64(rating)) || rating < feedbackRatingMin || rating > feedbackRatingMax {
			return nil, jsonrpc.InvalidParams("invalid_rating")
		}
		out["rating"] = int64(rating)
	}
	if value, present := params["images"]; present {
		list, ok := value.([]any)
		if !ok {
			return nil, jsonrpc.InvalidParams("invalid_images")
		}
		images := make([]string, 0, len(list))
		for _, item := range list {
			image, ok := item.(string)
			if !ok {
				return nil, jsonrpc.InvalidParams("invalid_images")
			}
			images = append(images, image)
		}
		if len(images) > feedbackImagesMax {
			return nil, jsonrpc.InvalidParams("too_many_images")
		}
		total := 0
		for _, image := range images {
			parsed := parseFeedbackImage(image)
			if parsed == nil || parsed.byteSize > feedbackImageBytes {
				return nil, jsonrpc.InvalidParams("invalid_images")
			}
			total += parsed.byteSize
		}
		if total > feedbackImagesBytes {
			return nil, jsonrpc.InvalidParams("invalid_images")
		}
		out["images"] = images
	}
	content, _ := out["content"].(string)
	images, _ := out["images"].([]string)
	if strings.TrimSpace(content) == "" && len(images) == 0 {
		return nil, jsonrpc.InvalidParams("empty_feedback")
	}
	if value, present := params["idempotencyKey"]; present {
		key, ok := value.(string)
		if !ok || !feedbackIdempotencyRe.MatchString(key) {
			return nil, jsonrpc.InvalidParams("invalid_idempotencyKey")
		}
		out["idempotencyKey"] = key
	}
	return out, nil
}

// Feedback 以当前 runtime 身份提交反馈。版本与平台由宿主启动时给定，调用方不能指定；凭据由既有 API 提供。
type Feedback struct {
	api           *controlplane.API
	clientVersion string
	platform      string
	logf          func(line string)
	mu            sync.Mutex
	stopped       bool
}

// NewFeedback 建提交器；clientVersion 超过 64 个码点截断。
func NewFeedback(api *controlplane.API, clientVersion, platform string, log func(line string)) *Feedback {
	return &Feedback{api: api, clientVersion: text.TruncateCodePoints(clientVersion, versionMax), platform: platform, logf: log}
}

// Stop 之后的提交都按 unavailable 返回。
func (f *Feedback) Stop() {
	f.mu.Lock()
	f.stopped = true
	f.mu.Unlock()
}

func (f *Feedback) isStopped() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stopped
}

func feedbackIssue(err error, log func(string)) string {
	var apiErr *controlplane.Error
	if !errors.As(err, &apiErr) {
		// 原因只进 runtime 日志，不带到前端；服务端返回的正文可能含内部字段
		log(fmt.Sprintf("[feedback] invalid response from %s: %v", feedbackPath, err))
		return "invalid_response"
	}
	switch apiErr.Status {
	case 400, 413, 415:
		return "invalid"
	case 401:
		return "unauthorized"
	// 旧服务端没有这个接口
	case 404, 501:
		return "unsupported"
	case 409:
		return "conflict"
	}
	return "unavailable"
}

func attachment(raw any) (map[string]any, error) {
	a, err := object(raw, "Invalid feedback response")
	if err != nil {
		return nil, err
	}
	id, okID := identifier(a["id"])
	mimeType, okMime := a["mime_type"].(string)
	byteSize, okSize := isSafeInteger(a["byte_size"])
	width, okWidth := isSafeInteger(a["width"])
	height, okHeight := isSafeInteger(a["height"])
	downloadable, okDownloadable := a["downloadable"].(bool)
	if !okID || !okMime || !okSize || byteSize < 0 || !okWidth || width < 0 || !okHeight || height < 0 || !okDownloadable {
		return nil, errors.New("Invalid feedback attachment")
	}
	return map[string]any{"id": id, "mime_type": mimeType, "byte_size": byteSize, "width": width, "height": height, "downloadable": downloadable}, nil
}

// submission 只公开文档里的字段；服务端以后加的字段不透传给前端。
func submission(value any, created bool) (map[string]any, error) {
	v, err := object(value, "Invalid feedback response")
	if err != nil {
		return nil, err
	}
	id, okID := identifier(v["id"])
	createdAt, okCreated := v["created_at"].(string)
	rawAttachments, okAttachments := v["attachments"].([]any)
	if okCreated {
		_, parseErr := parseLooseTime(createdAt)
		okCreated = parseErr == nil
	}
	if !okID || !okCreated || !okAttachments {
		return nil, errors.New("Invalid feedback submission")
	}
	attachments := []map[string]any{}
	for _, raw := range rawAttachments {
		item, err := attachment(raw)
		if err != nil {
			return nil, err
		}
		attachments = append(attachments, item)
	}
	return map[string]any{"id": id, "created_at": createdAt, "attachments": attachments, "created": created}, nil
}

// multipartBody 是上传正文：服务端按同名字段 images 取全部文件；文件名不落库，只给个稳定的。
func multipartBody(request map[string]any, platform, clientVersion string) ([]byte, string, error) {
	var buffer bytes.Buffer
	writer := multipart.NewWriter(&buffer)
	fields := [][2]string{{"category", request["category"].(string)}}
	if content, ok := request["content"].(string); ok {
		fields = append(fields, [2]string{"content", content})
	}
	if rating, ok := request["rating"].(int64); ok {
		fields = append(fields, [2]string{"rating", strconv.FormatInt(rating, 10)})
	}
	fields = append(fields, [2]string{"platform", platform}, [2]string{"client_version", clientVersion})
	for _, field := range fields {
		if err := writer.WriteField(field[0], field[1]); err != nil {
			return nil, "", err
		}
	}
	images, _ := request["images"].([]string)
	for index, image := range images {
		parsed := parseFeedbackImage(image)
		decoded, err := base64.StdEncoding.DecodeString(parsed.base64)
		if err != nil {
			return nil, "", jsonrpc.InvalidParams("invalid_images")
		}
		header := textproto.MIMEHeader{}
		header.Set("Content-Disposition", fmt.Sprintf(`form-data; name="images"; filename="feedback-%d.%s"`, index+1, strings.TrimPrefix(parsed.mimeType, "image/")))
		header.Set("Content-Type", parsed.mimeType)
		part, err := writer.CreatePart(header)
		if err != nil {
			return nil, "", err
		}
		if _, err := part.Write(decoded); err != nil {
			return nil, "", err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return buffer.Bytes(), writer.FormDataContentType(), nil
}

// Submit 提交一条反馈：{data, error}；参数不合法时返回 *jsonrpc.Error。
func (f *Feedback) Submit(ctx context.Context, params map[string]any) (map[string]any, error) {
	request, err := validateFeedback(params)
	if err != nil {
		return nil, err
	}
	if f.isStopped() {
		return map[string]any{"data": nil, "error": "unavailable"}, nil
	}
	payload, contentType, err := multipartBody(request, f.platform, f.clientVersion)
	if err != nil {
		return nil, err
	}
	headers := http.Header{}
	headers.Set("Content-Type", contentType)
	if key, ok := request["idempotencyKey"].(string); ok {
		headers.Set("Idempotency-Key", key)
	}
	log := func(line string) {
		if f.logf != nil {
			f.logf(line)
		}
	}
	response, err := f.api.Fetch(ctx, feedbackPath, controlplane.RequestOptions{Method: http.MethodPost, Body: payload, Headers: headers, Timeout: uploadTimeout})
	if err != nil {
		return map[string]any{"data": nil, "error": feedbackIssue(err, log)}, nil
	}
	defer response.Body.Close()
	var raw any
	if err := json.NewDecoder(response.Body).Decode(&raw); err != nil {
		return map[string]any{"data": nil, "error": feedbackIssue(errors.New("Invalid feedback response"), log)}, nil
	}
	// 201 新建，200 是幂等键命中已有反馈
	data, err := submission(raw, response.StatusCode == http.StatusCreated)
	if err != nil {
		return map[string]any{"data": nil, "error": feedbackIssue(err, log)}, nil
	}
	if f.isStopped() {
		return map[string]any{"data": nil, "error": "unavailable"}, nil
	}
	return map[string]any{"data": data, "error": nil}, nil
}
