/**
 * [INPUT]: 依赖命令查找函数、平台环境规则与隔离的可执行文件夹具。
 * [OUTPUT]: 验证 PATH、PATHEXT 优先级及相对路径拒绝。
 * [POS]: MCP 子进程查找回归；平台入口采用对应系统的可执行文件规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package discovery

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestLookCommandSearchesTheGivenPathWithExtensions(t *testing.T) {
	dir := t.TempDir()
	writeScript(t, dir, "tool.cmd", "#!/bin/sh\n")
	writeScript(t, dir, "plain", "#!/bin/sh\n")
	if err := os.WriteFile(filepath.Join(dir, "noexec"), []byte("#!/bin/sh\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	list := strings.Join([]string{filepath.Join(dir, "missing-dir"), "", dir}, string(os.PathListSeparator))
	windowsExts := []string{".com", ".exe", ".bat", ".cmd"}
	for _, c := range []struct {
		file string
		exts []string
		want string
	}{
		{"tool", windowsExts, filepath.Join(dir, "tool.cmd")},
		{"tool.cmd", windowsExts, filepath.Join(dir, "tool.cmd")},
		{"plain", nil, filepath.Join(dir, "plain")},
		{filepath.Join(dir, "plain"), nil, filepath.Join(dir, "plain")},
	} {
		got, err := lookCommandIn(c.file, list, c.exts)
		if err != nil || got != c.want {
			t.Fatalf("lookCommandIn(%q) = %q, %v", c.file, got, err)
		}
	}
	missing := []string{"nothing"}
	if runtime.GOOS != "windows" {
		missing = append(missing, "noexec")
	}
	for _, file := range missing {
		if _, err := lookCommandIn(file, list, windowsExts[:0]); !errors.Is(err, exec.ErrNotFound) {
			t.Fatalf("lookCommandIn(%q) err = %v", file, err)
		}
	}
	// 与 exec.LookPath 一样，不从当前目录隐式找命令
	t.Chdir(dir)
	if _, err := lookCommandIn("plain", ".", nil); !errors.Is(err, exec.ErrDot) {
		t.Fatalf("relative PATH entry: %v", err)
	}
}

func TestLookCommandUsesTheChildEnvironment(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"plain", "plain.cmd", "plain.exe", "bare"} {
		writeScript(t, dir, name, "fixture executable")
	}
	wantDefault, wantCustom := "plain", "plain"
	pathKey := "PATH"
	if runtime.GOOS == "windows" {
		wantDefault, wantCustom = "plain.exe", "plain.cmd"
		pathKey = "Path"
	}
	for _, tc := range []struct {
		name string
		env  []string
		want string
	}{
		{"default extensions", []string{pathKey + "=" + dir}, wantDefault},
		{"child extensions", []string{pathKey + "=" + dir, "PATHEXT=.CMD;.EXE"}, wantCustom},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := lookCommand("plain", tc.env)
			if err != nil || got != filepath.Join(dir, tc.want) {
				t.Fatalf("lookCommand = %q, %v; want %q", got, err, tc.want)
			}
		})
	}
	if runtime.GOOS == "windows" {
		if _, err := lookCommand("bare", []string{"Path=" + dir}); !errors.Is(err, exec.ErrNotFound) {
			t.Fatalf("a bare file is not a Windows executable: %v", err)
		}
	}
}
