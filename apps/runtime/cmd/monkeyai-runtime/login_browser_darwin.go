// [INPUT]: 继承 stdin 中的登录请求，嵌入 macOS 浏览器查询与打开脚本。
// [OUTPUT]: 运行系统自带的 osascript，返回候选应用或打开结果。
// [POS]: macOS 的登录浏览器系统接口。替换当前进程以继承宿主取消信号。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	_ "embed"
	"os"
	"syscall"
)

//go:embed login_browser_macos.js
var macLoginBrowserScript string

func chooseLoginBrowser() int {
	if len(os.Args) != 3 || (os.Args[2] != "list" && os.Args[2] != "open") {
		return 2
	}
	const interpreter = "/usr/bin/osascript"
	// 仅固定脚本和操作名进入参数。授权链接和应用标识通过 stdin 读取。
	_ = syscall.Exec(interpreter, []string{interpreter, "-l", "JavaScript", "-e", macLoginBrowserScript, os.Args[2]}, os.Environ())
	return 1
}
