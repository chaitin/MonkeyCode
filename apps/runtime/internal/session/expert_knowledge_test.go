package session

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"slices"
	"testing"
)

func TestExpertKnowledgeSwitchPreservesOnlyUserSelections(t *testing.T) {
	const a = "10000000-0000-4000-8000-000000000001"
	const b = "10000000-0000-4000-8000-000000000002"
	const c = "10000000-0000-4000-8000-000000000003"
	p := store.ResourcePreferences{KnowledgeBaseIDs: []string{a}}
	for _, step := range []struct{ required, want []string }{{[]string{a, b}, []string{a, b}}, {[]string{c}, []string{a, c}}, {nil, []string{a}}} {
		if err := setExpertKnowledge(&p, &CompiledExpert{Definition: ExpertDefinition{KnowledgeBaseIDs: step.required}}); err != nil || !slices.Equal(p.KnowledgeBaseIDs, step.want) {
			t.Fatalf("%v: %v", p, err)
		}
	}
}
