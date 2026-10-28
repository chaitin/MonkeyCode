//go:build windows

// [INPUT]: 依赖 os.Rename（MoveFileEx 替换）、os.ReadFile 与 Windows 错误码。
// [OUTPUT]: 提供 replace 与 ReadFile：替换与读取在对方占用目标的瞬间有界重试，目标是目录等确定性失败立即返回。
// [POS]: Windows 的替换与读取实现；Go 打开文件不带 FILE_SHARE_DELETE，替换和读取会互相短暂拒绝。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package atomicfile

import (
	"errors"
	"os"
	"syscall"
	"time"
)

// Go 在 Windows 上打开文件不带 FILE_SHARE_DELETE：读者持有目标期间，MoveFileEx 替换得到
// ERROR_ACCESS_DENIED；替换进行中以删除权限打开目标的那一瞬，读者打开得到 ERROR_SHARING_VIOLATION。
// 双方都很快结束，按暂态错误重试。
const (
	errorAccessDenied     syscall.Errno = 5
	errorSharingViolation syscall.Errno = 32
)

// busy 判断 path 上的错误是否来自其它句柄的短暂占用；目标是目录同样报拒绝访问，但重试不会成功。
func busy(path string) func(error) bool {
	return func(err error) bool {
		var errno syscall.Errno
		if !errors.As(err, &errno) || (errno != errorAccessDenied && errno != errorSharingViolation) {
			return false
		}
		info, statErr := os.Stat(path)
		return statErr != nil || !info.IsDir()
	}
}

func replace(from, to string) error {
	return retryTransient(func() error { return os.Rename(from, to) }, busy(to), replaceTimeout, time.Sleep)
}

// ReadFile 读取可能正被 Write 替换的文件；替换瞬间的共享冲突会被重试。
func ReadFile(path string) ([]byte, error) {
	var data []byte
	err := retryTransient(func() error {
		var err error
		data, err = os.ReadFile(path)
		return err
	}, busy(path), replaceTimeout, time.Sleep)
	return data, err
}
