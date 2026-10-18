//go:build windows

// [INPUT]: 依赖 Windows 文件系统错误码。
// [OUTPUT]: 识别非空目录错误，支持包装错误且不依赖系统语言。
// [POS]: 普通会话删除时保留非空工作区的 Windows 判断。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"errors"

	"golang.org/x/sys/windows"
)

func isNotEmpty(err error) bool {
	return errors.Is(err, windows.ERROR_DIR_NOT_EMPTY)
}
