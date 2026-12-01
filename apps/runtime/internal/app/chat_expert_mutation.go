package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
)

var (
	expertUpdateTool = skillTool("ExpertUpdate", "修改本人账号专家的资料。先用 ExpertGet 读取 id、revision 和当前资料。只传用户要求修改的字段：name 为名称，description 为简介（空字符串清除），prompt 为完整的新角色说明，不含工作流。工作流或步骤的增删改用 ExpertWorkflowUpdate。在原聊天确认后才保存；结果未知时不要重试。", []string{"id", "revision"}, []string{"name", "description", "prompt"})
	expertDeleteTool = skillTool("ExpertDelete", "仅在用户明确要求删除整个个人账号专家时调用。用 ExpertGet 返回的 id 和 revision 在原聊天发起确认。删除一条工作流或一个步骤请用 ExpertWorkflowUpdate，不要调用此工具。结果未知时不要重试。", []string{"id", "revision"}, nil)
)

type expertMutation struct {
	ID, Revision              string
	Name, Description, Prompt *string
}

func (p expertMutation) profileChanges(oldName string, row map[string]any) (map[string]any, string, error) {
	body := map[string]any{"name": oldName} // 账号保存接口要求名称；其他未变字段不发送。
	var preview strings.Builder
	if p.Name != nil {
		name := strings.TrimSpace(*p.Name)
		if name == "" || utf8.RuneCountInString(name) > 200 {
			return nil, "", errors.New("专家名称须为 1 至 200 个字")
		}
		if name != oldName {
			body["name"] = name
			fmt.Fprintf(&preview, "\n名称：%s → %s", oldName, name)
		}
	}
	if p.Description != nil {
		old, _ := row["description"].(string)
		if *p.Description != old {
			body["description"] = *p.Description
			fmt.Fprintf(&preview, "\n简介：%q → %q", old, *p.Description)
		}
	}
	if p.Prompt != nil {
		if strings.TrimSpace(*p.Prompt) == "" || strings.Contains(*p.Prompt, expertflow.Marker) {
			return nil, "", errors.New("角色说明不能为空或包含工作流标记")
		}
		original, ok := row["prompt"].(string)
		if !ok {
			return nil, "", errors.New("无法读取原角色说明")
		}
		role, _, err := expertflow.Split(original)
		if err != nil {
			return nil, "", err
		}
		if *p.Prompt != role {
			// 原样保留工作流后缀，不重新编码，也不从模型参数接收它。
			body["prompt"] = *p.Prompt + original[len(role):]
			fmt.Fprintf(&preview, "\n角色说明（原）：\n%s\n角色说明（新）：\n%s", role, *p.Prompt)
		}
	}
	if preview.Len() == 0 {
		return nil, "", errors.New("没有要修改的专家资料")
	}
	return body, preview.String(), nil
}

func (a *App) mutateChatExpert(ctx context.Context, tool string, raw json.RawMessage, confirm func(string) error, current func() error) (any, error) {
	if !a.canCreateChatExpert() {
		return nil, errors.New("请登录账号后管理个人专家")
	}
	if err := validateCatalogArgs([]scheduleTool{expertUpdateTool, expertDeleteTool}, tool, raw); err != nil {
		return nil, err
	}
	var p expertMutation
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	check := func() error {
		if err := current(); err != nil {
			return err
		}
		if p.ID != "" {
			rows := a.visibleExpertRows(p.ID)
			if len(rows) == 1 && rows[0].Owned {
				return nil
			}
		}
		return errors.New("只能管理当前账号可见且归本人所有的专家")
	}
	if err := check(); err != nil {
		return nil, err
	}
	// Get 还会按服务端详情核对所有者，不能仅凭目录或模型传来的编号写入。
	detail, err := a.resourceClient.Get(ctx, "expert", p.ID)
	if err != nil {
		return nil, err
	}
	if strings.Trim(detail.ETag, "\"") != p.Revision {
		return nil, errors.New("专家版本已变化，请重新读取并确认")
	}
	name, ok := detail.Resource["name"].(string)
	if !ok || strings.TrimSpace(name) == "" {
		return nil, errors.New("无法核对专家名称")
	}
	label := fmt.Sprintf("删除整个个人专家「%s」（编号：%s）及其工作流？这不是删除单条流程。", name, p.ID)
	var body map[string]any
	if tool == expertUpdateTool.Name {
		var changes string
		body, changes, err = p.profileChanges(name, detail.Resource)
		if err != nil {
			return nil, err
		}
		label = fmt.Sprintf("修改个人专家「%s」（编号：%s）的以下资料？其他资料、工作流和关联技能保持不变。%s", name, p.ID, changes)
	}
	if strings.Contains(label, previewMark) {
		return nil, errors.New("专家文本包含保留的预览标记")
	}
	if err = check(); err != nil {
		return nil, err
	}
	if err = confirm(label); err != nil {
		return nil, err
	}
	if err = check(); err != nil {
		return nil, err
	}
	write, attempt := controlplane.TrackWriteAttempt(ctx)
	if tool == expertDeleteTool.Name {
		err = a.deleteCatalogResource(write, "expert", p.ID, detail.ETag, "background")
		if err == nil {
			a.refreshAfterResourceDelete("expert")
			return map[string]string{"id": p.ID, "name": name, "status": "deleted"}, nil
		}
	} else {
		var saved *controlplane.ResourceDetail
		saved, err = a.resourceClient.Save(write, "expert", body, p.ID, detail.ETag)
		if err == nil {
			a.afterResourceWrite(ctx, "expert", p.ID, saved, "background")
			return map[string]any{"id": p.ID, "name": body["name"], "revision": strings.Trim(saved.ETag, "\""), "status": "updated"}, nil
		}
	}
	if attempt.OutcomeUnknown(err) {
		return nil, fmt.Errorf("操作结果未知，请刷新并核对个人专家列表，不要重试：%w", err)
	}
	return nil, err
}
