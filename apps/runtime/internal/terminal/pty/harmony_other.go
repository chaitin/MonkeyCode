//go:build !linux

// [INPUT]: 无。
// [OUTPUT]: 非 Linux 内核没有鸿蒙默认 shell。
// [POS]: 平台默认值的空实现；其他平台继续沿用 SHELL 的原有行为。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

func OhosShell() string { return "" }
