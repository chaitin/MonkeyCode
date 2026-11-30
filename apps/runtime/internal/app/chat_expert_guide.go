// 专家创建私有方法随 runtime 编译；不从同名团队包动态加载，也不写入用户技能库。
package app

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/json"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

//go:embed expert_authoring/expert-builder/SKILL.md
var builderMethod string

//go:embed expert_authoring/i-have-a-routine/SKILL.md
var routineMethod string

var expertGuideTool = scheduleTool{
	Name:        "ExpertCreateGuide",
	Description: "在聊天里创建个人专家的第一步：只读加载客户端内置的创建方法，不是保存。只说要创建某领域专家时用 choose 先让用户选模式；明确从需求、指定资料、指定对话创建时分别用 requirements、materials、conversation，不重复选择。不要为这个流程调用同名团队技能或另做 ZIP。",
	InputSchema: map[string]any{"type": "object", "additionalProperties": false, "required": []string{"mode"}, "properties": map[string]any{"mode": map[string]any{"type": "string", "enum": []string{"choose", "requirements", "materials", "conversation"}}}},
}

type expertMethod struct {
	Name         string `json:"name"`
	Instructions string `json:"instructions"`
}

type expertGuidance struct {
	Next    string         `json:"next"`
	Methods []expertMethod `json:"methods,omitempty"`
}

const guideHeader = "创建方式"
const guideQuestion = "你想用什么来创建这位专家？"

var guideModes = []struct{ mode, label, description string }{
	{"requirements", "描述需求", "告诉我一件以后想交给它做的事。"},
	{"materials", "用现有资料", "提供手册、模板或清单，从中整理职责和做法。"},
	{"conversation", "从对话中提炼", "使用这段对话，或提供一段旧聊天。"},
}

func chooseExpertMode(ctx context.Context, owner *jsonrpc.Conn, sid string) (string, error) {
	options := make([]map[string]string, 0, len(guideModes))
	for _, item := range guideModes {
		options = append(options, map[string]string{"label": item.label, "description": item.description})
	}
	question := map[string]any{"header": guideHeader, "question": guideQuestion, "multiSelect": false, "options": options}
	id := "expert-authoring-" + rand.Text()
	answer, err := owner.Request(ctx, "_monkeyai/session/question", map[string]any{"sessionId": sid, "requestId": id, "questions": []any{question}})
	if err != nil {
		owner.Notify("_monkeyai/session/request_cancelled", map[string]any{"sessionId": sid, "requestId": id, "reason": "expired"})
		return "", err
	}
	return selectedExpertMode(answer)
}

func selectedExpertMode(raw json.RawMessage) (string, error) {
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
		a := reply.Answers[0]
		if a.Header == guideHeader && a.Question == guideQuestion && len(a.Selected) == 1 {
			for _, item := range guideModes {
				if a.Selected[0] == item.label {
					return item.mode, nil
				}
			}
			if a.Custom && a.Selected[0] != "" {
				return "", errors.New("用户没有点选预设起点，请根据这条回复继续沟通，不要默认创建。用户回复：" + a.Selected[0])
			}
		}
	}
	return "", errors.New("未选择创建方式，已停止本次引导，未创建专家")
}

func expertCreateGuidance(raw json.RawMessage, choose func() (string, error)) (expertGuidance, error) {
	var p struct{ Mode string }
	if err := validateCatalogArgs([]scheduleTool{expertGuideTool}, expertGuideTool.Name, raw); err != nil {
		return expertGuidance{}, err
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return expertGuidance{}, err
	}
	if p.Mode == "choose" {
		mode, err := choose()
		if err != nil {
			return expertGuidance{}, err
		}
		p.Mode = mode
	}
	builder := expertMethod{"expert-builder", builderMethod}
	switch p.Mode {
	case "requirements":
		return expertGuidance{Next: "用户已选描述需求。已有明确任务就直接组装，否则只追问一件典型交付。", Methods: []expertMethod{builder}}, nil
	case "materials", "conversation":
		next := "用户已选资料。读取指定材料，先按资料模式拆分，再组装专家。"
		if p.Mode == "conversation" {
			next = "用户已选对话。先按对话模式提炼纠正后的做法，再组装专家。"
		}
		return expertGuidance{Next: next, Methods: []expertMethod{{"i-have-a-routine", routineMethod}, builder}}, nil
	default:
		return expertGuidance{}, errors.New("请选择有效的专家创建模式")
	}
}
