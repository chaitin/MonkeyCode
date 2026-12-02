package app

import (
	"encoding/json"
	"errors"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const meetingMD = "---\nname: meeting-check\ndescription: 检查会议待办\n---\n核对负责人。"

func strPtrForSkill(s string) *string { return &s }
func TestChatSkillDraftLifecycle(t *testing.T) {
	cwd := t.TempDir()
	a := new(App)
	ctx := t.Context()
	ok := func() error { return nil }
	var accept bool
	var confirmations int
	call := func(tool string, p skillArgs) (any, error) {
		return a.manageSkill(ctx, cwd, tool, p, func(q string) error {
			confirmations++
			if !strings.Contains(q, "工作区草稿「meeting-check」") {
				t.Fatal(q)
			}
			if !accept {
				return errors.New("取消")
			}
			return nil
		}, ok)
	}
	if _, err := call("SkillFind", skillArgs{Query: "待办"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(cwd, draftBase)); !os.IsNotExist(err) {
		t.Fatal("查询不应创建目录")
	}
	p := skillArgs{Slug: "meeting-check", Markdown: strPtrForSkill(meetingMD), Workflow: strPtrForSkill(meetingFlowV2)}
	v, err := mutateDraft(cwd, "SkillCreate", p.Slug, "", p.Markdown, p.Workflow)
	if err != nil {
		t.Fatal(err)
	}
	item := v.(skillItem)
	if _, err = mutateDraft(cwd, "SkillCreate", p.Slug, "", p.Markdown, p.Workflow); err == nil {
		t.Fatal("不能覆盖同名草稿")
	}
	found, err := call("SkillFind", skillArgs{Query: "待办"})
	if err != nil || len(found.(map[string]any)["items"].([]skillItem)) != 1 {
		t.Fatal(found, err)
	}
	before, err := call("SkillFind", skillArgs{ID: item.ID})
	if err != nil {
		t.Fatal(err)
	}
	modified := meetingMD + "还要核对截止日期。"
	v, err = call("SkillUpdate", skillArgs{ID: item.ID, Revision: item.Revision, Markdown: &modified})
	if err != nil {
		t.Fatal(err)
	}
	latest := v.(skillItem)
	after, _ := call("SkillFind", skillArgs{ID: item.ID})
	if before.(draftDetail).Workflow != after.(draftDetail).Workflow || after.(draftDetail).Markdown != modified {
		t.Fatal("修改了范围外的内容")
	}
	if _, err = call("SkillDelete", skillArgs{ID: item.ID, Revision: item.Revision}); !errors.Is(err, staleSkill) || confirmations != 0 {
		t.Fatal("失效版本不应弹确认")
	}
	del := skillArgs{ID: latest.ID, Revision: latest.Revision}
	if _, err = call("SkillDelete", del); err == nil || confirmations != 1 {
		t.Fatal("取消后仍然删除")
	}
	if _, err = call("SkillFind", skillArgs{ID: item.ID}); err != nil {
		t.Fatal(err)
	}
	_, err = a.manageSkill(ctx, cwd, "SkillDelete", del, func(string) error {
		_, e := call("SkillUpdate", skillArgs{ID: latest.ID, Revision: latest.Revision, Markdown: strPtrForSkill(modified + "新增")})
		return e
	}, ok)
	if !errors.Is(err, staleSkill) {
		t.Fatal("确认期间发生更新，应保留新版本", err)
	}
	v, _ = call("SkillFind", skillArgs{ID: item.ID})
	del.Revision = v.(draftDetail).Revision
	accept = true
	receipt, err := call("SkillDelete", del)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = call("SkillFind", skillArgs{ID: item.ID}); !os.IsNotExist(err) {
		t.Fatal("删除后仍在列表中", err)
	}
	if _, err = os.Stat(filepath.Join(cwd, receipt.(map[string]string)["backup"], draftManifest)); err != nil {
		t.Fatal("备份缺失", err)
	}
}
func TestChatSkillGuards(t *testing.T) {
	if _, err := decodeSkillArgs("SkillDelete", json.RawMessage(`{"id":"draft:x","revision":"1","confirmed":true}`)); err == nil {
		t.Fatal("工具不接受自报确认")
	}
	if _, err := decodeSkillArgs("SkillUpdate", json.RawMessage(`{"id":"draft:x","content":"x"}`)); err == nil {
		t.Fatal("缺少版本")
	}
	for _, tc := range []struct {
		typ, owner string
		want       bool
	}{{"system", "me", false}, {"user", "another", false}, {"user", "me", true}, {"", "me", false}} {
		s := configsync.ServerSkill{ResourceRow: configsync.ResourceRow{OwnershipType: tc.typ, User: map[string]any{"id": tc.owner}}}
		_, ok := accountSkill(s, "me")
		if ok != tc.want {
			t.Fatal(tc)
		}
	}
	for _, slug := range []string{"../x", "a/b", ".removed-test"} {
		if validDraftSlug(slug) {
			t.Fatal(slug)
		}
	}
	cwd, other := t.TempDir(), t.TempDir()
	if err := os.Symlink(other, filepath.Join(cwd, draftBase)); err == nil {
		_, err = mutateDraft(cwd, "SkillCreate", "meeting-check", "", strPtrForSkill(meetingMD), nil)
		if err == nil {
			t.Fatal("不能沿符号链接创建")
		}
		entries, _ := os.ReadDir(other)
		if len(entries) != 0 {
			t.Fatal("不应写出工作区")
		}
	}
	a := &App{scheduleKey: "test-key"}
	for _, token := range []string{a.skillToken("other"), a.scheduleToken("s", false), ""} {
		r := httptest.NewRequest(http.MethodPost, "/skills/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		r.Header.Set("X-MonkeyAI-Session-Id", "s")
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		a.SkillHTTP(w, r)
		if w.Code != 401 {
			t.Fatal("凭据不应跨用途或会话使用")
		}
	}
	r := httptest.NewRequest(http.MethodPost, "/skills/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	r.Header.Set("X-MonkeyAI-Session-Id", "s")
	r.Header.Set("Authorization", "Bearer "+a.skillToken("s"))
	w := httptest.NewRecorder()
	a.SkillHTTP(w, r)
	var out struct {
		Result struct{ Tools []scheduleTool }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, tool := range out.Result.Tools {
		names = append(names, tool.Name)
	}
	if !slices.Equal(names, []string{"SkillFind", "SkillCreate", "SkillUpdate", "SkillDelete", "ExpertGet", "ExpertSwitch"}) {
		t.Fatal(w.Body.String())
	}
}
func TestChatSkillConfirmationAnswers(t *testing.T) {
	q := "删除草稿？"
	for _, tc := range []struct {
		label, question      string
		cancel, custom, want bool
	}{{"确认执行", q, false, false, true}, {"取消", q, false, false, false}, {"确认执行", q, true, false, false}, {"确认执行", q, false, true, false}, {"确认执行", "另一个技能", false, false, false}} {
		raw, _ := json.Marshal(map[string]any{"cancelled": tc.cancel, "answers": []any{map[string]any{"header": "技能管理", "question": tc.question, "selected": []string{tc.label}, "custom": tc.custom}}})
		if acceptedManagementAnswer(raw, "技能管理", q) != tc.want {
			t.Fatal(tc)
		}
	}
}
