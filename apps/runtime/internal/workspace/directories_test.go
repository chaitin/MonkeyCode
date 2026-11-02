// [INPUT]: 依赖真实目录、分页游标与可控慢文件系统调用。
// [OUTPUT]: 验证目录分页、创建路径一致性、冲突及权限拒绝、取消和共享并发上限。
// [POS]: 会话创建前的目录浏览回归，不依赖控制端平台。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestDirectoryPagesPreserveTargetPathsAndSkipFiles(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 237; i++ {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprintf("folder-%03d", i)), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("file-%03d", i)), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	b := NewDirectoryBrowser()
	b.home = func() (string, error) { return root, nil }
	request := DirectoryRequest{}
	seen := map[string]bool{}
	for count := 0; ; count++ {
		if count > 10 {
			t.Fatal("pagination did not finish")
		}
		page, err := b.Browse(context.Background(), request)
		if err != nil {
			t.Fatal(err)
		}
		if page.Path != root || len(page.Entries) > DirectoryPageEntries || page.Parent == nil || *page.Parent != filepath.Dir(root) {
			t.Fatalf("wrong page: %+v", page)
		}
		encoded, _ := json.Marshal(page)
		if len(encoded) > directoryPageBytes {
			t.Fatal("unbounded response")
		}
		for _, entry := range page.Entries {
			if !strings.HasPrefix(entry.Name, "folder-") || entry.Path != filepath.Join(root, entry.Name) || seen[entry.Path] {
				t.Fatalf("unexpected entry: %+v", entry)
			}
			seen[entry.Path] = true
		}
		if page.NextOffset == nil {
			break
		}
		if *page.NextOffset <= request.Offset {
			t.Fatal("cursor did not advance")
		}
		request = DirectoryRequest{Path: page.Path, Revision: page.Revision, Offset: *page.NextOffset}
	}
	if len(seen) != 237 {
		t.Fatalf("missing folders: %d", len(seen))
	}
	if _, err := b.Browse(context.Background(), DirectoryRequest{Path: root, Offset: 1, Revision: "old"}); !errors.Is(err, ErrDirectoryChanged) {
		t.Fatalf("stale page accepted: %v", err)
	}
	for _, path := range []string{"relative", "file:///tmp", root + "\x00", strings.Repeat("/", DirectoryPathBytes+1)} {
		if _, err := b.Browse(context.Background(), DirectoryRequest{Path: path}); !errors.Is(err, ErrDirectoryPath) {
			t.Fatalf("invalid path accepted: %q %v", path, err)
		}
	}
	if _, err := b.Browse(context.Background(), DirectoryRequest{Path: filepath.Join(root, "file-000")}); !errors.Is(err, ErrDirectoryUnavailable) {
		t.Fatalf("file accepted as folder: %v", err)
	}
}

func TestDirectoryTimeoutDoesNotReleaseAnActiveSystemCall(t *testing.T) {
	b := NewDirectoryBrowser()
	gate := make(chan struct{})
	b.read = func(context.Context, DirectoryRequest) (*DirectoryPage, error) { <-gate; return &DirectoryPage{}, nil }
	for i := 0; i < cap(b.workers); i++ {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
		_, err := b.Browse(ctx, DirectoryRequest{})
		cancel()
		if !errors.Is(err, ErrDirectoryTimeout) {
			t.Fatalf("timeout: %v", err)
		}
	}
	if _, err := b.Browse(context.Background(), DirectoryRequest{}); !errors.Is(err, ErrDirectoryBusy) {
		t.Fatalf("leaked worker budget: %v", err)
	}
	if _, err := b.Create(context.Background(), DirectoryCreateRequest{Path: t.TempDir(), Name: "new"}); !errors.Is(err, ErrDirectoryBusy) {
		t.Fatalf("create bypassed worker budget: %v", err)
	}
	close(gate)
	deadline := time.Now().Add(time.Second)
	for len(b.workers) != 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if _, err := b.Browse(context.Background(), DirectoryRequest{}); err != nil {
		t.Fatalf("budget did not recover: %v", err)
	}
}

func TestDirectoryCreateOnlyAddsOneNewChild(t *testing.T) {
	b := NewDirectoryBrowser()
	root := t.TempDir()
	name := "项目 with spaces"
	created, err := b.Create(context.Background(), DirectoryCreateRequest{Path: root, Name: name})
	if err != nil || created.Path != filepath.Join(root, name) {
		t.Fatalf("create: %+v %v", created, err)
	}
	page, err := b.Browse(context.Background(), DirectoryRequest{Path: created.Path})
	if err != nil || len(page.Entries) != 0 {
		t.Fatalf("created folder cannot be browsed: %+v %v", page, err)
	}
	if err := os.WriteFile(filepath.Join(created.Path, "keep.txt"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "file"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, existing := range []string{name, "file"} {
		if _, err := b.Create(context.Background(), DirectoryCreateRequest{Path: root, Name: existing}); !errors.Is(err, ErrDirectoryExists) {
			t.Fatalf("existing path accepted: %q %v", existing, err)
		}
	}
	for _, path := range []string{filepath.Join(created.Path, "keep.txt"), filepath.Join(root, "file")} {
		if data, err := os.ReadFile(path); err != nil || string(data) != "keep" {
			t.Fatalf("existing content changed: %s %v", path, err)
		}
	}
	if err := os.Symlink(created.Path, filepath.Join(root, "link")); err == nil {
		if _, err := b.Create(context.Background(), DirectoryCreateRequest{Path: root, Name: "link"}); !errors.Is(err, ErrDirectoryExists) {
			t.Fatalf("existing symlink accepted: %v", err)
		}
	}
}

func TestDirectoryCreateRejectsInvalidPathsAndNames(t *testing.T) {
	b := NewDirectoryBrowser()
	root := t.TempDir()
	names := []string{"", " ", ".", "..", "../escape", "nested/child", `nested\child`, "/absolute", "bad\x00name", "bad\nname", "bad\rname", string([]byte{0xff})}
	if runtime.GOOS == "windows" {
		names = append(names, "CON", "NUL.txt", "child.", "child ", "child:stream", "child*", "child?", "bad\x01name")
	}
	for _, name := range names {
		if _, err := b.Create(context.Background(), DirectoryCreateRequest{Path: root, Name: name}); !errors.Is(err, ErrDirectoryName) {
			t.Fatalf("invalid name accepted: %q %v", name, err)
		}
	}
	for _, path := range []string{"", "relative", root + "\x00", strings.Repeat("/", DirectoryPathBytes+1)} {
		if _, err := b.Create(context.Background(), DirectoryCreateRequest{Path: path, Name: "child"}); !errors.Is(err, ErrDirectoryPath) {
			t.Fatalf("invalid parent accepted: %q %v", path, err)
		}
	}
	if _, err := b.Create(context.Background(), DirectoryCreateRequest{Path: filepath.Join(root, "missing"), Name: "child"}); !errors.Is(err, ErrDirectoryUnavailable) {
		t.Fatalf("created a missing parent: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := b.Create(ctx, DirectoryCreateRequest{Path: root, Name: "cancelled"}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled create: %v", err)
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 0 {
		t.Fatalf("rejected request wrote directories: %v %v", entries, err)
	}
}

func TestDirectoryCreateUsesTheSameParentPathAsBrowsing(t *testing.T) {
	root := t.TempDir()
	actualParent := filepath.Join(root, "actual")
	target := filepath.Join(actualParent, "nested")
	if err := os.MkdirAll(target, 0700); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(target, alias); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("directory symlinks unavailable: %v", err)
		}
		t.Fatal(err)
	}
	for _, scenario := range []struct {
		name   string
		path   string
		actual string
	}{
		{"alias", alias, target},
		{"parent", alias + string(os.PathSeparator) + "..", root},
		{"dot", alias + string(os.PathSeparator) + ".", target},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			browser := NewDirectoryBrowser()
			page, err := browser.Browse(context.Background(), DirectoryRequest{Path: scenario.path})
			if err != nil {
				t.Fatal(err)
			}
			created, err := browser.Create(context.Background(), DirectoryCreateRequest{Path: scenario.path, Name: scenario.name})
			if err != nil {
				t.Fatal(err)
			}
			if created.Path != filepath.Join(page.Path, scenario.name) {
				t.Fatalf("browse and create disagree: %+v %+v", page, created)
			}
			info, err := os.Stat(created.Path)
			if err != nil || !info.IsDir() {
				t.Fatalf("created path is not a directory: %q %v", created.Path, err)
			}
			actual, err := os.Stat(filepath.Join(scenario.actual, scenario.name))
			if err != nil || !os.SameFile(info, actual) {
				t.Fatalf("created in a different parent: %q %v", scenario.actual, err)
			}
			if scenario.name == "parent" {
				if _, err := os.Stat(filepath.Join(actualParent, scenario.name)); !os.IsNotExist(err) {
					t.Fatalf("raw parent path created an unexpected folder: %v", err)
				}
			}
		})
	}
}

func TestDirectoryCreateReportsFilesystemPermission(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("requires Unix permission enforcement")
	}
	root := t.TempDir()
	if err := os.Chmod(root, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(root, 0700) })
	if _, err := NewDirectoryBrowser().Create(context.Background(), DirectoryCreateRequest{Path: root, Name: "child"}); !errors.Is(err, ErrDirectoryPermission) {
		t.Fatalf("wrong permission error: %v", err)
	}
}

func TestDirectoryResponseByteBudgetPaginatesLongEscapedPaths(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 4; i++ {
		root = filepath.Join(root, strings.Repeat("&", 180))
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < DirectoryPageEntries; i++ {
		if err := os.Mkdir(filepath.Join(root, fmt.Sprintf("leaf-%03d", i)), 0700); err != nil {
			t.Fatal(err)
		}
	}
	b := NewDirectoryBrowser()
	page, err := b.Browse(context.Background(), DirectoryRequest{Path: root})
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(page)
	if len(encoded) > directoryPageBytes || page.NextOffset == nil || len(page.Entries) >= DirectoryPageEntries {
		t.Fatalf("byte budget did not paginate: %d bytes, %d entries", len(encoded), len(page.Entries))
	}
	next, err := b.Browse(context.Background(), DirectoryRequest{Path: root, Offset: *page.NextOffset, Revision: page.Revision})
	if err != nil || len(page.Entries)+len(next.Entries) != DirectoryPageEntries {
		t.Fatalf("lost entry at byte boundary: %+v %v", next, err)
	}
	changed := time.Now().Add(time.Second)
	if err := os.Chtimes(root, changed, changed); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Browse(context.Background(), DirectoryRequest{Path: root, Offset: *page.NextOffset, Revision: page.Revision}); !errors.Is(err, ErrDirectoryChanged) {
		t.Fatalf("changed directory accepted an old cursor: %v", err)
	}
}
