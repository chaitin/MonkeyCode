//go:build !windows

// [INPUT]: 依赖真实状态根、目录外文件锁与私有权限。
// [OUTPUT]: 验证维护期间不能重建状态根，锁释放后可全新安装，并拒绝替代链接。
// [POS]: Unix 命令与 purge 的互斥回归；不依赖模拟进程状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"errors"
	"os"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

func TestMaintenancePreventsRecreationUntilCleanupFinishes(t *testing.T) {
	i := newInstallation(t)
	root, oldMachine := i.Root, i.MachineID
	i.Close()
	lock, err := filelock.TryLock(MaintenanceLockPath(root))
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	if next, err := Acquire(root, true); err == nil {
		next.Close()
		t.Fatal("created a new installation during purge")
	} else {
		var busy *profilelock.LockedError
		if !errors.As(err, &busy) {
			t.Fatal("wrong maintenance error", err)
		}
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("recreated state before taking the lock", err)
	}
	lock.Release()
	next, err := Acquire(root, true)
	if err != nil {
		t.Fatal(err)
	}
	defer next.Close()
	if next.MachineID == oldMachine {
		t.Fatal("fresh install reused purged identity")
	}
}

func TestMaintenanceRejectsPublicOrLinkedLock(t *testing.T) {
	i := newInstallation(t)
	i.Close()
	path := MaintenanceLockPath(i.Root)
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := Acquire(i.Root, false); !errors.Is(err, ErrPermissions) {
		t.Fatal("accepted public lock", err)
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".saved", path); err != nil {
		t.Fatal(err)
	}
	if _, err := Acquire(i.Root, false); !errors.Is(err, ErrPermissions) {
		t.Fatal("accepted linked lock", err)
	}
}
