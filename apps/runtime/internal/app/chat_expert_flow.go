package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	"maps"
	"slices"
	"strings"
)

const flowFormat = `JSON 数组，每条 {id,name,steps:[{id,name,instructions,skills?:[账号技能UUID],exits:[{when,to}]}]}。首步为入口，to 指向本流程步骤编号、completed 或 cancelled。条件用业务语言。只绑定真实关联技能，也可不绑定。`

var expertSearchTool = skillTool("expertSearch", "在客户端可见的专家中搜索，包括内置、团队、共享和个人专家。query 搜名称、简介及编号；完整名称或编号优先，其次完整短语，再次全部关键词跨字段命中。每页最多 20 项，翻页传相同 query 和上页 next_cursor 作为 cursor。id 查看详情。只读专家返回简介与关联技能；本人账号专家还返回可点选的实际流程图。查看或引用流程时按 id 查询，不用 Mermaid 代替；引用历史图时核对版本、来源与分支。查询不会修改或切换专家。", []string{}, []string{"id", "query", "cursor"})
var expertFlowTool = skillTool("ExpertWorkflowUpdate", "用户明确要求新增、修改或删除个人专家的一条工作流时，先用 expertSearch 读取 id 和 revision，再调用 ExpertWorkflowUpdate 展示改动前后。"+expertPreviewRule+"仅查看或讨论流程时不要调用。route_id 指定目标。workflow 是一条完整路线的 JSON 对象，取以下数组中的一项："+flowFormat+"其他路线、角色与共享技能保持不变。新增时用未占用的 route_id；明确删除时 workflow 传字符串 null。写入结果未知时不要重试。", []string{"id", "revision", "route_id", "workflow"}, nil)

const previewMark = "\n\n<!-- expert-workflow-review:v1 -->\n"

func flowPreview(before, after []expertflow.Route, skills map[string]string, linked []expertflow.PackageView) string {
	data, _ := json.Marshal(map[string]any{"before": before, "after": after, "skills": skills, "linked": linked})
	return previewMark + string(data)
}
func (a *App) expertWorkflows(ctx context.Context, name string, raw json.RawMessage, confirm func(string) error, current func() error) (any, error) {
	if !a.canCreateChatExpert() {
		return nil, errors.New("请登录账号")
	}
	if err := validateCatalogArgs([]scheduleTool{expertSearchTool, expertFlowTool}, name, raw); err != nil {
		return nil, err
	}
	var p struct {
		ID, Revision, Workflow string
		RouteID                string `json:"route_id"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	if err := current(); err != nil {
		return nil, err
	}
	if a.library.IsCapabilityExpert(p.ID) {
		return nil, errors.New("内置专家只读")
	}
	detail, err := a.resourceClient.Get(ctx, "expert", p.ID)
	if err != nil {
		return nil, err
	}
	row := detail.Resource
	prompt, ok := row["prompt"].(string)
	if !ok {
		return nil, errors.New("无法读取完整角色设定")
	}
	role, routes, err := expertflow.Split(prompt)
	if err != nil {
		return nil, err
	}
	rev := strings.Trim(detail.ETag, "\"")
	bound := map[string]string{}
	ids, _ := row["skill_ids"].([]any)
	for _, id := range ids {
		if v, ok := id.(string); ok {
			bound[v] = v
		}
	}
	for _, s := range a.resources.ServerSkills() {
		if _, ok := bound[s.ID]; ok {
			bound[s.ID] = s.Name
		}
	}
	if name != expertSearchTool.Name && rev != p.Revision {
		return nil, errors.New("专家已变化，请重读后再修改")
	}
	linked := a.resources.PackageFlows(ctx, p.ID, slices.Sorted(maps.Keys(bound)))
	if err = current(); err != nil {
		return nil, err
	}
	if name == expertSearchTool.Name {
		return map[string]any{"id": p.ID, "name": row["name"], "revision": rev, "workflows": routes, "skills": bound, "linked": linked}, nil
	}
	newRoutes := append([]expertflow.Route{}, routes...)
	idx := -1
	var old []expertflow.Route
	for i, r := range routes {
		if r.ID == p.RouteID {
			idx = i
			old = []expertflow.Route{r}
			break
		}
	}
	var changed []expertflow.Route
	if p.Workflow == "null" {
		if idx < 0 {
			return nil, errors.New("找不到要删除的工作流")
		}
		newRoutes = append(newRoutes[:idx], newRoutes[idx+1:]...)
	} else {
		changed, err = expertflow.Parse("[" + p.Workflow + "]")
		if err != nil {
			return nil, err
		}
		if len(changed) != 1 || changed[0].ID != p.RouteID {
			return nil, errors.New("只可修改选定工作流")
		}
		if err = expertflow.Bind(changed, bound); err != nil {
			return nil, err
		}
		if idx < 0 {
			newRoutes = append(newRoutes, changed[0])
		} else {
			newRoutes[idx] = changed[0]
		}
	}
	edited, err := expertflow.Join(role, newRoutes)
	if err != nil {
		return nil, err
	}
	if err = current(); err != nil {
		return nil, err
	}
	if err = confirm(fmt.Sprintf("仅修改个人专家「%v」的工作流 %s，不改变其他流程或共享技能。", row["name"], p.RouteID) + flowPreview(old, changed, bound, linked)); err != nil {
		return nil, err
	}
	if err = current(); err != nil {
		return nil, err
	}
	write, attempt := controlplane.TrackWriteAttempt(ctx)
	saved, err := a.resourceClient.Save(write, "expert", map[string]any{"name": row["name"], "prompt": edited}, p.ID, detail.ETag)
	if err != nil {
		if attempt.OutcomeUnknown(err) {
			return nil, fmt.Errorf("保存结果未知，请重读专家，不要重试：%w", err)
		}
		return nil, err
	}
	a.afterResourceWrite(ctx, "expert", p.ID, saved, "background")
	return map[string]any{"revision": strings.Trim(saved.ETag, "\""), "status": "updated", "id": p.ID, "name": row["name"], "workflows": newRoutes, "skills": bound, "linked": linked}, nil
}
