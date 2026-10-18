//go:build windows

// [INPUT]: 依赖 Windows GetLogicalDrives 的盘符位图。
// [OUTPUT]: 返回本机已分配盘符，不为枚举入口读取各卷目录。
// [POS]: 执行设备目录选择的 Windows 入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

import "syscall"

var logicalDrives = syscall.NewLazyDLL("kernel32.dll").NewProc("GetLogicalDrives")

func directoryRoots() []DirectoryChoice {
	if err := logicalDrives.Find(); err != nil {
		return []DirectoryChoice{}
	}
	mask, _, _ := logicalDrives.Call()
	roots := []DirectoryChoice{}
	for letter := 0; letter < 26; letter++ {
		if mask&(1<<letter) != 0 {
			path := string(rune('A'+letter)) + `:\`
			roots = append(roots, DirectoryChoice{Name: path, Path: path})
		}
	}
	return roots
}
