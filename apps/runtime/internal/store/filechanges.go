/**
 * [INPUT]: 依赖工具调用结果、本机工作目录与搬家前的旧工作目录。
 * [OUTPUT]: 提供成功文件改动的统一提取。
 * [POS]: 投影与统计共同使用的文件变更规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

var errorOutput = regexp.MustCompile(`^Error(?:\b|:)`)
var patchLine = regexp.MustCompile(`^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$`)
var skillDraftSlug = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

// SuccessfulFileChanges 供本机投影和统计采集共享文件改动规则。
func SuccessfulFileChanges(tool *ToolCall, cwd string) []FileChange {
	return successfulFileChanges(tool, cwd, nil, "")
}

// successfulFileChanges 从成功的 Write、Edit、NotebookEdit 和 apply_patch 调用里得出文件改动。
// previous 是搬家前的工作目录：工具输入里落在旧目录下的绝对路径换到 cwd 下。
func successfulFileChanges(tool *ToolCall, cwd string, previous []string, messageID string) []FileChange {
	output := ""
	if tool.Output != nil {
		output = *tool.Output
	}
	if tool.Status != "completed" || (tool.IsError != nil && *tool.IsError) || errorOutput.MatchString(output) {
		return nil
	}
	input := inputRecord(tool)
	if len(input) == 0 {
		return nil
	}
	type change struct {
		path      string
		operation string
	}
	var changes []*change
	switch tool.Name {
	case "Write", "Edit", "NotebookEdit":
		p := pick(input, "file_path", "path", "notebook_path")
		if p != "" {
			operation := "updated"
			if tool.Name == "Write" && strings.HasPrefix(output, "Created ") {
				operation = "created"
			}
			changes = append(changes, &change{path: p, operation: operation})
		}
	case "mcp__desktop_skills__SkillCreate", "mcp__desktop_skills__SkillUpdate", "mcp__desktop_skills__SkillDelete":
		slug := pick(input, "slug")
		op := "created"
		if tool.Name != "mcp__desktop_skills__SkillCreate" {
			var ok bool
			slug, ok = strings.CutPrefix(pick(input, "id"), "draft:")
			if !ok {
				return nil
			}
			op = "updated"
		}
		if !skillDraftSlug.MatchString(slug) || !filepath.IsLocal(slug) {
			return nil
		}
		if tool.Name == "mcp__desktop_skills__SkillDelete" {
			op = "deleted"
		}
		for _, part := range []struct{ key, file string }{{"markdown", "SKILL.md"}, {"workflow", "workflow.json"}} {
			if _, ok := input[part.key]; ok || op == "deleted" {
				changes = append(changes, &change{filepath.Join("skill-drafts", slug, part.file), op})
			}
		}
	case "apply_patch":
		patch, ok := input["patch"].(string)
		if !ok {
			return nil
		}
		var previous *change
		for _, line := range strings.Split(patch, "\n") {
			match := patchLine.FindStringSubmatch(strings.TrimSuffix(line, "\r"))
			if match == nil {
				continue
			}
			if match[1] == "Move to" {
				if previous == nil || previous.operation != "updated" {
					continue
				}
				previous.operation = "deleted"
				changes = append(changes, &change{path: match[2], operation: "created"})
			} else {
				operation := "updated"
				if match[1] == "Add File" {
					operation = "created"
				} else if match[1] == "Delete File" {
					operation = "deleted"
				}
				previous = &change{path: match[2], operation: operation}
				changes = append(changes, previous)
			}
		}
	default:
		return nil
	}
	var out []FileChange
	for _, item := range changes {
		if strings.ContainsRune(item.path, 0) {
			continue
		}
		out = append(out, FileChange{Path: resolvePath(cwd, previous, item.path), Operation: item.operation, ToolCallID: tool.ID, MessageID: messageID})
	}
	return out
}

// resolvePath 与 path.resolve(cwd, p) 一致；落在旧工作目录下的绝对路径换到 cwd 下。
func resolvePath(cwd string, previous []string, p string) string {
	if filepath.IsAbs(p) {
		return rebasePath(cwd, previous, filepath.Clean(p))
	}
	return filepath.Join(cwd, p)
}

func fileKey(p string) string {
	if runtime.GOOS == "windows" {
		return strings.ToLower(p)
	}
	return p
}

// mergeFileChanges 按路径去重，后来的覆盖先前的，保持首次出现的顺序。
func mergeFileChanges(previous, next []FileChange) []FileChange {
	order := make([]string, 0, len(previous)+len(next))
	files := map[string]FileChange{}
	for _, file := range previous {
		key := fileKey(file.Path)
		if _, seen := files[key]; !seen {
			order = append(order, key)
		}
		files[key] = file
	}
	for _, file := range next {
		key := fileKey(file.Path)
		if _, seen := files[key]; !seen {
			order = append(order, key)
		}
		files[key] = file
	}
	out := make([]FileChange, 0, len(order))
	for _, key := range order {
		out = append(out, files[key])
	}
	return out
}
