/**
 * [INPUT]: 依赖 HTTP、OAuth 令牌提供器、可选前置条件信号与 JSON。
 * [OUTPUT]: 提供可取消等待的控制面请求、账号恢复状态和安全错误；网络失败记录类型、系统错误码与耗时，AfterReady 等待设备证明，Stop 同时取消认证与请求，响应体保持独立生命周期。传输层可报告当前请求已读取的正文字节。 分页目录合并时保留读取期间保存的行，并过滤已确认删除的编号。
 * [POS]: 控制面传输入口。执行目录按原始行数校验分页，向调用方仅发布已有生效内容的资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package controlplane 是对控制面（MonkeyAI 服务端）的 HTTP 客户端：OAuth access token 做鉴权，
// 目录按页拉取并带 ETag 缓存。模型调用的网关鉴权不在这里。
package controlplane

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// Error 是控制面请求的失败：Status 0 表示网络层失败。
// Detail 是服务端 message 的净化摘要或网络失败的固定诊断字段；默认用于日志，技能上传也用作明确拒绝的界面原因。
// Body 只有在请求显式要求时才有值：净化并截断后的响应正文，同样只写日志。
type Error struct {
	Status     int
	Message    string
	Code       string
	Detail     string
	Body       string
	AckedTurn  *int64
	StateSeq   *int64
	RetryAfter time.Duration
}

// responseError 只保留恢复字段，服务端消息净化后只留作日志摘要，不透传任意 references。
// captureBody 为真时才额外留下正文摘要：多数控制面请求的失败正文已经由 Code/Detail 覆盖，
// 只有签发 token 这类"服务端只说配置缺失"的接口需要看到原始字段。
func responseError(response *http.Response, message string, captureBody bool) *Error {
	e := &Error{Status: response.StatusCode, Message: message}
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	if captureBody && len(raw) > 0 {
		e.Body = logBody(raw)
	}
	var body struct {
		Error struct {
			Code       string          `json:"code"`
			Message    string          `json:"message"`
			References json.RawMessage `json:"references"`
		} `json:"error"`
	}
	if json.NewDecoder(bytes.NewReader(raw)).Decode(&body) == nil {
		if len(body.Error.Code) <= 80 && strings.IndexFunc(body.Error.Code, func(r rune) bool { return r != '_' && (r < 'a' || r > 'z') }) < 0 {
			e.Code = body.Error.Code
		}
		e.Detail = logDetail(body.Error.Message)
		var refs struct {
			AckedTurn *int64 `json:"acked_turn"`
			StateSeq  *int64 `json:"state_seq"`
		}
		// 分享拒绝可返回逐项数组；上报恢复字段只接受对象。
		if len(body.Error.References) > 0 && body.Error.References[0] == '{' {
			_ = json.Unmarshal(body.Error.References, &refs)
		}
		if e.Status == http.StatusForbidden && e.Code == "member_resource_denied" {
			e.Message = e.Code
		}
		if n := refs.AckedTurn; n != nil && *n >= 0 {
			e.AckedTurn = n
		}
		if n := refs.StateSeq; n != nil && *n >= 0 {
			e.StateSeq = n
		}
	}
	if n, err := strconv.ParseInt(response.Header.Get("Retry-After"), 10, 32); err == nil && n > 0 {
		e.RetryAfter = time.Duration(n) * time.Second
	} else if at, err := http.ParseTime(response.Header.Get("Retry-After")); err == nil && at.After(time.Now()) {
		e.RetryAfter = time.Until(at)
	}
	return e
}

func (e *Error) Error() string { return e.Message }

const logDetailLimit = 200

// logBody 把失败正文压成一行可打印文本并截断，用于诊断"服务端到底回了什么"。
func logBody(raw []byte) string {
	const limit = 512
	fields := strings.FieldsFunc(string(raw), func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
	detail := strings.Join(fields, " ")
	if runes := []rune(detail); len(runes) > limit {
		return string(runes[:limit]) + "…"
	}
	return detail
}

// logDetail 把服务端消息压成一行可打印文本并截到 200 字，日志里能看到拒绝原因又不会被撑爆。
func logDetail(message string) string {
	fields := strings.FieldsFunc(message, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
	detail := strings.Join(fields, " ")
	if runes := []rune(detail); len(runes) > logDetailLimit {
		detail = string(runes[:logDetailLimit]) + "…"
	}
	return detail
}

// logFailure 写一行失败日志：HTTP 失败带状态码和服务端摘要，网络失败带固定诊断字段；不含 token、查询参数和请求体。
func (a *API) logFailure(failure *Error) {
	if a.Log == nil {
		return
	}
	line := failure.Message
	if failure.Code != "" {
		line += " " + failure.Code
	}
	if failure.Detail != "" {
		line += ": " + failure.Detail
	}
	a.Log("control plane: " + line)
}

// IsStatus 判断错误是否是给定状态码的控制面错误。
func IsStatus(err error, status int) bool {
	var apiErr *Error
	return errors.As(err, &apiErr) && apiErr.Status == status
}

// DiagnosticURL 只展示地址与路径，不包含用户名、密码或查询参数里的凭证。
func DiagnosticURL(value string) string {
	parsed, err := url.Parse(value)
	if err != nil {
		return value
	}
	parsed.User = nil
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed.String()
}

// API 是一台服务器的客户端。
type API struct {
	ServerURL string
	token     func(ctx context.Context) (string, error)
	client    *http.Client
	ctx       context.Context
	cancel    context.CancelFunc
	ready     <-chan struct{}
	// Rejected 在服务端以 401 拒掉 token 时调用：给出一把新的就用它把请求重发一次，给不出就把 401 报给调用方
	Rejected func(ctx context.Context, token string) (string, error)
	// Log 收每个失败请求的一行摘要；为空则不记
	Log func(string)

	account *accountState
	// OnAccountChanged 在恢复动作变化时通知订阅者重读；须在 AfterReady 和首个请求前设置。
	OnAccountChanged func()
}

// New 建客户端；token 每次请求时取（会在到期前续期）。
func New(serverURL string, token func(ctx context.Context) (string, error)) *API {
	ctx, cancel := context.WithCancel(context.Background())
	return &API{ServerURL: serverURL, account: &accountState{}, token: token, client: &http.Client{}, ctx: ctx, cancel: cancel}
}

// Stop 取消所有在途请求。
func (a *API) Stop() { a.cancel() }

// AfterReady 共享传输与关闭信号，业务请求等待前置条件；原客户端仍可完成前置握手与撤销。
// 必须在并发使用前设置；等待不占 HTTP 超时预算，但受调用方取消和 Stop 控制。
func (a *API) AfterReady(ready <-chan struct{}) *API {
	copy := *a
	copy.ready = ready
	return &copy
}

// RequestOptions 是 Fetch 的可选项。
type RequestOptions struct {
	Method  string
	Body    []byte
	Headers http.Header
	Timeout time.Duration
	// Accept 缺省为 application/json；读头像等二进制时显式给出
	Accept     string
	NoRedirect bool
	// CaptureErrorBody 让非 2xx 的响应正文进 Error.Body（净化后只用于日志）。默认关闭，
	// 因为多数接口的失败正文已由 Code/Detail 摘要覆盖，没必要把原始正文带进日志。
	CaptureErrorBody bool
	// retried：401 之后换 token 重发过一次，不再重发
	retried bool
	// 记录本次 HTTP 发送已读取的正文字节。401 换令牌重发时从零开始。
	onBodyRead func(int64)
}

type progressBody struct {
	io.ReadCloser
	sent   int64
	report func(int64)
}

func (b *progressBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if n > 0 {
		b.sent += int64(n)
		b.report(b.sent)
	}
	return n, err
}

// tokenFailure 不把续期的网络、服务端故障当成未登录；取消仍由调用方处理，底层错误不进入界面或日志。
func (a *API) tokenFailure(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	failure := &Error{Status: 0, Code: "token_refresh_failed", Message: "暂时无法刷新登录状态，请检查网络或稍后重试"}
	a.logFailure(failure)
	return failure
}

// Fetch 发一个请求；非 2xx（304 除外）按 Error 返回，正文不进错误信息。
func (a *API) Fetch(ctx context.Context, path string, options RequestOptions) (*http.Response, error) {
	sequence := a.account.started.Add(1)
	response, err := a.fetch(ctx, path, options)
	if ctx.Err() == nil && a.ctx.Err() == nil {
		a.observeAccount(sequence, err)
	}
	return response, err
}

func (a *API) fetch(ctx context.Context, path string, options RequestOptions) (*http.Response, error) {
	if a.ready != nil {
		if err := a.ctx.Err(); err != nil {
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-a.ctx.Done():
			return nil, a.ctx.Err()
		case <-a.ready:
		}
	}
	method := strings.ToUpper(options.Method)
	if method == "" {
		method = http.MethodGet
	}
	target := strings.TrimRight(a.ServerURL, "/") + path
	safe := DiagnosticURL(target)
	// 单次 Fetch 的耗时包含令牌获取；不能将 elapsed_ms 当作纯服务端响应时间。
	started := time.Now()
	networkFailure := func(cause error) error {
		if cause == nil {
			cause = ctx.Err()
			if cause == nil {
				cause = a.ctx.Err()
			}
		}
		return a.networkFailure(fmt.Sprintf("%s %s: network request failed", method, safe), cause, started)
	}
	if ctx.Err() != nil || a.ctx.Err() != nil {
		return nil, networkFailure(nil)
	}
	parent := ctx
	// 认证独立绑定 Stop；不能用请求 context，401 关闭正文后仍需恢复认证，
	// 也不能把认证 context 传给 HTTP，否则 Fetch 返回时会提前取消响应体。
	authCtx, cancelAuth := context.WithCancel(parent)
	stopAuth := context.AfterFunc(a.ctx, cancelAuth)
	defer func() { stopAuth(); cancelAuth() }()
	token, err := a.token(authCtx)
	if ctx.Err() != nil || a.ctx.Err() != nil {
		return nil, networkFailure(nil)
	}
	if err != nil {
		return nil, a.tokenFailure(err)
	}
	if token == "" {
		return nil, &Error{Status: 401, Message: "需要重新登录"}
	}
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return nil, errors.New("Invalid API path")
	}
	timeout := options.Timeout
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	// 超时与 Stop 覆盖整个请求，包括之后读正文的那段：正文读完（Close）才撤掉
	ctx, cancel := context.WithTimeout(ctx, timeout)
	stop := context.AfterFunc(a.ctx, cancel)
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { stop(); cancel() }) }
	var body io.Reader
	if options.Body != nil {
		body = bytes.NewReader(options.Body)
	}
	request, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		release()
		return nil, err
	}
	if options.onBodyRead != nil && request.Body != nil {
		options.onBodyRead(0)
		request.Body = &progressBody{ReadCloser: request.Body, report: options.onBodyRead}
	}
	for key, values := range options.Headers {
		for _, value := range values {
			request.Header.Add(key, value)
		}
	}
	request.Header.Set("Authorization", "Bearer "+token)
	accept := options.Accept
	if accept == "" {
		accept = "application/json"
	}
	request.Header.Set("Accept", accept)
	if options.Body != nil && request.Header.Get("Content-Type") == "" {
		request.Header.Set("Content-Type", "application/json")
	}
	client := a.client
	if options.NoRedirect {
		copy := *client
		copy.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		client = &copy
	}
	markWriteAttempt(ctx, method)
	response, err := client.Do(request)
	if err != nil {
		release()
		return nil, networkFailure(err)
	}
	if response.StatusCode == http.StatusUnauthorized && a.Rejected != nil && !options.retried {
		// 服务端不认这把 token：重新登录换过、或被服务端撤销。让身份保管换一把（看文件、续期），换到了就重发一次
		response.Body.Close()
		release()
		if parent.Err() != nil || a.ctx.Err() != nil {
			return nil, networkFailure(parent.Err())
		}
		next, err := a.Rejected(authCtx, token)
		if parent.Err() != nil || a.ctx.Err() != nil {
			return nil, networkFailure(parent.Err())
		}
		if err != nil {
			return nil, a.tokenFailure(err)
		}
		if next != "" && next != token {
			options.retried = true
			return a.fetch(parent, path, options)
		}
		failure := &Error{Status: response.StatusCode, Message: fmt.Sprintf("%s %s: HTTP %d", method, safe, response.StatusCode)}
		a.logFailure(failure)
		return nil, failure
	}
	if (response.StatusCode < 200 || response.StatusCode >= 300) && response.StatusCode != http.StatusNotModified {
		failure := responseError(response, fmt.Sprintf("%s %s: HTTP %d", method, safe, response.StatusCode), options.CaptureErrorBody)
		response.Body.Close()
		release()
		a.logFailure(failure)
		return nil, failure
	}
	response.Body = &releasingBody{ReadCloser: response.Body, release: release}
	return response, nil
}

// releasingBody 在正文关闭时才撤销请求的超时上下文。
type releasingBody struct {
	io.ReadCloser
	release func()
}

func (b *releasingBody) Close() error {
	err := b.ReadCloser.Close()
	b.release()
	return err
}

// Request 发 JSON 请求并解析 JSON 应答；204 时 out 不动。
func (a *API) Request(ctx context.Context, path, method string, body any, out any) error {
	var encoded []byte
	if body != nil {
		var err error
		if encoded, err = json.Marshal(body); err != nil {
			return err
		}
	}
	response, err := a.Fetch(ctx, path, RequestOptions{Method: method, Body: encoded})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNoContent || out == nil {
		_, _ = io.Copy(io.Discard, response.Body)
		return nil
	}
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

// Document 是一份带版本的目录文档。
type Document = map[string]any

// page 是服务端原样返回的一页（未经校验），分页一致性按它的行数核对。
type page struct {
	value Document
	etag  string
}

// Catalog 是按页拉取的目录；ETag 与正文一起驻留内存，冷启动始终获取完整正文。
type Catalog struct {
	mu           sync.Mutex
	Value        Document
	FetchedAt    string
	deletedIDs   map[string]bool
	saveRevision uint64
	pages        map[int]page
	etag         string
}

// Validate 校验并归一化一份目录文档（含 version 与 key 对应的数组）。
type Validate func(value Document) (Document, error)

func effectiveCatalogRows(rows []any) []any {
	kept := make([]any, 0, len(rows))
	for _, row := range rows {
		item, _ := row.(map[string]any)
		if item["has_effective_content"] != false {
			kept = append(kept, row)
		}
	}
	return kept
}

// RefreshList 拉取整个目录（可能分页），校验通过后原子发布；返回版本是否变化。
// 分页一致性只核对服务端原始行数；validate 可能跳过不认识的行（例如新类型的模型），
// 所以它只在所有页合并之后跑一次，跳过的行不会被当成"目录在分页期间变了"。
func (c *Catalog) RefreshList(ctx context.Context, api *API, path, key string, validate Validate) (bool, error) {
	c.mu.Lock()
	previousPages := c.pages
	before := c.Value
	saveRevision := c.saveRevision
	c.mu.Unlock()
	pending := map[int]page{}
	read := func(number int) (Document, error) {
		separator := "?"
		if strings.Contains(path, "?") {
			separator = "&"
		}
		headers := http.Header{}
		cached, hasCached := previousPages[number]
		if hasCached && cached.etag != "" {
			headers.Set("If-None-Match", cached.etag)
		}
		response, err := api.Fetch(ctx, fmt.Sprintf("%s%spage=%d&page_size=100", path, separator, number), RequestOptions{Headers: headers})
		if err != nil {
			return nil, err
		}
		defer response.Body.Close()
		var entry page
		if response.StatusCode == http.StatusNotModified {
			if !hasCached {
				return nil, errors.New("Catalog page has no cached response")
			}
			entry = cached
		} else {
			data, err := io.ReadAll(response.Body)
			if err != nil {
				return nil, err
			}
			var raw Document
			if err := json.Unmarshal(data, &raw); err != nil {
				return nil, fmt.Errorf("Invalid catalog document: %w", err)
			}
			entry = page{value: raw, etag: response.Header.Get("ETag")}
		}
		if _, ok := entry.value[key].([]any); !ok {
			return nil, errors.New("Invalid catalog collection")
		}
		pending[number] = entry
		return entry.value, nil
	}
	first, err := read(1)
	if err != nil {
		return false, err
	}
	_, hasTotal := first["total_count"]
	_, hasPage := first["page"]
	_, hasSize := first["page_size"]
	paged := hasTotal || hasPage || hasSize
	var items []any
	if paged {
		total, totalOK := integer(first["total_count"])
		size, sizeOK := integer(first["page_size"])
		pageNumber, pageOK := integer(first["page"])
		if !totalOK || total < 0 || !sizeOK || size < 1 || size > 100 || !pageOK || pageNumber != 1 {
			return false, errors.New("Invalid catalog pagination")
		}
		if size != 100 {
			return false, errors.New("Unexpected catalog page size")
		}
		count := (total + size - 1) / size
		if count < 1 {
			count = 1
		}
		if count > 10000 {
			return false, errors.New("Catalog exceeds supported size")
		}
		// 第一页结构就不对的（缺版本、缺网关），不必再把后面的页都拉一遍；结果不用，合并后仍会完整校验一次
		if count > 1 {
			probe := maps.Clone(first)
			probe[key] = effectiveCatalogRows(first[key].([]any))
			if _, err := validate(probe); err != nil {
				return false, err
			}
		}
		for number := 2; number <= count; number++ {
			if _, err := read(number); err != nil {
				return false, err
			}
		}
		ids := map[string]bool{}
		for number := 1; number <= count; number++ {
			value := pending[number].value
			rows, _ := value[key].([]any)
			pageValue, _ := integer(value["page"])
			pageSize, _ := integer(value["page_size"])
			pageTotal, _ := integer(value["total_count"])
			expected := size
			if remaining := total - (number-1)*size; remaining < expected {
				expected = remaining
			}
			if pageValue != number || pageSize != size || pageTotal != total || len(rows) != expected {
				return false, errors.New("Catalog changed during pagination; retry refresh")
			}
			for _, row := range rows {
				object, _ := row.(map[string]any)
				id, _ := object["id"].(string)
				if object == nil || id == "" || ids[id] {
					return false, errors.New("Invalid or duplicate catalog identity")
				}
				ids[id] = true
				items = append(items, row)
			}
		}
	} else {
		items, _ = first[key].([]any)
	}
	var version string
	if paged {
		var versions []string
		for number := 1; number <= len(pending); number++ {
			v, _ := pending[number].value["version"].(string)
			versions = append(versions, v)
		}
		encoded, _ := json.Marshal(versions)
		sum := sha256.Sum256(encoded)
		version = "sha256:" + hex.EncodeToString(sum[:])
	} else {
		version, _ = first["version"].(string)
	}
	document := Document{}
	for k, v := range first {
		if k == "total_count" || k == "page" || k == "page_size" {
			continue
		}
		document[k] = v
	}
	document[key] = effectiveCatalogRows(items)
	document["version"] = version
	value, err := validate(document)
	if err != nil {
		return false, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	previousVersion, _ := c.Value["version"].(string)
	changed := c.Value == nil || previousVersion != version
	c.pages = pending
	if saveRevision != c.saveRevision {
		value = mergeSavedRows(key, before, c.Value, value)
	}
	c.Value = c.withoutDeleted(key, value, true)
	c.FetchedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	return changed, nil
}

// Seed 是冷启动种子：用上次成功拉取的正文垫底，服务端暂时不可达时不至于变成"什么都不知道"。
// 不带 ETag，所以下一次刷新照样是完整 GET；拉到就被覆盖，只在失败时才留着用。
func (c *Catalog) Seed(value Document) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.Value == nil {
		c.Value = value
	}
}

// Refresh 拉取一份单文档目录（带 ETag 协商）；返回内容是否变化。
func (c *Catalog) Refresh(ctx context.Context, api *API, path string, validate Validate) (bool, error) {
	c.mu.Lock()
	headers := http.Header{}
	if c.Value != nil && c.etag != "" {
		headers.Set("If-None-Match", c.etag)
	}
	c.mu.Unlock()
	response, err := api.Fetch(ctx, path, RequestOptions{Headers: headers})
	if err != nil {
		return false, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotModified {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.Value == nil {
			return false, fmt.Errorf("%s: 304 without a cached response", path)
		}
		c.FetchedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		return false, nil
	}
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return false, err
	}
	var raw Document
	if err := json.Unmarshal(data, &raw); err != nil {
		return false, fmt.Errorf("Invalid catalog document: %w", err)
	}
	next, err := validate(raw)
	if err != nil {
		return false, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	previous, _ := json.Marshal(c.Value)
	current, _ := json.Marshal(next)
	changed := c.Value == nil || string(previous) != string(current)
	c.Value = next
	c.etag = response.Header.Get("ETag")
	c.FetchedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	return changed, nil
}

// LastFetched 是最近一次成功拉取的时刻（ISO），没拉过为空。
func (c *Catalog) LastFetched() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.FetchedAt
}

// Current 返回当前目录（可能为 nil）。
func (c *Catalog) Current() Document {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.Value
}

func integer(value any) (int, bool) {
	f, ok := value.(float64)
	if !ok || f != float64(int(f)) {
		return 0, false
	}
	return int(f), true
}
