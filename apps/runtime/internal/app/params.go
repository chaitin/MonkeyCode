// [INPUT]: 依赖协议方法字段规则、JSON 参数和引擎选项类型。
// [OUTPUT]: 提供保留字段存在性的参数解析与逐字段类型校验。
// [POS]: ACP 路由的输入边界；业务语义仍由具体方法校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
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

func (p params) optionalBool(key string) (*bool, error) {
	value, present := p[key]
	if !present || value == nil {
		return nil, nil
	}
	b, ok := value.(bool)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_" + key)
	}
	return &b, nil
}

func (p params) requireObject(key string) (map[string]any, error) {
	value, present := p[key]
	if !present || value == nil {
		return nil, jsonrpc.InvalidParams("missing_" + key)
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_" + key)
	}
	return object, nil
}

func (p params) requireStrings(key string) ([]string, error) {
	value, present := p[key]
	if !present || value == nil {
		return nil, jsonrpc.InvalidParams("missing_" + key)
	}
	list, ok := value.([]any)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_" + key)
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		s, ok := item.(string)
		if !ok {
			return nil, jsonrpc.InvalidParams("invalid_" + key)
		}
		out = append(out, s)
	}
	return out, nil
}

func (p params) requireEnum(key string, values ...string) (string, error) {
	value, present := p[key]
	if present {
		if s, ok := value.(string); ok {
			for _, candidate := range values {
				if candidate == s {
					return s, nil
				}
			}
		}
	}
	return "", jsonrpc.InvalidParams("invalid_" + key)
}

// thinkingOf 解析 { enabled: boolean, effort?: string }；nullable 时 null 表示用模型默认。
func (p params) optionalThinking(key string, nullable bool) (*engine.Thinking, bool, error) {
	value, present := p[key]
	if !present {
		return nil, false, nil
	}
	if value == nil {
		if nullable {
			return nil, true, nil
		}
		return nil, true, jsonrpc.InvalidParams("invalid_" + key)
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, true, jsonrpc.InvalidParams("invalid_" + key)
	}
	enabled, ok := object["enabled"].(bool)
	if !ok {
		return nil, true, jsonrpc.InvalidParams("invalid_" + key)
	}
	thinking := &engine.Thinking{Enabled: enabled}
	if effort, present := object["effort"]; present && effort != nil {
		s, ok := effort.(string)
		if !ok {
			return nil, true, jsonrpc.InvalidParams("invalid_" + key)
		}
		thinking.Effort = s
	}
	return thinking, true, nil
}

func (p params) requireThinking(key string, nullable bool) (*engine.Thinking, bool, error) {
	if _, present := p[key]; !present {
		return nil, false, jsonrpc.InvalidParams("missing_" + key)
	}
	return p.optionalThinking(key, nullable)
}

// fieldRule 是方法表里一个参数字段的规则。
type fieldRule struct {
	Key      string
	Type     string
	Enum     []string
	Optional bool
	Nullable bool
}

func matchesKind(kind string, value any) bool {
	switch kind {
	case "string":
		_, ok := value.(string)
		return ok
	case "number":
		_, ok := value.(float64)
		return ok
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "object":
		_, ok := value.(map[string]any)
		return ok
	case "array":
		_, ok := value.([]any)
		return ok
	case "string[]":
		list, ok := value.([]any)
		if !ok {
			return false
		}
		for _, item := range list {
			if _, ok := item.(string); !ok {
				return false
			}
		}
		return true
	case "thinking":
		object, ok := value.(map[string]any)
		if !ok {
			return false
		}
		if _, ok := object["enabled"].(bool); !ok {
			return false
		}
		if effort, present := object["effort"]; present && effort != nil {
			if _, ok := effort.(string); !ok {
				return false
			}
		}
		return true
	}
	return false
}

// validateShape 按方法表逐字段校验：枚举缺失或不在枚举里 invalid_<字段>；必填缺失 missing_<字段>；类型不对 invalid_<字段>。
func validateShape(method string, p params) error {
	rules, ok := methodFields[method]
	if !ok {
		return nil
	}
	for _, rule := range rules {
		value, present := p[rule.Key]
		if rule.Enum != nil {
			s, isString := value.(string)
			if !present || !isString {
				return jsonrpc.InvalidParams("invalid_" + rule.Key)
			}
			found := false
			for _, candidate := range rule.Enum {
				if candidate == s {
					found = true
				}
			}
			if !found {
				return jsonrpc.InvalidParams("invalid_" + rule.Key)
			}
			continue
		}
		if !present {
			if rule.Optional {
				continue
			}
			return jsonrpc.InvalidParams("missing_" + rule.Key)
		}
		if value == nil {
			if rule.Nullable {
				continue
			}
			return jsonrpc.InvalidParams("invalid_" + rule.Key)
		}
		if !matchesKind(rule.Type, value) {
			return jsonrpc.InvalidParams("invalid_" + rule.Key)
		}
	}
	return nil
}
