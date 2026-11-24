/**
 * [INPUT]: 依赖模型协议、随包引擎版本、控制面 HTTP 客户端与文本脱敏。
 * [OUTPUT]: 提供模型目录查询、接入校验和最小试调用。
 * [POS]: 运行时的模型发现边界；凭据只用于当前请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package discovery 替前端直连服务商：列出可选型号，以及对某个型号发一次最小请求确认能调通；
// 另有本机 MCP 的连接探测（probe.go）。与原 TS 内核（已删除）的 packages/runtime/src/server/{model-discovery,mcp-probe}.ts 对应。
//
// renderer 受 CSP 与 CORS 限制发不出这些请求，由运行时代发；密钥只在当次请求里使用：
// 不落盘、不进日志，不跟随跳转带到别的主机，也不出现在返回的错误说明里。
package discovery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// Error 是服务商那边的失败：Reason 给界面翻译，Message 只含脱敏地址与状态码。
type Error struct {
	Reason  string
	Status  *int
	Message string
}

func (e *Error) Error() string { return e.Message }

func discoveryError(reason, message string, status ...int) *Error {
	err := &Error{Reason: reason, Message: message}
	if len(status) > 0 {
		code := status[0]
		err.Status = &code
	}
	return err
}

const (
	discoverTimeout = 20 * time.Second
	// 服务商的列表通常几十 KB；上限只防误配到别的接口时把整页正文读进内存
	maxBodyBytes = 4 * 1024 * 1024
	maxModels    = 2000
	// Anthropic 单页上限 1000，多翻几页足够覆盖任何服务商
	pageSize = 1000
	maxPages = 10
	// 试调用的超时比列型号宽：没有 token 上限时推理型号的首字节可能很慢
	testTimeout = 30 * time.Second
	// 服务商错误说明的展示长度上限
	maxMessageChars = 200
)

// Input 是校验过的接入信息。
type Input struct {
	Protocol string
	BaseURL  string
	APIKey   string
}

// TestInput 是试调用一个型号的输入。
type TestInput struct {
	Input
	ModelID string
}

// IsChatProtocol 判断是不是对话模型的接入协议。
func IsChatProtocol(protocol string) bool { return chatProtocol(protocol) }

func chatProtocol(protocol string) bool {
	for _, candidate := range models.ChatProtocols {
		if candidate == protocol {
			return true
		}
	}
	return false
}

// ValidateDiscoverInput 与规则和个人模型的 base_url 相同：只接受 http(s)、不带用户名密码；返回去掉末尾斜杠的地址。
func ValidateDiscoverInput(value map[string]any) (Input, error) {
	protocol, _ := value["protocol"].(string)
	if value == nil || !chatProtocol(protocol) {
		return Input{}, jsonrpc.InvalidParams("invalid_protocol")
	}
	rawURL := strings.TrimSpace(stringOf(value["base_url"]))
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return Input{}, jsonrpc.InvalidParams("invalid_base_url")
	}
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil {
		return Input{}, jsonrpc.InvalidParams("invalid_base_url")
	}
	apiKey, ok := value["api_key"].(string)
	if !ok || strings.TrimSpace(apiKey) == "" {
		return Input{}, jsonrpc.InvalidParams("missing_api_key")
	}
	return Input{Protocol: protocol, BaseURL: strings.TrimRight(strings.TrimSpace(rawURL), "/"), APIKey: apiKey}, nil
}

// stringOf 与 String(value) 一致：非字符串也转成文本交给后面的校验拒绝。
func stringOf(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case nil:
		return "null"
	default:
		data, _ := json.Marshal(v)
		return string(data)
	}
}

// UpstreamModelsURL 是列表地址：引擎给 OpenAI 两种协议直接在地址后拼路径，给 Anthropic 先补 /v1，这里与之一致。
func UpstreamModelsURL(protocol, baseURL string) string {
	base := strings.TrimRight(baseURL, "/")
	if protocol == "anthropic" && !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	return base + "/models"
}

func headersFor(input Input) http.Header {
	headers := http.Header{}
	headers.Set("Accept", "application/json")
	if input.Protocol == "anthropic" {
		headers.Set("x-api-key", input.APIKey)
		headers.Set("anthropic-version", "2023-06-01")
	} else {
		headers.Set("Authorization", "Bearer "+input.APIKey)
	}
	return headers
}

// 跳转一律拒绝：密钥不能跟着去别的主机
var noRedirect = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirect") }}

func positive(value any) (int64, bool) {
	f, ok := value.(float64)
	if !ok || f != float64(int64(f)) || f <= 0 || f > 9007199254740991 {
		return 0, false
	}
	return int64(f), true
}

func record(value any) map[string]any {
	object, _ := value.(map[string]any)
	return object
}

// parseModel 读一条型号：只认字符串 id。能力先看服务商自带的字段（OpenRouter、vLLM 等兼容实现常见的几种），再查引擎能力表。
func parseModel(value any, baseURL string) map[string]any {
	object := record(value)
	id, _ := object["id"].(string)
	if object == nil || strings.TrimSpace(id) == "" {
		return nil
	}
	id = strings.TrimSpace(id)
	model := map[string]any{"id": id}
	for _, key := range []string{"display_name", "name"} {
		if label, ok := object[key].(string); ok && strings.TrimSpace(label) != "" && strings.TrimSpace(label) != id {
			model["display_name"] = strings.TrimSpace(label)
			break
		}
	}
	top := record(object["top_provider"])
	architecture := record(object["architecture"])
	catalog := models.EngineModelEntry(id, baseURL)
	if context, ok := firstPositive(object["context_length"], object["context_window"], object["max_model_len"]); ok {
		model["context_window_tokens"] = context
	} else if catalog.ContextWindow != nil && *catalog.ContextWindow > 0 {
		model["context_window_tokens"] = *catalog.ContextWindow
	}
	if output, ok := firstPositive(object["max_output_tokens"], object["max_completion_tokens"], top["max_completion_tokens"]); ok {
		model["max_output_tokens"] = output
	} else if catalog.MaxOutput != nil && *catalog.MaxOutput > 0 {
		model["max_output_tokens"] = *catalog.MaxOutput
	}
	if vision, ok := object["supports_vision"].(bool); ok {
		model["supports_vision"] = vision
	} else if modalities, ok := architecture["input_modalities"].([]any); ok {
		vision := false
		for _, item := range modalities {
			if item == "image" {
				vision = true
			}
		}
		model["supports_vision"] = vision
	} else if catalog.SupportsImages != nil {
		model["supports_vision"] = *catalog.SupportsImages
	}
	return model
}

func firstPositive(values ...any) (int64, bool) {
	for _, value := range values {
		if n, ok := positive(value); ok {
			return n, true
		}
	}
	return 0, false
}

// readBody 读正文，超过上限或网络中断按分类错误报。
func readBody(response *http.Response, method, safe string) ([]byte, error) {
	tooLarge := discoveryError("upstream_invalid_response", fmt.Sprintf("%s %s: response too large", method, safe))
	if length, err := strconv.ParseInt(response.Header.Get("Content-Length"), 10, 64); err == nil && length > maxBodyBytes {
		return nil, tooLarge
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxBodyBytes+1))
	if err != nil {
		return nil, discoveryError("upstream_unreachable", fmt.Sprintf("%s %s: network request failed", method, safe))
	}
	if len(data) > maxBodyBytes {
		return nil, tooLarge
	}
	return data, nil
}

// DiscoverModels 拉取服务商的型号列表；按 id 去重并保留服务商顺序，错误只带脱敏地址与状态码。
// 输入不合法时返回 *jsonrpc.Error，服务商那边的失败返回 *Error。
func DiscoverModels(ctx context.Context, value map[string]any) ([]map[string]any, error) {
	input, err := ValidateDiscoverInput(value)
	if err != nil {
		return nil, err
	}
	return Discover(ctx, input)
}

// Discover 用校验过的输入列型号。
func Discover(ctx context.Context, input Input) ([]map[string]any, error) {
	endpoint := UpstreamModelsURL(input.Protocol, input.BaseURL)
	headers := headersFor(input)
	seen := map[string]bool{}
	out := []map[string]any{}
	after := ""
	for page := 0; page < maxPages; page++ {
		target, err := url.Parse(endpoint)
		if err != nil {
			return nil, discoveryError("upstream_unreachable", "GET "+controlplane.DiagnosticURL(endpoint)+": network request failed")
		}
		if input.Protocol == "anthropic" {
			query := target.Query()
			query.Set("limit", strconv.Itoa(pageSize))
			if after != "" {
				query.Set("after_id", after)
			}
			target.RawQuery = query.Encode()
		}
		safe := controlplane.DiagnosticURL(target.String())
		response, err := send(ctx, http.MethodGet, target.String(), headers, nil, discoverTimeout)
		if err != nil {
			return nil, discoveryError("upstream_unreachable", "GET "+safe+": network request failed")
		}
		status := response.StatusCode
		switch {
		case status == 401 || status == 403:
			response.Body.Close()
			return nil, discoveryError("upstream_unauthorized", fmt.Sprintf("GET %s: HTTP %d", safe, status), status)
		case status == 404 || status == 405:
			response.Body.Close()
			return nil, discoveryError("upstream_models_unsupported", fmt.Sprintf("GET %s: HTTP %d", safe, status), status)
		case status < 200 || status >= 300:
			response.Body.Close()
			return nil, discoveryError("upstream_error", fmt.Sprintf("GET %s: HTTP %d", safe, status), status)
		}
		data, err := readBody(response, "GET", safe)
		response.Body.Close()
		if err != nil {
			return nil, err
		}
		var body any
		if err := json.Unmarshal(data, &body); err != nil {
			return nil, discoveryError("upstream_invalid_response", "GET "+safe+": response is not JSON")
		}
		var list []any
		switch typed := body.(type) {
		case []any:
			list = typed
		case map[string]any:
			list, _ = typed["data"].([]any)
		}
		if list == nil {
			return nil, discoveryError("upstream_invalid_response", "GET "+safe+": no model list in response")
		}
		for _, item := range list {
			model := parseModel(item, input.BaseURL)
			if model != nil && !seen[model["id"].(string)] {
				seen[model["id"].(string)] = true
				out = append(out, model)
			}
			if len(out) >= maxModels {
				return out, nil
			}
		}
		// 只有 Anthropic 分页；last_id 缺失或没变就停，防止服务端实现有误时原地打转
		object := record(body)
		last, _ := object["last_id"].(string)
		if input.Protocol != "anthropic" || object == nil || object["has_more"] != true || last == "" || last == after {
			break
		}
		after = last
	}
	return out, nil
}

func send(ctx context.Context, method, target string, headers http.Header, body []byte, timeout time.Duration) (*http.Response, error) {
	bounded, cancel := context.WithTimeout(ctx, timeout)
	var reader io.Reader
	if body != nil {
		reader = strings.NewReader(string(body))
	}
	request, err := http.NewRequestWithContext(bounded, method, target, reader)
	if err != nil {
		cancel()
		return nil, err
	}
	request.Header = headers.Clone()
	response, err := noRedirect.Do(request)
	if err != nil {
		cancel()
		return nil, err
	}
	response.Body = &cancelOnClose{ReadCloser: response.Body, cancel: cancel}
	return response, nil
}

type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelOnClose) Close() error {
	err := c.ReadCloser.Close()
	c.cancel()
	return err
}

// UpstreamRequestURL 是调用地址：与引擎各 Provider 的拼法一致。
func UpstreamRequestURL(protocol, baseURL string) string {
	base := strings.TrimRight(baseURL, "/")
	if protocol == "anthropic" {
		if !strings.HasSuffix(base, "/v1") {
			base += "/v1"
		}
		return base + "/messages"
	}
	if protocol == "openai_responses" {
		return base + "/responses"
	}
	return base + "/chat/completions"
}

// testBody 是最小请求体：一个字的提示加尽量小的输出上限。capped 为假时去掉上限参数重试。
func testBody(protocol, model string, capped bool) map[string]any {
	switch protocol {
	case "anthropic":
		return map[string]any{"model": model, "max_tokens": 1, "messages": []map[string]any{{"role": "user", "content": "ping"}}}
	case "openai_responses":
		body := map[string]any{"model": model, "input": "ping"}
		if capped {
			body["max_output_tokens"] = 16
		}
		return body
	default:
		body := map[string]any{"model": model, "messages": []map[string]any{{"role": "user", "content": "ping"}}}
		if capped {
			body["max_tokens"] = 1
		}
		return body
	}
}

// redact：密钥绝不出现在回给界面的文字里；服务商偶尔会回显请求内容。
func redact(value, apiKey string) string {
	if apiKey == "" {
		return value
	}
	return strings.ReplaceAll(value, apiKey, "***")
}

// providerMessage 从服务商的错误体里取一句可读说明；取不到就用状态码那一行。
func providerMessage(body any, fallback, apiKey string) string {
	var pick func(value any) (string, bool)
	pick = func(value any) (string, bool) {
		if s, ok := value.(string); ok && strings.TrimSpace(s) != "" {
			return s, true
		}
		object := record(value)
		if object == nil {
			return "", false
		}
		for _, key := range []string{"message", "error", "detail"} {
			if found, ok := pick(object[key]); ok {
				return found, true
			}
		}
		return "", false
	}
	found, ok := pick(body)
	if !ok {
		found = fallback
	}
	message := text.CollapseWhitespace(redact(found, apiKey))
	if text.CodePointLength(message) > maxMessageChars {
		return text.TruncateCodePoints(message, maxMessageChars) + "…"
	}
	return message
}

var testReasons = map[int]string{400: "upstream_request_rejected", 401: "upstream_unauthorized", 403: "upstream_unauthorized", 404: "upstream_model_not_found", 422: "upstream_request_rejected", 429: "upstream_rate_limited"}

// TestModelRequest 校验输入后对一个型号发一次最小请求；输入不合法时返回 *jsonrpc.Error（含 missing_model_id）。
func TestModelRequest(ctx context.Context, value map[string]any) (map[string]any, error) {
	input, err := ValidateDiscoverInput(value)
	if err != nil {
		return nil, err
	}
	modelID, ok := value["model_id"].(string)
	if !ok || strings.TrimSpace(modelID) == "" {
		return nil, jsonrpc.InvalidParams("missing_model_id")
	}
	return TestModel(ctx, TestInput{Input: input, ModelID: strings.TrimSpace(modelID)}), nil
}

// TestModel 对一个型号发一次最小请求。调不通返回 ok:false 加分类原因，不报错；
// 参数不被接受时（如推理型号不认 token 上限）去掉上限重试一次。
func TestModel(ctx context.Context, input TestInput) map[string]any {
	target := UpstreamRequestURL(input.Protocol, input.BaseURL)
	safe := controlplane.DiagnosticURL(target)
	headers := headersFor(input.Input)
	headers.Set("User-Agent", "ohmyagent "+models.BundledEngineVersion())
	headers.Set("Content-Type", "application/json")
	failure := func(reason, message string) map[string]any {
		return map[string]any{"ok": false, "reason": reason, "message": message}
	}
	for _, capped := range []bool{true, false} {
		payload, _ := json.Marshal(testBody(input.Protocol, input.ModelID, capped))
		response, err := send(ctx, http.MethodPost, target, headers, payload, testTimeout)
		if err != nil {
			return failure("upstream_unreachable", "POST "+safe+": network request failed")
		}
		ok := response.StatusCode >= 200 && response.StatusCode < 300
		var body any
		data, readErr := readBody(response, "POST", safe)
		response.Body.Close()
		if readErr == nil && strings.TrimSpace(string(data)) != "" {
			if err := json.Unmarshal(data, &body); err != nil && ok {
				// 成功响应读不成 JSON 才算问题；错误响应的正文本来就可能是 HTML
				return failure("upstream_invalid_response", "POST "+safe+": response is not JSON")
			}
		} else if readErr != nil && ok {
			return failure("upstream_invalid_response", "POST "+safe+": response is not JSON")
		}
		if ok {
			result := map[string]any{"ok": true}
			if echoed, ok := record(body)["model"].(string); ok && echoed != "" {
				result["model"] = echoed
			}
			return result
		}
		status := fmt.Sprintf("POST %s: HTTP %d", safe, response.StatusCode)
		// 上限参数不被接受时只重试一次，其余状态码直接返回
		if capped && (response.StatusCode == 400 || response.StatusCode == 422) && input.Protocol != "anthropic" {
			continue
		}
		reason, known := testReasons[response.StatusCode]
		if !known {
			if response.StatusCode >= 500 {
				reason = "upstream_unavailable"
			} else {
				reason = "upstream_error"
			}
		}
		return failure(reason, providerMessage(body, status, input.APIKey))
	}
	return failure("upstream_error", "POST "+safe+": request was not accepted")
}
