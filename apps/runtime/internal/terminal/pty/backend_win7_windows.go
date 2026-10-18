//go:build windows && monkeyai_win7

// [INPUT]: 依赖兼容构建标记和已经确认的 runtime 资源目录。
// [OUTPUT]: 选择 WinPTY 后端，在现代 Windows 上运行兼容包时也不切换。
// [POS]: Win7 发行目标的唯一后端选择；不由 renderer 提交系统判断。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

func New(directory string) Backend { return &winPTYBackend{directory: directory} }
