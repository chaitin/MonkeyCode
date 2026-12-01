package app

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

var expertSwitchTool = scheduleTool{
	Name:        "ExpertSwitch",
	Description: "在原聊天交给专家。用户说「调用设计专家帮我做海报」用 task，后续修改同一任务仍由它处理，不改变默认专家；说「切换到设计专家」用 session。先用 ExpertSearch 找到准确 id；匹配不唯一先让用户选。明确切回通用助手时 session 的 id 传空字符串。临时任务结束并交还，或用户改做无关任务时用 return，不传 id。只切身份时不续办；若还有用户请求要做，传 continue_task=true。收到 pending 表示已登记而非已切换：立即结束本轮，不代做、不追问、不重复调用；runtime 将自动完成交接。already_active 表示无需切换，直接处理。",
	InputSchema: map[string]any{"type": "object", "additionalProperties": false, "required": []string{"mode"}, "properties": map[string]any{
		"mode": map[string]any{"type": "string", "enum": []string{"task", "session", "return"}}, "id": map[string]any{"type": "string"}, "continue_task": map[string]any{"type": "boolean", "description": "task 总是续办，其他模式默认只切换。"},
	}},
}

type expertSwitchReceipt struct {
	Mode   string `json:"mode"`
	Status string `json:"status"`
}

func (a *App) requestChatExpertSwitch(sid string, raw json.RawMessage, owner session.Client, done <-chan struct{}, epoch uint64) (any, error) {
	if err := validateCatalogArgs([]scheduleTool{expertSwitchTool}, expertSwitchTool.Name, raw); err != nil {
		return nil, err
	}
	var p struct {
		Mode     string
		ID       *string
		Continue *bool `json:"continue_task"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	target := ""
	switch p.Mode {
	case "task", "session":
		if p.ID == nil || strings.TrimSpace(*p.ID) != *p.ID || p.Mode == "task" && (*p.ID == "" || p.Continue != nil && !*p.Continue) {
			return nil, errors.New("请用 ExpertSearch 返回的准确编号调用专家")
		}
		target = *p.ID
		if target != "" {
			found := false
			for _, row := range a.visibleExpertRows("") {
				if row.ID == target {
					found = true
					break
				}
			}
			if !found {
				return nil, errors.New("目标专家不可用，请重新搜索")
			}
		}
	case "return":
		if p.ID != nil {
			return nil, errors.New("交还任务时不传专家编号")
		}
	default:
		return nil, errors.New("不支持的专家交接方式")
	}
	resume := p.Mode == "task" || p.Continue != nil && *p.Continue
	status, err := a.sessions.RequestExpertHandoff(sid, target, p.Mode, resume, owner, done, func() bool { return a.logoutEpoch.Load() == epoch && owner.Context().Err() == nil })
	if err != nil {
		return nil, err
	}
	return expertSwitchReceipt{Mode: p.Mode, Status: status}, nil
}
