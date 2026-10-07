package store

import (
	"os"
	"path/filepath"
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
	Name string   `json:"name"`
	URI  string   `json:"uri"`
	Size *float64 `json:"size,omitempty"`
}

type Draft struct {
	Text  string      `json:"text"`
	Files []DraftFile `json:"files"`
}

type DraftBook struct {
	Sessions    map[string]Draft `json:"sessions"`
	NewSessions map[string]Draft `json:"newSessions"`
}

const maxDraftText = 200_000
const maxDraftFiles = 100

// RawDraft 是客户端给的草稿（未校验）。
type RawDraft struct {
	Text  any   `json:"text"`
	Files []any `json:"files"`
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
		if size, ok := file["size"].(float64); ok {
			draftFile.Size = &size
		}
		files = append(files, draftFile)
	}
	if text == "" && len(files) == 0 {
		return Draft{}, false
	}
	return Draft{Text: text, Files: files}, true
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
