//go:build windows && !monkeyai_win7

// [INPUT]: 依赖普通 Windows 发行目标、系统 build 号与已经确认的 runtime 资源目录。
// [OUTPUT]: build 18309 起选择系统 ConPTY，更早的 Windows 10 选择随包 WinPTY。
// [POS]: 发行构建的后端选择；与 node-pty 相同的版本策略，不在启动失败后切换后端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import "golang.org/x/sys/windows"

func New(directory string) Backend {
	return backendForBuild(windows.RtlGetVersion().BuildNumber, directory)
}

// 1809、LTSC 2019 与 Server 2019 的 ConPTY 存在输出、尺寸与关闭挂起缺陷，这些系统使用随包 WinPTY；
// 资源缺失时由 WinPTY 后端自己报告不可用，不再回到 ConPTY。
func backendForBuild(build uint32, directory string) Backend {
	if build >= minConPTYBuild {
		return conPTYBackend{}
	}
	return &winPTYBackend{directory: directory}
}
