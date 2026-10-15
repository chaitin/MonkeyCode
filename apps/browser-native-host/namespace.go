// [INPUT]: 依赖当前可执行文件名与允许的开发、测试后缀。
// [OUTPUT]: 提供 bridgeName，选择每用户端点命名空间。
// [POS]: 两种平台 IPC 共用的命名规则；不写端点发现文件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// A renamed development/test helper gets a separate per-user endpoint. Native
// Messaging starts the same executable as Desktop, so no environment variable
// or writable endpoint-discovery file is needed.
func bridgeName() string {
	executable, _ := os.Executable()
	base := strings.TrimSuffix(filepath.Base(executable), ".exe")
	suffix := strings.TrimPrefix(base, "monkeyai-browser-host")
	if suffix != base && regexp.MustCompile(`^-(dev|test[-a-z0-9]{1,32})$`).MatchString(suffix) {
		return "monkeyai-browser" + suffix
	}
	return "monkeyai-browser"
}
