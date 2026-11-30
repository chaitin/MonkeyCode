package app

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const draftBudget = 512 << 10

var draftSlug = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")

func validDraftSlug(s string) bool { return draftSlug.MatchString(s) && filepath.IsLocal(s) }

const draftBase = "skill-drafts"
const draftManifest = "SKILL.md"
const draftWorkflow = "workflow.json"

var staleSkill = errors.New("技能版本已变化，请重新查询后再修改")

type skillItem struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Source      string `json:"source"`
	Revision    string `json:"revision"`
}
type draftDetail struct {
	skillItem
	Markdown string `json:"markdown"`
	Workflow string `json:"workflow,omitempty"`
}

func openDraftBase(cwd string, create bool) (*os.Root, error) {
	if !filepath.IsAbs(cwd) {
		return nil, errors.New("请先选择本机工作区")
	}
	w, err := os.OpenRoot(cwd)
	if err != nil {
		return nil, err
	}
	defer w.Close()
	if create {
		if err = w.Mkdir(draftBase, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
	}
	return openPlainDir(w, draftBase)
}
func openPlainDir(base *os.Root, name string) (*os.Root, error) {
	info, err := base.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("草稿目录不能是链接或文件")
	}
	return base.OpenRoot(name)
}
func readDraftFile(dir *os.Root, name string) (string, error) {
	info, err := dir.Lstat(name)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() > draftBudget {
		return "", errors.New("草稿只接受有界普通文件")
	}
	f, err := dir.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, draftBudget+1))
	if len(data) > draftBudget {
		return "", errors.New("草稿过大")
	}
	return string(data), err
}
func draftMeta(markdown string) (store.SkillManifest, error) {
	return store.InspectSkillEntries([]store.ZipEntry{{Name: draftManifest, Data: []byte(markdown)}})
}
func getDraft(dir *os.Root, slug string) (draftDetail, error) {
	var d draftDetail
	md, err := readDraftFile(dir, draftManifest)
	if err != nil {
		return d, err
	}
	m, err := draftMeta(md)
	if err != nil {
		return d, err
	}
	flow, err := readDraftFile(dir, draftWorkflow)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return d, err
	}
	data, _ := json.Marshal([]string{md, flow})
	sum := sha256.Sum256(data)
	d = draftDetail{skillItem{"draft:" + slug, m.Name, m.Description, "工作区草稿", hex.EncodeToString(sum[:])}, md, flow}
	return d, nil
}
func writeDraftFile(dir *os.Root, name, data string) error {
	tmp := ".edit-" + rand.Text()
	f, err := dir.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer dir.Remove(tmp)
	_, err = io.WriteString(f, data)
	cerr := f.Close()
	if err != nil {
		return err
	}
	if cerr != nil {
		return cerr
	}
	return dir.Rename(tmp, name)
}
func checkWorkflow(flow string) error {
	var shape struct {
		Version int
		Routes  []struct{ Steps []json.RawMessage }
	}
	if len(flow) > draftBudget || json.Unmarshal([]byte(flow), &shape) != nil || shape.Version != 2 || len(shape.Routes) == 0 {
		return errors.New("请提供有路线和步骤的 v2 流程")
	}
	for _, route := range shape.Routes {
		if len(route.Steps) == 0 {
			return errors.New("路线缺少步骤")
		}
	}
	return nil
}

// 更新一次只替换一个文件；新建在独占的目录内写入，绝不合并或覆盖同名包。
func mutateDraft(cwd, action, slug, revision string, md, flow *string) (any, error) {
	if !validDraftSlug(slug) {
		return nil, errors.New("无效的草稿编号")
	}
	if md != nil {
		m, err := draftMeta(*md)
		if err != nil {
			return nil, err
		}
		if m.Name != slug {
			return nil, errors.New("技能名须与草稿编号相同")
		}
	}
	if flow != nil {
		if err := checkWorkflow(*flow); err != nil {
			return nil, err
		}
	}
	create := action == "SkillCreate"
	if create && md == nil || action == "SkillUpdate" && (md == nil) == (flow == nil) {
		return nil, errors.New("创建须提供 markdown；修改一次只指定 markdown 或 workflow")
	}
	base, err := openDraftBase(cwd, create)
	if err != nil {
		return nil, err
	}
	defer base.Close()
	if create {
		if err = base.Mkdir(slug, 0700); err != nil {
			return nil, err
		}
	}
	dir, err := openPlainDir(base, slug)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if !create {
		d, err := getDraft(dir, slug)
		if err != nil {
			return nil, err
		}
		if revision != d.Revision {
			return nil, staleSkill
		}
	}
	if action == "SkillDelete" {
		// 从目录移除整包，不递归擦除文件。附属材料随同保存在本工作区的隐藏备份内。
		target := ".removed-" + rand.Text()
		if err := base.Rename(slug, target); err != nil {
			return nil, err
		}
		return map[string]string{"status": "deleted", "id": "draft:" + slug, "backup": draftBase + "/" + target}, nil
	}
	if !create && action != "SkillUpdate" {
		return nil, errors.New("未知操作")
	}
	if md != nil {
		err = writeDraftFile(dir, draftManifest, *md)
	}
	if err == nil && flow != nil {
		err = writeDraftFile(dir, draftWorkflow, *flow)
	}
	if err != nil {
		if create {
			_ = dir.Remove(draftManifest)
			_ = base.Remove(slug)
		}
		return nil, err
	}
	d, err := getDraft(dir, slug)
	return d.skillItem, err
}
func draftSearch(cwd, query string) ([]skillItem, error) {
	items := []skillItem{}
	base, err := openDraftBase(cwd, false)
	if errors.Is(err, fs.ErrNotExist) {
		return items, nil
	}
	if err != nil {
		return nil, err
	}
	defer base.Close()
	entries, err := fs.ReadDir(base.FS(), ".")
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		slug := entry.Name()
		if !entry.IsDir() || !validDraftSlug(slug) {
			continue
		}
		dir, err := openPlainDir(base, slug)
		if err != nil {
			continue
		}
		d, err := getDraft(dir, slug)
		dir.Close()
		if err == nil && skillMatches(query, d.skillItem) {
			items = append(items, d.skillItem)
		}
	}
	return items, nil
}
func skillMatches(query string, s skillItem) bool {
	return strings.Contains(strings.ToLower(fmt.Sprint(s.Name, " ", s.Description, " ", s.ID)), strings.ToLower(strings.TrimSpace(query)))
}
