// [INPUT]: 资源 HTTP 客户端及服务端公开清单。
// [OUTPUT]: 提供技能和专家只读预览、依赖投影与本地化字段。
// [POS]: 控制面资源预览边界；验证使用者可见清单，不读取所有者编辑详情。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// SkillManifest 是技能的公开清单。
func (c *ResourceClient) SkillManifest(ctx context.Context, id string) (map[string]any, error) {
	path, err := endpoint("skill", id)
	if err != nil {
		return nil, err
	}
	var raw any
	if err := c.api.Request(ctx, path+"/manifest", http.MethodGet, nil, &raw); err != nil {
		return nil, err
	}
	manifest, _ := raw.(map[string]any)
	_, hasName := manifest["name"].(string)
	_, hasDescription := manifest["description"].(string)
	_, hasContent := manifest["content"].(string)
	_, hasRevision := safeInteger(manifest["revision"])
	if manifest == nil || !hasName || !hasDescription || !hasContent || !hasRevision {
		return nil, errors.New("Invalid skill manifest")
	}
	return manifest, nil
}

func namedItem(value any) (map[string]any, bool) {
	item, ok := isRecord(value)
	if !ok {
		return nil, false
	}
	_, hasID := item["id"].(string)
	_, hasName := item["name"].(string)
	return item, hasID && hasName
}

func stringList(value any) ([]string, bool) {
	list, ok := value.([]any)
	if !ok {
		return nil, false
	}
	out := []string{}
	for _, item := range list {
		text, isString := item.(string)
		if !isString {
			return nil, false
		}
		out = append(out, text)
	}
	return out, true
}

// ExpertDetails 是专家的公开清单；这个公开接口检查使用权限，不像编辑接口只给所有者。
func (c *ResourceClient) ExpertDetails(ctx context.Context, id string) (map[string]any, error) {
	resourceID, err := store.ResourceID(id)
	if err != nil {
		return nil, err
	}
	path, err := endpoint("expert", resourceID)
	if err != nil {
		return nil, err
	}
	response, err := c.api.Fetch(ctx, path+"/manifest", RequestOptions{Timeout: 20 * time.Second})
	if err != nil {
		return nil, err
	}
	var manifest map[string]any
	if err := readJSONBody(response, &manifest); err != nil {
		return nil, errors.New("Invalid expert manifest")
	}
	invalid := errors.New("Invalid expert manifest")
	prompt, hasPrompt := manifest["prompt"].(string)
	version, hasVersion := manifest["version"].(string)
	available, hasAvailable := manifest["available"].(bool)
	if manifest == nil || manifest["expert_id"] != resourceID || !hasPrompt || !hasVersion || !hasAvailable {
		return nil, invalid
	}
	if value, present := manifest["name"]; present {
		if _, isString := value.(string); !isString {
			return nil, invalid
		}
	}
	if value, present := manifest["default_model_id"]; present && value != nil {
		if _, isString := value.(string); !isString {
			return nil, invalid
		}
	}
	rules, ok := manifest["rules"].([]any)
	if !ok {
		return nil, invalid
	}
	outRules := []map[string]any{}
	for _, raw := range rules {
		rule, named := namedItem(raw)
		content, hasContent := rule["content"].(string)
		required, hasRequired := rule["required"].(bool)
		if !named || !hasContent || !hasRequired {
			return nil, invalid
		}
		outRules = append(outRules, withLocalized(map[string]any{"id": rule["id"], "name": rule["name"], "content": content, "required": required}, rule))
	}
	skills, ok := manifest["skills"].([]any)
	if !ok {
		return nil, invalid
	}
	outSkills := []map[string]any{}
	for _, raw := range skills {
		skill, named := namedItem(raw)
		if !named {
			return nil, invalid
		}
		description := ""
		if value, present := skill["description"]; present && value != nil {
			text, isString := value.(string)
			if !isString {
				return nil, invalid
			}
			description = text
		}
		// description 与 required 在契约里是可选的，缺省按空说明、非必需处理
		item := withLocalized(map[string]any{"id": skill["id"], "name": skill["name"], "description": description}, skill)
		if command, ok := skill["command_name"].(string); ok {
			item["command_name"] = command
		}
		if invokable, ok := skill["invokable"].(bool); ok {
			item["invokable"] = invokable
		}
		outSkills = append(outSkills, item)
	}
	connectors, ok := manifest["connectors"].([]any)
	if !ok {
		return nil, invalid
	}
	outConnectors := []map[string]any{}
	for _, raw := range connectors {
		connector, named := namedItem(raw)
		if !named {
			return nil, invalid
		}
		required := false
		if value, present := connector["required"]; present && value != nil {
			flag, isBool := value.(bool)
			if !isBool {
				return nil, invalid
			}
			required = flag
		}
		allow, deny := []string{}, []string{}
		if value, present := connector["tool_allowlist"]; present && value != nil {
			list, isList := stringList(value)
			if !isList {
				return nil, invalid
			}
			allow = list
		}
		if value, present := connector["tool_denylist"]; present && value != nil {
			list, isList := stringList(value)
			if !isList {
				return nil, invalid
			}
			deny = list
		}
		outConnectors = append(outConnectors, withLocalized(map[string]any{"id": connector["id"], "name": connector["name"], "required": required, "tool_allowlist": allow, "tool_denylist": deny}, connector))
	}
	issues, ok := manifest["issues"].([]any)
	if !ok {
		return nil, invalid
	}
	outIssues := []map[string]any{}
	for _, raw := range issues {
		issue, isRecord := isRecord(raw)
		code, hasCode := issue["code"].(string)
		blocking, hasBlocking := issue["blocking"].(bool)
		if !isRecord || !hasCode || !hasBlocking {
			return nil, invalid
		}
		item := map[string]any{"code": code, "blocking": blocking}
		if value, present := issue["connector_id"]; present {
			connectorID, isString := value.(string)
			if !isString {
				return nil, invalid
			}
			item["connector_id"] = connectorID
		}
		outIssues = append(outIssues, item)
	}
	out := withLocalized(map[string]any{"expert_id": resourceID, "prompt": prompt, "version": version, "available": available, "rules": outRules, "skills": outSkills, "connectors": outConnectors, "issues": outIssues}, manifest)
	if name, present := manifest["name"]; present {
		out["name"] = name
	}
	if model, present := manifest["default_model_id"]; present {
		out["default_model_id"] = model
	}
	if value := manifest["knowledge_base_ids"]; value != nil {
		ids, ok := stringList(value)
		if !ok {
			return nil, invalid
		}
		out["knowledge_base_ids"] = ids
	}
	return out, nil
}

// withLocalized 把原始条目里可用的多语言文本带进投影；展示字段格式不对只丢自身，不让整份清单失效。
func withLocalized(out map[string]any, raw map[string]any) map[string]any {
	for _, key := range []string{"name_i18n", "description_i18n"} {
		if clean := SanitizeLocalized(raw[key]); clean != nil {
			out[key] = clean
		}
	}
	return out
}
