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
- `creation.go`：普通与单轮会话创建；资源、能力、引擎共享 150 秒截止时间，失败回收另限 10 秒；入口失败（含引擎原文）落运行日志，界面上只留原因码。
- `creation_test.go`：验证默认预算、跨阶段截止时间、已取消请求和迟到引擎实例回收。
- `events.go`：引擎事件 → ACP 会话更新的翻译。只做映射，不碰存储与连接；调用方负责发送与落盘。
- `inputs.go`：附件：和旧 desktop 一样，文件在本地直拷进工作区的 .monkeyai/uploads/attachment-<批次>/；。
- `inputs_test.go`：附件编号是十进制，第 10 个、第 44 个不能变成 ':' 和 '\'。
- `library.go`：实现 library 的模块边界；入口 hashHex、packageVersion、readSkillDirectory、publishPackage；组装 resource_config 时用派生的引擎服务名、按服务键读资源选择，按模型的工具名上限过滤连接器工具。
- `library_test.go`：连接器解析回归；目录里已删除的连接器或凭证绑定不再送去解析也不写回，目录未就绪时沿用原绑定，403 时按目录点名需重新认证的连接器。
- `live.go`：内存中的会话：磁盘上的 SessionInfo 加上运行期状态；轮次代数用于隔离迟到的停止确认。
- `manager.go`：已建会话的恢复、输入调度、取消及收尾；容器提示词可独立触发原有标题生成，不提交对话轮次；容器模式仅总结本次输入并返回结果，等待模型不占用配置锁；创建入口位于 creation.go；停止应答明确 stopped=true 时补齐缺失的轮次收尾。
- `oneshot.go`：单轮临时会话；正常释放、引擎退出和账号退出使用同一统计收尾路径。
- `queue.go`：待发送列表：排队、编辑、立即发送（轮次进行中转成 steer）、自动续发；派发失败记进 `lastError` 的是原因码（与应答帧共用同一套归一），引擎原文认不出来才原样保留；引擎以忙碌拒收时退让一小段时间重试队首（不报错、不暂停），以"没在运行"拒收时补齐原轮次收尾（含仍在等待的 prompt），让这条消息作为新一轮发出去；可恢复的迟到 steer 拒收不再向客户端报发送失败，并清除 steer 标记转为普通消息；显式重发待确认消息时也不恢复旧标记。
- `queue_test.go`：验证记进 `lastError` 的原因码出口，以及迟到停止确认不收掉后续普通或自主轮次。
- `reporting.go`：同步标题及会话元数据；输入前保存统计上下文，收尾时封存轮次；后台聚合统计。
- `reporting_test.go`：输入标题、Agent 摘要、手动改名和恢复会话的上报回归。
- `resources.go`：资源准备、激活与热更新；准备阶段上限 120 秒，继承创建请求的总截止时间；读出会话选择时把旧版按服务名记的连接器选择迁到服务键，引擎接受配置时记下服务名到服务键的对照供上报使用。
- `resources_test.go`：恢复会话与热更新被服务端 404 拒绝时同步目录再试一次、移除失效绑定并正常激活；持续被拒绝时提示带状态码，403 时点名需重新认证的连接器；旧版连接器选择在激活时迁到服务键并写回；目录里的模型换了协议后，应用延期的模型配置会按新上限重算工具过滤。
- `servernames.go`：引擎服务名的派生：本机名字合规就原样用，否则与连接器一样用前缀字母加哈希，撞名逐档加长；目录外的解析结果和目录一起分配。
- `servernames_test.go`：服务名确定且短、撞名加长（含目录外的连接器）；resource_config 用派生名、按服务键读选择，名字不被模型接受的连接器工具不下发，专家必需的连接器因此不可用时拦住发送。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
