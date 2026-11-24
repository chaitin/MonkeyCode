# apps/runtime/internal/capability/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `manifest.go`：校验清单、回环服务与会话配置；远程只读声明不能用于引擎服务。
- `manifest_test.go`：验证只读服务声明默认关闭、类型约束及引擎服务拒绝。
- `registry_test.go`：验证同一观察者收到重置失败和恢复，旧回执不能污染新注册。
- `registry.go`：按注册连接保存能力；查找服务、发布状态并在连接失效时注销。公开按服务排序的远程工具名称。 重置结果只作用于发起请求的注册实例；重新注册清除失败并发布新版本。

- `remote_policy.go`：校验逐工具策略、权限组合与修订空间；Agent 服务和命令服务不得直接向远程开放。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
