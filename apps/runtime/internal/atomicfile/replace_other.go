//go:build !windows

// [INPUT]: 依赖 os.Rename 与 os.ReadFile。
// [OUTPUT]: 提供 replace 与 ReadFile：POSIX rename 不受读者打开目标影响，读写都不需要重试。
// [POS]: 非 Windows 平台的替换与读取实现。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package atomicfile

import "os"

func replace(from, to string) error { return os.Rename(from, to) }

// ReadFile 读取可能正被 Write 替换的文件；Windows 上替换瞬间的共享冲突会被重试。
func ReadFile(path string) ([]byte, error) { return os.ReadFile(path) }
