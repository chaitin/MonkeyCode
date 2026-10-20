//go:build windows && !monkeyai_win7

// [INPUT]: 依赖普通 Windows 构建的后端选择函数。
// [OUTPUT]: 验证 build 18309 是系统 ConPTY 与随包 WinPTY 的分界。
// [POS]: 发行后端选择回归；不启动进程，不读取真实系统版本。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import "testing"

func TestBackendSelectionFollowsBuildNumber(t *testing.T) {
	for build, want := range map[uint32]string{17763: "winpty", minConPTYBuild - 1: "winpty", minConPTYBuild: "conpty", 22631: "conpty"} {
		if got := backendForBuild(build, `C:\MonkeyAI\resources\bin\winpty`).Name(); got != want {
			t.Fatalf("build %d: got %s, want %s", build, got, want)
		}
	}
}
