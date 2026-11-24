/**
 * [INPUT]: 依赖手动创建技能包、技能元信息解析、UTF-8 解码和文件 URL 转换。
 * [OUTPUT]: 验证手动新建拒绝空白描述与指令并保留正文格式，以及 YAML 语义、损坏编码和平台路径边界。
 * [POS]: store 技能导入基础转换的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package store

import (
	"runtime"
	"strings"
	"testing"
)

func TestCreateSkillPackageRequiredText(t *testing.T) {
	for _, blank := range []string{"", " \t\r\n", "\u0085\ufeff"} {
		if _, err := CreateSkillPackage("111", blank, "按名称排序。"); err == nil || err.Error() != "skill_import_missing_description" {
			t.Fatalf("描述 %q 应被拒绝，实际错误 %v", blank, err)
		}
		if _, err := CreateSkillPackage("111", "222", blank); err == nil || err.Error() != "skill_instructions_required" {
			t.Fatalf("指令 %q 应被拒绝，实际错误 %v", blank, err)
		}
	}
	const body = "    keep indentation\n\n- do the work\n"
	data, err := CreateSkillPackage("111", "222", body)
	if err != nil {
		t.Fatal(err)
	}
	entries, manifest, err := ReadSkillArchive(data)
	if err != nil {
		t.Fatal(err)
	}
	if manifest.Name != "111" || manifest.Description != "222" {
		t.Fatalf("手动技能未保留名称与描述：%#v", manifest)
	}
	if len(entries) != 1 || !strings.HasSuffix(string(entries[0].Data), "\n---\n\n"+body+"\n") {
		t.Fatal("手动技能未保留原始指令")
	}
}

func TestSkillFrontmatterMatchesYAML(t *testing.T) {
	cases := []struct {
		markdown    string
		name, desc  string
		invokable   bool
		expectError bool
	}{
		{"---\nname: review\ndescription: Review code\n---\n\n# x\n", "review", "Review code", true, false},
		// 注释与引号转义按 YAML 处理
		{"---\nname: foo # x\ndescription: \"a\\\"b\"\nvisibility: internal # x\n---\n", "foo", "a\"b", false, false},
		// 块标量
		{"---\nname: layout\ndescription: >\n  first\n  second\n---\n", "layout", "first second", true, false},
		// 名字里有空白或路径分隔符就不能当命令
		{"---\nname: \"a b\"\ndescription: d\n---\n", "a b", "d", false, false},
		{"---\nname: a/b\ndescription: d\n---\n", "a/b", "d", false, false},
		// 非字符串与空值拒绝
		{"---\nname: 123\ndescription: d\n---\n", "", "", false, true},
		{"---\nname: n\ndescription:\n---\n", "", "", false, true},
		// 重复键与不是映射的 frontmatter 拒绝
		{"---\nname: a\nname: b\ndescription: d\n---\n", "", "", false, true},
		{"---\n- a\n- b\n---\n", "", "", false, true},
		// BOM 去掉后照常解析
		{"\uFEFF---\nname: bom\ndescription: d\n---\n", "bom", "d", true, false},
	}
	for index, item := range cases {
		name, desc, invokable, err := SkillFrontmatter(item.markdown)
		if item.expectError {
			if err == nil {
				t.Fatalf("case %d: expected an error, got %q/%q", index, name, desc)
			}
			continue
		}
		if err != nil || name != item.name || desc != item.desc || invokable != item.invokable {
			t.Fatalf("case %d: got %q %q %v %v", index, name, desc, invokable, err)
		}
	}
}

func TestUTF8Lossy(t *testing.T) {
	// 截断的三字节序列是一个最长子序列，换成一个 U+FFFD；孤立的续字节各算一个
	cases := map[string]string{
		"ok":                   "ok",
		"\xe4\xb8":             "�",
		"a\xe4\xb8b":           "a�b",
		"\x80\x80":             "��",
		"\xc4\xe3":             "��",
		"\xf0\x9f\x98":         "�",
		"\xed\xa0\x80":         "���",
		"\xe4\xbd\xa0\xe5\xa5": "你�",
	}
	for input, expected := range cases {
		if got := utf8Lossy([]byte(input)); got != expected {
			t.Fatalf("%q: got %q, want %q", input, got, expected)
		}
	}
}

func TestFileURLToPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX expectations")
	}
	if path, err := FileURLToPath("file:///tmp/a%20b"); err != nil || path != "/tmp/a b" {
		t.Fatalf("decode: %q %v", path, err)
	}
	if _, err := FileURLToPath("file:///tmp/a%2Fb"); err == nil || err.Error() != "File URL path must not include encoded / characters" {
		t.Fatalf("encoded slash: %v", err)
	}
	if _, err := FileURLToPath("file://host/tmp"); err == nil {
		t.Fatal("foreign host accepted")
	}
	if path, err := FileURLToPath("/plain/path"); err != nil || path != "/plain/path" {
		t.Fatalf("plain: %q %v", path, err)
	}
}
