# apps/runtime/internal/host/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `host.go`：桌面宿主到 runtime 的启动边界；支持窗口权限切换的托管进程用同一缓冲读取 init 和后续命令。
- `host_test.go`：验证 host 的行为；入口 TestReadInitNormalisesAndRequiresTheToken、TestLoginInitAndSaveLineShareOneReader、TestReadKeyInitRequiresTheKey、TestWriteReadyCarriesOnlyVersionAndPort。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
