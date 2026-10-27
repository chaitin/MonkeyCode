/**
 * [INPUT]: 依赖账号规则正文、atomicfile 的原子替换和 store 的资源根目录与 JSON 写入。
 * [OUTPUT]: 提供 RuleFilePath 与服务端规则文件同步；损坏索引按当前规则重建，不推断未知文件的归属。
 * [POS]: session 的服务端规则落盘边界；Library 编目后调用。本机规则只由 LocalConfig 写入和删除。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/atomicfile"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

var ruleUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$`)
var managedRulePath = regexp.MustCompile(`^(?:team|user)/(?:[a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.md$`)

func ruleFilesDir(profileDir string) string {
	return filepath.Join(store.ResourceRoot(profileDir), "rules")
}

func relativeRulePath(rule *ConversationRule) string {
	if rule.Origin == "local" && rule.ReferenceID == "local/my-rules" {
		return "user/local/my-rules.md"
	}
	id := hashHex([]byte(rule.ID))
	if ruleUUID.MatchString(rule.ReferenceID) {
		id = strings.ToLower(rule.ReferenceID)
	}
	if rule.Source == "team" {
		return "team/" + id + ".md"
	}
	return "user/" + id + ".md"
}

// RuleFilePath 是规则在磁盘上的位置。
func RuleFilePath(profileDir string, rule *ConversationRule) string {
	return filepath.Join(ruleFilesDir(profileDir), filepath.FromSlash(relativeRulePath(rule)))
}

// syncRuleFiles 物化规则目录，与任何会话的启用选择无关。
func syncRuleFiles(profileDir string, rules []ConversationRule, prune bool, log func(string)) error {
	directory := ruleFilesDir(profileDir)
	indexPath := filepath.Join(directory, ".monkeyai-managed.json")
	index, err := readManagedRuleIndex(indexPath, log)
	if err != nil {
		return err
	}
	var previous []string
	for _, path := range index {
		if managedRulePath.MatchString(path) {
			previous = append(previous, path)
		}
	}
	next := map[string]string{}
	var order []string
	for i := range rules {
		// 本机规则是用户源文件，只由 LocalConfig 保存；编目快照不能覆盖刚发生的编辑。
		if rules[i].Origin == "local" {
			continue
		}
		path := relativeRulePath(&rules[i])
		if _, dup := next[path]; dup {
			return errors.New("Duplicate rule file: " + rules[i].ID)
		}
		next[path] = rules[i].Content
		order = append(order, path)
	}
	for _, relative := range order {
		path := filepath.Join(directory, filepath.FromSlash(relative))
		if existing, err := os.ReadFile(path); err == nil && string(existing) == next[relative] {
			continue
		}
		if err := atomicfile.Write(path, []byte(next[relative])); err != nil {
			return fmt.Errorf("write rule %s: %w", relative, err)
		}
	}
	if prune {
		for _, path := range previous {
			if _, keep := next[path]; !keep {
				if err := os.Remove(filepath.Join(directory, filepath.FromSlash(path))); err != nil && !errors.Is(err, os.ErrNotExist) {
					return fmt.Errorf("remove rule %s: %w", path, err)
				}
			}
		}
	}
	seen := map[string]bool{}
	var paths []string
	if !prune {
		for _, path := range previous {
			if !seen[path] {
				seen[path] = true
				paths = append(paths, path)
			}
		}
	}
	for _, path := range order {
		if !seen[path] {
			seen[path] = true
			paths = append(paths, path)
		}
	}
	sort.Strings(paths)
	if paths == nil {
		paths = []string{}
	}
	current, _ := json.Marshal(index)
	wanted, _ := json.Marshal(paths)
	if string(current) != string(wanted) {
		if err := store.WriteJSON(indexPath, paths); err != nil {
			return fmt.Errorf("write managed rule index: %w", err)
		}
	}
	return nil
}

// 索引仅证明旧文件可被回收；损坏时丢弃旧清单，仍从账号目录重建当前正文。
// 真实读取错误保留给调用方，不能把权限或磁盘故障当成可重建的 JSON 损坏。
func readManagedRuleIndex(path string, log func(string)) ([]string, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read managed rule index: %w", err)
	}
	var raw []any
	valid := json.Unmarshal(data, &raw) == nil && raw != nil
	index := make([]string, 0, len(raw))
	if valid {
		for _, item := range raw {
			value, ok := item.(string)
			if !ok {
				valid = false
				break
			}
			index = append(index, value)
		}
	}
	if !valid {
		if log != nil {
			log("rule files: invalid managed rule index " + path + "; rebuilding from current rules and preserving untracked files")
		}
		return nil, nil
	}
	return index, nil
}
