//go:build !windows

// [INPUT]: 依赖 Unix 目录根约定。
// [OUTPUT]: 返回文件系统根入口，用户主目录由公共浏览器补充。
// [POS]: 执行设备目录选择的平台入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package workspace

func directoryRoots() []DirectoryChoice { return []DirectoryChoice{{Name: "/", Path: "/"}} }
