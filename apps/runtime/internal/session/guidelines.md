# apps/runtime/internal/session/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `capabilities_test.go`：验证可选能力缺失不阻止会话、必需能力仍拒绝，以及发送给能力的载荷移除路由字段且不改写原对象。

- `approvals.go`：向会话控制端扇出审批与提问；持久受理首答，关闭落选提示，未确认答案不再提交；提问 invalidated 独立持久化并原样转发，拒绝混入用户答案或取消，不能把确认失效误报为用户决定。
- `approvals_test.go`：复现请求失败先于登记移除的窗口，验证断线保留与重连后的唯一应答；等待回答结果落盘后收尾。
- `approvals_fanout_test.go`：多控制端投递、首答与落选关闭、版本校验、无观察者等待和落盘故障。
- `interaction_api.go`：受理前校验会话观察资格，已受理答案提交到审批仲裁。
- `interaction_body.go`：交互引用与正文读取；绑定投递、连接、授权和交互版本，关闭或失效后拒绝读取。
- `capabilities.go`：按清单把能力装进会话（docs/RUNTIME-ARCHITECTURE.md 4.3、4.4）：给引擎配置添服务、规则与内置工具限制。
- `capabilityexperts.go`：能力随清单带来的专家包（清单的 provides.experts，docs/RUNTIME-ARCHITECTURE.md 4.1）：从能力给的本机目录读出来。
- `capabilityexperts_test.go`：验证 capabilityexperts 的行为；入口 writeFile、TestLoadCapabilityExpert。
- `clients.go`：客户端、交互与历史传输能力的登记；审批只投递给在线会话控制端，排除能力进程和只读观察者。
- `clients_test.go`：控制断线与登记移除的间隔，验证失效连接不会继续接收交互或通知。
- `creation.go`：普通与单轮会话创建；持久操作先登记预分配 ID，资源、能力、引擎共享 150 秒截止；保留媒体模型，创建失败记日志；建成后记住所用模型与凭证。
- `creation_test.go`：验证默认预算、迟到实例回收、创建前映射落盘；真实引擎适配器验证观察端取消后创建继续且不重复。
- `events.go`：引擎事件 → ACP 会话更新的翻译。通知的工具输出预览限 64,000 码点；store 历史分页仍保留完整输出。只做映射，调用方负责发送与落盘。
- `inputs.go`：流式复制本机附件和已完成上传；队列副本独立保存，上传流在复制时再次核对大小和摘要。
- `inputs_test.go`：十进制附件编号、URI 与消息格式；上传流的大小和摘要不符时回收整批副本。
- `identity_test.go`：检查客户端身份字符串原样发给引擎，覆盖普通/单轮创建、恢复、身份热更新与清空。
- `library.go`：实现 library 的模块边界；入口 hashHex、packageVersion、readSkillDirectory、publishPackage；组装 resource_config 时用派生的引擎服务名、按服务键读资源选择，按模型的工具名上限过滤连接器工具。
- `library_test.go`：连接器解析回归；目录里已删除的连接器或凭证绑定不再送去解析也不写回，目录未就绪时沿用原绑定，403 时按目录点名需重新认证的连接器。
- `connector_discovery_test.go`：派生的引擎服务名之外保留本机原名和远端展示名称、用途；解析结果缺少元数据时按连接器 ID 从账号目录补齐。
- `live.go`：内存中的会话：磁盘上的 SessionInfo 加上运行期状态；轮次代数用于隔离迟到的停止确认。
- `manager.go`：组装会话依赖，维护活动会话与客户端索引；按职责调用同包业务入口。
- `engine_events.go`：引擎交换、执行标识与事件投影，子任务状态、客户端通知和交互请求；来源状态变化和消息用时合成一条不带正文的状态通知；更新通知的 meta 带回复起点。
- `state.go`：会话状态持久化、消息快照与队列通知。
- `state_details.go`：文件、任务、计划和资源选择的详情读取；超大字段改发修订，控制流保留执行及任务摘要。
- `state_details_test.go`：大状态通知、执行标识清空、任务摘要和完整详情的回归。
- `content_notifications.go`：正文和工具摘要超限时改发历史修订；临时进度显示有界预览，完整摘要保存在原投影。
- `content_notifications_test.go`：超大用户正文、模型增量和工具输入的修订通知与历史保真；普通增量及旧格式兼容。
- `configuration.go`：会话配置串行化与版本比较；对话及媒体模型、模式和思考更新拒绝过期窗口，媒体与模式广播到观察端；独立生成容器标题，换模型后重算工具名限制。
- `configuration_revision_test.go`：并发相同版本仅一次写入，取消的配置请求不执行副作用。
- `history.go`：历史、任务与会话资源查询及变更入口。
- `file_refs.go`：远程历史、队列、增量和草稿的文件身份投影；按执行设备归一化路径，不改源记录。
- `lifecycle.go`：会话加载、关闭与删除；远程协商 HTTP 后由客户端拉取历史，不在控制连接重复回放；删除确认引擎结果。
- `input.go`：输入准备、发送、取消与轮次结束；提交占位隔离准备，停止确认按轮次代次补齐收尾。
- `cancel_execution.go`：按用户观察到的执行标识取消；阻止提交跨过取消，过期标识不影响新执行。
- `cancel_preparation.go`：按准备尝试取消；已提交时只沿发送确认定位执行，确认丢失不降级取消。
- `cancel_preparation_test.go`：准备屏障下验证取消阻断发送、保留暂停队列和旧标识隔离。
- `skill_commands.go`：显式技能命令解析与指定包版本准备等待。
- `oneshot.go`：单轮临时会话；正常释放、引擎退出和账号退出使用同一统计收尾路径。
- `queue.go`：待发送列表与无广播的完整读取；协商后通知只带修订，写入成功后回收附件；派发由 queue_dispatch.go 承担。
- `queue_test.go`：验证记进 `lastError` 的原因码出口，以及迟到停止确认不收掉后续普通或自主轮次。
- `queue_dispatch.go`：占位后发送输入或 steer；确认丢失保留占位，忙碌时延迟重试，迟到拒收转普通消息，原因码统一归一。
- `reporting.go`：同步标题及会话元数据；输入前保存统计上下文，收尾时封存轮次；后台聚合统计。
- `reporting_test.go`：输入标题、Agent 摘要、手动改名和恢复会话的上报回归。
- `resources.go`：资源协调器依赖、目录和配置标记；独立部署身份纳入配置指纹和失败重试戳；旧连接器选择迁到服务键，引擎采用配置时记录服务名到服务键的映射；准备、激活和选择写入由职责文件承接。
- `resources_test.go`：恢复会话与热更新被服务端 404 拒绝时同步目录再试一次、移除失效绑定并正常激活；持续被拒绝时提示带状态码，403 时点名需重新认证的连接器；旧版连接器选择在激活时迁到服务键并写回；目录里的模型换了协议后，应用延期的模型配置会按新上限重算工具过滤。
- `servernames.go`：引擎服务名的派生：本机名字合规就原样用，否则与连接器一样用前缀字母加哈希，撞名逐档加长；目录外的解析结果和目录一起分配。
- `servernames_test.go`：服务名确定且短、撞名加长（含目录外的连接器）；resource_config 用派生名、按服务键读选择，名字不被模型接受的连接器工具不下发，专家必需的连接器因此不可用时拦住发送。
- `resource_preparation.go`：解析专家与技能、生成准备配置；限制准备期限并维护采用后的引用。
- `resource_activation.go`：激活引擎会话、合并资源热更新；引擎退出和会话关闭回收资源任务。
- `resource_selection.go`：写入资源选择、调度技能准备与移除失效技能；状态补丁递增配置版本；明确切换的凭证记成新会话默认。
- `resource_state.go`：会话锁内构造资源快照和配置版本；补齐服务名、工具名问题和专家展示信息，查询、回执与通知共用投影。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
