// [INPUT]: 依赖 store 已整体预检的专家包、头像能力、ResourceClient 和 API 生命周期。
// [OUTPUT]: 首次写入前核对所有禁止新建的依赖，复用确认的个人资源 ID。按技能、规则、专家顺序写入，依赖待审时停止并返回审核单。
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

type ExpertImportProgress struct {
	Completed int    `json:"completed"`
	Total     int    `json:"total"`
	Stage     string `json:"stage"`
	Name      string `json:"name"`
}

type ExpertImportObserver func(ExpertImportProgress)

type ExpertImportResource struct {
	Name   string `json:"name"`
	ID     string `json:"id"`
	Reused bool   `json:"reused,omitempty"`
}

type ExpertImportResult struct {
	*ApprovalReceipt
	Expert          *ResourceDetail        `json:"expert,omitempty"`
	Skills          []ExpertImportResource `json:"skills"`
	Rules           []ExpertImportResource `json:"rules"`
	Error           string                 `json:"error,omitempty"`
	PendingResource string                 `json:"pendingResource,omitempty"`
	FailedResource  string                 `json:"failedResource,omitempty"`
	CanResume       bool                   `json:"canResume,omitempty"`
	Cause           string                 `json:"cause,omitempty"`
	OutcomeUnknown  bool                   `json:"outcomeUnknown,omitempty"`
}

// ImportExpert 只接收已整体预检的包。输入校验失败返回 error；能力拒绝与执行失败返回 result、nil，
// 已确认创建的资源保留在 result 中，调用方不得把整个包自动重试。
func (c *ResourceClient) ImportExpert(ctx context.Context, pkg *store.ExpertPackage, connectors map[string]string) (*ExpertImportResult, error) {
	return c.ImportExpertWithProgress(ctx, pkg, connectors, nil)
}

// ImportExpertWithProgress 核对个人依赖，逐步上报真实进度；旧调用保留原有回执。
func (c *ResourceClient) ImportExpertWithProgress(ctx context.Context, pkg *store.ExpertPackage, connectors map[string]string, progress ExpertImportObserver, reuseOnly ...string) (*ExpertImportResult, error) {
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
	if len(pkg.KnowledgeBases) > 0 {
		if err := c.requireExpertFeature(ctx, "knowledge"); err != nil {
			return nil, err
		}
		ids, err := store.ValidateKnowledgeSelection(pkg.BoundKnowledgeIDs)
		if err != nil || len(ids) != len(pkg.KnowledgeBases) {
			return nil, errors.New("知识库依赖尚未逐一绑定")
		}
		values := []any{}
		for _, id := range ids {
			values = append(values, id)
		}
		expert["knowledge_base_ids"] = values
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
	// 一个包可能产生多次写入。确认时重新读取策略，覆盖预览之后新增的限制。
	if len(pkg.Skills)+len(pkg.Rules) > 0 {
		policy, err := c.api.MemberPolicy(ctx)
		if err != nil {
			result.Error, result.CanResume = "expert_import_policy_unavailable", true
			return result, nil
		}
		if policy["expert"].Write == "deny" {
			result.FailedResource, result.Error = "expert:"+pkg.Name, "member_resource_denied"
			return result, nil
		}
		for _, kind := range []string{"skill", "rule"} {
			if policy[kind].Write == "deny" {
				reuseOnly = append(reuseOnly, kind)
			}
		}
	}
	check := c.CheckExpertDependencies(ctx, pkg, reuseOnly)
	if check.Error != "" {
		result.FailedResource, result.Error = check.FailedResource, check.Error
		result.CanResume = check.Error == "expert_import_catalog_unavailable"
		return result, nil
	}
	dependencies := importDependencyIndex{}
	for index, s := range steps {
		// Stop 后不可进入下一次 token 获取，避免用户切换后继续写入。
		if err := ctx.Err(); err != nil {
			result.Error, result.FailedResource = "Expert import canceled", s.kind+":"+s.name
			return result, nil
		}
		if err := c.api.ctx.Err(); err != nil {
			result.Error, result.FailedResource = "Expert import canceled", s.kind+":"+s.name
			return result, nil
		}
		// 进度的分母包括最终专家。读取目录时还没有发送本步骤的写请求。
		id := check.reused[s.kind+":"+s.name]
		var err error
		if id == "" && progress != nil && s.kind != "expert" {
			progress(ExpertImportProgress{index, len(steps), "checking", s.name})
			id, err = dependencies.match(ctx, c, s.kind, s.name, s.data, s.input)
			if err != nil {
				result.Error, result.FailedResource = err.Error(), s.kind+":"+s.name
				result.CanResume = result.Error == "expert_import_catalog_unavailable"
				return result, nil
			}
		}
		reused := id != ""
		writeCtx, attempt := TrackWriteAttempt(ctx)
		var detail *ResourceDetail
		if !reused {
			if progress != nil {
				progress(ExpertImportProgress{index, len(steps), s.kind, s.name})
			}
			if s.kind == "skill" {
				detail, err = c.upload(writeCtx, s.data, "", "")
			} else {
				detail, err = c.Save(writeCtx, s.kind, s.input, "", "")
			}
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
			if progress != nil {
				if result.OutcomeUnknown {
					result.CanResume = s.kind != "expert"
				} else if apiErr != nil {
					result.CanResume = apiErr.Status == 0 || apiErr.Status == http.StatusTooManyRequests
				}
				switch {
				case apiErr != nil && (apiErr.Status == 408 || strings.HasPrefix(apiErr.Detail, "reason=timeout ")):
					result.Cause = "timeout"
				case apiErr != nil && apiErr.Status == http.StatusConflict:
					result.Cause = "conflict"
					result.CanResume = s.kind != "expert"
				case apiErr != nil && apiErr.Status == 0 && attempt.Sent():
					result.Cause = "connection"
				}
			}
			if result.OutcomeUnknown && progress == nil {
				result.Error += "; creation outcome unknown, do not automatically retry"
			}
			return result, nil
		}
		if detail != nil && detail.ApprovalReceipt != nil {
			result.ApprovalReceipt = detail.ApprovalReceipt
			result.PendingResource = s.kind + ":" + s.name
			return result, nil
		}
		if !reused {
			id = detail.Resource["id"].(string)
		}
		switch s.kind {
		case "skill":
			result.Skills = append(result.Skills, ExpertImportResource{Name: s.name, ID: id, Reused: reused})
			expert["skill_ids"] = append(expert["skill_ids"].([]any), id)
		case "rule":
			result.Rules = append(result.Rules, ExpertImportResource{Name: s.name, ID: id, Reused: reused})
			expert["rule_ids"] = append(expert["rule_ids"].([]any), id)
		case "expert":
			result.Expert = detail
		}
	}
	return result, nil
}
