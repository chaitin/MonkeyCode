// [INPUT]: 依赖 profile 路径、设备文件引用校验与 JSON 文件读写。
// [OUTPUT]: 提供项目书签与含单段/多段引用快照的草稿类型，以及项目读写、排序和草稿读取函数。
// [POS]: runtime 的 profile 数据文件边界；projects.json 与 drafts.json 按账号目录保存。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/google/uuid"
)

// profile 根下的本机文件：projects.json（项目书签）、drafts.json（输入框草稿）。

// Project 是本机项目书签；missing 每次读取时现算，不落盘。
type Project struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Cwd       string `json:"cwd"`
	CreatedAt string `json:"createdAt"`
	Expanded  *bool  `json:"expanded,omitempty"`
	Sort      string `json:"sort,omitempty"`
	Missing   bool   `json:"missing,omitempty"`
}

// FolderAvailable 检查路径此刻是否指向一个可用目录。
func FolderAvailable(cwd string) bool {
	info, err := os.Stat(cwd)
	return err == nil && info.IsDir()
}

// Projects 读项目列表并标出文件夹已不可用的项目。
func Projects(profileDir string) ([]Project, error) {
	var projects []Project
	if _, err := readJSON(filepath.Join(profileDir, "projects.json"), &projects); err != nil {
		return nil, err
	}
	out := make([]Project, 0, len(projects))
	for _, project := range projects {
		project.Missing = !FolderAvailable(project.Cwd)
		out = append(out, project)
	}
	return out, nil
}

type DraftFile struct {
	BrowserAnnotation *BrowserAnnotation `json:"browserAnnotation,omitempty"`
	Name              string             `json:"name"`
	URI               string             `json:"uri"`
	Size              *float64           `json:"size,omitempty"`
	FileRef           *device.FileRef    `json:"fileRef,omitempty"`
}

type Draft struct {
	FileSelections []SourceSelection `json:"fileSelections,omitempty"`
	Text           string            `json:"text"`
	Files          []DraftFile       `json:"files"`
	Quote          *MessageQuote     `json:"quote,omitempty"`
	Quotes         []*MessageQuote   `json:"quotes,omitempty"`
}

type DraftBook struct {
	Sessions    map[string]Draft `json:"sessions"`
	NewSessions map[string]Draft `json:"newSessions"`
}

const maxDraftText = 200_000
const maxDraftFiles = 100

// RawDraft 是客户端给的草稿（未校验）。
type RawDraft struct {
	FileSelections json.RawMessage `json:"fileSelections,omitempty"`
	Text           any             `json:"text"`
	Files          []any           `json:"files"`
	Quote          json.RawMessage `json:"quote,omitempty"`
	Quotes         json.RawMessage `json:"quotes,omitempty"`
}

// validateDraft 与 validateDraft 一致：空草稿等于没有草稿；超限或坏文件视为无效。
func validateDraft(raw RawDraft) (Draft, bool) {
	text, _ := raw.Text.(string)
	if len(text) > maxDraftText*2 {
		return Draft{}, false
	}
	if len(raw.Files) > maxDraftFiles {
		return Draft{}, false
	}
	files := make([]DraftFile, 0, len(raw.Files))
	for _, item := range raw.Files {
		file := record(item)
		name, nameOK := file["name"].(string)
		uri, uriOK := file["uri"].(string)
		if file == nil || !nameOK || !uriOK {
			return Draft{}, false
		}
		draftFile := DraftFile{Name: name, URI: uri}
		if value, present := file["browserAnnotation"]; present {
			raw, _ := json.Marshal(value)
			annotation, err := ParseBrowserAnnotation(raw)
			if err != nil {
				return Draft{}, false
			}
			draftFile.BrowserAnnotation = annotation
		}
		if value, supplied := file["fileRef"]; supplied {
			data, _ := json.Marshal(value)
			ref, err := device.ParseFileRef(data)
			if err != nil {
				return Draft{}, false
			}
			draftFile.FileRef = &ref
		}
		if size, ok := file["size"].(float64); ok {
			draftFile.Size = &size
		}
		files = append(files, draftFile)
	}
	quote, quotes, err := ParseMessageQuoteFields(raw.Quote, raw.Quotes)
	if err != nil {
		return Draft{}, false
	}
	selections, err := ParseSourceSelections(raw.FileSelections)
	if err != nil || text == "" && len(files) == 0 && len(MessageQuotes(quote, quotes)) == 0 && len(selections) == 0 {
		return Draft{}, false
	}
	return Draft{Text: text, Files: files, Quote: quote, Quotes: quotes, FileSelections: selections}, true
}

// Drafts 读草稿本；单条坏了就当它不存在。
func Drafts(profileDir string) (*DraftBook, error) {
	var value struct {
		Sessions    map[string]RawDraft `json:"sessions"`
		NewSessions map[string]RawDraft `json:"newSessions"`
	}
	if _, err := readJSON(filepath.Join(profileDir, "drafts.json"), &value); err != nil {
		return nil, err
	}
	book := func(input map[string]RawDraft) map[string]Draft {
		out := map[string]Draft{}
		for key, raw := range input {
			if draft, ok := validateDraft(raw); ok {
				out[key] = draft
			}
		}
		return out
	}
	return &DraftBook{Sessions: book(value.Sessions), NewSessions: book(value.NewSessions)}, nil
}

// 项目书签的写路径（与 store/projects.ts 对应）。抛出的原因码由运行时边界放进错误的结构化字段。

var ProjectErrors = map[string]bool{"project_name_invalid": true, "project_folder_invalid": true, "project_folder_exists": true, "project_folder_missing": true, "project_not_found": true}

var projectSorts = map[string]bool{"updated-desc": true, "updated-asc": true, "created-desc": true, "created-asc": true}

func projectsFile(profileDir string) string { return filepath.Join(profileDir, "projects.json") }

// readProjects 是落盘的原样记录；所有写路径都基于它，免得把 missing 这种派生字段写回文件。
func readProjects(profileDir string) ([]Project, error) {
	var projects []Project
	if _, err := readJSON(projectsFile(profileDir), &projects); err != nil {
		return nil, err
	}
	if projects == nil {
		projects = []Project{}
	}
	return projects, nil
}

func markProjects(projects []Project) []Project {
	out := make([]Project, 0, len(projects))
	for _, project := range projects {
		project.Missing = !FolderAvailable(project.Cwd)
		out = append(out, project)
	}
	return out
}

// projectFolder 归一化成真实路径并确认它是个已存在的目录。
func projectFolder(input any) (string, error) {
	path, ok := input.(string)
	if !ok || !filepath.IsAbs(path) {
		return "", errors.New("project_folder_invalid")
	}
	cwd, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", errors.New("project_folder_invalid")
	}
	info, err := os.Stat(cwd)
	if err != nil || !info.IsDir() {
		return "", errors.New("project_folder_invalid")
	}
	return cwd, nil
}

func projectName(input any) (string, error) {
	name, _ := input.(string)
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 80 {
		return "", errors.New("project_name_invalid")
	}
	return name, nil
}

// projectsMu 串行化 projects.json 的读改写：RPC 请求并发执行
var projectsMu sync.Mutex

// CreateProject 新建书签：同一个文件夹只能加一次。
func CreateProject(profileDir string, nameInput, cwdInput any) (*Project, error) {
	projectsMu.Lock()
	defer projectsMu.Unlock()
	name, err := projectName(nameInput)
	if err != nil {
		return nil, err
	}
	cwd, err := projectFolder(cwdInput)
	if err != nil {
		return nil, err
	}
	projects, err := readProjects(profileDir)
	if err != nil {
		return nil, err
	}
	for _, project := range projects {
		if project.Cwd == cwd {
			return nil, errors.New("project_folder_exists")
		}
	}
	project := Project{ID: uuid.NewString(), Name: name, Cwd: cwd, CreatedAt: nowISO()}
	if err := writeJSON(projectsFile(profileDir), append([]Project{project}, projects...)); err != nil {
		return nil, err
	}
	return &project, nil
}

// MoveProject 调整顺序：把 id 插到 beforeID 前面，toEnd 表示移到末尾；文件里的数组顺序就是侧栏顺序。
func MoveProject(profileDir, id string, beforeID string, toEnd bool) ([]Project, error) {
	projectsMu.Lock()
	defer projectsMu.Unlock()
	projects, err := readProjects(profileDir)
	if err != nil {
		return nil, err
	}
	index := -1
	for i, project := range projects {
		if project.ID == id {
			index = i
		}
	}
	if index < 0 {
		return nil, errors.New("project_not_found")
	}
	if !toEnd && beforeID == id {
		return markProjects(projects), nil
	}
	project := projects[index]
	rest := append(append([]Project{}, projects[:index]...), projects[index+1:]...)
	target := len(rest)
	if !toEnd {
		target = -1
		for i, item := range rest {
			if item.ID == beforeID {
				target = i
			}
		}
		if target < 0 {
			return nil, errors.New("project_not_found")
		}
	}
	ordered := append(append(append([]Project{}, rest[:target]...), project), rest[target:]...)
	if err := writeJSON(projectsFile(profileDir), ordered); err != nil {
		return nil, err
	}
	return markProjects(ordered), nil
}

// UpdateProject 改名、换文件夹，或记住侧栏是否展开、任务怎么排。
func UpdateProject(profileDir string, input map[string]any) (*Project, error) {
	projectsMu.Lock()
	defer projectsMu.Unlock()
	id, _ := input["id"].(string)
	projects, err := readProjects(profileDir)
	if err != nil {
		return nil, err
	}
	index := -1
	for i, project := range projects {
		if project.ID == id {
			index = i
		}
	}
	if index < 0 {
		return nil, errors.New("project_not_found")
	}
	project := projects[index]
	if raw, present := input["name"]; present && raw != nil {
		name, err := projectName(raw)
		if err != nil {
			return nil, err
		}
		project.Name = name
	}
	// 换文件夹：项目的身份是 id，路径只是它当前指向哪里。文件夹被改名或移走之后，这是把书签接回去的办法
	if raw, present := input["cwd"]; present && raw != nil {
		cwd, err := projectFolder(raw)
		if err != nil {
			return nil, err
		}
		for _, other := range projects {
			if other.ID != id && other.Cwd == cwd {
				return nil, errors.New("project_folder_exists")
			}
		}
		project.Cwd = cwd
	}
	if expanded, ok := input["expanded"].(bool); ok {
		project.Expanded = &expanded
	}
	// 排序只是本机的显示偏好，认不出来的值保持原样
	if sort, ok := input["sort"].(string); ok && projectSorts[sort] {
		project.Sort = sort
	}
	projects[index] = project
	if err := writeJSON(projectsFile(profileDir), projects); err != nil {
		return nil, err
	}
	marked := project
	marked.Missing = !FolderAvailable(project.Cwd)
	return &marked, nil
}

// RemoveProject 只删这条书签：会话自己记着 projectId，匹配不上就回到主列表。
func RemoveProject(profileDir, id string) ([]Project, error) {
	projectsMu.Lock()
	defer projectsMu.Unlock()
	projects, err := readProjects(profileDir)
	if err != nil {
		return nil, err
	}
	rest := []Project{}
	for _, project := range projects {
		if project.ID != id {
			rest = append(rest, project)
		}
	}
	if len(rest) == len(projects) {
		return nil, errors.New("project_not_found")
	}
	if err := writeJSON(projectsFile(profileDir), rest); err != nil {
		return nil, err
	}
	return markProjects(rest), nil
}
