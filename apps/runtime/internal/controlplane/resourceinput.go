// [INPUT]: 资源 JSON 字段、标识格式与头像输入校验。
// [OUTPUT]: 校验资源写入字段；规则正文必须非空白并原样转发，连接器可省略布尔字段 skip_tls_verify。
// [POS]: 控制面资源输入边界；保存和专家导入共用，不发出网络请求。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"errors"
	"net/url"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

var resourceFields = map[string][]string{
	"rule":      {"name", "content"},
	"skill":     {"name", "description", "content", "tag_ids"},
	"connector": {"name", "description", "url", "skip_tls_verify", "authorization_mode", "authorization_method", "oauth_config", "oauth_client_secret"},
	"expert":    {"name", "description", "prompt", "default_model_id", "rule_ids", "skill_ids", "knowledge_base_ids", "connectors", "avatar"},
}

func httpURL(value any) error {
	raw, ok := value.(string)
	if !ok {
		return errors.New("Invalid connection URL")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return errors.New("Invalid URL")
	}
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil {
		return errors.New("Invalid connection URL")
	}
	return nil
}

func isRecord(value any) (map[string]any, bool) {
	object, ok := value.(map[string]any)
	return object, ok
}

func uniqueIDs(values []any) ([]string, error) {
	seen := map[string]bool{}
	out := []string{}
	for _, value := range values {
		raw, _ := value.(string)
		id, err := store.ResourceID(raw)
		if err != nil {
			return nil, err
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

func inputFor(kind string, input any, creating bool) (map[string]any, error) {
	source, ok := isRecord(input)
	name, hasName := source["name"].(string)
	if !ok || !hasName || text.Trim(name) == "" || len([]rune(text.Trim(name))) > 200 {
		return nil, errors.New("Resource name must be 1–200 characters")
	}
	body := map[string]any{"name": text.Trim(name)}
	for _, field := range resourceFields[kind] {
		if field == "name" {
			continue
		}
		if value, present := source[field]; present && value != nil {
			body[field] = value
		} else if present && value == nil {
			body[field] = nil
		}
	}
	for _, field := range []string{"description", "content", "prompt", "oauth_client_secret"} {
		if value, present := body[field]; present {
			if _, isString := value.(string); !isString {
				return nil, errors.New("Invalid resource content")
			}
		}
	}
	if kind == "rule" {
		content, _ := body["content"].(string)
		if strings.TrimSpace(content) == "" {
			return nil, errors.New("Rule content is required")
		}
	}
	if kind == "expert" {
		if avatar, present := body["avatar"]; present {
			if err := validateExpertAvatar(avatar); err != nil {
				return nil, err
			}
		}
		prompt, hasPrompt := body["prompt"]
		if creating || hasPrompt {
			instructions, isString := prompt.(string)
			if !isString || text.Trim(instructions) == "" {
				return nil, errors.New("Expert instructions are required")
			}
		}
		if value, present := body["default_model_id"]; present {
			if value != nil {
				raw, _ := value.(string)
				id, err := store.ResourceID(raw)
				if err != nil {
					return nil, err
				}
				body["default_model_id"] = id
			}
		}
		for _, field := range []string{"rule_ids", "skill_ids", "knowledge_base_ids"} {
			value, present := body[field]
			if !present {
				continue
			}
			list, isList := value.([]any)
			if !isList {
				return nil, errors.New("Invalid expert dependencies")
			}
			ids, err := uniqueIDs(list)
			if err != nil {
				return nil, err
			}
			body[field] = ids
		}
		if value, present := body["connectors"]; present {
			list, isList := value.([]any)
			if !isList {
				return nil, errors.New("Invalid expert tool services")
			}
			seen := map[string]bool{}
			connectors := []map[string]any{}
			for _, item := range list {
				record, isRecord := isRecord(item)
				if !isRecord {
					return nil, errors.New("Invalid expert tool service")
				}
				raw, _ := record["connector_id"].(string)
				connectorID, err := store.ResourceID(raw)
				if err != nil {
					return nil, err
				}
				if seen[connectorID] {
					return nil, errors.New("Duplicate expert tool service")
				}
				seen[connectorID] = true
				binding := map[string]any{"connector_id": connectorID}
				if required, present := record["required"]; present {
					flag, isBool := required.(bool)
					if !isBool {
						return nil, errors.New("Invalid expert tool requirement")
					}
					binding["required"] = flag
				}
				for _, field := range []string{"tool_allowlist", "tool_denylist"} {
					names, present := record[field]
					if !present {
						continue
					}
					items, isList := names.([]any)
					if !isList {
						return nil, errors.New("Invalid expert tool filter")
					}
					unique := []string{}
					seenNames := map[string]bool{}
					for _, entry := range items {
						text, isString := entry.(string)
						if !isString {
							return nil, errors.New("Invalid expert tool filter")
						}
						if seenNames[text] {
							continue
						}
						seenNames[text] = true
						unique = append(unique, text)
					}
					binding[field] = unique
				}
				connectors = append(connectors, binding)
			}
			body["connectors"] = connectors
		}
	}
	if kind == "expert" {
		if prompt, ok := body["prompt"].(string); ok {
			role, routes, err := expertflow.Split(prompt)
			if err != nil {
				return nil, err
			}
			if len(routes) > 0 {
				if err := expertflow.CheckReachable(routes); err != nil {
					return nil, err
				}
				if strings.TrimSpace(role) == "" {
					return nil, errors.New("专家角色设定不能为空")
				}
				if ids, ok := body["skill_ids"].([]string); ok || creating {
					bound := map[string]string{}
					for _, id := range ids {
						bound[id] = id
					}
					if err = expertflow.Bind(routes, bound); err != nil {
						return nil, err
					}
				}
			}
		}
	}
	if value, present := body["tag_ids"]; present {
		list, isList := value.([]any)
		if !isList {
			return nil, errors.New("Invalid skill tags")
		}
		ids, err := uniqueIDs(list)
		if err != nil {
			return nil, err
		}
		body["tag_ids"] = ids
	}
	if kind == "connector" {
		if value, present := body["skip_tls_verify"]; present {
			if _, ok := value.(bool); !ok {
				return nil, errors.New("skip_tls_verify must be a boolean")
			}
		}
		if _, present := body["url"]; creating || present {
			if err := httpURL(body["url"]); err != nil {
				return nil, err
			}
		}
		if mode, present := body["authorization_mode"]; creating || present {
			text, _ := mode.(string)
			if text != "none" && text != "independent" {
				return nil, errors.New("Invalid authorization mode")
			}
		}
		if method, present := body["authorization_method"]; present {
			if method != nil {
				text, _ := method.(string)
				if text != "http_header" && text != "oauth" {
					return nil, errors.New("Invalid authorization method")
				}
			}
		}
		if config, present := body["oauth_config"]; present {
			if _, isRecord := isRecord(config); !isRecord {
				return nil, errors.New("Invalid OAuth configuration")
			}
		}
	}
	return body, nil
}
