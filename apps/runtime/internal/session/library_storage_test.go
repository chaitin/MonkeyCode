// [INPUT]: 依赖真实资源库、临时版本目录和可控的文件写入失败。
// [OUTPUT]: 验证坏引用账本不触发回收、旧版空账本兼容、失败重试，以及相同配置和通知不重复写盘。
// [POS]: 资源持久化与回收边界的故障回归；不启动模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestCorruptSessionSourcesNeverAuthorizeCollection(t *testing.T) {
	for _, damaged := range []string{"", "null", `{"session": [7]}`} {
		t.Run(damaged, func(t *testing.T) {
			profile := t.TempDir()
			root := store.ResourceRoot(profile)
			relative := "skills/user/local/review/" + strings.Repeat("a", 64)
			path := filepath.Join(root, filepath.FromSlash(relative))
			writeFile(t, filepath.Join(path, "SKILL.md"), "会话仍在使用")
			if err := store.WriteJSON(filepath.Join(root, ".resource-versions.json"), []string{relative}); err != nil {
				t.Fatal(err)
			}
			index := filepath.Join(root, ".session-resource-versions.json")
			writeFile(t, index, damaged)
			for i := 0; i < 2; i++ {
				library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
				library.Retain("new-session", &engine.ResourceConfig{Revision: 1, Skills: []engine.ResourceRef{{Path: path, Enabled: true}}}, nil)
				library.ForgetSession("new-session")
				if _, err := os.Stat(path); err != nil {
					t.Fatalf("restart %d collected a version with unknown historical references: %v", i, err)
				}
				if data, err := os.ReadFile(index); err != nil || string(data) != damaged {
					t.Fatalf("lost the evidence of unknown references: %q, %v", data, err)
				}
			}
		})
	}
}

func TestPackageLedgerRetriesFailedWrite(t *testing.T) {
	profile := t.TempDir()
	library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
	if err := os.MkdirAll(library.ledger, 0o700); err != nil {
		t.Fatal(err)
	}
	library.Release("none")
	if err := os.Remove(library.ledger); err != nil {
		t.Fatal(err)
	}
	library.Release("none")
	data, err := os.ReadFile(library.ledger)
	if err != nil || string(data) != "[]\n" {
		t.Fatalf("failed write was cached as success: %q, %v", data, err)
	}
}

func TestSessionSourcesRetrySameReferencesAfterWriteFailure(t *testing.T) {
	profile := t.TempDir()
	library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
	index := filepath.Join(library.root, ".session-resource-versions.json")
	if err := os.MkdirAll(index, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(library.root, "skills", "user", "local", "review", strings.Repeat("a", 64))
	config := &engine.ResourceConfig{Revision: 1, Skills: []engine.ResourceRef{{Path: path, Enabled: true}}}
	if err := library.Retain("session", config, nil); err == nil {
		t.Fatal("reference write failure was hidden")
	}
	if err := os.Remove(index); err != nil {
		t.Fatal(err)
	}
	if err := library.Retain("session", config, nil); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(index)
	if err != nil {
		t.Fatal("same references did not retry a failed save:", err)
	}
	var saved map[string][]string
	if err := json.Unmarshal(data, &saved); err != nil || len(saved["session"]) != 1 {
		t.Fatalf("references not saved: %s, %v", data, err)
	}
}

func TestMissingSessionSourcesWithHistoryNeverAuthorizeCollection(t *testing.T) {
	profile := t.TempDir()
	root := store.ResourceRoot(profile)
	relative := "skills/user/local/review/" + strings.Repeat("a", 64)
	path := filepath.Join(root, filepath.FromSlash(relative))
	writeFile(t, filepath.Join(path, "SKILL.md"), "旧会话资源")
	writeFile(t, filepath.Join(profile, "runtime", "sessions", "session", "meta.json"), `{}`)
	if err := store.WriteJSON(filepath.Join(root, ".resource-versions.json"), []string{relative}); err != nil {
		t.Fatal(err)
	}
	library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
	library.Release("none")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("missing reference ledger authorized collection: %v", err)
	}
}

func TestMissingSessionSourcesWithEmptyVersionLedgerIsNotCorruption(t *testing.T) {
	profile := t.TempDir()
	root := store.ResourceRoot(profile)
	writeFile(t, filepath.Join(profile, "runtime", "sessions", "session", "meta.json"), `{}`)
	if err := store.WriteJSON(filepath.Join(root, ".resource-versions.json"), []string{}); err != nil {
		t.Fatal(err)
	}
	library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
	if library.sessionSourcesInvalid {
		t.Fatal("ordinary legacy history with no published packages disabled all future collection")
	}
	library.Release("none")
	data, err := os.ReadFile(filepath.Join(root, ".session-resource-versions.json"))
	if err != nil || string(data) != "{}\n" {
		t.Fatalf("empty reference ledger not initialized: %s, %v", data, err)
	}
}

func TestNewSessionRejectsUnpersistedResourceReferences(t *testing.T) {
	m, _ := resourcesManager(t, &connectorSource{})
	source := t.TempDir()
	writeFile(t, filepath.Join(source, "SKILL.md"), "---\nname: review\ndescription: review\n---\nReview.\n")
	if _, err := ImportLocalSkill(m.deps.ProfileDir, source); err != nil {
		t.Fatal(err)
	}
	m.resources.RefreshCatalogs()
	index := filepath.Join(store.ResourceRoot(m.deps.ProfileDir), ".session-resource-versions.json")
	if err := os.Remove(index); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if err := os.Mkdir(index, 0o700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	meta := map[string]any{"model": "fixture", "resourceChanges": []any{map[string]any{"kind": "resource", "id": "skill/local/review", "enabled": true}}}
	if _, err := m.NewSession(ctx, t.TempDir(), meta, nil); err == nil || !strings.Contains(err.Error(), "save session resource references") {
		t.Fatalf("new session hid reference write failure: %v", err)
	}
	if err := os.Remove(index); err != nil {
		t.Fatal(err)
	}
	if _, err := m.NewSession(ctx, t.TempDir(), meta, nil); err != nil {
		t.Fatalf("new session did not recover after restoring storage: %v", err)
	}
}

func TestUnchangedResourceReferencesAndNotificationsDoNotRewriteFiles(t *testing.T) {
	profile := t.TempDir()
	library := NewLibrary(profile, store.NewLocalConfig(profile, nil, true), nil, func(string) {})
	path := filepath.Join(library.root, "skills", "user", "local", "review", strings.Repeat("a", 64))
	config := &engine.ResourceConfig{Revision: 1, Skills: []engine.ResourceRef{{Path: path, Enabled: true}}}
	if err := library.Retain("active", config, nil); err != nil {
		t.Fatal(err)
	}
	library.Settled("active", &engine.ResourceSnapshot{Revision: 1})
	index := filepath.Join(library.root, ".session-resource-versions.json")
	old := time.Unix(1000, 0)
	for _, file := range []string{index, library.ledger} {
		if err := os.Chtimes(file, old, old); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 100; i++ {
		if err := library.Retain("active", config, nil); err != nil {
			t.Fatal(err)
		}
		library.Settled("active", &engine.ResourceSnapshot{Revision: 1})
		library.Settled("active", &engine.ResourceSnapshot{Revision: 1})
	}
	for _, file := range []string{index, library.ledger} {
		info, err := os.Stat(file)
		if err != nil || !info.ModTime().Equal(old) {
			t.Fatalf("unchanged state rewrote %s: %v, %v", file, info, err)
		}
	}
}
