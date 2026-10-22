// [INPUT]: 依赖 Windows RtlGetVersion，不执行外部命令。
// [OUTPUT]: 返回独立 runtime 上报所需的系统版本和 build。
// [POS]: 无 Electron 环境的 Windows 系统资料采集，复用现有 x/sys 依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"fmt"

	"golang.org/x/sys/windows"
)

func systemVersion() string {
	version := windows.RtlGetVersion()
	return fmt.Sprintf("%d.%d.%d", version.MajorVersion, version.MinorVersion, version.BuildNumber)
}
