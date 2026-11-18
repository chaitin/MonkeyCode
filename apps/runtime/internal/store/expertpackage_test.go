/**
 * [INPUT]: 专家发布 ZIP 入口、技能导入预检及标准库 ZIP 夹具。
 * [OUTPUT]: 验证严格 manifest、技能拆包与附属入口、依赖名称和错误原因、顺序、头像保真及 ZIP 安全预算。
 * [POS]: store 专家发布包的回归测试，不依赖桌面样例文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

func expertTestFiles(promptPath string, withRules bool) []importZipFile {
	avatar, _ := base64.StdEncoding.DecodeString(expertTestWebP)
	rules := `[]`
	if withRules {
		rules = `["second","first"]`
	}
	return []importZipFile{
		{"expert.json", fmt.Sprintf(`{"slug":"mobile-dev","name":"Mobile expert","description":"Description","tags":["mobile"],"avatar":"avatar.webp","prompt_path":%q,"depends_on":{"skills":["beta","alpha"],"rules":%s,"connectors":["server/two","server/one"]}}`, promptPath, rules), 0644},
		{promptPath, "An existing expert prompt without six sections.\n", 0644},
		{"avatar.webp", string(avatar), 0644},
		{"skills/alpha/SKILL.md", "---\nname: alpha\ndescription: Alpha description\n---\n\nAlpha\n", 0644},
		{"skills/beta/", "", os.ModeDir | 0755},
		{"skills/beta/SKILL.md", "---\nname: beta\ndescription: Beta description\n---\n\nBeta\n", 0644},
		{"skills/beta/tools/", "", os.ModeDir | 0750},
		{"skills/beta/tools/run", "\x00\xff\x80\x01binary\r\n", 0755},
		{"skills/beta/references/readme.md", "Exact original bytes.\r\n", 0640},
	}
}

func TestReadExpertPackage(t *testing.T) {
	for _, promptPath := range []string{"agent/expert.md", "agents/expert.md"} {
		for _, withRules := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/rules=%t", promptPath, withRules), func(t *testing.T) {
				files := expertTestFiles(promptPath, withRules)
				if withRules {
					files = append(files, importZipFile{"rules/first.md", "First rule\n", 0644}, importZipFile{"rules/second.md", "Second rule\r\n", 0644})
				}
				raw := importZip(t, files)
				file := importZipPath(t, raw)
				// Windows 的盘符路径要先补前导斜杠再转 URL（file:///C:/…），否则会被当成主机名而解析失败
				uriPath := filepath.ToSlash(file)
				if !strings.HasPrefix(uriPath, "/") {
					uriPath = "/" + uriPath
				}
				for _, source := range []string{file, (&url.URL{Scheme: "file", Path: uriPath}).String()} {
					p, err := ReadExpertPackage(source)
					if err != nil {
						t.Fatal(err)
					}
					if p.SHA256 != fmt.Sprintf("%x", sha256.Sum256(raw)) || p.Slug != "mobile-dev" || p.Name != "Mobile expert" || p.Description != "Description" || p.Prompt != files[1].content {
						t.Fatalf("package metadata: %#v", p)
					}
					if len(p.Skills) != 2 || p.Skills[0].Name != "beta" || p.Skills[1].Name != "alpha" || p.Skills[0].FileCount != 3 || p.Skills[0].Description != "Beta description" {
						t.Fatalf("skill order or metadata: %#v", p.Skills)
					}
					if !reflect.DeepEqual(p.Connectors, []string{"server/two", "server/one"}) || !reflect.DeepEqual(p.IgnoredFields, []string{"slug", "tags"}) {
						t.Fatalf("connectors or ignored fields: %#v", p)
					}
					if withRules {
						if !reflect.DeepEqual(p.Rules, []ExpertPackageRule{{"second", "second", "Second rule\r\n"}, {"first", "first", "First rule\n"}}) {
							t.Fatalf("rule order or content: %#v", p.Rules)
						}
					} else if p.Rules == nil || len(p.Rules) != 0 {
						t.Fatalf("optional rules: %#v", p.Rules)
					}
					for _, skill := range p.Skills {
						archive, err := zip.NewReader(bytes.NewReader(skill.Package), int64(len(skill.Package)))
						if err != nil {
							t.Fatal(err)
						}
						for _, entry := range archive.File {
							found := false
							for _, original := range files {
								if original.name != "skills/"+skill.Name+"/"+entry.Name {
									continue
								}
								found = true
								reader, err := entry.Open()
								if err != nil {
									t.Fatal(err)
								}
								content, err := io.ReadAll(reader)
								reader.Close()
								if err != nil || string(content) != original.content || entry.Mode() != original.mode || entry.Comment != "original entry" {
									t.Fatalf("entry changed: %s, mode %v, content %q, error %v", entry.Name, entry.Mode(), content, err)
								}
							}
							if !found {
								t.Fatalf("unexpected entry: %q", entry.Name)
							}
						}
						inspected := InspectSkillImports([]string{importZipPath(t, skill.Package)})
						if len(inspected) != 1 || inspected[0].Error != "" || inspected[0].SkillName != skill.Name || inspected[0].FileCount != skill.FileCount {
							t.Fatalf("standalone skill preview: %#v", inspected)
						}
					}
					preview := p.Preview()
					encoded, err := json.Marshal(preview)
					// 预检可以带角色设定，但不能带技能包字节，也不能出现 null 数组
					if err != nil || strings.Contains(string(encoded), "Package") || strings.Contains(string(encoded), ":null") {
						t.Fatalf("preview JSON: %s, %v", encoded, err)
					}
					if preview.Skills[0].FileCount != 3 || preview.Name != p.Name || len(preview.Rules) != len(p.Rules) {
						t.Fatalf("preview: %#v", preview)
					}
				}
				unchanged, err := os.ReadFile(file)
				if err != nil || !bytes.Equal(unchanged, raw) {
					t.Fatal("source ZIP changed")
				}
			})
		}
	}
}

func TestExpertPackageMinimalAndPreviewArrays(t *testing.T) {
	files := []importZipFile{
		{"expert.json", `{"slug":"minimal","name":"Minimal","prompt_path":"agents/expert.md","depends_on":{"skills":[],"connectors":[]}}`, 0644},
		{"agents/expert.md", "Original prompt", 0644},
	}
	p, err := ReadExpertPackage(importZipPath(t, importZip(t, files)))
	if err != nil {
		t.Fatal(err)
	}
	if p.Description != "" || !reflect.DeepEqual(p.IgnoredFields, []string{"slug"}) {
		t.Fatalf("optional metadata: %#v", p)
	}
	preview := p.Preview()
	preview.SHA256 = "hash"
	encoded, err := json.Marshal(preview)
	// 角色设定随预检下发，便于导入前看清内容
	const want = `{"sha256":"hash","name":"Minimal","description":"","prompt":"Original prompt","skills":[],"rules":[],"connectors":[],"ignoredFields":["slug"]}`
	if err != nil || string(encoded) != want {
		t.Fatalf("preview JSON: %s, %v", encoded, err)
	}
	empty, _ := json.Marshal((&ExpertPackage{}).Preview())
	if strings.Contains(string(empty), ":null") {
		t.Fatalf("zero-value preview must use empty arrays: %s", empty)
	}
}

func TestExpertPackageRejectsInvalidManifest(t *testing.T) {
	base := expertTestFiles("agents/expert.md", false)[0].content
	cases := map[string]string{
		"invalid JSON":           "{",
		"not object":             "[]",
		"null":                   "null",
		"trailing JSON":          base + `{}`,
		"invalid UTF8":           base + "\xff",
		"unknown field":          strings.Replace(base, `"slug":`, `"configuration":{},"slug":`, 1),
		"unknown dependency":     strings.Replace(base, `"skills":`, `"extra":[],"skills":`, 1),
		"duplicate field":        strings.Replace(base, `"slug":`, `"slug":"other","slug":`, 1),
		"duplicate nested field": strings.Replace(base, `"skills":`, `"skills":[],"skills":`, 1),
		"missing name":           strings.Replace(base, `"name":"Mobile expert",`, "", 1),
		"name type":              strings.Replace(base, `"name":"Mobile expert"`, `"name":3`, 1),
		"null description":       strings.Replace(base, `"description":"Description"`, `"description":null`, 1),
		"tags type":              strings.Replace(base, `["mobile"]`, `"mobile"`, 1),
		"tag type":               strings.Replace(base, `["mobile"]`, `[null]`, 1),
		"avatar type":            strings.Replace(base, `"avatar.webp"`, `false`, 1),
		"avatar path":            strings.Replace(base, `"avatar.webp"`, `"../avatar.webp"`, 1),
		"invalid slug":           strings.Replace(base, `"mobile-dev"`, `"../mobile-dev"`, 1),
		"prompt type":            strings.Replace(base, `"agents/expert.md"`, `[]`, 1),
		"prompt path":            strings.Replace(base, `"agents/expert.md"`, `"../expert.md"`, 1),
		"prompt absolute":        strings.Replace(base, `"agents/expert.md"`, `"/expert.md"`, 1),
		"prompt backslash":       strings.Replace(base, `"agents/expert.md"`, `"agents\\expert.md"`, 1),
		"depends type":           strings.Replace(base, `"depends_on":{`, `"depends_on":[{`, 1),
		"skills null":            strings.Replace(base, `["beta","alpha"]`, `null`, 1),
		"skill type":             strings.Replace(base, `["beta","alpha"]`, `[1]`, 1),
		"skill path":             strings.Replace(base, `["beta","alpha"]`, `["../beta"]`, 1),
		"duplicate skills":       strings.Replace(base, `["beta","alpha"]`, `["beta","beta"]`, 1),
		"rules type":             strings.Replace(base, `"rules":[]`, `"rules":{}`, 1),
		"duplicate rules":        strings.Replace(base, `"rules":[]`, `"rules":["same","same"]`, 1),
		"rule path":              strings.Replace(base, `"rules":[]`, `"rules":["a/b"]`, 1),
		"connector type":         strings.Replace(base, `["server/two","server/one"]`, `[false]`, 1),
		"duplicate connectors":   strings.Replace(base, `["server/two","server/one"]`, `["x","x"]`, 1),
	}
	for name, manifest := range cases {
		t.Run(name, func(t *testing.T) {
			files := expertTestFiles("agents/expert.md", false)
			files[0].content = manifest
			if _, err := ReadExpertPackage(importZipPath(t, importZip(t, files))); err == nil {
				t.Fatal("invalid manifest accepted")
			}
		})
	}
}

func TestExpertPackageRejectsInvalidDependenciesAndPaths(t *testing.T) {
	cases := map[string]func([]importZipFile) []importZipFile{
		"missing root manifest": func(f []importZipFile) []importZipFile { f[0].name = "nested/expert.json"; return f },
		"missing prompt":        func(f []importZipFile) []importZipFile { return append(f[:1], f[2:]...) },
		"empty prompt":          func(f []importZipFile) []importZipFile { f[1].content = " \n\t"; return f },
		"BOM only prompt":       func(f []importZipFile) []importZipFile { f[1].content = "\uFEFF\n"; return f },
		"non UTF8 prompt":       func(f []importZipFile) []importZipFile { f[1].content = "\xff"; return f },
		"missing skill":         func(f []importZipFile) []importZipFile { f[3].name = "other/SKILL.md"; return f },
		"missing rule": func(f []importZipFile) []importZipFile {
			f[0].content = strings.Replace(f[0].content, `"rules":[]`, `"rules":["missing"]`, 1)
			return f
		},
		"undeclared skill": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"skills/extra/SKILL.md", importManifest, 0644})
		},
		"undeclared empty skill": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"skills/extra/", "", os.ModeDir | 0755})
		},
		"undeclared rule": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"rules/extra.md", "rule", 0644})
		},
		"invalid frontmatter":    func(f []importZipFile) []importZipFile { f[3].content = "# Not frontmatter"; return f },
		"mismatching skill name": func(f []importZipFile) []importZipFile { f[3].content = importManifest; return f },
		"empty skill description": func(f []importZipFile) []importZipFile {
			f[3].content = "---\nname: alpha\ndescription: ''\n---\n"
			return f
		},
		"non UTF8 skill manifest": func(f []importZipFile) []importZipFile { f[3].content += "\xff"; return f },
		"oversize skill manifest": func(f []importZipFile) []importZipFile {
			f[3].content += strings.Repeat("a", skillMaxMarkdown)
			return f
		},
		"independent skill roots": func(f []importZipFile) []importZipFile {
			f[3].name = "skills/alpha/first/SKILL.md"
			return append(f, importZipFile{"skills/alpha/second/SKILL.md", f[3].content, 0644})
		},
		"traversal":      func(f []importZipFile) []importZipFile { return append(f, importZipFile{"../outside", "x", 0644}) },
		"dot path":       func(f []importZipFile) []importZipFile { return append(f, importZipFile{".", "x", 0644}) },
		"duplicate path": func(f []importZipFile) []importZipFile { return append(f, f[1]) },
		"normalized duplicate": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{`agents\expert.md`, "x", 0644})
		},
		"symlink": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"link", "agents/expert.md", os.ModeSymlink | 0777})
		},
		"parent file first": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"a", "file", 0644}, importZipFile{"a/b", "file", 0644})
		},
		"parent file last": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"a/b/c", "file", 0644}, importZipFile{"a", "file", 0644})
		},
		"lossy collision": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{"bad\xff", "x", 0644}, importZipFile{"bad\xfe", "y", 0644})
		},
		"invalid UTF8 filename": func(f []importZipFile) []importZipFile { return append(f, importZipFile{"bad\xff", "x", 0644}) },
		"directory payload": func(f []importZipFile) []importZipFile {
			return append(f, importZipFile{`notes\`, "hidden data", 0644})
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ReadExpertPackage(importZipPath(t, importZip(t, mutate(expertTestFiles("agents/expert.md", false))))); err == nil {
				t.Fatal("invalid package accepted")
			}
		})
	}
	t.Run("non UTF8 rule", func(t *testing.T) {
		files := expertTestFiles("agents/expert.md", true)
		files = append(files, importZipFile{"rules/first.md", "valid", 0644}, importZipFile{"rules/second.md", "\xff", 0644})
		if _, err := ReadExpertPackage(importZipPath(t, importZip(t, files))); err == nil {
			t.Fatal("non UTF8 rule accepted")
		}
	})
}

func TestExpertPackagePreservesNestedSkillManifest(t *testing.T) {
	files := append(expertTestFiles("agents/expert.md", false), importZipFile{"skills/alpha/references/SKILL.md", "example without frontmatter", 0644})
	pkg, err := ReadExpertPackage(importZipPath(t, importZip(t, files)))
	if err != nil {
		t.Fatal(err)
	}
	entries, manifest, err := ReadSkillArchive(pkg.Skills[1].Package)
	if err != nil || manifest.Name != "alpha" {
		t.Fatalf("standalone skill: %#v %v", manifest, err)
	}
	for _, entry := range entries {
		if entry.Name == "references/SKILL.md" && string(entry.Data) == "example without frontmatter" {
			return
		}
	}
	t.Fatal("nested example was changed or removed")
}

func TestExpertPackageSkillValidationRetainsDependencyAndCause(t *testing.T) {
	for _, tc := range []struct{ manifest, reason string }{
		{"---\nname: alpha\ndescription: ''\n---\n", "skill_import_missing_description"},
		{"---\nname: [\n---\n", "skill_manifest_yaml_invalid"},
	} {
		t.Run(tc.reason, func(t *testing.T) {
			files := expertTestFiles("agents/expert.md", false)
			files[3].content = tc.manifest
			_, err := ReadExpertPackage(importZipPath(t, importZip(t, files)))
			if err == nil || err.Error() != `技能 "alpha" 预检失败: `+tc.reason {
				t.Fatalf("dependency context or cause missing: %v", err)
			}
		})
	}
}

func TestExpertPackageRejectsCorruptZIP(t *testing.T) {
	for _, corruption := range []string{"CRC", "descriptor", "method", "encryption", "expanded size"} {
		t.Run(corruption, func(t *testing.T) {
			raw := importZip(t, expertTestFiles("agents/expert.md", false))
			end := bytes.LastIndex(raw, []byte("PK\x05\x06"))
			central := int(binary.LittleEndian.Uint32(raw[end+16:]))
			switch corruption {
			case "CRC":
				raw[central+16] ^= 1
			case "descriptor":
				archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
				if err != nil {
					t.Fatal(err)
				}
				offset, err := archive.File[0].DataOffset()
				if err != nil {
					t.Fatal(err)
				}
				raw[int(offset)+int(archive.File[0].CompressedSize64)+4] ^= 1
			case "method":
				binary.LittleEndian.PutUint16(raw[central+10:], 99)
			case "encryption":
				raw[central+8] |= 1
			case "expanded size":
				binary.LittleEndian.PutUint32(raw[central+24:], expertMaxContent+1)
			}
			if _, err := ReadExpertPackage(importZipPath(t, raw)); err == nil {
				t.Fatal("corrupt ZIP accepted")
			}
		})
	}
}

func TestExpertPackageBudgetsAndSource(t *testing.T) {
	for _, source := range []string{"relative.zip", "file://foreign/tmp/expert.zip", t.TempDir()} {
		if _, err := ReadExpertPackage(source); err == nil {
			t.Fatalf("invalid source accepted: %s", source)
		}
	}
	file := filepath.Join(t.TempDir(), "large.zip")
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	err = f.Truncate(expertMaxPackage + 1)
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ReadExpertPackage(file); err == nil || !strings.Contains(err.Error(), "100 MiB") {
		t.Fatalf("compressed budget: %v", err)
	}
	files := expertTestFiles("agents/expert.md", false)
	for i := 0; i < expertMaxEntries; i++ {
		files = append(files, importZipFile{fmt.Sprintf("empty/%d/", i), "", os.ModeDir | 0755})
	}
	if _, err := ReadExpertPackage(importZipPath(t, importZip(t, files))); err == nil || !strings.Contains(err.Error(), "entries") {
		t.Fatalf("expert entry budget: %v", err)
	}
	files = expertTestFiles("agents/expert.md", false)
	for i := 0; i < 5000; i++ {
		files = append(files, importZipFile{fmt.Sprintf("skills/alpha/refs/%d", i), "x", 0644})
	}
	pkg, err := ReadExpertPackage(importZipPath(t, importZip(t, files)))
	if err != nil {
		t.Fatal(err)
	}
	alpha := pkg.Skills[1]
	if alpha.Name != "alpha" || alpha.FileCount != 5001 {
		t.Fatalf("expected all files in alpha, got %s with %d files", alpha.Name, alpha.FileCount)
	}
}

func TestExpertPackageChildSizeBudgets(t *testing.T) {
	for _, tc := range []struct {
		name    string
		method  uint16
		size    int
		message string
	}{
		{"compressed", zip.Store, skillMaxPackage, "20 MiB"},
		{"expanded", zip.Deflate, skillMaxContent + 1, "50 MiB"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := importZip(t, expertTestFiles("agents/expert.md", false))
			archive, err := zip.NewReader(bytes.NewReader(base), int64(len(base)))
			if err != nil {
				t.Fatal(err)
			}
			var buffer bytes.Buffer
			writer := zip.NewWriter(&buffer)
			for _, file := range archive.File {
				if err := writer.Copy(file); err != nil {
					t.Fatal(err)
				}
			}
			out, err := writer.CreateHeader(&zip.FileHeader{Name: "skills/alpha/payload.bin", Method: tc.method})
			if err != nil {
				t.Fatal(err)
			}
			chunk := bytes.Repeat([]byte{'x'}, 64*1024)
			for remaining := tc.size; remaining > 0; {
				n := len(chunk)
				if remaining < n {
					n = remaining
				}
				if _, err := out.Write(chunk[:n]); err != nil {
					t.Fatal(err)
				}
				remaining -= n
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			p, err := ReadExpertPackage(importZipPath(t, buffer.Bytes()))
			if p != nil || err == nil || !strings.Contains(err.Error(), tc.message) {
				t.Fatalf("child %s budget: package returned=%t, error=%v", tc.name, p != nil, err)
			}
		})
	}
}

func TestSharedSkillZipRejectsParentAndLossyCollisions(t *testing.T) {
	for _, extra := range [][]importZipFile{
		{{"a", "x", 0644}, {"a/b", "y", 0644}},
		{{"a/b/c", "x", 0644}, {"a", "y", 0644}},
		{{"bad\xff", "x", 0644}, {"bad\xfe", "y", 0644}},
		{{"bad\xff", "x", 0644}, {"bad\uFFFD", "y", 0644}},
	} {
		files := append([]importZipFile{{"SKILL.md", importManifest, 0644}}, extra...)
		file := importZipPath(t, importZip(t, files))
		if _, err := ReadSkillPackage(file); err == nil {
			t.Fatal("unsafe skill upload accepted")
		}
		if _, err := ReadSkillEntries(file); err == nil {
			t.Fatal("unsafe local skill import accepted")
		}
	}
}

func TestExpertPreviewCarriesAvatarAndPrompt(t *testing.T) {
	png := expertTestPNG(t, 2, 2)
	avatar := base64.StdEncoding.EncodeToString(png)
	manifest := `{"slug":"with-avatar","name":"With avatar","description":"D","avatar":"avatar.png","prompt_path":"agents/expert.md","depends_on":{"skills":[],"rules":[],"connectors":[]}}`
	p, err := ReadExpertPackage(importZipPath(t, importZip(t, []importZipFile{
		{"expert.json", manifest, 0644},
		{"agents/expert.md", "Do the thing", 0644},
		{"avatar.png", string(png), 0644},
	})))
	if err != nil {
		t.Fatal(err)
	}
	preview := p.Preview()
	if preview.Prompt != "Do the thing" || preview.PromptTruncated {
		t.Fatalf("prompt: %q truncated=%v", preview.Prompt, preview.PromptTruncated)
	}
	// 预览即将随专家正文保存的图片；avatar 不再是忽略字段。
	if preview.Avatar != "data:image/png;base64,"+avatar {
		t.Fatalf("avatar: %q", preview.Avatar)
	}
	if !reflect.DeepEqual(preview.IgnoredFields, []string{"slug"}) {
		t.Fatalf("ignored: %#v", preview.IgnoredFields)
	}
	if p.Avatar != preview.Avatar {
		t.Fatal("preview and import avatar differ")
	}
}

func TestExpertPackageRejectsMissingOversizedOrNonImageAvatar(t *testing.T) {
	manifest := `{"slug":"odd-avatar","name":"Odd","avatar":"avatar.png","prompt_path":"agents/expert.md","depends_on":{"skills":[],"rules":[],"connectors":[]}}`
	for name, content := range map[string]string{
		"not an image": "plain text pretending to be a PNG",
		"too large":    strings.Repeat("x", ExpertAvatarMaxBytes+1),
		"too wide":     string(expertTestPNG(t, 513, 1)),
		"missing":      "",
	} {
		files := []importZipFile{
			{"expert.json", manifest, 0644},
			{"agents/expert.md", "Prompt", 0644},
		}
		if name != "missing" {
			files = append(files, importZipFile{"avatar.png", content, 0644})
		}
		if _, err := ReadExpertPackage(importZipPath(t, importZip(t, files))); err == nil || !strings.HasPrefix(err.Error(), "expert_avatar_") {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

func TestExpertPreviewTruncatesLongPromptOnCharacterBoundary(t *testing.T) {
	long := strings.Repeat("角", expertMaxPreviewPrompt) // 每个字符 3 字节，必然切在多字节字符中间
	p := &ExpertPackage{Prompt: long}
	preview := p.Preview()
	if !preview.PromptTruncated || len(preview.Prompt) > expertMaxPreviewPrompt {
		t.Fatalf("truncation: len=%d truncated=%v", len(preview.Prompt), preview.PromptTruncated)
	}
	if !utf8.ValidString(preview.Prompt) || preview.Prompt == "" {
		t.Fatalf("must stay valid UTF-8: %q", preview.Prompt)
	}
}
