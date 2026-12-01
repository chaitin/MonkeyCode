// [INPUT]: 依赖服务端 tools/list JSON、会话选库、连接器工具开关与图片路径参数适配。
// [OUTPUT]: 从顶层 kb_id/kb_ids schema 生成范围规则；图片引用与原件导入改为 source_path，记录上游上传预算与选模契约，保留目录分页及其他元数据。
// [POS]: policy.go 的工具发现边界；列表、标签、创建库和两种文件上传采用已核对的独立规则。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"slices"
	"strconv"
)

var errCatalog = errors.New("无效的知识库工具目录")

func (p *toolPolicy) catalogResponse(response *http.Response) error {
	generation, catalog := response.Request.Context().Value(catalogRequestKey{}).(uint64)
	if !catalog || response.StatusCode != http.StatusOK {
		return nil
	}
	media, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return errCatalog
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil {
		return err
	}
	var envelope map[string]json.RawMessage
	if json.Unmarshal(body, &envelope) != nil || envelope == nil {
		return errCatalog
	}
	if _, failed := envelope["error"]; !failed {
		var result map[string]json.RawMessage
		var tools []json.RawMessage
		if json.Unmarshal(envelope["result"], &result) != nil || json.Unmarshal(result["tools"], &tools) != nil || tools == nil {
			return errCatalog
		}
		selected := []json.RawMessage{}
		rules, seen := map[string]toolRule{}, map[string]bool{}
		for _, raw := range tools {
			var tool map[string]json.RawMessage
			var name string
			if json.Unmarshal(raw, &tool) != nil || json.Unmarshal(tool["name"], &name) != nil || name == "" || seen[name] {
				return errCatalog
			}
			seen[name] = true
			if !p.enabled(name) {
				continue
			}
			rule, ok := p.toolRule(name, tool)
			if !ok {
				continue
			}
			data, err := json.Marshal(tool)
			if err != nil {
				return err
			}
			selected = append(selected, data)
			rules[name] = rule
		}
		result["tools"], _ = json.Marshal(selected)
		envelope["result"], _ = json.Marshal(result)
		body, err = json.Marshal(envelope)
		if err != nil {
			return err
		}
		p.mu.Lock()
		if generation != p.generation {
			p.mu.Unlock()
			return errCatalog
		}
		for name := range seen {
			delete(p.rules, name)
		}
		for name, rule := range rules {
			p.rules[name] = rule
		}
		p.mu.Unlock()
	}
	response.Body = io.NopCloser(bytes.NewReader(body))
	response.ContentLength = int64(len(body))
	response.Header.Set("Content-Length", strconv.Itoa(len(body)))
	response.Header.Del("ETag")
	response.Header.Del("Content-MD5")
	return nil
}

func (p *toolPolicy) toolRule(name string, tool map[string]json.RawMessage) (toolRule, bool) {
	var note string
	switch name {
	case "kb_list":
		note = "本会话仅列出已选中的知识库；依赖已启用的 kb_get。"
	case "kb_list_tags":
		note = "本会话仅列出已选知识库使用的标签；依赖已启用的 kb_get。"
	case "kb_create":
		note = "新建库须由用户手动选入本会话后才能继续访问。"
	}
	if note != "" {
		var description string
		_ = json.Unmarshal(tool["description"], &description)
		tool["description"], _ = json.Marshal(description + " " + note)
		return toolRule{}, true
	}
	var schema map[string]json.RawMessage
	var properties map[string]json.RawMessage
	var required []string
	if json.Unmarshal(tool["inputSchema"], &schema) != nil || json.Unmarshal(schema["properties"], &properties) != nil {
		return toolRule{}, false
	}
	if raw := schema["required"]; len(raw) != 0 && json.Unmarshal(raw, &required) != nil {
		return toolRule{}, false
	}
	rule := toolRule{}
	for _, field := range []string{"kb_id", "kb_ids"} {
		raw, exists := properties[field]
		if !exists {
			continue
		}
		var property map[string]json.RawMessage
		if json.Unmarshal(raw, &property) != nil || property == nil {
			return toolRule{}, false
		}
		if field == "kb_id" {
			if !slices.Contains(required, field) || !p.narrowID(property) {
				return toolRule{}, false
			}
			rule.single = true
		} else {
			var kind string
			var items map[string]json.RawMessage
			if json.Unmarshal(property["type"], &kind) != nil || kind != "array" || json.Unmarshal(property["items"], &items) != nil || !p.narrowID(items) {
				return toolRule{}, false
			}
			property["items"], _ = json.Marshal(items)
			rule.multiple = true
		}
		properties[field], _ = json.Marshal(property)
	}
	if !rule.single && !rule.multiple {
		return toolRule{}, false
	}
	if name == imageUploadTool || name == fileImportTool {
		// 旧目录可能省略上限；显式零只允许不带文件的调用。
		localLimit := base64.StdEncoding.EncodedLen(maxUploadBytes)
		data := struct {
			MaxLength *int `json:"maxLength"`
		}{MaxLength: &localLimit}
		if json.Unmarshal(properties["data_base64"], &data) != nil || data.MaxLength == nil || *data.MaxLength < 0 {
			return toolRule{}, false
		}
		rule.maxEncodedUpload = *data.MaxLength
	}
	if name == imageUploadTool && (!rule.single || rule.multiple || !imageUploadSchema(tool, schema, properties, required)) {
		return toolRule{}, false
	}
	if name == fileImportTool {
		_, rule.legacyImageModel = properties["model_id"]
		if !rule.single || rule.multiple || !fileImportSchema(tool, schema, properties, required) {
			return toolRule{}, false
		}
	}
	schema["properties"], _ = json.Marshal(properties)
	tool["inputSchema"], _ = json.Marshal(schema)
	return rule, true
}

func (p *toolPolicy) narrowID(property map[string]json.RawMessage) bool {
	var kind string
	if json.Unmarshal(property["type"], &kind) != nil || kind != "string" {
		return false
	}
	ids := p.ids
	if raw, exists := property["enum"]; exists {
		var allowed []string
		if json.Unmarshal(raw, &allowed) != nil {
			return false
		}
		ids = []string{}
		for _, id := range p.ids {
			if slices.Contains(allowed, id) {
				ids = append(ids, id)
			}
		}
	}
	if len(ids) == 0 {
		return false
	}
	property["enum"], _ = json.Marshal(ids)
	return true
}
