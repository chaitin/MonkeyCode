# apps/runtime/internal/installation/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `state.go`：独立安装的机器标识与受限密钥文件；读失败不生成替代身份，安装锁串行化登录、运行和退出。
- `accounts.go`：服务器与用户到执行数据、独立凭据目录的映射；原子选择当前账号，退出允许清理已失效但归属匹配的凭据，执行仍须 token。
- `private_unix.go`：Unix 状态目录和密钥文件的所有者及权限校验；拒绝符号链接和组、其他用户访问。
- `private_windows.go`：Windows 状态目录的受保护 DACL；只允许当前用户与 SYSTEM，子文件继承权限。
- `state_test.go`：真实文件验证重启身份、账号隔离、锁互斥及损坏时拒绝重建。
- `private_unix_test.go`：宽权限和符号链接拒绝，查询缺失安装不创建目录。
- `private_windows_test.go`：Windows 原生验证私有 ACL 继承及 Everyone 授权拒绝。

密钥文件只由运行服务的系统账号读取。
OAuth 凭据仍由 identity 加密，执行密钥仍由 remote 封装。
本模块不登录、不发布隧道、不接管 Desktop 数据。
安装锁不能替代执行数据目录锁或短事务凭据锁。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
