# apps/runtime/internal/terminal/

> L2 | 父级: [guidelines.md](../../guidelines.md)

- `config_test.go`：验证 shell 路径解析、鸿蒙 shell 优先级与宿主环境变量过滤。

终端执行归目标 runtime；网络附着不拥有 shell 生命周期。
平台适配、VT 状态与多槽位终端生命周期已接入 App 和独立 WebSocket。
两版 Windows 包都随包 WinPTY，普通包按 build 号在 ConPTY 与 WinPTY 间选择；两种后端已在现代 Windows 真机通过探针，发版流水线的包内门禁仍待执行。
实现进度与完整契约见 [远程终端方案](../../../../docs/REMOTE-TERMINAL-PLAN.md)。

成员清单：

- `protocol.go`：状态、请求、事件、配额与可取消解析接口；业务契约与 TypeScript 对照。
- `manager.go`：会话内独立槽位的幂等创建、查询与列表；分别记录 PTY 后端选择、可用性探测和 VT 解析器检查的阶段与耗时，保留后端不可用的原因。磁盘读取在锁外，读完复核删除和版本。
- `config.go`：从执行设备构造 shell 与环境，不接受客户端命令或环境覆盖；鸿蒙优先用 `pty.OhosShell()`，绝对路径遇权限错误不判死。
- `cache.go`：有界输出历史与最多 256 个退出实例；过期压缩末次槽位摘要，旧创建不复活进程。
- `lifecycle.go`：创建删除准入与累计关闭期限；记录配置失败，确认回收后释放配额，并协调读取和发送预算；协议失败经日志记下阶段与一行原因（解析超时单列），不记终端内容。
- `io.go`：持续解析 PTY 输出并生成应答，用户输入与协议应答共用串行写入器；解析失败时记下本次字节数和耗时，应答队列溢出时记下队列占用。
- `manager_test.go`：多槽位隔离、并发创建、会话全量删除与迟到进程、回收失败、活动配额和缓存缺口回归。
- `attachments.go`：重连与接管；拒绝旧代次仍消费合法帧序号，ACK 释放字节与事件额度，终端关闭中断尺寸重排。
- `websocket.go`：独立数据协议、128 个在途事件与字节背压；拒绝输入回传序号，等待发送额度时仍推进控制回执和心跳。
- `protocol_log_test.go`：协议失败日志区分解析超时、具体原因与应答队列溢出，只取一行原因，未配置日志时不出错。
- `rate_test.go`：真实 WebSocket 验证单连接与 profile 的回放速率，以及查询独立推进。
- `slow_reader_test.go`：不发 ACK 的观察端限额并按期断开；小帧和零字节事件等待额度后完整回放，其他观察者与进程继续运行。
- `attachments_test.go`：满额替换、接管屏障、被拒输入后的再次接管、重排期间关闭及旧连接回调回归。
- `websocket_test.go`：真实 WebSocket 握手、输入拒绝回执与后续输入、权限撤销和错误入口回归。
- `runtime_unix_test.go`：真实 shell 在无人附着时取得终端查询回应并完成。

子模块：

- [pty/guidelines.md](pty/guidelines.md)：平台进程、字节 I/O、尺寸与有界回收；不依赖网络或会话存储。
- [vt/guidelines.md](vt/guidelines.md)：运行端的终端解析状态与唯一查询应答，使用锁定的 xterm 内核。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
