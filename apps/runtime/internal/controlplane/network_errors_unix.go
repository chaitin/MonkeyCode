//go:build !windows

// [INPUT]: 依赖非 Windows 构建约束。
// [OUTPUT]: 原生超时补充判定返回 false；标准超时交给共用错误链判定。
// [POS]: 控制面网络诊断的非 Windows 分支；不将 Windows 数字解释为本机错误。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

func nativeNetworkTimeout(error) bool { return false }
