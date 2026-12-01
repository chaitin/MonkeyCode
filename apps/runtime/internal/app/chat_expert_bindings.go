package app

import (
	"context"
	"fmt"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type expertBindings struct {
	Rules    []string `json:"rules"`
	Books    []string `json:"knowledge_bases"`
	Required []string `json:"required_connectors"`
	Optional []string `json:"optional_connectors"`
	Model    string   `json:"default_model"`
}

func expertRefs(label string) map[string]any {
	return map[string]any{"type": "array", "description": label + "，使用准确名称或编号，不猜测编号", "maxItems": 100, "uniqueItems": true, "items": map[string]any{"type": "string"}}
}

type expertChoices map[string]string // 账号资源编号 → 展示名称

func (choices expertChoices) resolve(kind, ref string) (string, string, error) {
	ref = strings.TrimSpace(ref)
	if name, ok := choices[ref]; ref != "" && ok {
		return ref, name, nil
	}
	var id string
	for key, name := range choices {
		if ref != "" && name == ref {
			if id != "" {
				return "", "", fmt.Errorf("%s「%s」有重名，请指定编号", kind, ref)
			}
			id = key
		}
	}
	if id == "" {
		return "", "", fmt.Errorf("找不到可用的%s「%s」", kind, ref)
	}
	return id, choices[id], nil
}

func (a *App) expertBook(ctx context.Context, ref string) (string, string, error) {
	choices := expertChoices{}
	add := func(row map[string]any) {
		id, _ := row["id"].(string)
		name, _ := row["name"].(string)
		if id != "" && name != "" && row["enabled"] == true {
			choices[id] = name
		}
	}
	if id, err := store.ResourceID(ref); err == nil {
		v, err := a.resourceClient.Knowledge(ctx, "get", map[string]any{"id": id})
		if err != nil {
			return "", "", err
		}
		add(v.(*controlplane.ResourceDetail).Resource)
		ref = id
	} else {
		v, err := a.resourceClient.Knowledge(ctx, "list", map[string]any{"owner": "all", "q": ref, "page": float64(1), "page_size": float64(100)})
		if err != nil {
			return "", "", err
		}
		page := v.(map[string]any)
		rows := page["knowledge_bases"].([]any)
		if page["total_count"].(float64) > float64(len(rows)) {
			return "", "", fmt.Errorf("匹配的知识库过多，请指定知识库编号")
		}
		for _, row := range rows {
			add(row.(map[string]any))
		}
	}
	return choices.resolve("知识库", ref)
}

func (a *App) bindChatExpertResources(ctx context.Context, b expertBindings, input map[string]any, preview *strings.Builder) error {
	if len(b.Rules)+len(b.Books)+len(b.Required)+len(b.Optional) > 100 {
		return fmt.Errorf("一次最多关联 100 项资源")
	}
	rules, connectors, models := expertChoices{}, expertChoices{}, expertChoices{}
	if len(b.Rules) > 0 {
		for _, r := range a.resources.ServerRules() {
			rules[r.ID] = r.Name
		}
	}
	if len(b.Required)+len(b.Optional) > 0 {
		for _, r := range a.resources.Connectors() {
			id, _ := r["id"].(string)
			name, _ := r["name"].(string)
			if id != "" && id != store.KnowledgeBaseConnectorID && name != "" {
				connectors[id] = name
			}
		}
	}
	if b.Model != "" {
		for _, m := range a.models.ChatModels() {
			if m.Ready {
				models[m.ID] = m.DisplayName
			}
		}
		id, name, err := models.resolve("模型", b.Model)
		if err != nil {
			return err
		}
		input["default_model_id"] = id
		fmt.Fprintf(preview, "\n默认模型：%s（%s）", name, id)
	}
	seen := map[string]bool{}
	for _, group := range []struct {
		label, field string
		refs         []string
		choices      expertChoices
		required     bool
	}{
		{"规则", "rule_ids", b.Rules, rules, false}, {"知识库", "knowledge_base_ids", b.Books, nil, false}, {"必需连接器", "connectors", b.Required, connectors, true}, {"可选连接器", "connectors", b.Optional, connectors, false},
	} {
		for _, ref := range group.refs {
			if strings.TrimSpace(ref) == "" {
				return fmt.Errorf("%s名称不能为空", group.label)
			}
			var id, name string
			var err error
			if group.choices == nil {
				id, name, err = a.expertBook(ctx, strings.TrimSpace(ref))
			} else {
				id, name, err = group.choices.resolve(group.label, ref)
			}
			if err != nil {
				return err
			}
			key := group.field + "/" + id
			if seen[key] {
				return fmt.Errorf("重复关联%s「%s」", group.label, name)
			}
			seen[key] = true
			var val any = id
			if group.field == "connectors" {
				val = map[string]any{"connector_id": id, "required": group.required}
			}
			list, _ := input[group.field].([]any)
			input[group.field] = append(list, val)
			fmt.Fprintf(preview, "\n%s：%s（%s）", group.label, name, id)
		}
	}
	return nil
}
