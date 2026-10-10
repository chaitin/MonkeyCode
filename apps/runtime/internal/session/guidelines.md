# apps/runtime/internal/session/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `approvals.go`：保存和改投审批、提问；归属检查与移除在同一把锁内，断线不视为拒绝。
- `approvals_test.go`：复现请求失败先于登记移除的窗口，验证断线保留与重连后的唯一应答。
- `capabilities.go`：按清单把能力装进会话（docs/RUNTIME-ARCHITECTURE.md 4.3、4.4）：给引擎配置添服务、规则与内置工具限制。
- `capabilityexperts.go`：能力随清单带来的专家包（清单的 provides.experts，docs/RUNTIME-ARCHITECTURE.md 4.1）：从能力给的本机目录读出来。
- `capabilityexperts_test.go`：验证 capabilityexperts 的行为；入口 writeFile、TestLoadCapabilityExpert。
- `clients.go`：客户端注册、能力身份与会话订阅；连接 context 取消后立即停止选择和通知，清理回调可稍后移除登记。
- `clients_test.go`：控制断线与登记移除的间隔，验证失效连接不会继续接收交互或通知。
- `creation.go`：普通与单轮会话创建；资源、能力、引擎共享 150 秒截止时间，失败回收另限 10 秒。
- `creation_test.go`：验证默认预算、跨阶段截止时间、已取消请求和迟到引擎实例回收。
- `events.go`：引擎事件 → ACP 会话更新的翻译。只做映射，不碰存储与连接；调用方负责发送与落盘。
- `inputs.go`：附件：和旧 desktop 一样，文件在本地直拷进工作区的 .monkeyai/uploads/attachment-<批次>/；。
- `inputs_test.go`：附件编号是十进制，第 10 个、第 44 个不能变成 ':' 和 '\'。
- `library.go`：实现 library 的模块边界；入口 hashHex、packageVersion、readSkillDirectory、publishPackage。
- `library_test.go`：连接器解析回归；目录里已删除的连接器或凭证绑定不再送去解析也不写回，目录未就绪时沿用原绑定，403 时按目录点名需重新认证的连接器。
- `live.go`：内存中的会话：磁盘上的 SessionInfo 加上运行期状态。
- `manager.go`：已建会话的恢复、输入调度、取消及收尾；创建入口位于 creation.go。
- `oneshot.go`：单轮临时会话；正常释放、引擎退出和账号退出使用同一统计收尾路径。
- `queue.go`：待发送列表：排队、编辑、立即发送（轮次进行中转成 steer）、自动续发。
- `reporting.go`：同步标题及会话元数据；输入前保存统计上下文，收尾时封存轮次；后台聚合统计。
- `reporting_test.go`：输入标题、Agent 摘要、手动改名和恢复会话的上报回归。
- `resources.go`：资源准备、激活与热更新；准备阶段上限 120 秒，继承创建请求的总截止时间。
- `resources_test.go`：恢复会话与热更新被服务端 404 拒绝时同步目录再试一次、移除失效绑定并正常激活；持续被拒绝时提示带状态码，403 时点名需重新认证的连接器。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
