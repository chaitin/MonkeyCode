/**
 * [INPUT]: 依赖技能包读取、导入预检和标准库 ZIP 夹具。
 * [OUTPUT]: 验证 Windows 路径兼容、原包完整性和不安全路径拒绝。
 * [POS]: store 技能 ZIP 输入边界的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const importManifest = "---\nname: qfile-resolve\ndescription: >\n  解析分享链接\n  并列出文件。\n---\n\n# 解析\n"

type importZipFile struct {
	name, content string
	mode          os.FileMode
}

func importZip(t *testing.T, files []importZipFile) []byte {
	t.Helper()
	var buffer bytes.Buffer
	w := zip.NewWriter(&buffer)
	if err := w.SetComment("original archive"); err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		header := &zip.FileHeader{Name: file.name, Method: zip.Deflate, Comment: "original entry"}
		header.SetMode(file.mode)
		out, err := w.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(out, file.content); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func importZipPath(t *testing.T, data []byte) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "skill.zip")
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestSkillZipNormalizesWindowsPaths(t *testing.T) {
	// 严格模式会报告反斜杠；导入边界仍须先规范化，再校验路径。
	t.Setenv("GODEBUG", "zipinsecurepath=0")
	for _, root := range []string{"", `qfile-resolve\`} {
		t.Run(root, func(t *testing.T) {
			files := []importZipFile{
				{root + "SKILL.md", importManifest, 0644},
				{root + `notes\`, "", os.ModeDir | 0755},
				{root + `notes\PROTOCOL.md`, "协议说明\n", 0644},
				{root + `tools\resolve.py`, "#!/usr/bin/env python3\nprint('ok')\n", 0755},
			}
			original := importZip(t, files)
			file := importZipPath(t, original)
			data, err := ReadSkillPackage(file)
			if err != nil {
				t.Fatal(err)
			}
			archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
			if err != nil {
				t.Fatalf("normalized archive: %v", err)
			}
			if archive.Comment != "original archive" || len(archive.File) != len(files) {
				t.Fatal("archive metadata changed")
			}
			for i, entry := range archive.File {
				want := files[i]
				if entry.Name != strings.ReplaceAll(want.name, `\`, "/") || entry.Mode() != want.mode || entry.Comment != "original entry" {
					t.Fatalf("entry metadata changed: %#v", entry.FileHeader)
				}
				reader, err := entry.Open()
				if err != nil {
					t.Fatal(err)
				}
				content, err := io.ReadAll(reader)
				reader.Close()
				if err != nil || string(content) != want.content {
					t.Fatalf("entry content changed: %q: %v", entry.Name, err)
				}
			}
			entries, err := ReadSkillEntries(file)
			if err != nil || len(entries) != 3 {
				t.Fatalf("local entries: %d, %v", len(entries), err)
			}
			for _, entry := range entries {
				if strings.Contains(entry.Name, `\`) {
					t.Fatalf("local entry retains backslash: %q", entry.Name)
				}
			}
			inspected := InspectSkillImports([]string{file})
			if len(inspected) != 1 || inspected[0].Error != "" || inspected[0].SkillName != "qfile-resolve" || inspected[0].FileCount != 3 {
				t.Fatalf("import preview: %#v", inspected)
			}
			unchanged, err := os.ReadFile(file)
			if err != nil || !bytes.Equal(unchanged, original) {
				t.Fatal("source ZIP was modified")
			}
		})
	}
}

func TestSkillZipPreservesStandardArchive(t *testing.T) {
	original := importZip(t, []importZipFile{
		{"SKILL.md", importManifest, 0644},
		{"tools/resolve.py", "print('ok')\n", 0755},
	})
	data, err := ReadSkillPackage(importZipPath(t, original))
	if err != nil || !bytes.Equal(data, original) {
		t.Fatalf("standard ZIP must remain byte-for-byte unchanged: %v", err)
	}
}

func TestSkillZipRejectsUnsafeNormalizedPaths(t *testing.T) {
	cases := map[string][]importZipFile{
		"traversal":       {{`notes\..\outside`, "x", 0644}},
		"parent":          {{`..\outside`, "x", 0644}},
		"absolute":        {{`\outside`, "x", 0644}},
		"unc":             {{`\\server\share\file`, "x", 0644}},
		"drive":           {{`C:\outside`, "x", 0644}},
		"nul":             {{"notes\\file\x00", "x", 0644}},
		"dot":             {{`.\notes`, "x", 0644}},
		"empty component": {{`notes\\file`, "x", 0644}},
		"collision":       {{`notes\file`, "x", 0644}, {"notes/file", "y", 0644}},
		"file directory":  {{`notes\`, "", os.ModeDir | 0755}, {"notes", "y", 0644}},
		"symlink":         {{`tools\resolve.py`, "../../outside", os.ModeSymlink | 0777}},
	}
	for name, extra := range cases {
		t.Run(name, func(t *testing.T) {
			files := append([]importZipFile{{"SKILL.md", importManifest, 0644}}, extra...)
			file := importZipPath(t, importZip(t, files))
			if _, err := ReadSkillPackage(file); err == nil {
				t.Fatal("unsafe upload accepted")
			}
			if _, err := ReadSkillEntries(file); err == nil {
				t.Fatal("unsafe local entries accepted")
			}
		})
	}
}

func TestSkillZipRejectsCorruptChecksums(t *testing.T) {
	var buffer bytes.Buffer
	w := zip.NewWriter(&buffer)
	manifest, err := w.Create("SKILL.md")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(manifest, importManifest); err != nil {
		t.Fatal(err)
	}
	// 原始压缩数据的 CRC 故意错误；重写路径不能把坏包洗成有效包。
	file, err := w.CreateRaw(&zip.FileHeader{Name: `notes\file`, Method: zip.Store, CompressedSize64: 1, UncompressedSize64: 1, CRC32: 1})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(file, "x"); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	filePath := importZipPath(t, buffer.Bytes())
	if _, err := ReadSkillPackage(filePath); err == nil {
		t.Fatal("corrupt ZIP accepted for upload")
	}
	if _, err := ReadSkillEntries(filePath); err == nil {
		t.Fatal("corrupt ZIP accepted for local import")
	}
}
