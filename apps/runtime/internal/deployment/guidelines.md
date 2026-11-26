# apps/runtime/internal/deployment/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `deployment.go`：首次安装固定 systemd 或手动模式；共用文件与授权事务，卸载在维护锁内删除，手动模式不调用系统服务。
- `service.go`：首次探测服务能力并固定安装方式；按 sudo 调用者生成前台启动和维护提示命令。前台运行持安装锁阻止并发维护。
- `service_test.go`：验证无服务安装、模式固定、启动锁、手动维护和外部 unit 保护。
- `maintenance.go`：systemd 核对主 PID，手动模式只查进程快照；稳定维护锁串行化独立命令与停机后的删除、升级。
- `files.go`：核验版本、安装记录中的显式 UID/GID，并预备程序；更换 pending 前将入口恢复到已确认版本或移除首次安装入口，保证中断可恢复。
- `conflict.go`：文件冲突携带固定路径与失败条件，保留错误分类，不输出文件内容或凭据。
- `conflict_test.go`：验证 root 记录必须包含 UID/GID；旧格式、权限与入口冲突在停机前拒绝，并验证诊断区分原因、不暴露配置内容。
- `account_linux.go`：首装优先采用指定用户，默认选择 sudo 发起者或直接登录的 root。sudo 身份不完整时拒绝推断。重装复核记录账号；取得主目录与组，按文件身份识别 tcsh 别名，安装前拒绝独立 BSD csh。
- `environment.go`：校验运行账号，仅 root 可用 UID 0。为 CLI 与 systemd 生成同一登录调用；csh/tcsh 使用登录 argv0 和原始参数，配置中的身份字段不可覆盖。
- `upgrade.go`：systemd 升级自动停启，手动实例须先退出；在维护锁内切换版本，保留身份、授权与失败检查点。
- `upgrade_test.go`：验证准备失败、服务状态保留、同包幂等与换包重试，包括同版本不同摘要和再次中断，不重复授权。
- `uninstall_test.go`：自动停服、首次授权失败清理、重复卸载、并发命令互斥及跨链接目录边界。
- `system_linux.go`：以有效 UID 校验管理员权限，向维护入口返回 ErrRequiresRoot。允许 amd64/arm64 系统安装，独立探测 systemd。账号命令与前台运行使用记录中的 UID/GID、登录环境和信号收尾。
- `system_other.go`：非 Linux 拒绝安装、服务探测及安装版前台入口，普通运行命令不受影响。
- `owner_unix.go`：按 stat 的 UID/GID 校验管理员文件与服务目录归属。
- `owner_windows.go`：Windows 不接受 Linux 文件归属检查，安装入口直接拒绝。
- `deployment_test.go`：隔离目录与模拟系统监督验证安装、重复执行、冲突、恢复及卸载保留。
- `account_linux_test.go`：验证直接 root、sudo、显式选人和重装时的账号归属；tcsh 的软、硬链接别名可用，BSD csh 提前拒绝。
- `environment_test.go`：验证环境与文件权限；真实 tcsh 及 csh 别名读取隔离 profile，特殊字符、空参数和换行原样交付。

账号数据仍由 installation 保存，OAuth 仍由 identity 实现。
本模块只编排现有 login、status、serve、logout，不新增常驻管理协议。
systemd 使用系统服务持续运行；无 systemd 时由用户明确前台启动。两种方式均使用选定用户的权限，不复制 SSH 临时环境。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
