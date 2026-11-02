/**
 * [INPUT]: 依赖技能预检、上传和下载入口，以及标准 ZIP 夹具。
 * [OUTPUT]: 验证预检、上传和下载一致支持 ZIP64、识别根入口、拒绝具体错误并安全移除 macOS 元数据。
 * [POS]: 技能包共用契约回归；普通文件内容、权限及原始 ZIP 保持不变。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSkillManifestValidationAgreesAcrossPreviewUploadAndDownload(t *testing.T) {
	cases := []struct {
		name, manifest, want string
		extra                []importZipFile
	}{
		{"nested", importManifest, "", []importZipFile{{"skill/references/SKILL.md", "example only", 0644}}},
		{"independent", importManifest, "skill_import_multiple_manifests", []importZipFile{{"other/SKILL.md", importManifest, 0644}}},
		{"outside", importManifest, "skill_package_outside_root: notes.txt", []importZipFile{{"notes.txt", "outside", 0644}}},
		{"encoding", "\xff", "skill_manifest_encoding", nil},
		{"bom", "\uFEFF" + importManifest, "skill_manifest_bom", nil},
		{"missing-frontmatter", "# Instructions", "skill_manifest_frontmatter_missing", nil},
		{"unclosed", "---\nname: demo\n", "skill_manifest_frontmatter_unclosed", nil},
		{"yaml", "---\nname: [\n---\n", "skill_manifest_yaml_invalid", nil},
		{"name", "---\nname: bad name\ndescription: Description\n---\n", "skill_import_invalid_name", nil},
		{"description", "---\nname: demo\ndescription: ''\n---\n", "skill_import_missing_description", nil},
		{"large", importManifest + strings.Repeat("x", skillMaxMarkdown), "skill_content_too_large", nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			data := importZip(t, append([]importZipFile{{"skill/SKILL.md", tc.manifest, 0644}}, tc.extra...))
			file := importZipPath(t, data)
			_, uploadErr := ReadSkillPackage(file)
			_, _, downloadErr := ReadSkillArchive(data)
			preview := InspectSkillImports([]string{file})
			for name, err := range map[string]error{"upload": uploadErr, "download": downloadErr} {
				got := ""
				if err != nil {
					got = err.Error()
				}
				if got != tc.want {
					t.Fatalf("%s: got %q, want %q", name, got, tc.want)
				}
			}
			if len(preview) != 1 || preview[0].Error != tc.want {
				t.Fatalf("preview: %#v", preview)
			}
		})
	}
}

func TestSkillZIP64AgreesAcrossPreviewUploadAndDownload(t *testing.T) {
	raw := importZip(t, []importZipFile{{"skill/SKILL.md", importManifest, 0644}})
	end := bytes.LastIndex(raw, []byte("PK\x05\x06"))
	if end < 0 {
		t.Fatal("missing ZIP end record")
	}
	count := binary.LittleEndian.Uint16(raw[end+10:])
	size := binary.LittleEndian.Uint32(raw[end+12:])
	offset := binary.LittleEndian.Uint32(raw[end+16:])
	// 小包也可以使用 ZIP64；把目录计数、大小与偏移移入 ZIP64 结束记录。
	zip64 := make([]byte, 56)
	binary.LittleEndian.PutUint32(zip64, 0x06064b50)
	binary.LittleEndian.PutUint64(zip64[4:], 44)
	binary.LittleEndian.PutUint16(zip64[12:], 45)
	binary.LittleEndian.PutUint16(zip64[14:], 45)
	binary.LittleEndian.PutUint64(zip64[24:], uint64(count))
	binary.LittleEndian.PutUint64(zip64[32:], uint64(count))
	binary.LittleEndian.PutUint64(zip64[40:], uint64(size))
	binary.LittleEndian.PutUint64(zip64[48:], uint64(offset))
	locator := make([]byte, 20)
	binary.LittleEndian.PutUint32(locator, 0x07064b50)
	binary.LittleEndian.PutUint64(locator[8:], uint64(end))
	binary.LittleEndian.PutUint32(locator[16:], 1)
	legacy := append([]byte{}, raw[end:]...)
	binary.LittleEndian.PutUint16(legacy[8:], 0xffff)
	binary.LittleEndian.PutUint16(legacy[10:], 0xffff)
	binary.LittleEndian.PutUint32(legacy[12:], 0xffffffff)
	binary.LittleEndian.PutUint32(legacy[16:], 0xffffffff)
	data := append(append(append(append([]byte{}, raw[:end]...), zip64...), locator...), legacy...)
	file := importZipPath(t, data)
	upload, err := ReadSkillPackage(file)
	if err != nil || !bytes.Equal(data, upload) {
		t.Fatalf("valid ZIP64 upload was rejected or rewritten: %v", err)
	}
	entries, manifest, err := ReadSkillArchive(upload)
	if err != nil || len(entries) != 1 || string(entries[0].Data) != importManifest {
		t.Fatalf("ZIP64 download: %v", err)
	}
	preview := InspectSkillImports([]string{file})
	if len(preview) != 1 || preview[0].Error != "" || preview[0].SkillName != manifest.Name || preview[0].Description != manifest.Description || preview[0].FileCount != len(entries) {
		t.Fatalf("ZIP64 preview disagrees with upload and download: %#v", preview)
	}
}

func TestSkillMacMetadataRemovalPreservesActualFiles(t *testing.T) {
	files := []importZipFile{
		{"bid-fill/SKILL.md", importManifest, 0644},
		{"bid-fill/scripts/运行.py", "print('完整内容')", 0755},
		{"bid-fill/._notes", "ordinary user file", 0644},
		{"bid-fill/references/SKILL.md", "example", 0644},
		{"__MACOSX/._bid-fill", "metadata", 0644},
		{"__MACOSX/bid-fill/._SKILL.md", "metadata", 0644},
		{".DS_Store", "metadata", 0644},
		{"bid-fill/.DS_Store", "metadata", 0644},
	}
	original := importZip(t, files)
	file := importZipPath(t, original)
	upload, err := ReadSkillPackage(file)
	if err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(upload), int64(len(upload)))
	if err != nil {
		t.Fatal(err)
	}
	if len(archive.File) != 4 {
		t.Fatalf("retained entries: %d", len(archive.File))
	}
	for i, entry := range archive.File {
		if entry.Name != files[i].name || entry.Mode() != files[i].mode {
			t.Fatalf("changed file metadata: %s", entry.Name)
		}
	}
	for _, data := range [][]byte{original, upload} {
		entries, manifest, err := ReadSkillArchive(data)
		if err != nil || len(entries) != 4 || manifest.Root != "bid-fill/" {
			t.Fatalf("read: %#v %v", manifest, err)
		}
		for i, entry := range entries {
			if string(entry.Data) != files[i].content {
				t.Fatalf("changed content: %s", entry.Name)
			}
		}
	}
	unchanged, err := os.ReadFile(file)
	if err != nil || !bytes.Equal(original, unchanged) {
		t.Fatal("changed source archive")
	}
	preview := InspectSkillImports([]string{file})
	if preview[0].Error != "" || preview[0].FileCount != 4 {
		t.Fatalf("preview: %#v", preview)
	}
}

func TestIgnoredSkillMetadataStillPassesIntegrityAndPathChecks(t *testing.T) {
	data := importZip(t, []importZipFile{{"SKILL.md", importManifest, 0644}, {"__MACOSX/._SKILL.md", "metadata", 0644}})
	// 改中央目录的 CRC，而非压缩位：修改 Deflate 的结束标记不一定改变解压内容。
	central := bytes.LastIndex(data, []byte("PK\x01\x02"))
	if central < 0 {
		t.Fatal("missing central directory")
	}
	data[central+16] ^= 1
	if _, err := ReadSkillPackage(importZipPath(t, data)); err == nil {
		t.Fatal("corrupt metadata bypassed validation")
	}
	for _, file := range []importZipFile{{"__MACOSX/../outside", "x", 0644}, {"__MACOSX/link", "outside", os.ModeSymlink | 0777}} {
		data := importZip(t, []importZipFile{{"SKILL.md", importManifest, 0644}, file})
		if _, _, err := ReadSkillArchive(data); err == nil {
			t.Fatal("unsafe metadata bypassed validation")
		}
	}
}

func TestSkillFolderIgnoresFinderMetadata(t *testing.T) {
	dir := t.TempDir()
	for name, content := range map[string]string{"SKILL.md": importManifest, ".DS_Store": "metadata", "__MACOSX/._SKILL.md": "metadata", "._notes": "keep"} {
		file := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	data, err := ReadSkillPackage(dir)
	if err != nil {
		t.Fatal(err)
	}
	entries, _, err := ReadSkillArchive(data)
	if err != nil || len(entries) != 2 {
		t.Fatalf("folder: %d %v", len(entries), err)
	}
	missing := importZip(t, []importZipFile{{"__MACOSX/SKILL.md", importManifest, 0644}})
	_, _, err = ReadSkillArchive(missing)
	if err == nil || err.Error() != "skill_manifest_missing" {
		t.Fatalf("metadata used as manifest: %v", err)
	}
}

func TestSkillArchiveReportsBrokenCompressedStreams(t *testing.T) {
	for _, tc := range []struct {
		name string
		bits byte
		want string
	}{
		{"truncated", 0x04, "skill_package_truncated"},
		{"corrupt", 0x06, "skill_package_corrupt"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := importZip(t, []importZipFile{{"SKILL.md", importManifest, 0644}})
			archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
			if err != nil {
				t.Fatal(err)
			}
			offset, err := archive.File[0].DataOffset()
			if err != nil {
				t.Fatal(err)
			}
			// 仅保留一个 Deflate 字节，分别构造缺少头部和保留块类型。
			data[offset] = tc.bits
			central := bytes.LastIndex(data, []byte("PK\x01\x02"))
			binary.LittleEndian.PutUint32(data[central+20:], 1)
			_, _, err = ReadSkillArchive(data)
			if err == nil || err.Error() != tc.want {
				t.Fatalf("got %v, want %s", err, tc.want)
			}
		})
	}
}
