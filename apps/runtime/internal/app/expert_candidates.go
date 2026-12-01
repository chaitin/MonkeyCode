package app

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"slices"
	"strings"
)

// 只投影选择器可见的公开摘要，不读取专家包。
func (a *App) expertCandidates(lang string) []engine.ExpertCandidate {
	rows := a.visibleExpertRows("")
	result := make([]engine.ExpertCandidate, 0, len(rows))
	variants := func(base string, m controlplane.Localized) []string {
		v := []string{base}
		for _, s := range m {
			if s != "" {
				v = append(v, s)
			}
		}
		slices.Sort(v)
		return slices.Compact(v)
	}
	for _, r := range rows {
		name := session.LocalizedExpertText(r.Names, lang, r.Name)
		if strings.TrimSpace(name) == "" {
			name = r.ID
		}
		source := r.Scope
		if source == "" {
			source = r.Origin
		}
		result = append(result, engine.ExpertCandidate{ID: r.ID, Name: name, Description: session.LocalizedExpertText(r.Descriptions, lang, r.Description), Source: source, Names: variants(r.Name, r.Names), Descriptions: variants(r.Description, r.Descriptions)})
	}
	slices.SortFunc(result, func(a, b engine.ExpertCandidate) int { return strings.Compare(a.ID, b.ID) })
	return result
}

var expertGetTool = skillTool("ExpertGet", "按准确专家编号读取最新版详情、实际工作流和可用修订号。需要发现专家时先用 ExpertSearch。只读，不切换会话。", []string{"id"}, nil)
