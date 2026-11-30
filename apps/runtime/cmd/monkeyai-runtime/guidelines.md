# apps/runtime/cmd/monkeyai-runtime/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

`serve.go` 将交付与知识库的独立会话范围入口挂入同一本机 HTTP 服务；托管与独立 runtime 共用。

- `certificates.go`：从 stdin 接收主机名与 PEM 证书链，仅按内置 CA 离线验链并兼容名称不匹配，不启动账号与网络。

- `tls_login_test.go`：真实 HTTPS 验证发现阶段拒绝不可信证书；保留已有可信根后的授权、登录保存、续期和退出撤销。

- `login_test.go`：管道驱动 login/logout，验证保存握手、取消撤销、回调入口及独立运行隔离。桌面回退退出撤销凭据并保留设备开关。
- `login_browser_windows.go`：从标准输入读取 HTTP(S) 授权链接，调用 Windows 系统选择器打开链接。关闭选择器视为正常返回。
- `login_browser_darwin.go`：只分派 list/open，系统 osascript 继承 stdin 和取消信号。
- `login_browser_darwin_test.go`：验证候选数据、同名安装、完整链接传递与未登记应用拒绝。
- `login_browser_macos.js`：用 NSWorkspace 返回应用标识、显示名和默认状态；打开时按当前链接重新核对所选应用。
- `login_browser_other.go`：Windows 与 macOS 之外的平台对选择浏览器命令返回不支持。
- `main.go`：命令分派与旧宿主登录协议；run 读取安装记录，--state-dir 显式选择独立运行，不读取 Desktop init。托管 login、logout 按输入或已有凭据限定 CA 来源；登录记录验链起止和授权链接发出时相对于命令开始的耗时。提供公共证书导出与离线验证子命令。
- `run.go`：沿安装账号和状态根前台启动，不接受身份或路径覆盖；正常信号收尾与子进程失败分别返回。
- `serve.go`：向 stderr 记录托管 init、账号锁及共用的证书、服务初始化、本机 HTTP 和写入就绪回执的阶段。两种部署共用 App、本机 HTTP 和有界收尾；只有托管入口监听 stdin EOF。按启动配置绑定服务端 CA 范围。
- `startup_trace.go`：在就绪握手耗时超过 5 秒和 30 秒时采样启动协程。日志仅含函数名和行号，就绪后取消采样。
- `setup.go`：安装与维护反馈；拒绝显式空账号。按调用者显示维护命令，说明默认账号、shell 限制与手动启停要求。
- `upgrade.go`：已安装入口验签下载更新，新文件直接升级；校验版本、运行架构和内嵌源码标识后交接安装器。缺少管理员权限时给出已安装入口的 sudo 命令，并提示本地安装包保留原路径。
- `upgrade_test.go`：隔离 shell 返回 bundle-info，验证同架构交接，拒绝架构、版本和源码标识错配；不安装服务。
- `setup_systemd_test.go`：验证 root 登录后首次安装、上线及引擎任务；在原生和 QEMU 容器内定位实际引擎，核对其运行身份。验证 BSD csh 被拒绝且不留安装状态；显式选择 bash 或 tcsh，核对 profile、身份与环境，并验证授权失败清理、维护锁、私有目录维护、换包恢复及重复卸载。强杀主进程后始终验证 systemd 拉起新进程，仅在 ARM64 仿真中跳过 5 秒内重新上线的断言。
- `setup_manual_test.go`：验证普通用户升级时的终端提示与 JSON 错误码。验证显式空账号和残缺 sudo 身份在写记录前拒绝。核对直接 root 安装后的 runtime 与引擎 UID。普通容器自动选择手动模式，验证设备授权、前台启动、旧会话、运行中维护拒绝、停止升级及卸载；计数桩禁止调用 systemctl。
- `standalone.go`：设备码登录、独立发布和退出；安装锁阻止运行中切换授权，凭据与执行数据分开。按登录输入或已保存账号限定服务端 CA 范围。
- `standalone_status.go`：从安装锁和进程快照查询实际发布状态；进程退出或快照过期时不报告在线。
- `system_unix.go`：uname 读取独立设备的内核版本，不执行外部命令。
- `system_windows.go`：RtlGetVersion 读取独立设备的 Windows 版本和 build。
- `standalone_schedule_test.go`：通过中转连接创建云电脑计划，核对独立进程重启后读到同一设备和修订。
- `standalone_test.go`：真实子进程、HTTP 授权和 yamux 验证无 stdin 启动、旧会话读取、重启及退出互斥。在线和离线均核对目录版本与子进程报告一致。
- `standalone_startup_test.go`：阻塞远程握手时以登录凭据上传会话和轮次。独立设备资料与网关密钥在证明后发送。
- `standalone_engine_test.go`：可选真实引擎验证远程创建、消息执行和持久回复；模型 HTTP 使用本机替身。
- `serve_test.go`：覆盖 profile 互斥、凭据交接和就绪前的阶段顺序，从独立协程验证启动栈可定位到 runRuntime。

serve.go 保留既有 /cap 路由；本机携带操作元数据的命令由 App 受理，普通调用继续代理。远程入口单独使用租约权限。

- `standalone_design.go`：随独立实例启停，从单文件校验并准备设计目录，停机可取消准备。未内嵌的开发构建沿用镜像路径。启动设计进程，通过 stdin 交付回环凭据，随父进程停止并对异常退出退避重启。

- `standalone_design_test.go`：通过中转和网关替身验收 Linux 单文件设计组件，两次模型操作合计只调用一次网关。按首次注册和重启的时限约束控制端，透传阶段日志，失败时报告设计入口是否已解压。换版和回退时按各自清单核对引擎。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
