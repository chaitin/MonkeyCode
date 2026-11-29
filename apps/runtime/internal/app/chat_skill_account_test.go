package app

import (
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

func TestChatSkillAccountAndDraftSameName(t *testing.T) {
	a, _ := configApp(t, access.ResourcesManage, access.SessionRead)
	cwd := t.TempDir()
	mine, team := uuid.NewString(), uuid.NewString()
	var puts, deletes atomic.Int32
	var rev atomic.Int32
	rev.Store(1)
	row := func(id, owner string) map[string]any {
		return map[string]any{"id": id, "name": "meeting-check", "description": "核对会议", "revision": rev.Load(), "package_sha256": strings.Repeat("a", 64), "download_path": "/api/v1/skills/" + id + "/package", "ownership_type": owner, "user": map[string]any{"id": a.opts.UserID}}
	}
	api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
		j := json.NewEncoder(w)
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/v1/skills":
			rows := []any{row(team, "system")}
			if deletes.Load() == 0 {
				listed := row(mine, "user")
				listed["revision"] = 1 // 模拟始终落后一版的目录副本。
				rows = append(rows, listed)
			}
			_ = j.Encode(map[string]any{"skills": rows, "version": "v"})
		case r.URL.Path == "/api/v1/experts":
			_ = j.Encode(map[string]any{"experts": []any{}, "version": "v"})
		case r.URL.Path == "/api/v1/skills/"+mine+"/manifest":
			_ = j.Encode(map[string]any{"name": "meeting-check", "description": "核对会议", "content": "原文", "revision": rev.Load()})
		case r.Method == "PUT" && r.URL.Path == "/api/v1/skills/"+mine:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if r.Header.Get("If-Match") != `"1000002"` || body["content"] != "更新后的正文" || body["description"] != "核对会议" {
				t.Errorf("修改范围或版本不对：%s %v", r.Header.Get("If-Match"), body)
			}
			puts.Add(1)
			rev.Store(1000003)
			w.Header().Set("ETag", `"1000003"`)
			_ = j.Encode(row(mine, "user"))
		case r.Method == "DELETE" && r.URL.Path == "/api/v1/skills/"+mine:
			if r.Header.Get("If-Match") != `"1000003"` {
				t.Error("删除缺少确认版本")
			}
			deletes.Add(1)
			w.WriteHeader(204)
		default:
			t.Errorf("意外请求：%s %s", r.Method, r.URL.Path)
			w.WriteHeader(500)
		}
	})
	a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
	t.Cleanup(a.resources.Stop)
	a.resources.Refresh(t.Context(), "skills")
	ok := func() error { return nil }
	allowed := true
	call := func(n string, p skillArgs) (any, error) {
		return a.manageSkill(t.Context(), cwd, n, p, func(string) error {
			if !allowed {
				return errors.New("取消")
			}
			return nil
		}, ok)
	}
	_, err := call("SkillCreate", skillArgs{Slug: "meeting-check", Markdown: strPtrForSkill(meetingMD)})
	if err != nil {
		t.Fatal(err)
	}
	result, err := call("SkillFind", skillArgs{Query: "meeting-check"})
	if err != nil {
		t.Fatal(err)
	}
	items := result.(map[string]any)["items"].([]skillItem)
	if len(items) != 3 {
		t.Fatalf("同名不应合并，得到 %+v", items)
	}
	target := skillArgs{ID: "account:" + mine, Revision: "1", Content: strPtrForSkill("更新后的正文")}
	for _, tool := range []string{"SkillUpdate", "SkillDelete"} {
		if _, err := call(tool, skillArgs{ID: "account:" + team, Revision: "1"}); err == nil {
			t.Fatal("团队技能不可写")
		}
	}
	allowed = false
	rev.Store(1000002)
	if _, err = call("SkillUpdate", target); !errors.Is(err, staleSkill) {
		t.Fatal("不能接受真正过期的版本", err)
	}
	found, err := call("SkillFind", skillArgs{ID: target.ID})
	if err != nil {
		t.Fatal(err)
	}
	target.Revision = found.(map[string]any)["item"].(skillItem).Revision
	if _, err = call("SkillUpdate", target); err == nil || puts.Load() != 0 {
		t.Fatal("取消不应写入")
	}
	allowed = true
	if _, err = call("SkillUpdate", target); err != nil || puts.Load() != 1 {
		t.Fatal(err)
	}
	allowed = false
	del := skillArgs{ID: target.ID, Revision: "1000003"}
	if _, err = call("SkillDelete", del); err == nil || deletes.Load() != 0 {
		t.Fatal("取消不应删除")
	}
	allowed = true
	if _, err = call("SkillDelete", del); err != nil || deletes.Load() != 1 {
		t.Fatal(err)
	}
	if _, err = call("SkillFind", skillArgs{ID: "draft:meeting-check"}); err != nil {
		t.Fatal("不应删除同名草稿", err)
	}
}
