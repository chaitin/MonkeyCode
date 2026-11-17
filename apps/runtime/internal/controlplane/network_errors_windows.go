//go:build windows

// [INPUT]: 依赖 Windows Winsock 和系统 I/O 超时错误码。
// [OUTPUT]: 识别 Go Errno.Timeout 未覆盖的原生超时，保留包装错误支持。
// [POS]: 控制面网络诊断的 Windows 分支；使用平台常量，避免混用 Unix 错误码。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"errors"

	"golang.org/x/sys/windows"
)

func nativeNetworkTimeout(cause error) bool {
	return errors.Is(cause, windows.WSAETIMEDOUT) || errors.Is(cause, windows.ERROR_SEM_TIMEOUT) || errors.Is(cause, windows.ERROR_TIMEOUT)
}
