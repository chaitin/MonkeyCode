/**
 * [INPUT]: 依赖技能 ZIP 导入入口、标准库 ZIP 和原始字节夹具。
 * [OUTPUT]: 验证目录负载、数据描述符、包大小和路径复杂度边界。覆盖大量小文件的导入、上传和 ZIP64 打包。
 * [POS]: store 技能 ZIP 审查问题的回归测试，共用 skillzip_test.go 夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSkillZipRejectsDirectoryPayload(t *testing.T) {
	for _, mode := range []os.FileMode{0644, os.ModeDir | 0755} {
		t.Run(mode.String(), func(t *testing.T) {
			raw := importZip(t, []importZipFile{
				{"SKILL.md", importManifest, 0644},
				{`notes\`, "important data", mode},
			})
			file := importZipPath(t, raw)
			if _, err := ReadSkillPackage(file); err == nil {
				t.Fatal("non-empty directory was silently discarded during upload")
			}
			if _, err := ReadSkillEntries(file); err == nil {
				t.Fatal("non-empty directory was silently discarded during local import")
			}
		})
	}
}

func TestSkillZipAcceptsManyDirectoryEntries(t *testing.T) {
	for _, separator := range []string{"/", `\`} {
		t.Run(separator, func(t *testing.T) {
			files := []importZipFile{{"SKILL.md", importManifest, 0644}}
			for i := 0; i < 2500; i++ {
				directory := fmt.Sprintf("d%04d%s", i, separator)
				files = append(files, importZipFile{directory, "", os.ModeDir | 0755}, importZipFile{directory + "file", "x", 0644})
			}
			file := importZipPath(t, importZip(t, files))
			entries, err := ReadSkillEntries(file)
			if err != nil || len(entries) != 2501 {
				t.Fatalf("2501 files and 2500 directories must remain importable locally: %d, %v", len(entries), err)
			}
			upload, err := ReadSkillPackage(file)
			if err != nil {
				t.Fatal(err)
			}
			unpacked, _, err := ReadSkillArchive(upload)
			if err != nil || len(unpacked) != len(entries) {
				t.Fatalf("uploaded entries: %d, %v", len(unpacked), err)
			}
		})
	}
}

func TestSkillFolderWithManyFilesRoundTripsThroughUpload(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "SKILL.md"), []byte(importManifest), 0600); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5000; i++ {
		name := fmt.Sprintf("file-%04d", i)
		if err := os.WriteFile(filepath.Join(root, name), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	upload, err := ReadSkillPackage(root)
	if err != nil {
		t.Fatal(err)
	}
	entries, _, err := ReadSkillArchive(upload)
	if err != nil || len(entries) != 5001 {
		t.Fatalf("directory upload: %d files, %v", len(entries), err)
	}
	for _, entry := range entries {
		if entry.Name != "SKILL.md" && string(entry.Data) != entry.Name {
			t.Fatalf("changed contents: %s", entry.Name)
		}
	}
}

func TestSkillZipRejectsCorruptDataDescriptor(t *testing.T) {
	for _, name := range []string{"notes/file", `notes\file`, `notes\`} {
		t.Run(name, func(t *testing.T) {
			content := "payload"
			if strings.HasSuffix(name, `\`) {
				content = ""
			}
			raw := importZip(t, []importZipFile{{"SKILL.md", importManifest, 0644}, {name, content, 0644}})
			archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
			if err != nil {
				t.Fatal(err)
			}
			entry := archive.File[1]
			offset, err := entry.DataOffset()
			if err != nil {
				t.Fatal(err)
			}
			descriptor := int(offset) + int(entry.CompressedSize64)
			if binary.LittleEndian.Uint32(raw[descriptor:]) != 0x08074b50 {
				t.Fatal("fixture has no data descriptor")
			}
			raw[descriptor+4] ^= 1
			file := importZipPath(t, raw)
			if _, err := ReadSkillPackage(file); err == nil {
				t.Fatal("original checksum failure was hidden during upload")
			}
			if _, err := ReadSkillEntries(file); err == nil {
				t.Fatal("original checksum failure was ignored during local import")
			}
		})
	}
}

// sharedSkillZip 用不同文件名引用同一段压缩数据，复现重写时的大小放大。
func sharedSkillZip(t *testing.T, copies, payloadSize int) []byte {
	t.Helper()
	var buffer bytes.Buffer
	w := zip.NewWriter(&buffer)
	manifest, err := w.Create("SKILL.md")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(manifest, importManifest); err != nil {
		t.Fatal(err)
	}
	payload, err := w.CreateHeader(&zip.FileHeader{Name: `00\file`, Method: zip.Store})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := payload.Write(bytes.Repeat([]byte{'x'}, payloadSize)); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	raw := buffer.Bytes()
	end := len(raw) - 22
	directoryOffset := int(binary.LittleEndian.Uint32(raw[end+16:]))
	entryEnd := func(p int) int {
		return p + 46 + int(binary.LittleEndian.Uint16(raw[p+28:])) + int(binary.LittleEndian.Uint16(raw[p+30:])) + int(binary.LittleEndian.Uint16(raw[p+32:]))
	}
	firstEnd := entryEnd(directoryOffset)
	var directory bytes.Buffer
	directory.Write(raw[directoryOffset:firstEnd])
	for i := 0; i < copies; i++ {
		entry := bytes.Clone(raw[firstEnd:entryEnd(firstEnd)])
		copy(entry[46:48], fmt.Sprintf("%02d", i))
		directory.Write(entry)
	}
	footer := bytes.Clone(raw[end:])
	binary.LittleEndian.PutUint16(footer[8:], uint16(copies+1))
	binary.LittleEndian.PutUint16(footer[10:], uint16(copies+1))
	binary.LittleEndian.PutUint32(footer[12:], uint32(directory.Len()))
	result := append(bytes.Clone(raw[:directoryOffset]), directory.Bytes()...)
	return append(result, footer...)
}

func TestSkillZipChecksExpandedSizeBeforeRewrite(t *testing.T) {
	file := importZipPath(t, sharedSkillZip(t, 32, 2<<20))
	if _, err := ReadSkillPackage(file); err == nil || err.Error() != "ZIP contents exceed the size limit" {
		t.Fatalf("expanded size must be rejected before writing an amplified ZIP: %v", err)
	}
}

type skillZipOutputCounter struct{ size int }

func (w *skillZipOutputCounter) Write(data []byte) (int, error) {
	w.size += len(data)
	return len(data), nil
}

func TestSkillZipBoundsOutputWhileCopyingAndClosing(t *testing.T) {
	// 先测量三个空内容条目的序列化开销，让第二种夹具只在写中央目录时超限。
	base, err := readSkillZip(importZipPath(t, sharedSkillZip(t, 2, 0)))
	if err != nil {
		t.Fatal(err)
	}
	empty, err := base.packageBytes()
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name        string
		copies      int
		payloadSize int
	}{
		{"file data", 24, 1 << 20},
		{"central directory", 2, (skillMaxPackage-len(empty))/2 + 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			file := importZipPath(t, sharedSkillZip(t, tc.copies, tc.payloadSize))
			archive, err := readSkillZip(file)
			if err != nil {
				t.Fatal(err)
			}
			var output skillZipOutputCounter
			if err := archive.writeTo(&output); err == nil || err.Error() != "Skill ZIP exceeds 20 MiB" {
				t.Fatalf("expected bounded output failure, got %v", err)
			}
			if output.size > skillMaxPackage {
				t.Fatalf("oversized write reached output: %d bytes", output.size)
			}
			if tc.name == "file data" {
				// 本机导入的展开内容低于 50 MiB，无需生成会超过 20 MiB 的新 ZIP。
				entries, err := ReadSkillEntries(file)
				if err != nil || len(entries) != tc.copies+1 {
					t.Fatalf("local import must not rewrite the archive: %d, %v", len(entries), err)
				}
			}
		})
	}
}

func TestSkillDirectoryPackingUsesZIP64ForLargeFileCounts(t *testing.T) {
	entries := make([]ZipEntry, 1<<16)
	for i := range entries {
		entries[i].Name = fmt.Sprintf("file-%d", i)
	}
	entries[0] = ZipEntry{Name: "SKILL.md", Data: []byte(importManifest)}
	raw, err := writeZip(entries)
	if err != nil {
		t.Fatal(err)
	}
	// 标准 ZIP 结束记录之前必须有 ZIP64 定位器，避免计数截断到 16 位。
	const trailerSize = 22 + 20 // 无注释的标准结束记录与 ZIP64 定位器。
	if len(raw) < trailerSize || !bytes.HasPrefix(raw[len(raw)-trailerSize:], []byte("PK\x06\x07")) {
		t.Fatal("missing ZIP64 locator")
	}
	unpacked, _, err := ReadSkillArchive(raw)
	if err != nil || len(unpacked) != len(entries) {
		t.Fatalf("ZIP64 directory round-trip: got %d files, %v", len(unpacked), err)
	}
}

func TestSkillZipRejectsDirectoryWithFalseEmptyHeader(t *testing.T) {
	raw := importZip(t, []importZipFile{{"SKILL.md", importManifest, 0644}, {`notes\`, "hidden payload", 0644}})
	end := bytes.LastIndex(raw, []byte("PK\x05\x06"))
	directory := int(binary.LittleEndian.Uint32(raw[end+16:]))
	for i := 0; i < 2; i++ {
		nameLength := int(binary.LittleEndian.Uint16(raw[directory+28:]))
		if i == 1 {
			// 两份名称均换成 /，并把中央目录的展开大小伪装成 0。
			local := int(binary.LittleEndian.Uint32(raw[directory+42:]))
			raw[local+30+nameLength-1] = '/'
			raw[directory+46+nameLength-1] = '/'
			binary.LittleEndian.PutUint32(raw[directory+24:], 0)
		}
		directory += 46 + nameLength + int(binary.LittleEndian.Uint16(raw[directory+30:])) + int(binary.LittleEndian.Uint16(raw[directory+32:]))
	}
	if _, err := ReadSkillPackage(importZipPath(t, raw)); err == nil {
		t.Fatal("directory payload bypassed validation through a false empty header")
	}
}

func TestSkillZipPathBudgets(t *testing.T) {
	for _, tc := range []struct {
		name      string
		path      string
		wantError string
	}{
		{"byte boundary", strings.Repeat("a", 4096), ""},
		{"byte overflow", strings.Repeat("a", 4097), "4096"},
		{"extremely long", strings.Repeat("a", 60000), "4096"},
		{"UTF8 byte overflow", strings.Repeat("\u754c", 1366), "4096"},
		{"lossy byte overflow", strings.Repeat("\xff", 1366), "4096"},
		{"depth boundary", strings.Repeat("a/", 127) + "leaf", ""},
		{"depth overflow", strings.Repeat("a/", 128) + "leaf", "128"},
		{"extremely deep", strings.Repeat("a/", 20000) + "leaf", "4096"},
	} {
		for _, separator := range []string{"/", `\`} {
			for _, directory := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s/%s/directory=%t", tc.name, separator, directory), func(t *testing.T) {
					name := strings.ReplaceAll(tc.path, "/", separator)
					mode := os.FileMode(0644)
					if directory {
						// 目录后缀同样计入字节预算，边界用例预留一个字节。
						if tc.name == "byte boundary" {
							name = name[:len(name)-1]
						}
						name += separator
						mode = os.ModeDir | 0755
					}
					raw := importZip(t, []importZipFile{{"SKILL.md", importManifest, 0644}, {name, "", mode}})
					file := importZipPath(t, raw)
					checks := []struct {
						name string
						run  func() error
					}{
						{"local", func() error { _, err := ReadSkillEntries(file); return err }},
						{"upload", func() error { _, err := ReadSkillPackage(file); return err }},
						{"expert budget", func() error {
							_, err := readBoundedZip(raw, expertMaxPackage, expertMaxContent, expertMaxEntries)
							return err
						}},
					}
					for _, check := range checks {
						err := check.run()
						if tc.wantError == "" {
							if err != nil {
								t.Fatalf("%s rejected boundary: %v", check.name, err)
							}
						} else if err == nil || !strings.Contains(err.Error(), tc.wantError) {
							t.Fatalf("%s expected path limit %q, got %v", check.name, tc.wantError, err)
						}
					}
				})
			}
		}
	}
}

func TestSkillZipPathTrieConflicts(t *testing.T) {
	for _, tc := range []struct {
		name      string
		entries   []importZipFile
		wantError string
	}{
		{"parent first", []importZipFile{{"a", "", 0644}, {"a/b/c", "", 0644}}, "conflicting"},
		{"parent last", []importZipFile{{"a/b/c", "", 0644}, {"a", "", 0644}}, "conflicting"},
		{"directory first", []importZipFile{{"a/", "", os.ModeDir | 0755}, {"a/b/c", "", 0644}}, ""},
		{"directory last", []importZipFile{{"a/b/c", "", 0644}, {"a/", "", os.ModeDir | 0755}}, ""},
		{"shared prefix", []importZipFile{{"a/b", "", 0644}, {"a/c", "", 0644}}, ""},
		{"duplicate directory", []importZipFile{{"a/", "", os.ModeDir | 0755}, {`a\`, "", os.ModeDir | 0755}}, "duplicate"},
		{"lossy duplicate", []importZipFile{{"a\xff", "", 0644}, {"a\uFFFD", "", 0644}}, "duplicate"},
		{"lossy parent first", []importZipFile{{"a\xff", "", 0644}, {"a\xfe/b", "", 0644}}, "conflicting"},
		{"lossy parent last", []importZipFile{{"a\xfe/b", "", 0644}, {"a\xff", "", 0644}}, "conflicting"},
	} {
		for _, separator := range []string{"/", `\`} {
			t.Run(tc.name+separator, func(t *testing.T) {
				files := []importZipFile{{"SKILL.md", importManifest, 0644}}
				for _, entry := range tc.entries {
					entry.name = strings.ReplaceAll(entry.name, "/", separator)
					files = append(files, entry)
				}
				file := importZipPath(t, importZip(t, files))
				for _, read := range []func(string) error{
					func(file string) error { _, err := ReadSkillEntries(file); return err },
					func(file string) error { _, err := ReadSkillPackage(file); return err },
				} {
					err := read(file)
					if tc.wantError == "" {
						if err != nil {
							t.Fatal(err)
						}
					} else if err == nil || !strings.Contains(err.Error(), tc.wantError) {
						t.Fatalf("expected %q, got %v", tc.wantError, err)
					}
				}
			})
		}
	}
}
