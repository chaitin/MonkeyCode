// [INPUT]: 依赖账号连接器目录、知识库权限校验与控制面 HTTP 错误。
// [OUTPUT]: 校验知识库工具能力与所选库；忽略已删除、撤权或停用的默认库。
// [POS]: 会话知识库准备边界；显式选择严格校验，临时失败不冒充授权失效。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"slices"
)

func (r *Resources) validateKnowledgeSelection(ctx context.Context, preferences *store.ResourcePreferences, explicit bool) error {
	if len(preferences.KnowledgeBaseIDs) == 0 {
		return nil
	}
	if r.deps.knowledge == nil {
		return errors.New("当前运行时不支持会话知识库选择")
	}
	if explicit {
		return r.deps.knowledge.Validate(ctx, preferences.KnowledgeBaseIDs)
	}
	available := make([]string, 0, len(preferences.KnowledgeBaseIDs))
	for _, id := range preferences.KnowledgeBaseIDs {
		err := r.deps.knowledge.Validate(ctx, []string{id})
		if err == nil {
			available = append(available, id)
		} else if !errors.Is(err, knowledge.ErrUnavailable) && !controlplane.IsStatus(err, 403) && !controlplane.IsStatus(err, 404) {
			return err
		}
	}
	preferences.KnowledgeBaseIDs = available
	return nil
}

func (l *Library) validateKnowledgeService() error {
	if l.source != nil {
		for _, connector := range l.source.Connectors() {
			if connector["id"] == store.KnowledgeBaseConnectorID && resourcesync.IsCallableConnector(connector) {
				return nil
			}
		}
	}
	return errors.New("当前服务器的知识库调用能力暂不可用，请刷新后重试")
}

// 仅将有权访问的绑定加入会话；网络、认证等错误不冒充撤权。
func (r *Resources) prepareExpertKnowledge(ctx context.Context, p *store.ResourcePreferences, expert *CompiledExpert) error {
	p.MissingExpertKnowledge = false
	if expert == nil || len(expert.Definition.KnowledgeBaseIDs) == 0 {
		return setExpertKnowledge(p, expert)
	}
	allowed := store.ResourcePreferences{KnowledgeBaseIDs: slices.Clone(expert.Definition.KnowledgeBaseIDs)}
	if err := r.validateKnowledgeSelection(ctx, &allowed, false); err != nil {
		return err
	}
	filtered := *expert
	filtered.Definition.KnowledgeBaseIDs = allowed.KnowledgeBaseIDs
	denied := func(id string) bool {
		return slices.Contains(expert.Definition.KnowledgeBaseIDs, id) && !slices.Contains(allowed.KnowledgeBaseIDs, id)
	}
	p.MissingExpertKnowledge = len(allowed.KnowledgeBaseIDs) < len(expert.Definition.KnowledgeBaseIDs)
	p.KnowledgeBaseIDs = slices.DeleteFunc(slices.Clone(p.KnowledgeBaseIDs), denied)
	p.UserKnowledgeIDs = slices.DeleteFunc(slices.Clone(p.UserKnowledgeIDs), denied)
	return setExpertKnowledge(p, &filtered)
}

// setExpertKnowledge keeps user choices separate so replacing an expert removes only its own additions.
func setExpertKnowledge(p *store.ResourcePreferences, expert *CompiledExpert) error {
	user := p.KnowledgeBaseIDs
	if len(p.RequiredKnowledgeIDs) > 0 {
		user = p.UserKnowledgeIDs
	}
	var required []string
	if expert != nil {
		required = expert.Definition.KnowledgeBaseIDs
	}
	merged := slices.Clone(user)
	for _, id := range required {
		if !slices.Contains(merged, id) {
			merged = append(merged, id)
		}
	}
	ids, err := store.ValidateKnowledgeSelection(merged)
	if err != nil {
		return err
	}
	p.KnowledgeBaseIDs = ids
	p.RequiredKnowledgeIDs = slices.Clone(required)
	p.UserKnowledgeIDs = nil
	if len(required) > 0 {
		p.UserKnowledgeIDs = slices.Clone(user)
	}
	return nil
}
