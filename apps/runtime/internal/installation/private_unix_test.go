//go:build !windows

// [INPUT]: 依赖 Unix chmod、真实文件和符号链接。
// [OUTPUT]: 验证宽权限、替代链接和丢失密钥不会被当成安全安装。
// [POS]: 受限文件密钥来源的 Unix 平台回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateInstallationRejectsExposedFilesAndSymlinks(t *testing.T) {
	i := newInstallation(t)
	i.Close()
	path := filepath.Join(i.Root, secretsFile)
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Read(i.Root); !errors.Is(err, ErrPermissions) {
		t.Fatalf("read exposed key: %v", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	saved := path + ".saved"
	if err := os.Rename(path, saved); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(saved, path); err != nil {
		t.Fatal(err)
	}
	if _, err := Read(i.Root); !errors.Is(err, ErrState) {
		t.Fatalf("read linked key: %v", err)
	}
	link := filepath.Join(t.TempDir(), "linked-root")
	if err := os.Symlink(i.Root, link); err != nil {
		t.Fatal(err)
	}
	if _, err := Read(link); !errors.Is(err, ErrPermissions) {
		t.Fatalf("read linked root: %v", err)
	}
}
