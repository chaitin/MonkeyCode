# apps/runtime/internal/deployment/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `deployment.go`：串行安装、授权与服务启动；卸载自动停止受管服务，purge 删除配置与状态并保留维护锁，凭据由运行账号下的 CLI 读取。
- `maintenance.go`：升级与卸载共用主 PID、安装快照和进程锁的归属核验，拒绝停止手动进程。
- `files.go`：版本顺序、管理员安装记录、完整包预备和命令入口的持久写入；拒绝链接与不属于本安装的服务入口。
- `conflict.go`：文件冲突携带固定路径与失败条件，保留错误分类，不输出文件内容或凭据。
- `conflict_test.go`：旧格式、权限与入口冲突在停机前拒绝，并验证诊断区分原因、不暴露配置内容。
- `account_linux.go`：从 sudo 发起者或 --run-as 选择已有用户；通过系统用户库取得主目录、登录 shell 和附加组，不创建账号。
- `environment.go`：用实际 HOME 和 shell 生成启动环境与 systemd unit；配置允许工具变量，身份字段不可覆盖，参数逐层引用。
- `upgrade.go`：提前校验并准备新版本，自动停启受管服务；保留账号与授权，以 pending 和重启标记恢复中断。
- `upgrade_test.go`：验证准备失败不停止、服务状态保留、同包幂等和中断后恢复，不重复授权。
- `uninstall_test.go`：自动停服、失败重试、数据保留、配置清理及跨链接目录和维护锁边界。
- `system_linux.go`：子进程降到选定 UID/GID 及附加组后加载登录环境；status 不重复执行 profile，授权前导文本与 JSON 事件分开。
- `system_other.go`：非 Linux 的安装入口明确返回不支持，普通运行命令不受影响。
- `owner_unix.go`：按 stat 的 UID/GID 校验管理员文件与服务目录归属。
- `owner_windows.go`：Windows 不接受 Linux 文件归属检查，安装入口直接拒绝。
- `deployment_test.go`：隔离目录与模拟系统监督验证安装、重复执行、冲突、恢复及卸载保留。
- `account_linux_test.go`：验证 sudo 用户选择、显式账号、root 拒绝和归属冲突。
- `environment_test.go`：验证用户主目录、工具变量、服务文件权限及 shell 参数不被解释。

账号数据仍由 installation 保存，OAuth 仍由 identity 实现。
本模块只编排现有 login、status、serve、logout，不新增常驻管理协议。
systemd 使用系统服务持续运行；任务权限与选定用户相同，不复制 SSH 临时环境。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
