/**
 * [INPUT]: 依赖已校验路径与完整性的技能文件、YAML 元信息及本机指令大小预算。
 * [OUTPUT]: 提供 InspectSkillEntries，返回唯一技能根目录与入口元信息；错误区分结构、编码、YAML 和必填字段。
 * [POS]: 导入预检、上传与下载共用的技能契约；根目录内的附属 SKILL.md 作为普通文件保留。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// SkillManifest 只描述入口；附属文件不参与元信息解析。
type SkillManifest struct {
	Root, Name, Description string
	Invokable               bool
}

// InspectSkillEntries 选择最外层入口，并要求所有文件归属于同一个技能根目录。
func InspectSkillEntries(entries []ZipEntry) (SkillManifest, error) {
	var result SkillManifest
	var manifest *ZipEntry
	for i := range entries {
		entry := &entries[i]
		if entry.Name == "SKILL.md" || strings.HasSuffix(entry.Name, "/SKILL.md") {
			if manifest == nil || len(entry.Name) < len(manifest.Name) {
				manifest = entry
			}
		}
	}
	if manifest == nil {
		return result, errors.New("skill_manifest_missing")
	}
	result.Root = strings.TrimSuffix(manifest.Name, "SKILL.md")
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name, "/SKILL.md") && !strings.HasPrefix(entry.Name, result.Root) {
			return result, errors.New("skill_import_multiple_manifests")
		}
	}
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name, result.Root) {
			return result, fmt.Errorf("skill_package_outside_root: %s", entry.Name)
		}
	}
	if len(manifest.Data) > skillMaxMarkdown {
		return result, errors.New("skill_content_too_large")
	}
	if !utf8.Valid(manifest.Data) {
		return result, errors.New("skill_manifest_encoding")
	}
	markdown := string(manifest.Data)
	if strings.HasPrefix(markdown, "\uFEFF") {
		return result, errors.New("skill_manifest_bom")
	}
	if !strings.HasPrefix(markdown, "---\n") && !strings.HasPrefix(markdown, "---\r\n") {
		return result, errors.New("skill_manifest_frontmatter_missing")
	}
	block := skillImportFrontmatter.FindStringSubmatch(markdown)
	if block == nil {
		return result, errors.New("skill_manifest_frontmatter_unclosed")
	}
	fields, err := parseFrontmatter(block[1])
	if err != nil {
		return result, errors.New("skill_manifest_yaml_invalid")
	}
	name, hasName := fields["name"].(string)
	if !hasName || !skillPackageName.MatchString(name) {
		return result, errors.New("skill_import_invalid_name")
	}
	description, hasDescription := fields["description"].(string)
	if !hasDescription || text.Trim(description) == "" {
		return result, errors.New("skill_import_missing_description")
	}
	result.Name, result.Description = name, text.Trim(description)
	result.Invokable = skillInvokable(fields, name)
	return result, nil
}
