/**
 * [INPUT]: 本机发布 ZIP、严格 JSON manifest、共用 ZIP 校验与技能元信息预检。
 * [OUTPUT]: ReadExpertPackage 与不含上传字节的 ExpertImportPreview。
 * [POS]: store 的专家发布包纯读取边界；全量预检成功后才返回，不写磁盘或调用上传。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	expertMaxPackage  = 100 * 1024 * 1024
	expertMaxContent  = 200 * 1024 * 1024
	expertMaxEntries  = 20000
	expertMaxManifest = 1024 * 1024
	// 预检只用于界面预览：头像超过这个体积、或角色设定超过这个长度就不整份下发，避免把预检响应撑大。
	expertMaxAvatarBytes   = 512 * 1024
	expertMaxPreviewPrompt = 100 * 1024
)

// 预览只认常见的位图格式；按内容判断，不信扩展名。
var previewImageTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true, "image/gif": true}

type ExpertPackage struct {
	SHA256, Slug, Name, Description, Prompt string
	Skills                                  []ExpertPackageSkill
	Rules                                   []ExpertPackageRule
	Connectors                              []string
	IgnoredFields                           []string
	// Avatar 与 AvatarType 只用于导入前预览：服务端写入不支持保存头像。
	Avatar     []byte
	AvatarType string
}

type ExpertPackageSkill struct {
	Name, Description string
	Package           []byte
	FileCount         int
}

type ExpertPackageRule struct {
	Slug, Name, Content string
}

type ExpertImportPreview struct {
	SHA256      string `json:"sha256"`
	Name        string `json:"name"`
	Description string `json:"description"`
	// Prompt 是角色设定正文，只用于预览；过长时截断并置 PromptTruncated。
	Prompt          string `json:"prompt,omitempty"`
	PromptTruncated bool   `json:"promptTruncated,omitempty"`
	// Avatar 是包内头像的 data URL，只用于预览；导入时不会提交。
	Avatar        string                     `json:"avatar,omitempty"`
	Skills        []ExpertImportPreviewSkill `json:"skills"`
	Rules         []ExpertImportPreviewRule  `json:"rules"`
	Connectors    []string                   `json:"connectors"`
	IgnoredFields []string                   `json:"ignoredFields"`
}

type ExpertImportPreviewSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	FileCount   int    `json:"fileCount"`
}

type ExpertImportPreviewRule struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// Preview 不下发规则正文与技能 ZIP；角色设定与头像只为导入前预览，头像不会随导入提交。
// 所有数组始终编码为 []。
func (p *ExpertPackage) Preview() ExpertImportPreview {
	preview := ExpertImportPreview{
		SHA256: p.SHA256, Name: p.Name, Description: p.Description,
		Skills: []ExpertImportPreviewSkill{}, Rules: []ExpertImportPreviewRule{},
		Connectors: append([]string{}, p.Connectors...), IgnoredFields: append([]string{}, p.IgnoredFields...),
	}
	if p.Prompt != "" {
		preview.Prompt = p.Prompt
		if len(preview.Prompt) > expertMaxPreviewPrompt {
			// 按字节截断后可能切在多字节字符中间，退到最后一个完整字符再下发。
			truncated := p.Prompt[:expertMaxPreviewPrompt]
			for len(truncated) > 0 && !utf8.ValidString(truncated) {
				truncated = truncated[:len(truncated)-1]
			}
			preview.Prompt, preview.PromptTruncated = truncated, true
		}
	}
	if len(p.Avatar) > 0 && p.AvatarType != "" {
		preview.Avatar = "data:" + p.AvatarType + ";base64," + base64.StdEncoding.EncodeToString(p.Avatar)
	}
	for _, skill := range p.Skills {
		preview.Skills = append(preview.Skills, ExpertImportPreviewSkill{skill.Name, skill.Description, skill.FileCount})
	}
	for _, rule := range p.Rules {
		preview.Rules = append(preview.Rules, ExpertImportPreviewRule{rule.Slug, rule.Name})
	}
	return preview
}

// ReadExpertPackage 在内存中完成完整性、依赖和业务预检，不修改来源文件。
func ReadExpertPackage(source string) (*ExpertPackage, error) {
	file, err := FileURLToPath(source)
	if err != nil || !filepath.IsAbs(file) {
		return nil, errors.New("请选择绝对路径或 file: URI 的专家 ZIP")
	}
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("专家 ZIP 必须是可读取的普通文件")
	}
	input, err := os.Open(file)
	if err != nil {
		return nil, errors.New("无法读取专家 ZIP")
	}
	defer input.Close()
	info, err = input.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("专家 ZIP 必须是普通文件")
	}
	if info.Size() > expertMaxPackage {
		return nil, errors.New("专家 ZIP 超过 100 MiB")
	}
	data, err := io.ReadAll(io.LimitReader(input, expertMaxPackage+1))
	if err != nil {
		return nil, errors.New("无法读取专家 ZIP")
	}
	z, err := readBoundedZip(data, expertMaxPackage, expertMaxContent, expertMaxEntries, expertMaxEntries)
	if err != nil {
		return nil, fmt.Errorf("专家 ZIP 校验失败: %w", err)
	}
	files := make(map[string][]byte, len(z.entries))
	for _, entry := range z.entries {
		files[entry.Name] = entry.Data
	}
	manifest, ok := files["expert.json"]
	if !ok {
		return nil, errors.New("专家 ZIP 根目录缺少 expert.json")
	}
	fields, err := expertJSONObject(manifest)
	if err != nil {
		return nil, fmt.Errorf("expert.json 无效: %w", err)
	}
	p := &ExpertPackage{SHA256: fmt.Sprintf("%x", sha256.Sum256(data)), Skills: []ExpertPackageSkill{}, Rules: []ExpertPackageRule{}, Connectors: []string{}, IgnoredFields: []string{}}
	for key := range fields {
		switch key {
		case "slug", "name", "description", "tags", "avatar", "prompt_path", "depends_on":
		default:
			return nil, fmt.Errorf("expert.json 不支持字段 %q", key)
		}
	}
	if err := expertString(fields, "slug", &p.Slug, true); err != nil {
		return nil, err
	}
	if !skillPackageName.MatchString(p.Slug) {
		return nil, errors.New("专家 slug 无效")
	}
	if err := expertString(fields, "name", &p.Name, true); err != nil {
		return nil, err
	}
	if err := expertString(fields, "description", &p.Description, false); err != nil {
		return nil, err
	}
	p.IgnoredFields = append(p.IgnoredFields, "slug")
	if raw, exists := fields["tags"]; exists {
		if _, err := expertStringList(raw, "tags", false); err != nil {
			return nil, err
		}
		p.IgnoredFields = append(p.IgnoredFields, "tags")
	}
	if _, exists := fields["avatar"]; exists {
		var avatar string
		if err := expertString(fields, "avatar", &avatar, true); err != nil {
			return nil, err
		}
		if !expertSafePath(avatar) {
			return nil, errors.New("avatar 路径无效")
		}
		p.IgnoredFields = append(p.IgnoredFields, "avatar")
		// 头像只用于导入前预览：读不到、超过体积或不是常见位图就当没有，不影响导入本身。
		if data, ok := files[avatar]; ok && len(data) <= expertMaxAvatarBytes {
			if contentType := http.DetectContentType(data); previewImageTypes[contentType] {
				p.Avatar, p.AvatarType = data, contentType
			}
		}
	}
	var promptPath string
	if err := expertString(fields, "prompt_path", &promptPath, true); err != nil {
		return nil, err
	}
	if !expertSafePath(promptPath) {
		return nil, errors.New("prompt_path 路径无效")
	}
	prompt, exists := files[promptPath]
	if !exists || !utf8.Valid(prompt) || strings.TrimSpace(strings.TrimPrefix(string(prompt), "\uFEFF")) == "" {
		return nil, fmt.Errorf("prompt %q 缺失、非 UTF-8 或为空", promptPath)
	}
	p.Prompt = string(prompt)
	dependencies, err := expertJSONObject(fields["depends_on"])
	if err != nil {
		return nil, errors.New("depends_on 必须是合法对象")
	}
	for key := range dependencies {
		if key != "skills" && key != "rules" && key != "connectors" {
			return nil, fmt.Errorf("depends_on 不支持字段 %q", key)
		}
	}
	skills, err := expertStringList(dependencies["skills"], "depends_on.skills", true)
	if err != nil {
		return nil, err
	}
	rules := []string{}
	if raw, exists := dependencies["rules"]; exists {
		rules, err = expertStringList(raw, "depends_on.rules", true)
		if err != nil {
			return nil, err
		}
	}
	p.Connectors, err = expertStringList(dependencies["connectors"], "depends_on.connectors", false)
	if err != nil {
		return nil, err
	}
	skillSet, ruleSet := map[string]bool{}, map[string]bool{}
	for _, name := range skills {
		skillSet[name] = true
	}
	for _, slug := range rules {
		ruleSet[slug] = true
	}
	for _, name := range z.names {
		if !utf8.ValidString(name) {
			return nil, errors.New("ZIP 文件名必须是 UTF-8")
		}
		clean := strings.TrimSuffix(name, "/")
		if strings.HasPrefix(clean, "skills/") {
			relative := strings.TrimPrefix(clean, "skills/")
			root := strings.SplitN(relative, "/", 2)[0]
			if !skillSet[root] || (relative == root && !strings.HasSuffix(name, "/")) {
				return nil, fmt.Errorf("未声明或无效的技能路径 %q", name)
			}
		}
		if strings.HasPrefix(clean, "rules/") {
			slug := strings.TrimSuffix(strings.TrimPrefix(clean, "rules/"), ".md")
			if !ruleSet[slug] || name != "rules/"+slug+".md" {
				return nil, fmt.Errorf("未声明或无效的规则路径 %q", name)
			}
		}
		if (clean == "skills" || clean == "rules") && !strings.HasSuffix(name, "/") {
			return nil, fmt.Errorf("依赖目录 %q 不是目录", clean)
		}
	}
	for _, name := range skills {
		prefix := "skills/" + name + "/"
		if _, exists := files[prefix+"SKILL.md"]; !exists {
			return nil, fmt.Errorf("技能 %q 缺少根部 SKILL.md", name)
		}
		var buffer bytes.Buffer
		writer := zip.NewWriter(&skillZipWriter{out: &buffer, remaining: skillMaxPackage})
		entries := []ZipEntry{}
		count := 0
		var expanded uint64
		for i, file := range z.archive.File {
			if !strings.HasPrefix(z.names[i], prefix) || z.names[i] == prefix {
				continue
			}
			count++
			if count > skillMaxFiles || file.UncompressedSize64 > uint64(skillMaxContent)-expanded {
				return nil, fmt.Errorf("技能 %q 超过 5000 条目或 50 MiB 展开限额", name)
			}
			expanded += file.UncompressedSize64
			relative := strings.TrimPrefix(z.names[i], prefix)
			if !strings.HasSuffix(relative, "/") {
				entries = append(entries, ZipEntry{Name: relative, Data: files[z.names[i]]})
			}
			copied := *file
			copied.Name = relative
			if err := writer.Copy(&copied); err != nil {
				return nil, fmt.Errorf("技能 %q 打包失败: %w", name, err)
			}
		}
		if err := writer.Close(); err != nil {
			return nil, fmt.Errorf("技能 %q 打包失败: %w", name, err)
		}
		inspected := SkillImportSource{}
		if err := inspectSkillEntries(&inspected, entries); err != nil {
			return nil, fmt.Errorf("技能 %q 预检失败: %w", name, err)
		}
		if inspected.SkillName != name {
			return nil, fmt.Errorf("技能 %q 与 SKILL.md name 不一致", name)
		}
		p.Skills = append(p.Skills, ExpertPackageSkill{Name: name, Description: inspected.Description, Package: buffer.Bytes(), FileCount: inspected.FileCount})
	}
	for _, slug := range rules {
		content, exists := files["rules/"+slug+".md"]
		if !exists || !utf8.Valid(content) {
			return nil, fmt.Errorf("规则 %q 缺失或非 UTF-8", slug)
		}
		p.Rules = append(p.Rules, ExpertPackageRule{Slug: slug, Name: slug, Content: string(content)})
	}
	return p, nil
}

func expertSafePath(value string) bool {
	return value != "" && value != "." && value != ".." && !strings.HasPrefix(value, "../") && !path.IsAbs(value) && path.Clean(value) == value && !strings.ContainsAny(value, "\\:\x00") && strings.IndexFunc(value, unicode.IsControl) < 0
}

func expertString(fields map[string]json.RawMessage, key string, out *string, required bool) error {
	raw, exists := fields[key]
	if !exists && !required {
		return nil
	}
	if len(raw) == 0 || raw[0] != '"' || json.Unmarshal(raw, out) != nil || (required && strings.TrimSpace(*out) == "") {
		return fmt.Errorf("%s 必须是字符串，必填字段不能为空", key)
	}
	return nil
}

func expertStringList(raw json.RawMessage, field string, identifier bool) ([]string, error) {
	var values []json.RawMessage
	if len(raw) == 0 || raw[0] != '[' || json.Unmarshal(raw, &values) != nil {
		return nil, fmt.Errorf("%s 必须是字符串数组", field)
	}
	out := []string{}
	seen := map[string]bool{}
	for _, value := range values {
		var name string
		if len(value) == 0 || value[0] != '"' || json.Unmarshal(value, &name) != nil || strings.TrimSpace(name) != name || name == "" || strings.IndexFunc(name, unicode.IsControl) >= 0 || (identifier && !skillPackageName.MatchString(name)) {
			return nil, fmt.Errorf("%s 含无效字符串", field)
		}
		if seen[name] {
			return nil, fmt.Errorf("%s 含重复值 %q", field, name)
		}
		seen[name] = true
		out = append(out, name)
	}
	return out, nil
}

// JSON 标准解码会静默覆盖重复键；先遍历 token 拒绝每一层的重复字段。
func expertJSONObject(data []byte) (map[string]json.RawMessage, error) {
	if len(data) > expertMaxManifest || !utf8.Valid(data) {
		return nil, errors.New("JSON 超过 1 MiB 或非 UTF-8")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	var visit func(int) error
	visit = func(depth int) error {
		if depth > 32 {
			return errors.New("JSON 嵌套过深")
		}
		token, err := decoder.Token()
		if err != nil {
			return err
		}
		delimiter, container := token.(json.Delim)
		if !container {
			return nil
		}
		seen := map[string]bool{}
		for decoder.More() {
			if delimiter == '{' {
				key, err := decoder.Token()
				if err != nil {
					return err
				}
				name, ok := key.(string)
				if !ok || seen[name] {
					return errors.New("JSON 字段重复或无效")
				}
				seen[name] = true
			}
			if err := visit(depth + 1); err != nil {
				return err
			}
		}
		_, err = decoder.Token()
		return err
	}
	if err := visit(0); err != nil {
		return nil, errors.New("JSON 语法无效或包含重复字段")
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errors.New("JSON 存在尾随内容")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil || fields == nil {
		return nil, errors.New("JSON 必须是对象")
	}
	return fields, nil
}
