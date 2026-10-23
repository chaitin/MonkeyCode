//go:build !windows

// [INPUT]: 依赖私有文件权限、稳定的目录外锁路径与 filelock。
// [OUTPUT]: 在创建状态根前取得维护锁，并在命令结束后释放。
// [POS]: Unix 独立命令与系统维护的共同入口；锁文件不随状态根删除。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

func acquireMaintenance(root string) (func(), error) {
	if err := os.MkdirAll(filepath.Dir(root), 0700); err != nil {
		return nil, err
	}
	path := MaintenanceLockPath(root)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err == nil {
		if err := file.Close(); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() != 0 {
		return nil, ErrPermissions
	}
	if err := checkPrivate(path, info); err != nil {
		return nil, err
	}
	lock, err := filelock.TryLock(path)
	if errors.Is(err, filelock.ErrBusy) {
		return nil, &profilelock.LockedError{}
	}
	if err != nil {
		return nil, err
	}
	// 账号切换或路径替换发生在打开之前时，不继续使用原先的归属判断。
	current, err := os.Lstat(path)
	if err != nil || !os.SameFile(info, current) || checkPrivate(path, current) != nil {
		lock.Release()
		return nil, ErrPermissions
	}
	return lock.Release, nil
}
