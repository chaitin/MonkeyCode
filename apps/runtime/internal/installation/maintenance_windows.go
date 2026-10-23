// [INPUT]: 依赖现有 Windows 独立状态根锁。
// [OUTPUT]: 保留 Windows 手动 CLI 的原有互斥方式。
// [POS]: Linux 系统维护锁不扩展到尚未提供的 Windows 服务安装器。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

func acquireMaintenance(string) (func(), error) { return func() {}, nil }
