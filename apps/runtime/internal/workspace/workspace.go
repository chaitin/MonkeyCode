// [INPUT]: 依赖会话 cwd、文件系统、文件 URI 规则与有界 Git 子进程。
// [OUTPUT]: 提供工作区目录和 Git 查询；只读预览、状态与文件链接另支持执行设备临时文件。
// [POS]: 工作区路径边界；文件引用验证和远程链接签发复用相同校验及错误分类。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// Package workspace 是会话工作区的浏览入口（docs/LOCAL-STORAGE.md）：列目录、读文件、git 改动与 diff、模糊搜索。
// 只访问会话工作区；逐层检查，连目录符号链接也不跟随。
package workspace

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

const (
	maxPreviewBytes      = 2 * 1024 * 1024
	maxImagePreviewBytes = 12 * 1024 * 1024
	gitTimeout           = 10 * time.Second
	defaultGitLimit      = 2 * 1024 * 1024
)

var imageTypes = map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp", ".avif": "image/avif"}

var errInvalidWorkspacePath = errors.New("Invalid workspace path")
var errOutsideWorkspace = errors.New("Path is outside the workspace")
var errWorkspaceSymlink = errors.New("Workspace symlinks are not followed")

// Inside 判断 path 是否在 root 之内（含 root 自身）。
func Inside(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel))
}

// Root 是会话工作区的真实路径。
func Root(cwd string) (string, error) {
	return filepath.EvalSymlinks(cwd)
}

// fromFileURI：消息里的附件引用是 file: URI，转成路径后与绝对路径同样处理；转不了的原样交给后面的校验拒绝。
func fromFileURI(input string) string {
	if !strings.HasPrefix(input, "file:") {
		return input
	}
	path, err := store.FileURLToPath(input)
	if err != nil {
		return input
	}
	return path
}

// InputPath 把客户端给的路径（绝对、file: URI 或相对）映射到真实根下。
func InputPath(originalCwd, root, input string) string {
	path := fromFileURI(input)
	original := filepath.Clean(originalCwd)
	if filepath.IsAbs(path) {
		clean := filepath.Clean(path)
		if Inside(original, clean) {
			rel, _ := filepath.Rel(original, clean)
			return filepath.Join(root, rel)
		}
	}
	return path
}

// Path 校验浏览入口的路径：必须在工作区内，逐层不跟随符号链接。
func Path(root, input string) (string, error) {
	if strings.ContainsRune(input, 0) {
		return "", errInvalidWorkspacePath
	}
	if input == "" {
		input = "."
	}
	path := input
	if !filepath.IsAbs(path) {
		path = filepath.Join(root, path)
	}
	path = filepath.Clean(path)
	if !Inside(root, path) {
		return "", errOutsideWorkspace
	}
	rel, _ := filepath.Rel(root, path)
	current := root
	if rel != "." {
		for _, part := range strings.Split(rel, string(filepath.Separator)) {
			if part == "" {
				continue
			}
			current = filepath.Join(current, part)
			info, err := os.Lstat(current)
			if err != nil {
				return "", err
			}
			if info.Mode()&os.ModeSymlink != 0 {
				return "", errWorkspaceSymlink
			}
		}
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	if !Inside(root, real) {
		return "", errOutsideWorkspace
	}
	return path, nil
}

// LinkPath 将客户端路径映射为 /files 可用的工作区相对路径或临时文件引用。
// 与 Read/Stat 共用获准预览根；其他越界路径仍拒绝。
func LinkPath(originalCwd, root, input string) (string, error) {
	selected, relative, err := PreviewLocation(originalCwd, root, input)
	if err != nil {
		return "", err
	}
	if selected != root {
		if _, err := Path(selected, relative); err != nil {
			return "", err
		}
		return previewReference(root, selected, relative), nil
	}
	mapped := InputPath(originalCwd, root, input)
	path := mapped
	if filepath.IsAbs(path) {
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return "", errors.New("invalid_workspace_path")
		}
		path = rel
	}
	path = filepath.Clean(path)
	if path == ".." || strings.HasPrefix(path, ".."+string(filepath.Separator)) || filepath.IsAbs(path) {
		return "", errors.New("invalid_workspace_path")
	}
	return filepath.ToSlash(path), nil
}

// Entry 是目录里的一项。
type Entry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Kind string `json:"kind"`
}

// Directory 是列目录的结果。
type Directory struct {
	Path       string  `json:"path"`
	Entries    []Entry `json:"entries"`
	NextOffset *int    `json:"nextOffset"`
}

// List 列出工作区目录：目录在前、名字不分大小写，一页 500 条。
func List(originalCwd, root, input string, offset int) (*Directory, error) {
	if offset < 0 {
		return nil, errors.New("Invalid directory offset")
	}
	path, err := Path(root, InputPath(originalCwd, root, input))
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.IsDir() != b.IsDir() {
			return a.IsDir()
		}
		return text.CompareNames(a.Name(), b.Name()) < 0
	})
	out := &Directory{Path: path, Entries: []Entry{}}
	end := offset + 500
	if end > len(entries) {
		end = len(entries)
	}
	for i := offset; i < end; i++ {
		entry := entries[i]
		kind := "file"
		if entry.Type()&os.ModeSymlink != 0 {
			kind = "symlink"
		} else if entry.IsDir() {
			kind = "directory"
		}
		out.Entries = append(out.Entries, Entry{Name: entry.Name(), Path: filepath.Join(path, entry.Name()), Kind: kind})
	}
	if end < len(entries) {
		next := end
		out.NextOffset = &next
	}
	return out, nil
}

// Preview 是读文件的结果。
type Preview struct {
	Path     string  `json:"path"`
	Kind     string  `json:"kind"`
	Reason   string  `json:"reason,omitempty"`
	ImageURL string  `json:"imageUrl,omitempty"`
	Content  *string `json:"content,omitempty"`
}

// PreviewFile 读一个文件：图片整张以 data URL 下发，文本按 UTF-8，太大或二进制给出原因。
func PreviewFile(path string) (*Preview, error) {
	return previewFile(path, os.Lstat, os.ReadFile)
}

func previewFile(path string, lstat func(string) (os.FileInfo, error), readFile func(string) ([]byte, error)) (*Preview, error) {
	base := &Preview{Path: path}
	ext := strings.ToLower(filepath.Ext(path))
	limit := int64(maxPreviewBytes)
	if imageTypes[ext] != "" {
		limit = maxImagePreviewBytes
	}
	before, err := lstat(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || isNotDir(err) {
			base.Kind, base.Reason = "unavailable", "missing"
			return base, nil
		}
		return nil, err
	}
	if !before.Mode().IsRegular() {
		base.Kind, base.Reason = "unavailable", "not_file"
		return base, nil
	}
	if before.Size() > limit {
		base.Kind, base.Reason = "unavailable", "too_large"
		return base, nil
	}
	data, err := readFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			base.Kind, base.Reason = "unavailable", "missing"
			return base, nil
		}
		return nil, err
	}
	if int64(len(data)) > limit {
		base.Kind, base.Reason = "unavailable", "too_large"
		return base, nil
	}
	if mime := imageTypes[ext]; mime != "" {
		base.Kind = "image"
		base.ImageURL = "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
		return base, nil
	}
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		base.Kind, base.Reason = "unavailable", "binary"
		return base, nil
	}
	content := string(data)
	base.Content = &content
	switch ext {
	case ".html", ".htm":
		base.Kind = "html"
	case ".md", ".markdown":
		base.Kind = "markdown"
	default:
		base.Kind = "text"
	}
	return base, nil
}

func isNotDir(err error) bool { return strings.Contains(err.Error(), "not a directory") }

// Read 通过选定根目录的句柄读取，临时目录不允许穿过子级符号链接。
func Read(originalCwd, root, input string) (*Preview, error) {
	selected, mapped, err := PreviewLocation(originalCwd, root, input)
	if err != nil {
		return nil, err
	}
	path, err := Path(selected, mapped)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || isNotDir(err) {
			target := mapped
			if !filepath.IsAbs(target) {
				target = filepath.Join(selected, target)
			}
			return &Preview{Path: filepath.Clean(target), Kind: "unavailable", Reason: "missing"}, nil
		}
		return nil, err
	}
	handle, err := os.OpenRoot(selected)
	if err != nil {
		return nil, err
	}
	defer handle.Close()
	preview, err := previewFile(mapped, handle.Lstat, func(name string) ([]byte, error) {
		file, err := handle.Open(name)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		return io.ReadAll(io.LimitReader(file, maxImagePreviewBytes+1))
	})
	if preview != nil {
		preview.Path = path
	}
	return preview, err
}

// StatInfo 是一个工作区文件的轻量指纹。
type StatInfo struct {
	Path    string `json:"path"`
	Exists  bool   `json:"exists"`
	Size    int64  `json:"size"`
	MtimeMs int64  `json:"mtimeMs"`
}

// Stat 复用 Read 的路径校验，只回大小与修改时间；文件不在、不是常规文件或被拒绝时 exists 为假。
func Stat(originalCwd, root, input string) (*StatInfo, error) {
	selected, mapped, err := PreviewLocation(originalCwd, root, input)
	if err != nil {
		return &StatInfo{Path: input, Exists: false}, nil
	}
	path, err := Path(selected, mapped)
	if err != nil {
		target := mapped
		if !filepath.IsAbs(target) {
			target = filepath.Join(selected, target)
		}
		return &StatInfo{Path: filepath.Clean(target), Exists: false}, nil
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return &StatInfo{Path: path, Exists: false}, nil
	}
	return &StatInfo{Path: path, Exists: true, Size: info.Size(), MtimeMs: info.ModTime().UnixMilli()}, nil
}

// GitResult 是一次 git 调用的输出。
type GitResult struct {
	Code      int
	Output    string
	Truncated bool
}

// RunGit 是加固过的 git 子进程：干净环境、不跑 hooks 和 fsmonitor、10 秒超时、输出封顶；stderr 丢弃。
func RunGit(cwd string, args []string, limit int, overrides []string) (*GitResult, error) {
	return runGitIndex(cwd, args, limit, overrides, "", "")
}
func runGitIndex(cwd string, args []string, limit int, overrides []string, index, input string) (*GitResult, error) {
	if limit <= 0 {
		limit = defaultGitLimit
	}
	ctx, cancel := context.WithTimeout(context.Background(), gitTimeout)
	defer cancel()
	full := append([]string{"--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath="}, overrides...)
	full = append(full, "-C", cwd)
	full = append(full, args...)
	cmd := exec.CommandContext(ctx, "git", full...)
	env := []string{}
	for _, entry := range os.Environ() {
		name := entry
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name = entry[:index]
		}
		switch name {
		case "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_OPTIONAL_LOCKS", "GIT_NO_LAZY_FETCH", "GIT_ALLOW_PROTOCOL", "GIT_TERMINAL_PROMPT":
			continue
		}
		if regexp.MustCompile(`^GIT_CONFIG_(?:KEY|VALUE)_\d+$`).MatchString(name) {
			continue
		}
		env = append(env, entry)
	}
	cmd.Env = append(env, "GIT_OPTIONAL_LOCKS=0", "GIT_NO_LAZY_FETCH=1", "GIT_ALLOW_PROTOCOL=", "GIT_TERMINAL_PROMPT=0")
	if index != "" {
		cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+index)
	}
	if input != "" {
		cmd.Stdin = strings.NewReader(input)
	}
	var stdout bytes.Buffer
	cmd.Stdout = &limitedWriter{buffer: &stdout, limit: limit}
	err := cmd.Run()
	result := &GitResult{Output: stdout.String()}
	if writer := cmd.Stdout.(*limitedWriter); writer.truncated {
		result.Truncated = true
	}
	if ctx.Err() != nil {
		return nil, errors.New("Git request timed out")
	}
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			result.Code = exitErr.ExitCode()
			return result, nil
		}
		if errors.Is(err, exec.ErrNotFound) {
			return nil, err
		}
		if result.Truncated {
			result.Code = -1
			return result, nil
		}
		return nil, err
	}
	return result, nil
}

type limitedWriter struct {
	buffer    *bytes.Buffer
	limit     int
	truncated bool
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	remaining := w.limit - w.buffer.Len()
	if remaining < 0 {
		remaining = 0
	}
	if len(p) > remaining {
		w.buffer.Write(p[:remaining])
		w.truncated = true
		return len(p), nil
	}
	w.buffer.Write(p)
	return len(p), nil
}

// Git：只读 git 调用；status / diff 之前先禁掉过滤驱动。
func Git(cwd string, args []string, limit int) (*GitResult, error) {
	var overrides []string
	if len(args) > 0 && (args[0] == "status" || args[0] == "diff") {
		config, err := RunGit(cwd, []string{"config", "--null", "--name-only", "--list"}, 0, nil)
		if err != nil {
			return nil, err
		}
		if config.Code != 0 || config.Truncated {
			return nil, errors.New("Unable to inspect Git filter configuration")
		}
		filters := map[string]bool{}
		for _, key := range strings.Split(config.Output, "\x00") {
			if strings.HasPrefix(key, "filter.") {
				if index := strings.LastIndexByte(key, '.'); index > 0 {
					filters[key[:index]] = true
				}
			}
		}
		var names []string
		for name := range filters {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, filter := range names {
			overrides = append(overrides, "-c", filter+".clean=", "-c", filter+".process=", "-c", filter+".required=false")
		}
		args = append([]string{args[0], "--ignore-submodules=all"}, args[1:]...)
	}
	return RunGit(cwd, args, limit, overrides)
}

// Change 是工作区里的一处 git 改动。
type Change struct {
	Path         string `json:"path"`
	PreviousPath string `json:"previousPath,omitempty"`
	Operation    string `json:"operation"`
	Staged       bool   `json:"staged"`
}

// Changes 是 git 改动列表。
type Changes struct {
	Git   bool     `json:"git"`
	Files []Change `json:"files"`
}

// ParseGitStatus 解析 `git status --porcelain=v1 -z`。
func ParseGitStatus(output, root, cwd string) []Change {
	parts := strings.Split(output, "\x00")
	files := []Change{}
	for index := 0; index < len(parts); index++ {
		row := parts[index]
		if len(row) < 4 {
			continue
		}
		status := row[:2]
		path := filepath.Join(root, filepath.FromSlash(row[3:]))
		previous := ""
		if strings.ContainsAny(status, "RC") {
			index++
			if index < len(parts) {
				previous = filepath.Join(root, filepath.FromSlash(parts[index]))
			} else {
				previous = root
			}
		}
		if !Inside(cwd, path) {
			continue
		}
		operation := "updated"
		switch {
		case strings.Contains(status, "U") || status == "AA" || status == "DD":
			operation = "conflict"
		case strings.Contains(status, "R"):
			operation = "renamed"
		case strings.Contains(status, "D"):
			operation = "deleted"
		case status == "??" || strings.Contains(status, "A"):
			operation = "created"
		}
		files = append(files, Change{Path: path, PreviousPath: previous, Operation: operation, Staged: status[0] != ' ' && status[0] != '?'})
	}
	return files
}

// CurrentBranch supports repository subdirectories and linked worktrees without writing Git metadata.
// Non-repositories, detached HEADs and unavailable Git produce no branch.
func CurrentBranch(cwd string) string {
	result, err := Git(cwd, []string{"symbolic-ref", "--quiet", "--short", "HEAD"}, 4096)
	if err != nil || result.Code != 0 || result.Truncated {
		return ""
	}
	return strings.TrimSpace(result.Output)
}

// GitMetadata distinguishes a detached repository from a directory without Git.
func GitMetadata(cwd string) (bool, string) {
	if branch := CurrentBranch(cwd); branch != "" {
		return true, branch
	}
	result, err := Git(cwd, []string{"rev-parse", "--git-dir"}, 4096)
	return err == nil && result.Code == 0 && !result.Truncated, ""
}

// GitChanges 是某个目录里的 git 变更；不是仓库或本机没有 git 时按"没有 git"返回。
func GitChanges(cwd string) (*Changes, error) {
	top, err := Git(cwd, []string{"rev-parse", "--show-toplevel"}, 0)
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return &Changes{Git: false, Files: []Change{}}, nil
		}
		return nil, err
	}
	if top.Code != 0 {
		return &Changes{Git: false, Files: []Change{}}, nil
	}
	status, err := Git(cwd, []string{"status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."}, 0)
	if err != nil {
		return nil, err
	}
	if status.Code != 0 || status.Truncated {
		return nil, errors.New("Unable to read workspace changes")
	}
	return &Changes{Git: true, Files: ParseGitStatus(status.Output, strings.TrimSpace(top.Output), cwd)}, nil
}

// Diff 是一个文件的改动。
type Diff struct {
	Path      string `json:"path"`
	Diff      string `json:"diff"`
	Truncated bool   `json:"truncated"`
	Untracked bool   `json:"untracked"`
}

// FileDiff 给出 changes 里某个路径的 diff。
func FileDiff(originalCwd, root, input string) (*Diff, error) {
	mapped := InputPath(originalCwd, root, input)
	changes, err := GitChanges(root)
	if err != nil {
		return nil, err
	}
	var file *Change
	for i := range changes.Files {
		if changes.Files[i].Path == mapped {
			file = &changes.Files[i]
		}
	}
	if file == nil {
		return nil, errors.New("File is not part of the workspace changes")
	}
	// 删除的文件没有可解析的末级路径，仍要检查其父目录没有离开工作区
	if _, err := Path(root, filepath.Dir(mapped)); err != nil {
		return nil, err
	}
	top, err := Git(root, []string{"rev-parse", "--show-toplevel"}, 0)
	if err != nil {
		return nil, err
	}
	head, err := Git(root, []string{"rev-parse", "--verify", "HEAD"}, 0)
	if err != nil {
		return nil, err
	}
	topDir := strings.TrimSpace(top.Output)
	rel, _ := filepath.Rel(topDir, mapped)
	args := []string{"diff", "--no-ext-diff", "--no-textconv", "--no-color"}
	if head.Code == 0 {
		args = append(args, "HEAD")
	} else {
		args = append(args, "--cached")
	}
	args = append(args, "--", rel)
	diff, err := Git(topDir, args, 512*1024)
	if err != nil {
		return nil, err
	}
	if diff.Code != 0 && !diff.Truncated {
		return nil, errors.New("Unable to read file changes")
	}
	return &Diff{Path: mapped, Diff: diff.Output, Truncated: diff.Truncated, Untracked: diff.Output == "" && file.Operation == "created"}, nil
}
