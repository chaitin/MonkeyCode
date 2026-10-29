# apps/runtime/internal/installation/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `state.go`：机器标识与受限密钥文件；Unix 先持有目录外维护锁再创建或读取状态根，命令结束时释放，读失败不重建身份。
- `maintenance_unix.go`：稳定锁与私有文件归属校验；登录、运行、退出和系统维护共用，purge 不删除该锁。
- `maintenance_windows.go`：Windows 手动 CLI 保留原安装根锁；不引入尚未提供的系统服务维护方式。
- `maintenance_unix_test.go`：真实锁验证 purge 期间无法重建安装，释放后恢复，并拒绝宽权限与替代链接。
- `accounts.go`：服务器与用户到执行数据、独立凭据目录的映射；原子选择当前账号，退出允许清理已失效但归属匹配的凭据，执行仍须 token。
- `private_unix.go`：Unix 状态目录和密钥文件的所有者及权限校验；拒绝符号链接和组、其他用户访问。
- `private_windows.go`：Windows 状态目录的受保护 DACL；只允许当前用户与 SYSTEM，子文件继承权限；创建后重读目录状态，替换首次读取的缺失错误。
- `state_test.go`：真实文件验证重启身份、账号隔离、锁互斥及损坏时拒绝重建。
- `private_unix_test.go`：宽权限和符号链接拒绝，查询缺失安装不创建目录。
- `private_windows_test.go`：Windows 原生验证缺失目录只读不创建、首次创建与重读成功、私有 ACL 继承及 Everyone 授权拒绝。

密钥文件只由运行服务的系统账号读取。
OAuth 凭据仍由 identity 加密，执行密钥仍由 remote 封装。
本模块不登录、不发布隧道、不接管 Desktop 数据。
安装锁不能替代执行数据目录锁或短事务凭据锁。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
