# apps/runtime/internal/remote/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `state.go`：按 server/user/machine 保存设备密钥和开关；旧 server_url 仅保留文件兼容，换地址不写盘。离线读取与关闭沿用原状态；联网打开核对当前地址凭据、独立授权回执与执行密钥。ready 持久确认，开关代次隔离迟到回执，登记与授权版本不得回退；错误保留阶段和 I/O 原因。
- `deployment.go`：托管与独立模式的 OAuth client、状态目录和发布能力判断；不新增隧道协议。
- `standalone_state_test.go`：独立授权与执行公钥一致、凭据目录分离及跨账号、client、密钥拒绝。
- `state_test.go`：真实 TLS 验证三平台和三类握手；覆盖零执行授权版本、回退拒绝、并发创建、身份隔离和落盘失败。
- `state_diagnostics_test.go`：验证状态故障定位与日志脱敏、I/O 原因和重试保留，以及重登保留原设备文件。
- `state_address_test.go`：验证协议、主机、端口和路径变化不改写设备文件；保留当前凭据与完整身份校验，覆盖旧地址字段兼容、无凭据关闭、迟到回执和并发关闭。
- `service_address_test.go`：真实 HTTP→HTTPS 验证原登记复用与单次发现；断网或缺少凭据时关闭、退出和重登保存关闭意图，恢复后保持关闭；发现异常可重试，身份失败或暂停终止，未经核验不能发布或撤销。
- `binding.go`：按发现能力执行只认证握手；绑定回执持久化后触发 OnBound，认证失败给出明确原因，迟到结果不能回填；存储错误映射为统一原因码，日志保留固定失败阶段。
- `binding_test.go`：真实 TLS 的零执行授权版本绑定、Upgrade 认证错误、重启复用、旧服务器兼容和迟到结果隔离。
- `control.go`：反向控制流上的租约交换、心跳通知和数据通道上线确认。
- `endpoint.go`：控制 ready 持久确认独立于数据附着；控制通道只装配 ACP，HTTP 正文经数据通道，负责续租、撤销与通道重建。
- `files.go`：精确文件凭据的签发与复核；强制新授权核验，使用签名授时，公开地址匹配受信任配置。
- `files_test.go`：HTTP/HTTPS 真实中转文件签发、无 ticket 读取、Range、共享 origin 活动内容隔离及撤销。
- `file_client_test.go`：显式启用 Node 夹具后，经真实 TLS/yamux 验证中文、空格、百分号与井号路径；Desktop 经设备代理读取并保存，同连接 ticket 轮换保留文件授权，另一连接不能复用 grant。
- `device_client_test.go`：显式启用 Node 夹具后，真实 Desktop 缓存经 TLS/yamux 重开二十次只占一个连接；撤销当前连接后重验并恢复读取。
- `endpoint_test.go`：真实 WS/WSS/yamux 连到 App 的既有会话；可装配完整发布服务，验证修改、跨两个完整租约周期的续租、数据重建、故障宽限和撤销；续租用例保留 CI 调度余量；夹具可选接收 runtime 日志。
- `terminal_test.go`：真实中转与 Web 服务验证创建、shell 输出经伪终端返回、保活、接管、尺寸与关闭；浏览器执行目标可用的 Vim/top，核对 Unicode 文件与工作台移动。
- `terminal_replay_test.go`：可控字节源积累 1500 个小事件，通过产品 WebSocket 和原生浏览器完整回放；不以模拟 ACK 代替渲染。
- `session_reads_test.go`：真实 TLS/yamux 的大历史、工具全文与只读队列；验证原文和设备身份，控制连接继续可用。
- `control_backpressure_test.go`：停止消费 64 MiB 下载正文，验证两条 ACP 仍可查询和变更；关闭下载只回收该数据流。
- `network_shape_test.go`：有界、保序的链路仿真；控制与数据隧道共用每方向带宽和单程延迟；往返测量返回中位数（校准用）与 P95（报告用）。
- `terminal_pressure_test.go`：按往返中位数校准 100 Mbps/50 ms 链路（单程延迟不超过设定，调度停顿抬高的少数样本不再把延迟压低），失败时列出每次校准；在此链路下的 64 MiB 上传下载、SSE 与 PTY 并发及控制 P95；负载不足时输出终端状态与 runtime 记下的终端协议失败原因、错误码、首个连接错误和最近输出，避免 EOF 覆盖原始错误。
- `approval_pressure_test.go`：独立引擎发起真实审批；通过操作接口回答，核对磁盘中的完成状态及引擎收到的唯一答案。
- `config_reads_test.go`：真实 TLS/yamux 验证大配置数据读取、设置回执、设备身份及资源管理权限。
- `service.go`：本机远程开关、状态、授时诊断及账号启停；读取和关闭仅访问本地状态，启用与退出撤销复用服务端发现及完整身份校验。在线刷新合并为有界请求，构造时固定 HTTP 传输，开关与重登共用故障日志。
- `service_run.go`：身份恢复、条件撤销与发布重连；每轮只发现一次，核对完整身份和当前凭据后再绑定、发布或撤销。开启意图与待撤销记录驱动发现重试；身份、凭据和撤销错误仍终止，迟到结果按代次丢弃；控制回执落盘通知 OnBound。
- `service_test.go`：真实中转验证恢复握手失败后重试、控制确认后不再恢复后续撤销，以及启停、重连、离线关闭与重新登录。
- `service_refresh_test.go`：发现异常关闭访问后自动恢复、旧服务兼容、刷新合并及撤销/暂停/关闭竞争；未知能力和临时网络故障保留连接。
- `service_capabilities_test.go`：真实中转与 App 验证定时和主动能力增减，旧 ACP 失效、原生终端保活及只读权限隔离。

执行密钥复用 profile 数据密钥封装，独立于 OAuth 换发。
独立运行从安装根传入同一执行密钥；发布依赖 device_grant，不要求 desktop_managed。
状态文件不保存 boot、活动连接或恢复撤销的临时意图。
本模块不将设备证明当作业务访问授权。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
