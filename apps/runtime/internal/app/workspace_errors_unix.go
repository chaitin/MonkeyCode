//go:build !windows

// [INPUT]: 依赖非 Windows 文件系统错误码。
// [OUTPUT]: 识别非空目录错误，支持包装错误且不依赖系统语言。
// [POS]: 普通会话删除时保留非空工作区的非 Windows 判断。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"errors"
	"syscall"
)

func isNotEmpty(err error) bool {
	return errors.Is(err, syscall.ENOTEMPTY) || errors.Is(err, syscall.EEXIST)
}
