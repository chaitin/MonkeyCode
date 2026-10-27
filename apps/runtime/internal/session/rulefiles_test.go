/**
 * [INPUT]: 依赖规则文件同步、临时账号目录和真实文件读写。
 * [OUTPUT]: 验证损坏索引可重建、未知文件不被清理、目录未就绪时保留旧规则；本机规则不被旧快照覆盖或自动删除。
 * [POS]: 规则落盘边界的回归；复现损坏回收索引阻断全部规则更新的问题。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func fixtureRule() ConversationRule {
	return ConversationRule{ID: "rule/server/11111111-1111-4111-8111-111111111111", ReferenceID: "11111111-1111-4111-8111-111111111111", Name: "团队规则", Source: "team", Content: "---\nname: 团队规则\n---\n\n保留原文。\r\n"}
}

func TestRuleSyncDoesNotOverwriteOrDeleteLocalUserRules(t *testing.T) {
	profile := t.TempDir()
	local := ConversationRule{ID: "rule/local/my-rules", ReferenceID: "local/my-rules", Origin: "local", Source: "personal", Content: "读取时的旧正文"}
	path := RuleFilePath(profile, &local)
	writeFile(t, path, "用户刚保存的新正文")
	writeFile(t, filepath.Join(ruleFilesDir(profile), ".monkeyai-managed.json"), `["user/local/my-rules.md"]`)
	if err := syncRuleFiles(profile, []ConversationRule{local}, true, nil); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "用户刚保存的新正文" {
		t.Fatalf("catalog synchronization overwrote a newer user edit: %q, %v", data, err)
	}
	// 本机读取失败会暂时不在编目结果里；文件只由 SetMyRules 显式保存或删除。
	if err := syncRuleFiles(profile, nil, true, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("catalog synchronization deleted the user's source file: %v", err)
	}
}

func TestRuleFilesRecoverCorruptIndexWithoutDeletingUnknownFiles(t *testing.T) {
	for _, data := range []string{"", "[", "{}", "null", `["team/22222222-2222-4222-8222-222222222222.md", 7]`} {
		t.Run(data, func(t *testing.T) {
			profile := t.TempDir()
			directory := ruleFilesDir(profile)
			indexPath := filepath.Join(directory, ".monkeyai-managed.json")
			rule := fixtureRule()
			writeFile(t, indexPath, data)
			writeFile(t, RuleFilePath(profile, &rule), "过期正文")
			untracked := []string{"team/22222222-2222-4222-8222-222222222222.md", "user/handwritten.md"}
			for _, path := range untracked {
				writeFile(t, filepath.Join(directory, filepath.FromSlash(path)), "保留此文件")
			}
			if err := syncRuleFiles(profile, []ConversationRule{rule}, true, nil); err != nil {
				t.Fatalf("a corrupt cleanup index blocked rule materialization: %v", err)
			}
			content, err := os.ReadFile(RuleFilePath(profile, &rule))
			if err != nil || string(content) != rule.Content {
				t.Fatalf("rule body not restored: %q, %v", content, err)
			}
			// 第二次同步模拟重启后再次编目，未知文件仍不能成为删除目标。
			if err := syncRuleFiles(profile, []ConversationRule{rule}, true, nil); err != nil {
				t.Fatal(err)
			}
			for _, path := range untracked {
				content, err := os.ReadFile(filepath.Join(directory, filepath.FromSlash(path)))
				if err != nil || string(content) != "保留此文件" {
					t.Fatalf("untracked file %s was changed: %q, %v", path, content, err)
				}
			}
			encoded, err := os.ReadFile(indexPath)
			if err != nil {
				t.Fatal(err)
			}
			var index []string
			if err := json.Unmarshal(encoded, &index); err != nil || !reflect.DeepEqual(index, []string{relativeRulePath(&rule)}) {
				t.Fatalf("index was not rebuilt from known rules: %s, %v", encoded, err)
			}
		})
	}
}

func TestRuleFilesOnlyPruneTrustedPathsAfterCatalogReady(t *testing.T) {
	profile := t.TempDir()
	rule := fixtureRule()
	if err := syncRuleFiles(profile, []ConversationRule{rule}, true, nil); err != nil {
		t.Fatal(err)
	}
	manual := filepath.Join(ruleFilesDir(profile), "team", "manual.md")
	writeFile(t, manual, "手工规则")
	if err := syncRuleFiles(profile, nil, false, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(RuleFilePath(profile, &rule)); err != nil {
		t.Fatalf("incomplete catalog removed a known rule: %v", err)
	}
	if err := syncRuleFiles(profile, nil, true, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(RuleFilePath(profile, &rule)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("removed rule still exists: %v", err)
	}
	if content, err := os.ReadFile(manual); err != nil || string(content) != "手工规则" {
		t.Fatalf("manual rule changed: %q, %v", content, err)
	}
}

func TestRuleFilesDoNotRewriteUnchangedEmptyIndex(t *testing.T) {
	profile := t.TempDir()
	indexPath := filepath.Join(ruleFilesDir(profile), ".monkeyai-managed.json")
	writeFile(t, indexPath, "[]\n")
	old := time.Unix(1_000, 0)
	if err := os.Chtimes(indexPath, old, old); err != nil {
		t.Fatal(err)
	}
	if err := syncRuleFiles(profile, nil, true, nil); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(indexPath)
	if err != nil || !info.ModTime().Equal(old) {
		t.Fatalf("unchanged empty index was rewritten: %v, %v", info, err)
	}
}

func TestRuleFilesDoNotTreatReadErrorsAsCorruptJSON(t *testing.T) {
	profile := t.TempDir()
	indexPath := filepath.Join(ruleFilesDir(profile), ".monkeyai-managed.json")
	if err := os.MkdirAll(indexPath, 0o700); err != nil {
		t.Fatal(err)
	}
	var logs []string
	err := syncRuleFiles(profile, []ConversationRule{fixtureRule()}, true, func(line string) { logs = append(logs, line) })
	var pathError *os.PathError
	if !errors.As(err, &pathError) || pathError.Path != indexPath || len(logs) != 0 {
		t.Fatalf("filesystem failure was hidden as recoverable JSON damage: %v, %v", err, logs)
	}
}

func TestRuleFilesKeepIndexWhenCleanupFails(t *testing.T) {
	profile := t.TempDir()
	rule := fixtureRule()
	if err := syncRuleFiles(profile, []ConversationRule{rule}, true, nil); err != nil {
		t.Fatal(err)
	}
	indexPath := filepath.Join(ruleFilesDir(profile), ".monkeyai-managed.json")
	before, err := os.ReadFile(indexPath)
	if err != nil {
		t.Fatal(err)
	}
	path := RuleFilePath(profile, &rule)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	// 非空目录提供跨平台的删除失败，不依赖当前账号是否具有绕过权限的能力。
	writeFile(t, filepath.Join(path, "keep.txt"), "不可丢失")
	if err := syncRuleFiles(profile, nil, true, nil); err == nil {
		t.Fatal("cleanup failure was ignored")
	}
	after, err := os.ReadFile(indexPath)
	if err != nil || string(after) != string(before) {
		t.Fatalf("failed cleanup forgot its retry target: %q, %v", after, err)
	}
}
