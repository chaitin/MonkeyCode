// [INPUT]: 依赖账号计费客户端和服务端明细筛选参数。
// [OUTPUT]: 校验类别、时间与分页，读取一页消费与退款记录。
// [POS]: billing 的明细查询入口，云电脑费用使用 environment 类别。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package billing

import (
	"context"
	"fmt"
	"net/url"
	"strconv"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

var (
	billingCategories = []string{"model", "tool", "image", "environment", "other"}
	billingModes      = []string{"local", "remote"}
	creditEntryTypes  = []string{"charge", "refund"}
)

// ValidateEntriesQuery 在登录前也校验分页、类别与时间范围。
func ValidateEntriesQuery(params map[string]any) error {
	_, err := validateEntriesQuery(params)
	return err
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
