# apps/runtime/cmd/monkeyai-runtime/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `login_test.go`：管道驱动 login/logout；验证保存握手、取消撤销、安装版和开发版回调入口及独立运行隔离。
- `main.go`：命令分派与旧宿主登录协议；--state-dir 显式选择独立运行，不读取 Desktop init。
- `serve.go`：两种部署共用的 App、本机 HTTP 和有界收尾；只有托管入口监听 stdin EOF。
- `setup.go`：Linux setup 默认使用 sudo 发起者，支持 --run-as；卸载自动停服，彻底删除须显式确认，维护输出报告阶段与冲突路径。
- `upgrade.go`：已安装入口验签下载更新，新文件直接升级；校验版本元数据后交接安装器，不重复填写 server 或登录。
- `setup_systemd_test.go`：隔离 systemd 验证授权失败清理、维护锁阻止登录、私有下载目录出发的维护、重复卸载及重启恢复。
- `standalone.go`：设备码登录、独立发布和退出；安装锁阻止运行中切换授权，凭据与执行数据分开。
- `standalone_status.go`：从安装锁和进程快照查询实际发布状态；进程退出或快照过期时不报告在线。
- `system_unix.go`：uname 读取独立设备的内核版本，不执行外部命令。
- `system_windows.go`：RtlGetVersion 读取独立设备的 Windows 版本和 build。
- `standalone_test.go`：真实子进程、HTTP 授权和 yamux 验证无 stdin 启动、旧会话读取、重启及退出互斥。
- `standalone_startup_test.go`：延迟设备证明时拒绝业务请求，验证绑定后自动申请密钥及上报设备，等待期间可退出；无需客户端重连。
- `standalone_engine_test.go`：可选真实引擎验证远程创建、消息执行和持久回复；模型 HTTP 使用本机替身。
- `serve_test.go`：同一个 profile 已经有运行时在跑（哪怕是正在退出的旧进程）：serve 报 profile_locked 退出，由宿主退避重试，不会两个进程同时改一份数据。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
