// [INPUT]: 真实临时目录、原始 cwd 别名与文件引用候选。
// [OUTPUT]: 验证路径归属、URI 解码、符号链接和文件变化的分类。
// [POS]: 聊天文件引用的文件系统边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestResolveReferenceBoundaries(t *testing.T) {
	cwd, root := tempWorkspace(t)
	if err := os.Mkdir(filepath.Join(root, "src"), 0700); err != nil {
		t.Fatal(err)
	}
	name := "src/中文 #%.txt"
	if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	uriPath := filepath.ToSlash(filepath.Join(root, filepath.FromSlash(name)))
	if !strings.HasPrefix(uriPath, "/") {
		uriPath = "/" + uriPath
	}
	uri := (&url.URL{Scheme: "file", Path: uriPath}).String()
	cases := []struct{ input, status, path, kind string }{
		{name, "resolved", name, "file"},
		{filepath.Join(cwd, filepath.FromSlash(name)), "resolved", name, "file"},
		{uri, "resolved", name, "file"},
		{"src/../src/", "resolved", "src", "directory"},
		{".", "resolved", ".", "directory"},
		{"../secret.txt", "outside", "", ""},
		// 同属系统临时目录的绝对路径现已允许，文件不存在仍不能打开。
		{root + "-copy/secret.txt", "missing", "", ""},
		{"missing.txt", "missing", "", ""},
		{name + "/child", "missing", "", ""},
		{"", "invalid", "", ""},
		{"a\x00.txt", "invalid", "", ""},
		{"a\n.txt", "invalid", "", ""},
		{strings.Repeat("a", ReferencePathMax+1), "invalid", "", ""},
		{"file:///bad%zz", "invalid", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.status+"/"+tc.kind, func(t *testing.T) {
			got := ResolveReference(cwd, root, tc.input)
			if got.Input != tc.input || got.Status != tc.status || got.Path != tc.path || got.Kind != tc.kind {
				t.Fatalf("resolve %q: %+v", tc.input, got)
			}
		})
	}
}

func TestResolveReferenceAliasesSymlinksAndDeletion(t *testing.T) {
	cwd, root := tempWorkspace(t)
	path := filepath.Join(root, "a.txt")
	if err := os.WriteFile(path, []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "workspace")
	if err := os.Symlink(root, alias); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if got := ResolveReference(alias, root, filepath.Join(alias, "a.txt")); got.Status != "resolved" || got.Path != "a.txt" {
		t.Fatalf("cwd alias: %+v", got)
	}
	for _, dest := range []string{path, t.TempDir()} {
		link := filepath.Join(root, "link")
		if err := os.Symlink(dest, link); err != nil {
			t.Fatal(err)
		}
		if got := ResolveReference(cwd, root, link); got.Status != "denied" {
			t.Fatalf("symlink: %+v", got)
		}
		if err := os.Remove(link); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := ResolveReference(cwd, root, "a.txt"); got.Status != "missing" {
		t.Fatalf("deleted: %+v", got)
	}
}

func TestResolveReferenceUnrepresentableNames(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("these filenames are not valid on Windows")
	}
	cwd, root := tempWorkspace(t)
	for _, name := range []string{"bad\nname.txt", "bad\\name.txt", "a:name.txt"} {
		path := filepath.Join(root, name)
		if err := os.WriteFile(path, []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
		uri := (&url.URL{Scheme: "file", Path: path}).String()
		if got := ResolveReference(cwd, root, uri); got.Status != "invalid" || got.Path != "" {
			t.Fatalf("unrepresentable reference %q: %+v", name, got)
		}
	}
}
