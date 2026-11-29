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

// 整包操作单独核对实际内容；普通查询不扫描、读取草稿的所有附属文件。
func draftTreeDigest(dir *os.Root) (string, error) {
	h := sha256.New()
	var seen int
	var remaining int64 = 50 << 20
	err := fs.WalkDir(dir.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		seen++
		if seen > 10000 {
			return errors.New("草稿条目过多，无法安全确认删除")
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%d:%s:%o:", len(path), path, info.Mode())
		switch {
		case info.IsDir():
			return nil
		case info.Mode()&fs.ModeSymlink != 0:
			target, err := dir.Readlink(filepath.FromSlash(path))
			if err != nil {
				return err
			}
			fmt.Fprintf(h, "%d:%s", len(target), target)
			return nil
		case info.Mode().IsRegular():
			if info.Size() > remaining {
				return errors.New("草稿超出整包核对上限")
			}
			f, err := dir.Open(filepath.FromSlash(path))
			if err != nil {
				return err
			}
			defer f.Close()
			sum := sha256.New()
			n, err := io.Copy(sum, io.LimitReader(f, remaining+1))
			if err != nil {
				return err
			}
			if n != info.Size() {
				return staleSkill
			}
			remaining -= n
			h.Write(sum.Sum(nil))
			return nil
		default:
			return fmt.Errorf("草稿包含不能核对的文件：%s", path)
		}
	})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// 在等待用户答复前关闭草稿目录；Windows 上打开的目录可能阻止后续移动。
func inspectDraftAction(cwd, slug, action, revision string) (draftDetail, string, error) {
	base, err := openDraftBase(cwd, false)
	if err != nil {
		return draftDetail{}, "", err
	}
	defer base.Close()
	dir, err := openPlainDir(base, slug)
	if err != nil {
		return draftDetail{}, "", err
	}
	defer dir.Close()
	d, err := getDraft(dir, slug)
	if err != nil || action == "SkillFind" {
		return d, "", err
	}
	if revision != d.Revision {
		return d, "", staleSkill
	}
	if action != "SkillDelete" {
		return d, "", nil
	}
	snapshot, err := draftTreeDigest(dir)
	return d, snapshot, err
}

func removeConfirmedDraft(cwd, slug, revision, snapshot string) (any, error) {
	if !validDraftSlug(slug) || snapshot == "" {
		return nil, staleSkill
	}
	base, err := openDraftBase(cwd, false)
	if err != nil {
		return nil, err
	}
	defer base.Close()
	parent, err := base.Open(".")
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	target := ".removed-" + rand.Text()
	if err = renameDraftExclusive(parent, slug, target); err != nil {
		return nil, err
	}
	return finishDraftArchive(base, parent, slug, target, revision, snapshot)
}

func verifyArchivedDraft(base *os.Root, target, slug, revision, snapshot string) error {
	dir, err := openPlainDir(base, target)
	if err != nil {
		return err
	}
	defer dir.Close()
	d, err := getDraft(dir, slug)
	if err != nil {
		return err
	}
	if d.Revision != revision {
		return staleSkill
	}
	now, err := draftTreeDigest(dir)
	if err != nil {
		return err
	}
	if now != snapshot {
		return staleSkill
	}
	return nil
}

// 校验实际移入备份的包，不在校验成功后再次移动原路径。回滚也绝不覆盖并发创建的同名项。
func finishDraftArchive(base *os.Root, parent *os.File, slug, target, revision, snapshot string) (any, error) {
	if err := verifyArchivedDraft(base, target, slug, revision, snapshot); err != nil {
		if restoreErr := renameDraftExclusive(parent, target, slug); restoreErr != nil {
			return nil, fmt.Errorf("未确认删除：%w；无法恢复到原名（%v），请检查备份 %s/%s，不要覆盖同名项", err, restoreErr, draftBase, target)
		}
		return nil, fmt.Errorf("未删除，已将草稿恢复到原位置：%w", err)
	}
	return map[string]string{"status": "deleted", "id": "draft:" + slug, "backup": draftBase + "/" + target, "restoreHint": "需要恢复时，在原草稿名称未被占用的情况下，将备份目录改回 " + slug + "。"}, nil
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
