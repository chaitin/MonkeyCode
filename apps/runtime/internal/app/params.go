package app

import (
	"encoding/json"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

// 参数校验，与 packages/protocol/src/methods.ts 的 shape() 规则一致：
// 参数省略或为 null 时按 {} 处理；不是对象时以 params_object_required 拒绝；
// 必填字段缺失：missing_<字段>；类型不对：invalid_<字段>；未列出的字段原样透传。

type params map[string]any

func parseParams(raw json.RawMessage) (params, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return params{}, nil
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, jsonrpc.InvalidParams("params_object_required")
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, jsonrpc.InvalidParams("params_object_required")
	}
	return params(object), nil
}

func (p params) requireString(key string) (string, error) {
	value, present := p[key]
	if !present || value == nil {
		return "", jsonrpc.InvalidParams("missing_" + key)
	}
	s, ok := value.(string)
	if !ok {
		return "", jsonrpc.InvalidParams("invalid_" + key)
	}
	return s, nil
}

func (p params) optionalString(key string) (*string, error) {
	value, present := p[key]
	if !present || value == nil {
		return nil, nil
	}
	s, ok := value.(string)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_" + key)
	}
	return &s, nil
}

func (p params) optionalNumber(key string) (*float64, error) {
	value, present := p[key]
	if !present || value == nil {
		return nil, nil
	}
	n, ok := value.(float64)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_" + key)
	}
	return &n, nil
}
