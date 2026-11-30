# apps/runtime/internal/host/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `host.go`：桌面启动握手后通过同一输入管道接收时区变更，只保留最近的有效时区，EOF 仍触发退出。
- `host_test.go`：验证 host 的行为；入口 TestReadInitNormalisesAndRequiresTheToken、TestLoginInitAndSaveLineShareOneReader、TestReadKeyInitRequiresTheKey、TestWriteReadyCarriesOnlyVersionAndPort。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
