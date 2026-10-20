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

// 会话用过的凭证记成新会话默认：只写有变化的条目，非法 ID 跳过，已有的默认开关原样保留。
func TestRememberConnectorBindingsKeepsOtherDefaults(t *testing.T) {
	local := NewLocalConfig(t.TempDir(), bytes.Repeat([]byte{7}, 32), false)
	connector, credential, other := "11111111-1111-4111-8111-111111111111", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	if _, err := local.SetResourcePreferences(ResourcePreferences{Enabled: map[string]bool{ConnectorEnabledKey(connector): false}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	changed, err := local.RememberConnectorBindings(map[string]string{connector: credential, "not an id": credential})
	if err != nil || !changed {
		t.Fatalf("first remembered credential must be written, changed %v err %v", changed, err)
	}
	got := local.ResourcePreferences()
	if got.ConnectorBindings[connector] != credential || len(got.ConnectorBindings) != 1 {
		t.Fatalf("only valid bindings are remembered, got %v", got.ConnectorBindings)
	}
	if enabled, set := got.Enabled[ConnectorEnabledKey(connector)]; !set || enabled {
		t.Fatalf("remembering a credential must not touch the explicit default switch, got %v", got.Enabled)
	}
	if changed, err := local.RememberConnectorBindings(map[string]string{connector: credential}); err != nil || changed {
		t.Fatalf("an unchanged binding must not rewrite preferences, changed %v err %v", changed, err)
	}
	if changed, err := local.RememberConnectorBindings(map[string]string{connector: other}); err != nil || !changed || local.ResourcePreferences().ConnectorBindings[connector] != other {
		t.Fatalf("the latest credential wins, changed %v err %v bindings %v", changed, err, local.ResourcePreferences().ConnectorBindings)
	}
}
