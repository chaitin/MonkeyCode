package store

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// RPC 请求并发执行：草稿、项目这类整文件读改写要串行化，不然同时保存只剩最后一个
func TestConcurrentDraftAndProjectWritesKeepEveryEntry(t *testing.T) {
	dir := t.TempDir()
	local := NewLocalConfig(dir, bytes.Repeat([]byte{7}, 32), false)
	const n = 20
	var wg sync.WaitGroup
	errs := make(chan error, n*2)
	for i := 0; i < n; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			if _, err := local.SetDraft("", fmt.Sprintf("home-%d", i), &RawDraft{Text: fmt.Sprintf("draft %d", i), Files: []any{}}); err != nil {
				errs <- err
			}
		}(i)
		go func(i int) {
			defer wg.Done()
			folder := filepath.Join(dir, fmt.Sprintf("project-%d", i))
			if err := os.MkdirAll(folder, 0o700); err != nil {
				errs <- err
				return
			}
			if _, err := CreateProject(dir, fmt.Sprintf("project %d", i), folder); err != nil {
				errs <- err
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	book, err := local.Drafts()
	if err != nil {
		t.Fatal(err)
	}
	if len(book.NewSessions) != n {
		t.Fatalf("%d of %d drafts survived", len(book.NewSessions), n)
	}
	projects, err := readProjects(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(projects) != n {
		t.Fatalf("%d of %d projects survived", len(projects), n)
	}
}
