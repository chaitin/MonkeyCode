package app

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

func accountSkill(s configsync.ServerSkill, userID string) (skillItem, bool) {
	scope := "团队技能"
	writable := false
	user, _ := s.User.(map[string]any)
	if s.Origin != "builtin" && s.OwnershipType == "user" {
		scope = "他人分享"
		if userID != "" && user["id"] == userID {
			writable = true
			scope = "个人账号"
		}
	}
	return skillItem{"account:" + s.ID, s.Name, s.Description, scope, fmt.Sprint(s.Revision)}, writable
}
func (a *App) findSkills(cwd string, p skillArgs) (any, error) {
	items, err := draftSearch(cwd, p.Query)
	if err != nil {
		return nil, err
	}
	confirmed := false
	if a.resources != nil {
		confirmed = a.resources.SkillsConfirmed()
		for _, s := range a.resources.ServerSkills() {
			item, _ := accountSkill(s, a.opts.UserID)
			match := skillMatches(p.Query, item)
			for _, names := range []map[string]string{s.NameI18n, s.DescriptionI18n} {
				for _, v := range names {
					if strings.Contains(strings.ToLower(v), strings.ToLower(p.Query)) {
						match = true
					}
				}
			}
			if match {
				items = append(items, item)
			}
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	i := sort.Search(len(items), func(i int) bool { return items[i].ID > p.After })
	end := min(i+50, len(items))
	next := ""
	if end < len(items) {
		next = items[end-1].ID
	}
	return map[string]any{"items": items[i:end], "next_after": next, "account_catalog_confirmed": confirmed}, nil
}
func (a *App) manageSkill(ctx context.Context, cwd, name string, p skillArgs, confirm func(string) error, current func() error) (any, error) {
	if err := current(); err != nil {
		return nil, err
	}
	if name == "SkillFind" && p.ID == "" {
		return a.findSkills(cwd, p)
	}
	if name == "SkillCreate" {
		if a.opts.UserID == "" || a.resourceClient == nil {
			return nil, errors.New("请登录账号后创建个人技能")
		}
		// 隔离打包，只上传本次生成的内容，不读取同名工作区文件。
		tmp, err := os.MkdirTemp("", "chat-skill-*")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(tmp)
		if _, err = mutateDraft(tmp, name, p.Slug, "", p.Markdown, p.Workflow); err != nil {
			return nil, err
		}
		if err = current(); err != nil {
			return nil, err
		}
		detail, err := a.resourceClient.ImportSkill(ctx, filepath.Join(tmp, draftBase, p.Slug), "", "")
		if err != nil {
			return nil, err
		}
		if detail.ApprovalReceipt != nil {
			return map[string]string{"status": "pending_approval", "approval_id": detail.ApprovalID, "name": p.Slug}, nil
		}
		a.afterResourceWrite(ctx, "skill", "", detail, "")
		a.broadcast("_monkeyai/config/changed", map[string]any{})
		return map[string]string{"status": "installed", "id": "account:" + detail.Resource["id"].(string), "name": p.Slug}, nil
	}
	if strings.HasPrefix(p.ID, "draft:") {
		slug := strings.TrimPrefix(p.ID, "draft:")
		if !validDraftSlug(slug) || p.Content != nil || p.Description != nil {
			return nil, errors.New("草稿目标或字段无效")
		}
		d, deleteSnapshot, err := inspectDraftAction(cwd, slug, name, p.Revision)
		if err != nil {
			return nil, err
		}
		if name == "SkillFind" {
			return d, nil
		}
		if name == "SkillDelete" {
			if err := confirm("删除工作区草稿「" + slug + "」及其中的流程和附属文件？不会删除账号技能。"); err != nil {
				return nil, err
			}
		} else if name != "SkillUpdate" {
			return nil, errors.New("未知技能操作")
		}
		a.skillDraftMu.Lock()
		defer a.skillDraftMu.Unlock()
		if err := current(); err != nil {
			return nil, err
		}
		if name == "SkillDelete" {
			return removeConfirmedDraft(cwd, slug, p.Revision, deleteSnapshot)
		}
		return mutateDraft(cwd, name, slug, p.Revision, p.Markdown, p.Workflow)
	}
	id, ok := strings.CutPrefix(p.ID, "account:")
	if !ok || id == "" || a.resources == nil || a.resourceClient == nil {
		return nil, errors.New("请先查询并选择带来源的技能编号")
	}
	for _, s := range a.resources.ServerSkills() {
		if s.ID != id {
			continue
		}
		item, writable := accountSkill(s, a.opts.UserID)
		if name == "SkillFind" {
			m, err := a.resourceClient.SkillManifest(ctx, id)
			if err != nil {
				return nil, err
			}
			item.Revision = strconv.FormatFloat(m["revision"].(float64), 'f', 0, 64)
			return map[string]any{"item": item, "content": m["content"], "description": m["description"]}, nil
		}
		if !writable {
			return nil, errors.New("团队和他人分享的技能只能查看")
		}
		rev, err := strconv.ParseUint(p.Revision, 10, 53)
		if err != nil || rev == 0 || strconv.FormatUint(rev, 10) != p.Revision {
			return nil, staleSkill
		}
		etag := strconv.Quote(p.Revision)
		// 列表可能仍在后台刷新；以服务端清单准备确认，再以 If-Match 约束实际写入。
		m, err := a.resourceClient.SkillManifest(ctx, id)
		if err != nil {
			return nil, err
		}
		if m["revision"].(float64) != float64(rev) {
			return nil, staleSkill
		}
		nameAtRevision := m["name"].(string)
		switch name {
		case "SkillDelete":
			if err = confirm("删除个人账号技能「" + nameAtRevision + "」（" + p.ID + "）？删除后其他使用该技能的人也可能失去访问权限。"); err != nil {
				return nil, err
			}
			if err = current(); err != nil {
				return nil, err
			}
			if err = a.deleteCatalogResource(ctx, "skill", id, etag, "background"); err != nil {
				return nil, err
			}
			a.refreshAfterResourceDelete("skill")
		case "SkillUpdate":
			if p.Markdown != nil || p.Workflow != nil || p.Content == nil && p.Description == nil {
				return nil, errors.New("账号技能只支持修改说明或正文")
			}
			input := map[string]any{"name": m["name"], "description": m["description"], "content": m["content"]}
			if p.Content != nil {
				input["content"] = *p.Content
			}
			if p.Description != nil {
				input["description"] = *p.Description
			}
			if err = confirm("更新个人账号中的「" + nameAtRevision + "」（" + p.ID + "）？这会修改现有账号技能，而不是工作区草稿。"); err != nil {
				return nil, err
			}
			if err = current(); err != nil {
				return nil, err
			}
			detail, err := a.resourceClient.Save(ctx, "skill", input, id, etag)
			if err != nil {
				return nil, err
			}
			a.afterResourceWrite(ctx, "skill", id, detail, "background")
		default:
			return nil, errors.New("未知技能操作")
		}
		a.broadcast("_monkeyai/config/changed", map[string]any{})
		return map[string]string{"id": p.ID, "status": "applied"}, nil
	}
	return nil, errors.New("技能已不存在或不可见")
}

// 答复经发起本轮的页面连接返回。模型参数不能带确认值；关闭或断线一律不执行。
func confirmManagement(ctx context.Context, owner *jsonrpc.Conn, sid, header, label string) error {
	id := "resource-management-" + rand.Text()
	question := map[string]any{"header": header, "question": label, "multiSelect": false, "options": []map[string]string{{"label": "取消", "description": "保持原样"}, {"label": "确认执行", "description": "仅对上述目标生效"}}}
	raw, err := owner.Request(ctx, "_monkeyai/session/question", map[string]any{"sessionId": sid, "requestId": id, "questions": []any{question}})
	if err != nil {
		owner.Notify("_monkeyai/session/request_cancelled", map[string]any{"sessionId": sid, "requestId": id, "reason": "expired"})
		return err
	}
	if !acceptedManagementAnswer(raw, header, label) {
		if (header == "创建专家" || header == "修改专家流程") && strings.Contains(label, previewMark) {
			var reply struct {
				Cancelled, Invalidated bool
				Meta                   struct{ Abandoned bool } `json:"_meta"`
				Answers                []struct {
					Header, Question string
					Selected         []string
					Custom           bool
				}
			}
			if json.Unmarshal(raw, &reply) == nil && !reply.Cancelled && !reply.Invalidated && !reply.Meta.Abandoned && len(reply.Answers) == 1 {
				v := reply.Answers[0]
				if v.Custom && v.Header == header && v.Question == label && len(v.Selected) == 1 {
					return fmt.Errorf("未保存。以下是用户在预览中的回复。若只是提问，请回答，不修改；若明确要求修改，调整后重新预览。关联技能流程只读。用户回复：%s", v.Selected[0])
				}
			}
		}
		return errors.New("用户未确认，未做改动")
	}
	return nil
}
func acceptedManagementAnswer(raw json.RawMessage, header, label string) bool {
	var a struct {
		Cancelled, Invalidated bool
		Meta                   struct{ Abandoned bool } `json:"_meta"`
		Answers                []struct {
			Header, Question string
			Selected         []string
			Custom           bool
		}
	}
	if json.Unmarshal(raw, &a) != nil || a.Cancelled || a.Invalidated || a.Meta.Abandoned || len(a.Answers) != 1 {
		return false
	}
	v := a.Answers[0]
	return v.Header == header && v.Question == label && !v.Custom && len(v.Selected) == 1 && v.Selected[0] == "确认执行"
}
