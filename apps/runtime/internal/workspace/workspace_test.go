package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStatReturnsFingerprint(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "a.txt")
	if err := os.WriteFile(target, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(root, root, "a.txt")
	if err != nil {
		t.Fatal(err)
	}
	if !info.Exists || info.Size != 5 || info.MtimeMs <= 0 {
		t.Fatalf("unexpected stat: %+v", info)
	}
}

func TestStatMissing(t *testing.T) {
	root := t.TempDir()
	info, err := Stat(root, root, "nope.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected missing, got %+v", info)
	}
}

func TestStatZeroByteAlwaysHasFingerprint(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "empty.txt")
	if err := os.WriteFile(target, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(root, root, "empty.txt")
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
	root := t.TempDir()
	outside := t.TempDir()
	target := filepath.Join(outside, "secret.txt")
	if err := os.WriteFile(target, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, "link.txt")); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(root, root, "link.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected symlink to outside rejected, got %+v", info)
	}
}

func TestStatRejectsInRootSymlink(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "real.txt")
	if err := os.WriteFile(target, []byte("data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, "link.txt")); err != nil {
		t.Fatal(err)
	}
	info, err := Stat(root, root, "link.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected in-root symlink rejected, got %+v", info)
	}
}

func TestStatRejectsOutsidePath(t *testing.T) {
	root := t.TempDir()
	info, err := Stat(root, root, "../outside.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Exists {
		t.Fatalf("expected out-of-cwd path rejected, got %+v", info)
	}
}

func TestLinkPathNormalizesToRelative(t *testing.T) {
	root := t.TempDir()
	relative := ".monkeyai/uploads/attachment-1/1-a.xlsx"
	rel, err := LinkPath(root, root, relative)
	if err != nil || rel != relative {
		t.Fatalf("relative path: %q %v", rel, err)
	}
	abs := filepath.Join(root, filepath.FromSlash(relative))
	rel2, err := LinkPath(root, root, abs)
	if err != nil || rel2 != relative {
		t.Fatalf("absolute path: %q %v", rel2, err)
	}
	uri := "file://" + filepath.ToSlash(abs)
	rel3, err := LinkPath(root, root, uri)
	if err != nil || rel3 != relative {
		t.Fatalf("file uri: %q %v", rel3, err)
	}
}

func TestLinkPathRejectsOutside(t *testing.T) {
	root := t.TempDir()
	if _, err := LinkPath(root, root, "../outside.txt"); err == nil {
		t.Fatal("expected outside path rejected")
	}
}
