// [INPUT]: 依赖真实账号目录与 LocalConfig 的原子偏好写入。
// [OUTPUT]: 验证并发草稿、项目与各用途模型偏好持久化；凭证记忆保留默认开关并隔离工具选择，创建初始化不覆盖明确选择。
// [POS]: 本机偏好的存储回归，使用隔离目录检查重启恢复和账号隔离。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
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

// 明确选择记成新会话默认：只重置该连接器的工具选择，非法 ID 跳过，默认开关原样保留。
func TestRememberConnectorBindingsKeepsOtherDefaults(t *testing.T) {
	local := NewLocalConfig(t.TempDir(), bytes.Repeat([]byte{7}, 32), false)
	connector, credential, other := "11111111-1111-4111-8111-111111111111", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	if _, err := local.SetResourcePreferences(ResourcePreferences{Enabled: map[string]bool{ConnectorEnabledKey(connector): false}, ToolStates: map[string]map[string]bool{ConnectorServerKey(connector): {"read": false}, "local": {"write": false}}, ConnectorBindings: map[string]string{}}); err != nil {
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
	if _, exists := got.ToolStates[ConnectorServerKey(connector)]; exists || len(got.ToolStates["local"]) != 1 {
		t.Fatalf("a new credential must clear only its connector's tool choices: %v", got.ToolStates)
	}
	got.ToolStates[ConnectorServerKey(connector)] = map[string]bool{"read": false}
	if _, err := local.SetResourcePreferences(got); err != nil {
		t.Fatal(err)
	}
	if changed, err := local.RememberConnectorBindings(map[string]string{connector: credential}); err != nil || changed {
		t.Fatalf("an unchanged binding must not rewrite preferences, changed %v err %v", changed, err)
	}
	if len(local.ResourcePreferences().ToolStates[ConnectorServerKey(connector)]) != 1 {
		t.Fatal("confirming the same credential erased its tool choices")
	}
	if changed, err := local.RememberConnectorBindings(map[string]string{connector: other}); err != nil || !changed || local.ResourcePreferences().ConnectorBindings[connector] != other {
		t.Fatalf("the latest credential wins, changed %v err %v bindings %v", changed, err, local.ResourcePreferences().ConnectorBindings)
	}
	if len(local.ResourcePreferences().ToolStates[ConnectorServerKey(connector)]) != 0 {
		t.Fatal("switching credentials retained the previous identity's tool choices")
	}
}

func TestInitializeConnectorBindingsKeepsExplicitChoicesAndSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	local := NewLocalConfig(dir, nil, true)
	connector, otherConnector := "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	first, latest := "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	if _, err := local.RememberConnectorBindings(map[string]string{connector: latest}); err != nil {
		t.Fatal(err)
	}
	if _, err := local.InitializeConnectorBindings(map[string]string{connector: first, otherConnector: first}); err != nil {
		t.Fatal(err)
	}
	reopened := NewLocalConfig(dir, nil, true).ResourcePreferences()
	if reopened.ConnectorBindings[connector] != latest || reopened.ConnectorBindings[otherConnector] != first || len(reopened.Enabled) != 0 {
		t.Fatalf("initial use replaced an explicit choice or enabled a connector: %+v", reopened)
	}
	if len(NewLocalConfig(t.TempDir(), nil, true).ResourcePreferences().ConnectorBindings) != 0 {
		t.Fatal("another account inherited credential memory")
	}
}

func TestMediaModelPreferencesAreIndependentAndDurable(t *testing.T) {
	dir := t.TempDir()
	local := NewLocalConfig(dir, nil, true)
	if err := local.SetDefaultModel("chat"); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for _, kind := range []string{"image", "video"} {
		wg.Go(func() {
			if err := local.SetDefaultMediaModel(kind, kind+"-model"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	reopened := NewLocalConfig(dir, nil, true)
	if reopened.DefaultModel() != "chat" || reopened.DefaultMediaModel("image") != "image-model" || reopened.DefaultMediaModel("video") != "video-model" {
		t.Fatal("concurrent media writes lost a model preference")
	}
	other := NewLocalConfig(t.TempDir(), nil, true)
	if other.DefaultMediaModel("image") != "" || other.DefaultMediaModel("video") != "" {
		t.Fatal("media preferences leaked across profiles")
	}
	if err := reopened.SetDefaultMediaModel("image", ""); err != nil {
		t.Fatal(err)
	}
	if local.DefaultMediaModel("image") != "" || local.DefaultMediaModel("video") != "video-model" || local.DefaultModel() != "chat" {
		t.Fatal("clearing image changed another model preference")
	}
	if err := local.SetDefaultMediaModel("text", "wrong"); err == nil || local.DefaultModel() != "chat" {
		t.Fatal("invalid media kind must not change the chat model")
	}
}
