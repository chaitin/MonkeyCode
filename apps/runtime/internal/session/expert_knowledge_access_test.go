package session

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"slices"
	"testing"
)

func TestExpertKnowledgeAccessFallback(t *testing.T) {
	const a = "10000000-0000-4000-8000-000000000001"
	const b = "10000000-0000-4000-8000-000000000002"
	for _, tc := range []struct {
		name       string
		status     int
		accessible bool
		want       []string
		fail       bool
	}{{"部分可读", 403, true, []string{a}, false}, {"全部不可读", 403, false, nil, false}, {"临时故障", 503, false, nil, true}} {
		t.Run(tc.name, func(t *testing.T) {
			g := knowledge.New(func(_ context.Context, id string) (map[string]any, error) {
				if id == a && tc.accessible {
					return map[string]any{"id": id, "enabled": true}, nil
				}
				return nil, &controlplane.Error{Status: tc.status}
			}, "user")
			r := newResources(resourcesDeps{knowledge: g})
			p := store.ResourcePreferences{}
			expert := &CompiledExpert{Definition: ExpertDefinition{KnowledgeBaseIDs: []string{a, b}}}
			err := r.prepareExpertKnowledge(t.Context(), &p, expert)
			if tc.fail {
				var e *controlplane.Error
				if !errors.As(err, &e) {
					t.Fatal(err)
				}
				return
			}
			if err != nil || !p.MissingExpertKnowledge || !slices.Equal(p.KnowledgeBaseIDs, tc.want) || !slices.Equal(p.RequiredKnowledgeIDs, tc.want) {
				t.Fatal(err, p)
			}
			if !p.Clone().MissingExpertKnowledge {
				t.Fatal("提示状态丢失")
			}
		})
	}
}
