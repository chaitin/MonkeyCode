// 写盘前校验普通 v2 流程；与固定引擎的清单字段和终点约定保持一致。
package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
)

type draftFlowStep struct {
	ID, Description, Instructions string
	WritePolicy                   string `json:"write_policy"`
	Skills                        []string
	AllowAdditionalSkills         bool                  `json:"allow_additional_skills"`
	IgnoredSkillReceipts          []string              `json:"ignored_skill_receipts"`
	ToolLimits                    map[string]int        `json:"tool_limits"`
	ToolPrerequisites             map[string][][]string `json:"tool_prerequisites"`
	OutcomePrerequisites          map[string][][]string `json:"outcome_prerequisites"`
	UnavailableTarget             string                `json:"unavailable_target"`
	Transitions                   struct {
		Manual map[string]string
		Tools  []struct{ Tool, Field, Equals, Target string }
	}
}

// Go 会忽略结构字段名的大小写，也会合并重复对象；流程卡的 JSON 解析不会。
// 分支名、工具名、策略名等由用户定义的映射键不受大小写限制。
func checkFlowKeys(dec *json.Decoder, dynamic bool) error {
	token, err := dec.Token()
	if err != nil {
		return err
	}
	switch token {
	case json.Delim('['):
		for dec.More() {
			if err := checkFlowKeys(dec, false); err != nil {
				return err
			}
		}
	case json.Delim('{'):
		seen := map[string]bool{}
		for dec.More() {
			raw, err := dec.Token()
			if err != nil {
				return err
			}
			key := raw.(string)
			if seen[key] {
				return fmt.Errorf("流程字段 %q 重复", key)
			}
			seen[key] = true
			if !dynamic && strings.ToLower(key) != key {
				return fmt.Errorf("流程字段 %q 应使用小写", key)
			}
			names := false
			if !dynamic {
				switch key {
				case "write_policies", "manual", "tool_limits", "tool_prerequisites", "outcome_prerequisites":
					names = true
				}
			}
			if err := checkFlowKeys(dec, names); err != nil {
				return err
			}
		}
	default:
		return nil
	}
	_, err = dec.Token()
	return err
}
func checkWorkflow(flow string) error {
	var doc struct {
		Version int
		Routes  []struct {
			ID, Description string
			Steps           []draftFlowStep
		}
		Policies map[string]*struct {
			AllowWritePaths   []string `json:"allow_write_paths"`
			BlockTools        []string `json:"block_tools"`
			AllowToolPrefixes []string `json:"allow_tool_prefixes"`
			AllowTools        []string `json:"allow_tools"`
			Product           bool     `json:"product"`
		} `json:"write_policies"`
	}
	if len(flow) > draftBudget {
		return errors.New("流程文件过大")
	}
	dec := json.NewDecoder(strings.NewReader(flow))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&doc); err != nil {
		return fmt.Errorf("流程格式错误：%w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return errors.New("流程末尾有多余内容")
	}
	if err := checkFlowKeys(json.NewDecoder(strings.NewReader(flow)), false); err != nil {
		return err
	}
	if doc.Version != 2 || len(doc.Routes) == 0 || len(doc.Policies) == 0 {
		return errors.New("v2 流程必须包含路线和写入策略")
	}
	for key, p := range doc.Policies {
		if strings.TrimSpace(key) == "" || p == nil {
			return errors.New("写入策略无效")
		}
		for _, v := range p.AllowWritePaths {
			if filepath.IsAbs(v) || strings.Contains(filepath.ToSlash(v), "../") {
				return fmt.Errorf("策略 %q 包含无效路径 %q", key, v)
			}
		}
	}
	routes := map[string]bool{}
	for _, r := range doc.Routes {
		if strings.TrimSpace(r.ID) == "" || routes[r.ID] || strings.TrimSpace(r.Description) == "" || len(r.Steps) == 0 {
			return fmt.Errorf("路线 %q 编号重复或缺少编号、描述、步骤", r.ID)
		}
		routes[r.ID] = true
		steps := map[string]draftFlowStep{}
		for _, s := range r.Steps {
			if _, ok := steps[s.ID]; ok || strings.TrimSpace(s.ID) == "" {
				return fmt.Errorf("路线 %q 的步骤编号 %q 为空或重复", r.ID, s.ID)
			}
			steps[s.ID] = s
		}
		for _, s := range r.Steps {
			if err := s.validate(steps, doc.Policies[s.WritePolicy] != nil); err != nil {
				return fmt.Errorf("路线 %q 步骤 %q：%w", r.ID, s.ID, err)
			}
		}
		// 普通业务分支可回退，仅工具不可用时自动跳转的链不能成环。
		checked := map[string]bool{}
		for _, s := range r.Steps {
			walk := map[string]bool{}
			for id := s.ID; id != "" && id != "completed" && id != "cancelled" && !checked[id]; id = steps[id].UnavailableTarget {
				if walk[id] {
					return fmt.Errorf("路线 %q 的不可用分支在 %q 成环", r.ID, id)
				}
				walk[id] = true
			}
			for id := range walk {
				checked[id] = true
			}
		}
	}
	return nil
}
func (s draftFlowStep) validate(steps map[string]draftFlowStep, knownPolicy bool) error {
	if !knownPolicy || strings.TrimSpace(s.Description) == "" || strings.TrimSpace(s.Instructions) == "" {
		return errors.New("需要描述、指令和已定义的写入策略")
	}
	for _, skill := range s.Skills {
		if strings.TrimSpace(skill) == "" {
			return errors.New("引用技能不能为空")
		}
	}
	for tool, limit := range s.ToolLimits {
		if strings.TrimSpace(tool) == "" || limit < 1 {
			return fmt.Errorf("工具 %q 的限制无效", tool)
		}
	}
	target := func(label, id string) error {
		if _, ok := steps[id]; !ok && id != "completed" && id != "cancelled" {
			return fmt.Errorf("分支 %q 指向不存在的步骤 %q", label, id)
		}
		return nil
	}
	tr := s.Transitions
	if len(tr.Manual)+len(tr.Tools) == 0 {
		return errors.New("至少需要一个分支")
	}
	for label, id := range tr.Manual {
		if strings.TrimSpace(label) == "" {
			return errors.New("分支名称不能为空")
		}
		if err := target(label, id); err != nil {
			return err
		}
	}
	for _, v := range tr.Tools {
		if v.Tool == "" || v.Field == "" || v.Equals == "" {
			return errors.New("工具分支缺少工具、字段或匹配值")
		}
		if err := target(v.Tool+"."+v.Field, v.Target); err != nil {
			return err
		}
	}
	if id := s.UnavailableTarget; id != "" {
		if len(tr.Tools) == 0 {
			return errors.New("不可用分支必须对应一个工具分支")
		}
		if err := target("工具不可用", id); err != nil {
			return err
		}
	}
	for name := range s.OutcomePrerequisites {
		if tr.Manual[name] == "" {
			return fmt.Errorf("前置条件引用了不存在的分支 %q", name)
		}
	}
	for _, requirements := range []map[string][][]string{s.ToolPrerequisites, s.OutcomePrerequisites} {
		for k, alts := range requirements {
			if strings.TrimSpace(k) == "" || len(alts) == 0 {
				return errors.New("前置条件为空")
			}
			for _, seq := range alts {
				if len(seq) == 0 {
					return errors.New("前置条件为空")
				}
				for _, fact := range seq {
					if strings.TrimSpace(fact) == "" {
						return errors.New("前置条件为空")
					}
					if ref, ok := strings.CutPrefix(fact, "outcome:"); ok {
						id, outcome, _ := strings.Cut(ref, ":")
						if steps[id].Transitions.Manual[outcome] == "" {
							return fmt.Errorf("前置条件引用了不存在的分支 %q", fact)
						}
					}
				}
			}
		}
	}
	return nil
}
