# packages/contract/goldens/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `capability-lifecycle.json`：能力登记与会话生命周期的协议期望。握手和能力列表均返回远程工具清单与引擎可用状态。会话不注入交付 MCP。页面协商终端解析配置 v2，工作区响应保留 Git、分支与项目归属字段。
- `conformance.json`：知识库原件与导入方法要求账号范围。成员资源策略拒绝非对象和缺失的 serverUrl。 本机请求日志查询允许空对象，拒绝非对象参数。设置开关要求 enabled。验证设备默认资源单项写入缺少 change 时的参数拒绝。全部 ACP 方法的参数拒绝期望，包含知识库十五项（含正文图片读取）与连接器默认凭证写入缺少 connectorId 的拒绝，以及云电脑八项账号方法的非对象参数及缺失 serverUrl 拒绝；含同任务专家切换对非对象参数和缺失会话 ID 的拒绝；包含交付展示回执、设备改名、宿主设备、持久操作、终端四项方法及状态查询；设备改名与移除均拒绝非对象参数及缺失 serverId，目录创建拒绝非对象参数及缺失 path，会话观察订阅拒绝非对象参数及缺失 sessionId。 审核查询拒绝非对象和缺失账号的请求。
- `engine-restart.json`：验证引擎重启后能力重新登记，返回远程工具清单及引擎可用状态。
- `files.json`：验证签名链接、普通文本读取及工作区越界原因。已有文件的链接返回字节数和修改时间，缺失文件的链接省略这两项。
- `fixture-profile-v1.json`：旧 profile 恢复的期望数据，updatedAt 排除退出时的会话销毁事件；列表保留后台运行标记、空专家身份和零配置版本。
- `handshake.json`：ACP 初始化与错误应答期望，包含终端解析配置 v2。
- `http-surface.json`：本机 HTTP 鉴权与路由期望。
- `identity.json`：凭据交接、刷新与退出顺序期望。
- `load-running.json`：载入执行中会话的协议期望。
- `projector-storage.json`：投影持久化的期望数据，检查点版本为 10，重放格式保持 11。
- `projector-v1.json`：原始事件投影的期望结果，updatedAt 排除会话销毁事件；列表保留后台运行标记、空专家身份和零配置版本。
- `resources.json`：模型与资源配置下发期望。配置视图显式保留正常账号的 accountRecovery 字段，值为空串。资源快照及引擎配置不再包含交付连接器。模型视图保留图片、视频的默认模型字段，无可用媒体时为空串；使用 GPT 族测试模型以匹配代码模式默认值；资源快照包含配置版本，引擎 MCP 配置携带连接器展示名称，工作区响应保留 Git、分支与项目归属字段。
- `run-once.json`：单轮会话生命周期期望。
- `session-lifecycle.json`：会话创建、修改和删除期望，协商终端解析配置 v2，模式通知包含配置版本；列表同时保留专家身份与后台运行标记，未订阅正文的窗口继续接收含专家身份、配置版本、已读时刻和待决交互的轻量状态通知，删除前保留收尾状态。
- `storage-session.json`：会话存储格式期望，检查点版本为 10，重放格式保持 11。
- `turn-approval.json`：审批请求和应答期望。
- `turn-cancel-error.json`：取消与引擎错误的结束期望。
- `turn-question.json`：提问及用户回答期望。
- `turn-queue.json`：排队消息的协议期望，准备和提交期间保留同一 preparationId。
- `workspace.json`：目录与文件查询期望。

终端能力快照包含 multiplePerSession: true，与同一会话的多终端支持保持一致。

错误记录和错误通知携带可选 rawError；旧冻结事件仍要求可读，金样反映恢复后的完整错误详情。

只在契约变化已经核对后显式更新金样。当前投影和存储金样跟随内置交付迁移后的引擎请求编号；旧冻结事件日志保持原样。初始化同时协商多段消息引用与成果交付 v1；正式交付由默认内置 PresentFiles 执行，不再向资源金样注入交付服务或范围凭据；归一器保留旧配置样本的凭据隔离回归。Goal 协商版本为 1，普通会话显式保留 goal: null 与 goalModeAvailable: false，新目标默认预算为 200000000 Token。列表与轻量状态通知显式保留 goalSummary: null，会话恢复时先广播空闲摘要再进入运行态。助手消息带 startedAt / endedAt，轮次收尾时多一条带 messageTimings 的状态通知。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
