// [INPUT]: 依赖执行机器的目录、用户主目录和平台卷入口。
// [OUTPUT]: 提供创建会话前的目录分页和单层创建，共用并发及等待预算。
// [POS]: 目录选择的数据边界；创建与浏览使用相同的执行端路径简化规则，不要求已有会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	DirectoryPageEntries = 100
	DirectoryPathBytes   = 16 << 10
	directoryPageBytes   = 256 << 10
	directoryWait        = 5 * time.Second
)

var (
	ErrDirectoryPath        = errors.New("directory_path_invalid")
	ErrDirectoryUnavailable = errors.New("directory_unavailable")
	ErrDirectoryChanged     = errors.New("directory_changed")
	ErrDirectoryBusy        = errors.New("directory_busy")
	ErrDirectoryTimeout     = errors.New("directory_timeout")
	ErrDirectoryName        = errors.New("directory_name_invalid")
	ErrDirectoryExists      = errors.New("directory_exists")
	ErrDirectoryPermission  = errors.New("directory_permission_denied")
	ErrDirectoryCreate      = errors.New("directory_create_failed")
)

type DirectoryChoice struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Home bool   `json:"home,omitempty"`
}
type DirectoryPage struct {
	Path       string            `json:"path"`
	Parent     *string           `json:"parent"`
	Revision   string            `json:"revision"`
	Roots      []DirectoryChoice `json:"roots"`
	Entries    []DirectoryChoice `json:"entries"`
	NextOffset *int64            `json:"nextOffset"`
}
type DirectoryRequest struct {
	Path     string
	Offset   int64
	Revision string
}
type DirectoryCreateRequest struct {
	Path string
	Name string
}
type DirectoryCreated struct {
	Path string `json:"path"`
}
type DirectoryBrowser struct {
	workers chan struct{}
	home    func() (string, error)
	roots   func() []DirectoryChoice
	read    func(context.Context, DirectoryRequest) (*DirectoryPage, error)
}

func NewDirectoryBrowser() *DirectoryBrowser {
	b := &DirectoryBrowser{workers: make(chan struct{}, 4), home: os.UserHomeDir, roots: directoryRoots}
	b.read = b.browse
	return b
}

// 系统文件调用可能等待网络卷。调用超时后仍占工作槽，直到实际调用结束。
func (b *DirectoryBrowser) Browse(ctx context.Context, request DirectoryRequest) (*DirectoryPage, error) {
	return directoryCall(ctx, b.workers, func(ctx context.Context) (*DirectoryPage, error) { return b.read(ctx, request) })
}

func directoryCall[T any](ctx context.Context, workers chan struct{}, call func(context.Context) (*T, error)) (*T, error) {
	ctx, cancel := context.WithTimeout(ctx, directoryWait)
	defer cancel()
	if ctx.Err() != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, ErrDirectoryTimeout
		}
		return nil, ctx.Err()
	}
	select {
	case workers <- struct{}{}:
	default:
		return nil, ErrDirectoryBusy
	}
	type result struct {
		value *T
		err   error
	}
	done := make(chan result, 1)
	go func() {
		defer func() { <-workers }()
		value, err := call(ctx)
		done <- result{value, err}
	}()
	select {
	case result := <-done:
		if err := ctx.Err(); err != nil {
			result.value, result.err = nil, err
		}
		if errors.Is(result.err, context.DeadlineExceeded) {
			return nil, ErrDirectoryTimeout
		}
		return result.value, result.err
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, ErrDirectoryTimeout
		}
		return nil, ctx.Err()
	}
}

// 仅创建父目录下的一个名称；已有文件、目录和符号链接均不覆盖。
func (b *DirectoryBrowser) Create(ctx context.Context, request DirectoryCreateRequest) (*DirectoryCreated, error) {
	return directoryCall(ctx, b.workers, func(ctx context.Context) (*DirectoryCreated, error) {
		if !directoryPath(request.Path) {
			return nil, ErrDirectoryPath
		}
		name := request.Name
		if strings.TrimSpace(name) == "" || name == "." || name == ".." || !utf8.ValidString(name) || strings.ContainsAny(name, "/\\\x00\r\n") || !filepath.IsLocal(name) {
			return nil, ErrDirectoryName
		}
		if runtime.GOOS == "windows" && (strings.ContainsAny(name, `<>:"|?*`) || strings.TrimRight(name, ". ") != name || strings.ContainsFunc(name, func(r rune) bool { return r < 32 })) {
			return nil, ErrDirectoryName
		}
		parentPath := filepath.Clean(request.Path)
		path := filepath.Join(parentPath, name)
		if !directoryPath(path) {
			return nil, ErrDirectoryPath
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		parent, err := os.OpenRoot(parentPath)
		if err != nil {
			if errors.Is(err, os.ErrPermission) {
				return nil, ErrDirectoryPermission
			}
			return nil, ErrDirectoryUnavailable
		}
		defer parent.Close()
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := parent.Mkdir(name, 0755); err != nil {
			switch {
			case errors.Is(err, os.ErrExist):
				return nil, ErrDirectoryExists
			case errors.Is(err, os.ErrPermission):
				return nil, ErrDirectoryPermission
			default:
				return nil, ErrDirectoryCreate
			}
		}
		return &DirectoryCreated{Path: path}, nil
	})
}

func directoryPath(path string) bool {
	return path != "" && len(path) <= DirectoryPathBytes && utf8.ValidString(path) && !strings.ContainsAny(path, "\x00\r\n") && filepath.IsAbs(path)
}

func (b *DirectoryBrowser) browse(ctx context.Context, request DirectoryRequest) (*DirectoryPage, error) {
	if request.Offset < 0 || request.Offset > 1<<53-1 || (request.Offset > 0 && request.Revision == "") {
		return nil, ErrDirectoryPath
	}
	path := request.Path
	if path == "" {
		var err error
		path, err = b.home()
		if err != nil {
			return nil, ErrDirectoryUnavailable
		}
	}
	if !directoryPath(path) {
		return nil, ErrDirectoryPath
	}
	path = filepath.Clean(path)
	before, err := os.Stat(path)
	if err != nil || !before.IsDir() {
		return nil, ErrDirectoryUnavailable
	}
	folder, err := os.Open(path)
	if err != nil {
		return nil, ErrDirectoryUnavailable
	}
	defer folder.Close()
	info, err := folder.Stat()
	if err != nil || !info.IsDir() {
		return nil, ErrDirectoryUnavailable
	}
	stamp := info.ModTime().UTC().Format(time.RFC3339Nano)
	if request.Offset > 0 && request.Revision != stamp {
		return nil, ErrDirectoryChanged
	}
	page := &DirectoryPage{Path: path, Revision: stamp, Roots: b.roots(), Entries: []DirectoryChoice{}}
	if home, err := b.home(); err == nil && directoryPath(home) {
		page.Roots = append([]DirectoryChoice{{Name: filepath.Base(home), Path: filepath.Clean(home), Home: true}}, page.Roots...)
	}
	if parent := filepath.Dir(path); parent != path {
		page.Parent = &parent
	}
	// 为完整设备身份和 JSON-RPC 信封预留空间。
	initial, _ := json.Marshal(page)
	used, offset := len(initial)+1024, int64(0)
	if used >= directoryPageBytes {
		return nil, ErrDirectoryPath
	}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entries, readErr := folder.ReadDir(256)
		for _, entry := range entries {
			current := offset
			offset++
			if current < request.Offset {
				continue
			}
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			child := filepath.Join(path, entry.Name())
			if !directoryPath(child) {
				continue
			}
			directory := entry.IsDir()
			if entry.Type()&os.ModeSymlink != 0 {
				info, err := os.Stat(child)
				directory = err == nil && info.IsDir()
			}
			if !directory {
				continue
			}
			choice := DirectoryChoice{Name: entry.Name(), Path: child}
			encoded, _ := json.Marshal(choice)
			if used+len(encoded)+1 > directoryPageBytes {
				if len(page.Entries) == 0 {
					return nil, ErrDirectoryPath
				}
				page.NextOffset = &current
				return finishDirectoryPage(folder, page)
			}
			page.Entries = append(page.Entries, choice)
			used += len(encoded) + 1
			if len(page.Entries) == DirectoryPageEntries {
				page.NextOffset = &offset
				return finishDirectoryPage(folder, page)
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return finishDirectoryPage(folder, page)
			}
			return nil, ErrDirectoryUnavailable
		}
	}
}

func finishDirectoryPage(folder *os.File, page *DirectoryPage) (*DirectoryPage, error) {
	info, err := folder.Stat()
	if err != nil {
		return nil, ErrDirectoryUnavailable
	}
	if info.ModTime().UTC().Format(time.RFC3339Nano) != page.Revision {
		return nil, ErrDirectoryChanged
	}
	// 分页游标沿用文件系统枚举位置，只对本页排序；不将整个目录载入内存。
	slices.SortFunc(page.Entries, func(a, b DirectoryChoice) int { return strings.Compare(a.Name, b.Name) })
	return page, nil
}
