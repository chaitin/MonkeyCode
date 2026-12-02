package app

import (
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func setupSkillInstallBackend(t *testing.T, a *App, id string) {
	expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/v1/skills" {
			http.NotFound(w, r)
			return
		}
		f, _, err := r.FormFile("package")
		if err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		f.Close()
		w.Header().Set("ETag", `"1"`)
		json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "ownership_type": "user", "user": map[string]string{"id": a.opts.UserID}})
	})
}
func TestChatSkillDirectInstall(t *testing.T) {
	a, _ := configApp(t, access.SessionRead, access.ResourcesManage)
	const id = "77777777-7777-4777-8777-777777777777"
	setupSkillInstallBackend(t, a, id)
	cwd := t.TempDir()
	v, err := a.manageSkill(t.Context(), cwd, "SkillCreate", skillArgs{Slug: "meeting-check", Markdown: strPtrForSkill(meetingMD), Workflow: strPtrForSkill(meetingFlowV2)}, func(string) error { t.Fatal("不应弹出导入确认"); return nil }, func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	receipt := v.(map[string]string)
	if receipt["status"] != "installed" || receipt["id"] != "account:"+id {
		t.Fatal(v)
	}
	if _, err := os.Stat(filepath.Join(cwd, draftBase)); !os.IsNotExist(err) {
		t.Fatal("不应留下草稿", err)
	}
}
