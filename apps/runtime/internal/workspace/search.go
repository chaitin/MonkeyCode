// [INPUT]: 依赖工作区文件表、Git 和文本规范化。
// [OUTPUT]: 提供有界模糊搜索、查询规范化与索引回收。
// [POS]: 输入框文件引用的候选源；索引按工作区隔离。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 输入框 @ 引用文件的候选来源：整个工作区的文件表。git 在就用 ls-files 拿已跟踪和未忽略的未跟踪文件，
// 天然遵守 .gitignore；不是仓库时有界地遍历目录。表按工作区缓存几秒，一次敲字只做内存匹配。

// IgnoredDirectories 是引擎 Glob 工具默认跳过的目录，加上会话自己的 .monkeyai。
var IgnoredDirectories = map[string]bool{".git": true, "node_modules": true, "vendor": true, ".venv": true, "__pycache__": true, ".next": true, "dist": true, "build": true, ".idea": true, ".vscode": true, ".monkeyai": true}

const (
	// IndexFileLimit 是索引里的文件数上限
	IndexFileLimit = 20_000
	indexTTL       = 10 * time.Second
	indexKeep      = 10 * time.Minute
	gitOutputLimit = 16 * 1024 * 1024
	// SearchLimitDefault / SearchLimitMax 是一次搜索返回条数的默认与上限
	SearchLimitDefault = 50
	SearchLimitMax     = 200
	// SearchQueryMax 是查询去首尾空白后的码点上限
	SearchQueryMax = 256
)

// SearchEntry 是搜索结果里的一条。
type SearchEntry struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

// SearchResult 是一次搜索的结果。
type SearchResult struct {
	Entries   []SearchEntry `json:"entries"`
	Indexed   int           `json:"indexed"`
	Truncated bool          `json:"truncated"`
}

type indexedEntry struct {
	path      string
	kind      string
	lower     string
	nameStart int
}

func indexEntry(path, kind string) indexedEntry {
	return indexedEntry{path: path, kind: kind, lower: strings.ToLower(path), nameStart: strings.LastIndexByte(path, '/') + 1}
}

type workspaceIndex struct {
	entries   []indexedEntry
	changed   []SearchEntry
	truncated bool
}

type cachedIndex struct {
	at    time.Time
	done  chan struct{}
	index *workspaceIndex
	err   error
}

var indexes = struct {
	mu      sync.Mutex
	entries map[string]*cachedIndex
}{entries: map[string]*cachedIndex{}}

// ForgetIndex 在一轮结束后调用：模型改过的文件下一次搜索就能看到。
func ForgetIndex(cwd string) {
	indexes.mu.Lock()
	defer indexes.mu.Unlock()
	delete(indexes.entries, filepath.Clean(cwd))
	if real, err := filepath.EvalSymlinks(cwd); err == nil {
		delete(indexes.entries, real)
	}
}

func loadIndex(root string, fileLimit int) (*workspaceIndex, error) {
	now := time.Now()
	indexes.mu.Lock()
	for key, cached := range indexes.entries {
		if now.Sub(cached.at) > indexKeep {
			delete(indexes.entries, key)
		}
	}
	if cached, ok := indexes.entries[root]; ok && now.Sub(cached.at) < indexTTL {
		indexes.mu.Unlock()
		<-cached.done
		return cached.index, cached.err
	}
	entry := &cachedIndex{at: now, done: make(chan struct{})}
	indexes.entries[root] = entry
	indexes.mu.Unlock()
	entry.index, entry.err = buildIndex(root, fileLimit)
	close(entry.done)
	if entry.err != nil {
		indexes.mu.Lock()
		if indexes.entries[root] == entry {
			delete(indexes.entries, root)
		}
		indexes.mu.Unlock()
	}
	return entry.index, entry.err
}

func ignored(path string) bool {
	for _, part := range strings.Split(path, "/") {
		if IgnoredDirectories[part] {
			return true
		}
	}
	return false
}

type listing struct {
	files       []string
	directories []string
	truncated   bool
}

// listWithGit：git 在就拿已跟踪和未忽略的未跟踪文件；不是仓库或本机没有 git 时返回 nil。
func listWithGit(root string, limit int) *listing {
	result, err := RunGit(root, []string{"ls-files", "--cached", "--others", "-t", "--exclude-standard", "-z"}, gitOutputLimit, nil)
	if err != nil {
		return nil
	}
	if result.Code != 0 && !result.Truncated {
		return nil
	}
	rows := strings.Split(result.Output, "\x00")
	if result.Truncated && len(rows) > 0 {
		rows = rows[:len(rows)-1]
	}
	out := &listing{files: []string{}, directories: []string{}, truncated: result.Truncated}
	for _, row := range rows {
		if len(row) < 3 || row[1] != ' ' {
			continue
		}
		tag, path := row[0], row[2:]
		if tag == 'R' || tag == 'K' {
			continue
		}
		if tag == '?' && ignored(path) {
			continue
		}
		if strings.HasSuffix(path, "/") {
			out.directories = append(out.directories, strings.TrimSuffix(path, "/"))
			continue
		}
		if len(out.files) >= limit {
			out.truncated = true
			break
		}
		out.files = append(out.files, path)
	}
	return out
}

// walk：有界的广度优先遍历，跳过默认忽略目录，不跟随符号链接。
func walk(root string, limit int) *listing {
	out := &listing{files: []string{}, directories: []string{}}
	pending := []string{""}
	for next := 0; next < len(pending); next++ {
		dir := pending[next]
		full := root
		if dir != "" {
			full = filepath.Join(root, filepath.FromSlash(dir))
		}
		entries, err := os.ReadDir(full)
		if err != nil {
			continue
		}
		sort.SliceStable(entries, func(i, j int) bool { return text.CompareCodePoints(entries[i].Name(), entries[j].Name()) < 0 })
		for _, entry := range entries {
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			path := entry.Name()
			if dir != "" {
				path = dir + "/" + entry.Name()
			}
			if entry.IsDir() {
				if IgnoredDirectories[entry.Name()] {
					continue
				}
				out.directories = append(out.directories, path)
				pending = append(pending, path)
			} else if entry.Type().IsRegular() {
				if len(out.files) >= limit {
					out.truncated = true
					return out
				}
				out.files = append(out.files, path)
			}
		}
	}
	return out
}

func buildIndex(root string, limit int) (*workspaceIndex, error) {
	listed := listWithGit(root, limit)
	if listed == nil {
		listed = walk(root, limit)
	}
	files := map[string]bool{}
	for _, path := range listed.files {
		files[path] = true
	}
	directories := map[string]bool{}
	var directoryOrder []string
	addDirectory := func(path string) {
		if !directories[path] {
			directories[path] = true
			directoryOrder = append(directoryOrder, path)
		}
	}
	for _, path := range listed.directories {
		addDirectory(path)
	}
	for _, path := range listed.files {
		slash := strings.IndexByte(path, '/')
		for slash > 0 {
			addDirectory(path[:slash])
			next := strings.IndexByte(path[slash+1:], '/')
			if next < 0 {
				break
			}
			slash = slash + 1 + next
		}
	}
	entries := make([]indexedEntry, 0, len(directoryOrder)+len(listed.files))
	for _, path := range directoryOrder {
		entries = append(entries, indexEntry(path, "directory"))
	}
	for _, path := range listed.files {
		entries = append(entries, indexEntry(path, "file"))
	}
	changed := []SearchEntry{}
	if status, err := GitChanges(root); err == nil {
		for _, file := range status.Files {
			if file.Operation == "deleted" {
				continue
			}
			rel, err := filepath.Rel(root, file.Path)
			if err != nil {
				continue
			}
			posix := filepath.ToSlash(rel)
			if files[posix] {
				changed = append(changed, SearchEntry{Path: posix, Kind: "file"})
			}
		}
	}
	return &workspaceIndex{entries: entries, changed: changed, truncated: listed.truncated}, nil
}

// NormalizeQuery：去首尾空白，反斜杠当斜杠，去掉开头的 ./ 和 /；比较一律小写。
func NormalizeQuery(query string) string {
	value := strings.ReplaceAll(text.Trim(query), "\\", "/")
	for strings.HasPrefix(value, "./") {
		value = value[2:]
	}
	for strings.HasPrefix(value, "/") {
		value = value[1:]
	}
	return strings.ToLower(value)
}

func isBoundary(hay string, index int) bool {
	return index == 0 || strings.IndexByte("/._- ", hay[index-1]) >= 0
}

// scoreMatch：一条索引项对查询的得分；不匹配返回 false。
func scoreMatch(entry indexedEntry, needle string) (float64, bool) {
	if needle == "" {
		return 0, true
	}
	hay := entry.lower
	var score float64
	inName := -1
	if entry.nameStart <= len(hay) {
		if found := strings.Index(hay[entry.nameStart:], needle); found >= 0 {
			inName = entry.nameStart + found
		}
	}
	at := inName
	if at < 0 {
		at = strings.Index(hay, needle)
	}
	if at >= 0 {
		score = 100
		if at == entry.nameStart {
			score += 60
		} else if at > entry.nameStart {
			score += 30
		}
		if isBoundary(hay, at) {
			score += 20
		}
		if at+len(needle) == len(hay) {
			score += 10
		}
	} else {
		position := 0
		previous := -2
		for _, char := range []rune(needle) {
			found := strings.Index(hay[position:], string(char))
			if found < 0 {
				return 0, false
			}
			found += position
			if found == previous+1 {
				score += 8
			} else if isBoundary(hay, found) {
				score += 6
			} else {
				score += 1
			}
			if found >= entry.nameStart {
				score += 2
			}
			gap := float64(found - position)
			if gap > 10 {
				gap = 10
			}
			score -= gap * 0.5
			previous = found
			position = found + len(string(char))
		}
	}
	score -= float64(strings.Count(entry.path, "/")) * 1.5
	length := len(hay)
	if length > 120 {
		length = 120
	}
	score -= float64(length) * 0.05
	if entry.kind == "directory" {
		score -= 4
	}
	return score, true
}

func rankEntries(entries []indexedEntry, needle string, limit int) []SearchEntry {
	type scored struct {
		entry indexedEntry
		score float64
	}
	var matches []scored
	for _, entry := range entries {
		if score, ok := scoreMatch(entry, needle); ok {
			matches = append(matches, scored{entry: entry, score: score})
		}
	}
	sort.SliceStable(matches, func(i, j int) bool {
		a, b := matches[i], matches[j]
		if a.score != b.score {
			return a.score > b.score
		}
		if len(a.entry.path) != len(b.entry.path) {
			return len(a.entry.path) < len(b.entry.path)
		}
		return a.entry.path < b.entry.path
	})
	out := []SearchEntry{}
	for i := 0; i < len(matches) && i < limit; i++ {
		out = append(out, SearchEntry{Path: matches[i].entry.path, Kind: matches[i].entry.kind})
	}
	return out
}

// childrenOf：某个目录的直接子项，目录在前、按名字排序。
func childrenOf(entries []indexedEntry, prefix string) []SearchEntry {
	var out []indexedEntry
	for _, entry := range entries {
		if prefix != "" && !strings.HasPrefix(entry.lower, prefix) {
			continue
		}
		if strings.IndexByte(entry.path[minInt(len(prefix), len(entry.path)):], '/') >= 0 {
			continue
		}
		out = append(out, entry)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if (a.kind == "directory") != (b.kind == "directory") {
			return a.kind == "directory"
		}
		return text.CompareNames(a.path, b.path) < 0
	})
	result := []SearchEntry{}
	for _, entry := range out {
		result = append(result, SearchEntry{Path: entry.path, Kind: entry.kind})
	}
	return result
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// Search 搜索工作区：空查询列变更文件和顶层条目；以 / 结尾列该目录的直接子项；其余做模糊匹配。
func Search(root, query string, limit int) (*SearchResult, error) {
	index, err := loadIndex(root, IndexFileLimit)
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = SearchLimitDefault
	}
	needle := NormalizeQuery(query)
	var entries []SearchEntry
	switch {
	case needle == "":
		seen := map[string]bool{}
		for _, entry := range index.changed {
			seen[entry.Path] = true
		}
		entries = append([]SearchEntry{}, index.changed...)
		for _, entry := range childrenOf(index.entries, "") {
			if !seen[entry.Path] {
				entries = append(entries, entry)
			}
		}
		if len(entries) > limit {
			entries = entries[:limit]
		}
	case strings.HasSuffix(needle, "/"):
		entries = childrenOf(index.entries, needle)
		if len(entries) > limit {
			entries = entries[:limit]
		}
		if len(entries) == 0 {
			var directories []indexedEntry
			for _, entry := range index.entries {
				if entry.kind == "directory" {
					directories = append(directories, entry)
				}
			}
			entries = rankEntries(directories, strings.TrimSuffix(needle, "/"), limit)
		}
	default:
		entries = rankEntries(index.entries, needle, limit)
	}
	return &SearchResult{Entries: entries, Indexed: len(index.entries), Truncated: index.truncated}, nil
}

var _ = exec.ErrNotFound
