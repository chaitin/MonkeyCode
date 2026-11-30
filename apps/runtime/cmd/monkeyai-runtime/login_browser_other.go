//go:build !windows && !darwin

// [INPUT]: 无平台依赖。
// [OUTPUT]: 对登录浏览器选择命令返回不支持。
// [POS]: Windows 与 macOS 之外的平台共用的命令分派边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

func chooseLoginBrowser() int { return 2 }
