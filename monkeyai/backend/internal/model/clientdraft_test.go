package model

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"testing"
)

func TestClientModelDraftResubmission(t *testing.T) {
	live := resource.Object{"display_name": "A", "api_key": "old", "model_id": "base", "tag_ids": []string{"old"}}
	draft := resource.Object{"api_key": "new", "model_id": "staged", "display_name": "B", "tag_ids": []string{}}
	in, err := mergeModelInput(live, draft, []byte(`{"display_name":"C","api_key":""}`))
	if err != nil || in.APIKey != "new" || in.ModelID != "staged" || in.DisplayName != "C" || in.TagIDs == nil || len(in.TagIDs) != 0 {
		t.Fatal(in.DisplayName, err)
	}
	in, err = mergeModelInput(live, draft, []byte(`{"display_name":"","tag_ids":[]}`))
	if err != nil || in.DisplayName != "" || in.TagIDs == nil {
		t.Fatal(in.DisplayName, err)
	}
}
