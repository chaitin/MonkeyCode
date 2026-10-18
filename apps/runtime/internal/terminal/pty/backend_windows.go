//go:build windows && !monkeyai_win7

// [INPUT]: 依赖普通 Windows 发行目标。
// [OUTPUT]: 选择 ConPTY 后端。
// [POS]: 发行构建选择；后端失败时不重复启动或切换到控制端宿主。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

func New(_ string) Backend { return conPTYBackend{} }
