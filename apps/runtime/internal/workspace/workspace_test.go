// [INPUT]: 依赖真实临时工作区和路径、搜索、预览入口。
// [OUTPUT]: 验证原始 cwd、真实根目录、文件 URI 和越界拒绝。
// [POS]: 工作区边界回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 按生产调用方式准备工作区：cwd 是原始路径，root 是 EvalSymlinks 后的真实路径。
// Windows 上两者可能不同（短名/长名），测试直接用原始路径当 root 会与生产行为不一致。
func tempWorkspace(t *testing.T) (string, string) {
	t.Helper()
	cwd := t.TempDir()
	root, err := filepath.EvalSymlinks(cwd)
	if err != nil {
		t.Fatal(err)
	}
	return cwd, root
}

func TestStatReturnsFingerprint(t *testing.T) {
	cwd, root := tempWorkspace(t)
	target := filepath.Join(root, "a.txt")
	if err := os.WriteFile(target, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(cwd, root, "a.txt")
	if err != nil {
		t.Fatal(err)
	}
	if !info.Exists || info.Size != 5 || info.MtimeMs <= 0 {
		t.Fatalf("unexpected stat: %+v", info)
	}
}

func TestStatMissing(t *testing.T) {
	cwd, root := tempWorkspace(t)
	info, err := Stat(cwd, root, "nope.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected missing, got %+v", info)
	}
}

func TestStatZeroByteAlwaysHasFingerprint(t *testing.T) {
	cwd, root := tempWorkspace(t)
	target := filepath.Join(root, "empty.txt")
	if err := os.WriteFile(target, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(cwd, root, "empty.txt")
	if err != nil {
		t.Fatal(err)
	}
	if !info.Exists || info.Size != 0 {
		t.Fatalf("unexpected stat: %+v", info)
	}
	data, err := json.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"size":0`) {
		t.Fatalf("size omitted for existing empty file: %s", data)
	}
	if !strings.Contains(string(data), `"mtimeMs":`) {
		t.Fatalf("mtimeMs omitted for existing empty file: %s", data)
	}
}

// Path 逐层拒绝符号链接，指向根外与根内常规文件的链接都回 exists:false。
func TestStatRejectsSymlink(t *testing.T) {
	cwd, root := tempWorkspace(t)
	outside := t.TempDir()
	target := filepath.Join(outside, "secret.txt")
	if err := os.WriteFile(target, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, "link.txt")); err != nil {
		// Windows 非管理员且未开开发者模式时不能建符号链接；与 references_test 一致跳过
		t.Skipf("symlinks unavailable: %v", err)
	}
	info, err := Stat(cwd, root, "link.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected symlink to outside rejected, got %+v", info)
	}
}

func TestStatRejectsInRootSymlink(t *testing.T) {
	cwd, root := tempWorkspace(t)
	target := filepath.Join(root, "real.txt")
	if err := os.WriteFile(target, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, "link.txt")); err != nil {
		// Windows 非管理员且未开开发者模式时不能建符号链接；与 references_test 一致跳过
		t.Skipf("symlinks unavailable: %v", err)
	}
	info, err := Stat(cwd, root, "link.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected in-root symlink rejected, got %+v", info)
	}
}

func TestStatRejectsOutsidePath(t *testing.T) {
	cwd, root := tempWorkspace(t)
	info, err := Stat(cwd, root, "../outside.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected out-of-cwd path rejected, got %+v", info)
	}
}

func TestLinkPathNormalizesToRelative(t *testing.T) {
	cwd, root := tempWorkspace(t)
	relative := ".monkeyai/uploads/attachment-1/1-a.xlsx"
	rel, err := LinkPath(cwd, root, relative)
	if err != nil || rel != relative {
		t.Fatalf("relative path: %q %v", rel, err)
	}
	abs := filepath.Join(root, filepath.FromSlash(relative))
	rel2, err := LinkPath(cwd, root, abs)
	if err != nil || rel2 != relative {
		t.Fatalf("absolute path: %q %v", rel2, err)
	}
	// file: URI 的路径部分必须带前导斜杠；Windows 是 file:///C:/… 而不是 file://C:/…
	slashed := filepath.ToSlash(abs)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	rel3, err := LinkPath(cwd, root, "file://"+slashed)
	if err != nil || rel3 != relative {
		t.Fatalf("file uri: %q %v", rel3, err)
	}
}

func TestLinkPathRejectsOutside(t *testing.T) {
	cwd, root := tempWorkspace(t)
	if _, err := LinkPath(cwd, root, "../outside.txt"); err == nil {
		t.Fatal("expected outside path rejected")
	}
}
