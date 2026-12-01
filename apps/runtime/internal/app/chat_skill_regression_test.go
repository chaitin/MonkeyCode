package app

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const meetingFlowV2 = `{"version":2,"write_policies":{"read":{}},"routes":[{"id":"main","description":"会议核对","steps":[{"id":"check","description":"核对待办","instructions":"逐项核对负责人。","write_policy":"read","transitions":{"manual":{"完成":"completed","需复核":"check"}}}]}]}`

func TestChatSkillBadWorkflowDoesNotWrite(t *testing.T) {
	cwd := t.TempDir()
	md := strPtrForSkill(meetingMD)
	valid := meetingFlowV2
	bad := strings.Replace(valid, `"需复核":"check"`, `"需复核":"missing"`, 1)
	checkError := func(err error) {
		t.Helper()
		for _, part := range []string{"main", "check", "需复核", "missing"} {
			if err == nil || !strings.Contains(err.Error(), part) {
				t.Fatalf("错误应指出路线、步骤、分支和错误目标：%v", err)
			}
		}
	}
	_, err := mutateDraft(cwd, "SkillCreate", "meeting-check", "", md, &bad)
	checkError(err)
	if _, err = os.Stat(filepath.Join(cwd, draftBase)); !os.IsNotExist(err) {
		t.Fatalf("无效创建留下了目录：%v", err)
	}
	v, err := mutateDraft(cwd, "SkillCreate", "meeting-check", "", md, &valid)
	if err != nil {
		t.Fatal(err)
	}
	_, err = mutateDraft(cwd, "SkillUpdate", "meeting-check", v.(skillItem).Revision, nil, &bad)
	checkError(err)
	b, err := os.ReadFile(filepath.Join(cwd, draftBase, "meeting-check", draftWorkflow))
	if err != nil || string(b) != valid {
		t.Fatal("旧流程被修改", err)
	}
}
func TestChatSkillWorkflowBranches(t *testing.T) {
	const manual = `"manual":{"完成":"completed","需复核":"check"}`
	const tool = `"tools":[{"tool":"Read","field":"status","equals":"ok","target":"completed"}]`
	for _, tc := range []struct{ from, to string }{
		{manual, strings.Replace(tool, "completed", "missing", 1)},
		{`"transitions":`, `"unavailable_target":"missing","transitions":`},
		{`"transitions":{` + manual, `"unavailable_target":"check","transitions":{` + tool},
		{`"steps":[`, `"steps":[{"id":"check"},`}, {`"write_policy":"read"`, `"write_policy":"unknown"`},
		{`"steps":`, `"STEPS":`}, {`"transitions":`, `"transitions":{},"transitions":`},
	} {
		if err := checkWorkflow(strings.Replace(meetingFlowV2, tc.from, tc.to, 1)); err == nil {
			t.Errorf("未拦截 %s", tc.to)
		}
	}
	if err := checkWorkflow(strings.Replace(meetingFlowV2, manual, tool, 1)); err != nil {
		t.Fatal("合法工具转移", err)
	}
}
func TestChatSkillDeleteRechecksAttachments(t *testing.T) {
	for _, mode := range []string{"同大小同时间改写", "新增", "重命名", "移除"} {
		t.Run(mode, func(t *testing.T) {
			cwd := t.TempDir()
			a := new(App)
			v, err := mutateDraft(cwd, "SkillCreate", "meeting-check", "", strPtrForSkill(meetingMD), nil)
			if err != nil {
				t.Fatal(err)
			}
			item := v.(skillItem)
			dir := filepath.Join(cwd, draftBase, item.Name, "scripts")
			if err = os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "check.sh")
			if err = os.WriteFile(path, []byte("old"), 0600); err != nil {
				t.Fatal(err)
			}
			info, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			_, err = a.manageSkill(t.Context(), cwd, "SkillDelete", skillArgs{ID: item.ID, Revision: item.Revision}, func(string) error {
				switch mode {
				case "同大小同时间改写":
					if e := os.WriteFile(path, []byte("new"), 0600); e != nil {
						t.Fatal(e)
					}
					return os.Chtimes(path, info.ModTime(), info.ModTime())
				case "新增":
					return os.WriteFile(path+".new", nil, 0600)
				case "重命名":
					return os.Rename(path, path+".new")
				default:
					return os.Remove(path)
				}
			}, func() error { return nil })
			if !errors.Is(err, staleSkill) {
				t.Fatalf("旧确认没有被拦截：%v", err)
			}
			if _, err = os.Stat(dir); err != nil {
				t.Fatal("草稿已被移走", err)
			}
		})
	}
}

// 用真实目录操作固定交错顺序，不依赖调度或 sleep 才能撞到最后一次保存。
func TestChatSkillLastMinuteArchiveConflict(t *testing.T) {
	const slug, target, script = "meeting-check", ".removed-fixture", "check.sh"
	for _, tc := range []struct {
		name                  string
		occupied, badManifest bool
	}{
		{"末次保存恢复到原名", false, false}, {"原名已被占用时保留两份", true, false}, {"无法读取清单也回滚", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cwd := t.TempDir()
			v, err := mutateDraft(cwd, "SkillCreate", slug, "", strPtrForSkill(meetingMD), nil)
			if err != nil {
				t.Fatal(err)
			}
			base, err := openDraftBase(cwd, false)
			if err != nil {
				t.Fatal(err)
			}
			defer base.Close()
			parent, err := base.Open(".")
			if err != nil {
				t.Fatal(err)
			}
			defer parent.Close()
			path := filepath.Join(slug, script)
			if err := base.WriteFile(path, []byte("old"), 0600); err != nil {
				t.Fatal(err)
			}
			rev := v.(skillItem).Revision
			_, snapshot, err := inspectDraftAction(cwd, slug, "SkillDelete", rev)
			if err != nil {
				t.Fatal(err)
			}
			// 用户看到的是旧内容；外部编辑器在目录改名前完成等长改写。
			if err := base.WriteFile(path, []byte("new"), 0600); err != nil {
				t.Fatal(err)
			}
			if tc.badManifest {
				if err := base.Remove(filepath.Join(slug, draftManifest)); err != nil {
					t.Fatal(err)
				}
			}
			if err := renameDraftExclusive(parent, slug, target); err != nil {
				t.Fatal(err)
			}
			var replacement os.FileInfo
			if tc.occupied {
				if err := base.Mkdir(slug, 0700); err != nil {
					t.Fatal(err)
				}
				replacement, err = base.Stat(slug)
				if err != nil {
					t.Fatal(err)
				}
			}
			receipt, err := finishDraftArchive(base, parent, slug, target, rev, snapshot)
			if err == nil || receipt != nil || (!tc.badManifest && !errors.Is(err, staleSkill)) {
				t.Fatalf("不能确认删除：%v %v", receipt, err)
			}
			location := slug
			if tc.occupied {
				if !strings.Contains(err.Error(), draftBase+"/"+target) {
					t.Fatal("缺少备份位置", err)
				}
				info, e := base.Stat(slug)
				if e != nil || !os.SameFile(info, replacement) {
					t.Fatal("不得覆盖新的空目录", e)
				}
				location = target
			} else if _, e := base.Lstat(target); !os.IsNotExist(e) {
				t.Fatal("预期恢复原名", e)
			}
			data, e := base.ReadFile(filepath.Join(location, script))
			if e != nil || string(data) != "new" {
				t.Fatalf("最新脚本未保留：%q %v", data, e)
			}
		})
	}
}
