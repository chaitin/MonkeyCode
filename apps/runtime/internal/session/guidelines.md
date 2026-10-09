# apps/runtime/internal/session/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `approvals.go`：引擎发来的审批与提问的待处理队列。没有在线客户端时留在队列，连接打开本会话时再投递；。
- `capabilities.go`：按清单把能力装进会话（docs/RUNTIME-ARCHITECTURE.md 4.3、4.4）：给引擎配置添服务、规则与内置工具限制。
- `capabilityexperts.go`：能力随清单带来的专家包（清单的 provides.experts，docs/RUNTIME-ARCHITECTURE.md 4.1）：从能力给的本机目录读出来。
- `capabilityexperts_test.go`：验证 capabilityexperts 的行为；入口 writeFile、TestLoadCapabilityExpert。
- `clients.go`：Package session 是会话的生命周期：新建、恢复、关闭、一轮对话、模型与模式切换，以及引擎事件到客户端的投递。
- `events.go`：引擎事件 → ACP 会话更新的翻译。只做映射，不碰存储与连接；调用方负责发送与落盘。
- `inputs.go`：附件：和旧 desktop 一样，文件在本地直拷进工作区的 .monkeyai/uploads/attachment-<批次>/；。
- `inputs_test.go`：附件编号是十进制，第 10 个、第 44 个不能变成 ':' 和 '\'。
- `library.go`：实现 library 的模块边界；入口 hashHex、packageVersion、readSkillDirectory、publishPackage。
- `live.go`：内存中的会话：磁盘上的 SessionInfo 加上运行期状态。
- `manager.go`：会话创建、输入调度、取消及收尾；普通会话由引擎生成 ID，上报复用该 ID；点名能力先预分配目录。
- `oneshot.go`：单轮临时会话；正常释放、引擎退出和账号退出使用同一统计收尾路径。
- `queue.go`：待发送列表：排队、编辑、立即发送（轮次进行中转成 steer）、自动续发。
- `reporting.go`：同步标题及会话元数据；输入前保存统计上下文，收尾时封存轮次；后台聚合统计。
- `reporting_test.go`：输入标题、Agent 摘要、手动改名和恢复会话的上报回归。
- `resources.go`：实现 resources 的模块边界；入口 staleCatalog、newResources、library、decorate。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
