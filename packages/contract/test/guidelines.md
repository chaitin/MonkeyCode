# packages/contract/test/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `client-theme.test.ts`：用导出的 Schema 校验实际配色样例、缺失色板、不合法字段与色值。

- `approval-fanout.test.ts`：真实 ACP 观察者同时接收审批，首答后关闭其他提示，断线不生成拒绝；审批或提问等待期间停止会撤回请求、持久化取消状态并丢弃迟到答案，重开会话不再投递旧请求。

- `capabilities.test.ts`：能力协议（docs/RUNTIME-ARCHITECTURE.md 第 4 节）：注册与校验、会话点名能力后的生命周期请求（creating 的负载并进会话）、。
- `client-reconnect.test.ts`：验证 client-reconnect 的行为。
- `conformance.test.ts`：方法表里每个客户端发起的方法都要有实现：空参数与非对象参数各调一次，记下成功还是以什么原因拒绝。
- `normalize.test.ts`：验证交付凭据跨配置复用与会话间隔离的稳定编号，不修改原始数据或其他服务的认证头。
- `operations.test.ts`：跨语言校验操作信封和三种附件来源；未确认设备身份时不回落普通写入或本机文件读取。
- `devices.test.ts`：跨语言共享设备向量、别名 UTF-8 字节边界、Schema 一致性、文件路径边界和完整设备缓存键隔离。
- `device-tunnel.test.ts`：含能力声明的签名向量、Schema/语义边界、真实 Go 子进程 WSS 握手及平铺目录验证。
- `contract-files.test.ts`：导出的契约文件不能过期；清单的 JSON Schema 与解析器对同一批样例给出同样的结论（schema 表达不了的跨字段约束除外）。
- `expert-restore.test.ts`：从磁盘恢复的专家会话（关闭后再打开）在激活之前就知道自己的专家：资源面板列出专家，"/技能" 点名与资源修改的校验按专家来。
- `files.test.ts`：files 签名地址（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：工作区媒体与普通文本的限时地址、发布的 HTML 页面、各种越界与伪造，越界原因与工作区预览校验一致。
- `fixture-profile.test.ts`：读取 TS 内核冻结的 profile-v1（两个会话、一个项目、草稿与偏好）；恢复旧版销毁事件覆盖的活动时间，保留原始日志。
- `handshake.test.ts`：本机 HTTP 面与 ACP 握手（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：鉴权、Host 与 Origin 检查、各端点对外的状态码。
- `identity.test.ts`：验证宿主交接、凭据封存与换发。退出准备后拒绝迟到交接，最终退出按顺序撤销密钥与 token。
- `launcher-exit.test.ts`：验证运行时已清理后，独立测试进程不会被关闭期限计时器拖住。
- `projector.test.ts`：对拍事件日志重建与缓存投影，活动时间排除销毁事件；取消前等待原始输入记录，固定金样事件顺序。
- `queue-storage.test.ts`：待发送列表落盘失败时：改动不能报成功，列表里仍引用着的附件也不能被回收。
- `queue.test.ts`：验证队列调度、编辑、暂停与插话；覆盖待确认消息显式重发后遭迟到拒收时转为普通消息续发，且不解除其他消息的暂停。
- `reporting.test.ts`：验证标题与报告构建故障隔离、故障恢复、冷启动策略、离线补传和临时 Agent 收尾。
- `resources.test.ts`：用同时连接同一运行时的两个客户端验证单项默认值持久化。服务端资源与本机内容的配置下发、多语言目录、头像代取和旧选择迁移。以包含 5001 个文件的私有技能验证共享专家创建会话并向引擎交付完整技能。新增连接器不影响旧会话热更新及恢复。已选连接器失效后可关闭恢复对话，阻塞日志只保留身份与选择范围。
- `resume-cancel.test.ts`：会话还在引擎里恢复（session/create resume 没回）时用户取消：引擎迟一步建好的实例没人用，runtime 要把它销毁。
- `run-once.test.ts`：一次性会话（docs/RUNTIME-ARCHITECTURE.md 4.5）：session/new 带 _meta.runOnce，只跑一轮；。
- `running.test.ts`：一个客户端在跑的会话，另一个客户端中途载入：先收到回放，再跟上实时更新；取消后两边都看到收尾。轮次刚开始的占位回复 parts 为 [] 且已带起点时间。
- `session-activity.test.ts`：真实进程退出重启后保持项目任务活动时间与顺序；旧版错误摘要首次读取即恢复，用户排序偏好保留，后续对话仍更新排序。
- `sessions.test.ts`：旧目录自建模型可以保存 medium，新连接能读取偏好，新会话继承该值。会话的一生：新建、对话、列表、历史、大纲、改名、置顶、换模式、关闭，另一个客户端载入回放并接着对话，最后删除。
- `sharing.test.ts`：真实进程验证六类资源的用户与分组授权、知识库共享零配置目录刷新、根组授权、无效对象零写入与旧模型接收者接口兼容。
- `skill-commands.test.ts`：用户以 "/名字" 点名技能：没启用、不可直接使用、同名启用了多个，都要报错，不能悄悄当普通消息送给引擎；。
- `error-details.test.ts`：使用冻结的版本 5 样本验证升级到检查点版本 10 后的历史错误原文恢复、重开保真及原始事件字节不变。
- `storage.test.ts`：磁盘上的会话记录（docs/LOCAL-STORAGE.md）：核对检查点版本 10 与重放格式 11，别的实现要能读旧记录、写出同样的格式。
- `text.test.ts`：移植约定（docs/RUNTIME-ARCHITECTURE.md 11.1）的测试向量：TS 的实现按 vectors/text.json 跑，别的语言的实现读同一份文件。
- `turns.test.ts`：一轮对话里客户端要参与的部分：工具审批（放行、拒绝）、引擎提问、取消、出错收尾，以及待发送队列。
- `workspace.test.ts`：工作区文件（docs/LOCAL-STORAGE.md）：列目录、读文件、模糊搜索、git 改动与 diff。

- `remote-capability-policy.test.ts`：验证每个设计工具显式分类、Agent 与命令端点隔离及权限约束；生成 schema 由既有 contract-files 校验。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
