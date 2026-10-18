// [INPUT]: 依赖真实目录、分页游标与可控慢文件系统调用。
// [OUTPUT]: 验证全部目录可分页访问、修订冲突、路径拒绝和超时后的并发上限。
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
	close(gate)
	deadline := time.Now().Add(time.Second)
	for len(b.workers) != 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if _, err := b.Browse(context.Background(), DirectoryRequest{}); err != nil {
		t.Fatalf("budget did not recover: %v", err)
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
