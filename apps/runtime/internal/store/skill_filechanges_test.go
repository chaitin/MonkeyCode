package store

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestSkillManagementFileChanges(t *testing.T) {
	cwd := t.TempDir()
	for _, tc := range []struct {
		name, id  string
		args      map[string]any
		failed    bool
		n         int
		operation string
	}{{"SkillCreate", "", map[string]any{"slug": "meeting-check", "markdown": "...", "workflow": "..."}, false, 2, "created"}, {"SkillUpdate", "draft:meeting-check", map[string]any{"workflow": "..."}, false, 1, "updated"}, {"SkillDelete", "draft:meeting-check", map[string]any{}, true, 0, ""}, {"SkillDelete", "draft:meeting-check", map[string]any{}, false, 2, "deleted"}, {"SkillDelete", "account:x", map[string]any{}, false, 0, ""}, {"SkillFind", "draft:meeting-check", map[string]any{}, false, 0, ""}} {
		tc.args["id"] = tc.id
		raw, _ := json.Marshal(tc.args)
		files := SuccessfulFileChanges(&ToolCall{ID: "1", Name: "mcp__desktop_skills__" + tc.name, Status: "completed", Input: raw, IsError: &tc.failed}, cwd)
		if len(files) != tc.n {
			t.Fatal(tc, files)
		}
		for _, f := range files {
			if filepath.Dir(f.Path) != filepath.Join(cwd, "skill-drafts", "meeting-check") || f.Operation != tc.operation {
				t.Fatal(f)
			}
		}
	}
}
