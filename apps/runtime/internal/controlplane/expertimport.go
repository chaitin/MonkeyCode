// [INPUT]: 依赖 store 已整体预检的专家包、头像能力、ResourceClient 和 API 生命周期。
// [OUTPUT]: 先核对头像再顺序创建技能、规则及带头像的专家；保留部分结果与头像拒绝原因，408 回执按未知处理。
// [POS]: 专家导入编排；不覆盖、回滚或重试整个包。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type ExpertImportResource struct {
	Name string `json:"name"`
	ID   string `json:"id"`
}

type ExpertImportResult struct {
	Expert         *ResourceDetail        `json:"expert,omitempty"`
	Skills         []ExpertImportResource `json:"skills"`
	Rules          []ExpertImportResource `json:"rules"`
	Error          string                 `json:"error,omitempty"`
	FailedResource string                 `json:"failedResource,omitempty"`
	OutcomeUnknown bool                   `json:"outcomeUnknown,omitempty"`
}

// ImportExpert 只接收已整体预检的包。输入校验失败返回 error；能力拒绝与执行失败返回 result、nil，
// 已确认创建的资源保留在 result 中，调用方不得把整个包自动重试。
func (c *ResourceClient) ImportExpert(ctx context.Context, pkg *store.ExpertPackage, connectors map[string]string) (*ExpertImportResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := c.api.ctx.Err(); err != nil {
		return nil, err
	}
	if pkg == nil {
		return nil, errors.New("Expert package is required")
	}
	bindings := []any{}
	seenSlugs, seenIDs := map[string]bool{}, map[string]bool{}
	for _, slug := range pkg.Connectors {
		id, err := store.ResourceID(connectors[slug])
		if slug == "" || seenSlugs[slug] || err != nil || seenIDs[id] {
			return nil, errors.New("Invalid expert connector mapping")
		}
		seenSlugs[slug], seenIDs[id] = true, true
		bindings = append(bindings, map[string]any{"connector_id": id, "required": true})
	}
	if len(connectors) != len(seenSlugs) {
		return nil, errors.New("Unexpected expert connector mapping")
	}
	expert := map[string]any{
		"name": pkg.Name, "description": pkg.Description, "prompt": pkg.Prompt,
		"default_model_id": nil, "skill_ids": []any{}, "rule_ids": []any{}, "connectors": bindings,
	}
	if pkg.Avatar != "" {
		expert["avatar"] = pkg.Avatar
	}
	if _, err := inputFor("expert", expert, true); err != nil {
		return nil, err
	}
	type step struct {
		kind, name string
		input      map[string]any
		data       []byte
	}
	steps := []step{}
	for _, skill := range pkg.Skills {
		if _, err := inputFor("skill", map[string]any{"name": skill.Name, "description": skill.Description}, true); err != nil {
			return nil, err
		}
		if len(skill.Package) == 0 {
			return nil, errors.New("Skill package is required")
		}
		steps = append(steps, step{kind: "skill", name: skill.Name, data: skill.Package})
	}
	for _, rule := range pkg.Rules {
		input := map[string]any{"name": rule.Name, "content": rule.Content}
		if _, err := inputFor("rule", input, true); err != nil {
			return nil, err
		}
		steps = append(steps, step{kind: "rule", name: rule.Name, input: input})
	}
	steps = append(steps, step{kind: "expert", name: pkg.Name, input: expert})
	result := &ExpertImportResult{Skills: []ExpertImportResource{}, Rules: []ExpertImportResource{}}
	if pkg.Avatar != "" {
		if err := c.requireExpertAvatarSupport(ctx); err != nil {
			// 此时只有读取，资源尚未创建，不标记为写入结果未知。
			result.Error, result.FailedResource = err.Error(), "expert:"+pkg.Name
			return result, nil
		}
	}
	for _, s := range steps {
		// Stop 后不可进入下一次 token 获取，避免用户切换后继续写入。
		if err := ctx.Err(); err != nil {
			result.Error, result.FailedResource = "Expert import canceled", s.kind+":"+s.name
			return result, nil
		}
		if err := c.api.ctx.Err(); err != nil {
			result.Error, result.FailedResource = "Expert import canceled", s.kind+":"+s.name
			return result, nil
		}
		writeCtx, attempt := TrackWriteAttempt(ctx)
		var detail *ResourceDetail
		var err error
		if s.kind == "skill" {
			detail, err = c.upload(writeCtx, s.data, "", "")
		} else {
			detail, err = c.Save(writeCtx, s.kind, s.input, "", "")
		}
		if err != nil {
			result.Error, result.FailedResource = "Expert import failed", s.kind+":"+s.name
			var apiErr *Error
			switch {
			case errors.Is(err, ErrSkillPackageRejected):
				result.Error = err.Error()
			case errors.As(err, &apiErr) && apiErr.Status != 0:
				result.Error = apiErr.Message
				result.OutcomeUnknown = attempt.Sent() && (apiErr.Status == http.StatusRequestTimeout || apiErr.Status >= http.StatusInternalServerError)
			default:
				if strings.HasPrefix(err.Error(), "expert_avatar_") {
					result.Error = err.Error()
				}
				result.OutcomeUnknown = attempt.Sent()
			}
			if result.OutcomeUnknown {
				result.Error += "; creation outcome unknown, do not automatically retry"
			}
			return result, nil
		}
		id := detail.Resource["id"].(string)
		switch s.kind {
		case "skill":
			result.Skills = append(result.Skills, ExpertImportResource{Name: s.name, ID: id})
			expert["skill_ids"] = append(expert["skill_ids"].([]any), id)
		case "rule":
			result.Rules = append(result.Rules, ExpertImportResource{Name: s.name, ID: id})
			expert["rule_ids"] = append(expert["rule_ids"].([]any), id)
		case "expert":
			result.Expert = detail
		}
	}
	return result, nil
}
