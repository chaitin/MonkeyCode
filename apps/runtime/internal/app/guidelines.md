# apps/runtime/internal/app/

- `skill_preparation_integration_test.go`：用临时数据和真实引擎验证两种工具模式下只搜索不加载、明确调用才准备。

首次阅读在触发会话重建前选择只读预览；只有后续完整页能提供事件水位、游标和可操作状态。未知格式或损坏时先返回空预览，再由原恢复路径处理。

`reading_history.go` 只为主动请求阅读投影的客户端拆分首屏、步骤清单和单次工具详情。首屏目标 64 KiB；超预算返回独立正文预览，不冒充历史快照。`reading_history_test.go` 通过真实远程 HTTP 验证首屏体积、续页、工具还原和超长正文。

- `session_reminders.go`：独立运行时通过会话只读通道汇总当前账号的引擎提醒。活跃实例保留到点后尚未完成的轮次，未载入的固定提醒按引擎恢复规则过滤。
- `cloud_schedules_test.go`：验证签名连接下桌面与云电脑的计划读写、复制、设备隔离，覆盖目录和凭据就绪前的到期轮次。
- `chat_schedule_engine_test.go`：用真实引擎验证两种部署的定时工具开关、旧提醒迁移、计划执行与结果回看。
- `chat_schedule.go`：在来源会话的范围内读写计划并向授权工作台推送变更。
- `chat_schedule_options.go` 接收 CronCreate 和 CronUpdate 的执行选项。新聊天计划在保存前校验显式选库的账号访问权限。回原聊天时沿用原会话的选库。
- `chat_schedule_options_test.go` 验证失效选库、旧计划回执和投递前的实际知识库范围，并测量大批资源的匹配开销。
- `chat_schedule_http.go`：签发会话范围的设备计划工具，调用时复核会话开关与轮次权限。云电脑仍有旧提醒的聊天继续使用原工具，最后一条旧提醒清空后，下一轮输入切换到设备工具。计划库打开失败时独立运行时保留原生工具。
- `session_reminders_test.go`：验证独立设备握手、两个存储版本、账号会话索引边界和损坏文件的部分结果。

`schedules.go` 由执行设备保存计划、领取轮次并通知已授权的窗口。远程桌面和云电脑通过签名租约接受 ACP 变更，计划正文和历史经 HTTP 读取。登记后的执行等待模型目录与网关凭据。删除和绑定结果会话后通知工作台刷新侧栏。到期后专用会话执行一次；真实引擎回归见 `schedules_integration_test.go` 和 `schedules_unattended_test.go`。

技能管理工具由 `chat_skill_http.go` 按会话注入，操作只受理本机页面直接发起的交互轮次。 `chat_skill.go` 区分草稿与账号编号，个人账号沿用设置页的条件写入。整项删除必须由原页面确认。 `chat_skill_draft.go` 限定草稿目录和文件名，不上传；删除把整包移入工作区隐藏备份。

`_monkeyai/config/display/set` 独立接受 `tool_summaries` 和 `tool_use_summaries`，先完整校验；生成偏好在串行锁内先由客户端逐会话调用正式摘要接口同步运行中引擎，再持久化，写盘失败回滚引擎并报告错误，不要求重启。`summary_generation_test.go` 验证独立存储与参数校验；`tool_summaries_integration_test.go` 用真实引擎验证当前会话运行中关闭、开启及再次关闭后进度摘要请求随开关变化且执行后批次摘要请求始终为零，工具执行与输出不受影响。

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `browser_annotations_integration_test.go`：真实 ACP 与测试引擎验证仅批注发送、排队编辑、插话、固定图片和文字投影；initialize 声明 browserAnnotations.version=1。

- `deliveries.go`：内置 PresentFiles 复用成果通知，不再挂载交付 MCP；展示回执只允许当前发起连接，远程还需会话控制权限；initialize 声明 deliverables.version=1。

- `message_quotes_test.go`：引用省略、null 移除、同会话、正文及选段参数回归。
- `message_quotes_integration_test.go`：真实 ACP、队列编辑、普通发送和运行中插入的引用封装回归。
- `message_quotes_multi_integration_test.go`：真实 ACP 验证多段普通发送、插话、编辑省略保留、显式空数组清空和逐段来源检查。
- initialize 保持 messageQuotes.version=1，并声明 multiple=true、maxQuotes=16；队列与草稿逐段校验来源会话；messages 接受可选 messageId 定位原文。

知识库 MCP 使用独立会话凭据；App 注入当前账号和仅供选库预检的 OAuth 详情查询。工具执行统一使用 GatewayKey；列表和标签经同一 MCP gateway 的 kb_get 聚合所选库，图片由执行端按 source_path 读取、编码后上传，其他操作按范围检查后转发；见 [范围约定](../../../../docs/KNOWLEDGE-MCP-PROXY.md)。

- `knowledge.go`：知识库账号 RPC（含图标及正文图片读取、读写授权、重新学习、目录移动和批量操作）；先核对服务器与用户，远程执行通道拒绝访问，目录 404 显示未提供能力；透传图标上传、权限和文档/授权冲突原因。
- `knowledge_test.go`：验证策略请求拒绝跳转。真实 ACP 验证读写授权、重新学习、版本/权限错误及新增方法的账号隔离；验证 owner=all 返回可访问库，非法归属与跨账号零请求、旧服务端错误及远程方法门禁；整库共享复用资源方法，验证 kb 类型、接收者、追加和撤销及配置回执。

- `pairing.go`：注册仅本机能力连接可调用的配对方法；远程工作台拒绝访问。
- `pairing_test.go`：验证配对方法的连接权限与配对码校验，非法请求不发送到控制面。

- `initialize.go`：ACP 握手和连接能力协商，公布执行设备的随包计划样例名称；声明 Goal 模式版本 1；本机、远程均声明头像保存版本，仅本机声明 ZIP 头像导入；服务端可用性仍在写入前检查。
- `initialize_test.go`：真实本机与远程 ACP 验证头像保存能力及本机 ZIP 头像能力。

- `environments.go`：账号隔离的云电脑代理，提供规格、系统镜像、宿主、运行时、实例和操作记录查询及幂等变更，保留宿主拒绝原因。镜像查询将 HTTP 404 显式编码为 JSON null，成功的空目录返回 []。
- `environments_test.go`：验证旧账号零 HTTP 请求、远程方法拒绝、旧服务端 404 与空镜像目录的 RPC 回执、创建规格、镜像与宿主参数透传，以及余额不足与未知结果分类。
- `goal_settings_test.go`：验证默认目标 Token 预算的 ACP 保存、恢复 2 亿 Token 系统默认值、正安全整数边界、设备持久化及资源管理权限。

- `session_list_sync_test.go`：通过真实本机与远程 ACP 验证双向创建及标题摘要同步；逐帧验证侧栏观察不订阅正文，失败与临时会话不进入列表；故障会话置顶与资源读取并发时，验证列表包含两条会话，正常会话和诊断返回 ACP 回执。

- `reporting.go`：统计状态查询和退出准备路由。退出准备暂停设备、作废凭据重试，再排空会话与上报。

- `app.go`：引擎就绪后恢复请求日志偏好。组装会话、操作、上传与身份，记录终端、RPC 注册、后台上报、资源编目和设备服务的启动进度；独立执行资源等待设备证明，账号 API 独立发送会话上报、握手和撤销，设备绑定成功通知上报线程重试待证明请求；客户端从服务端品牌生成身份字符串并注入会话，按已保存的会话元数据串行删除并保留非空工作区，退出时收尾任务。 账号恢复动作变化触发配置更新通知。设备服务使用当前 runtime 构建版本。
- `product_identity.go`：客户端生成身份说明字符串；服务端 workspace_name 映射为 team_name，JSON 转义标签并保留专家和子代理职责；引擎只注入原文。
- `product_identity_test.go`：验证团队字段、危险标记转义、空团队名及空产品名行为。
- `workspace_errors_windows.go` / `workspace_errors_unix.go`：按系统错误码识别非空目录，不依赖操作系统错误文本语言。
- `terminal.go`：终端能力（含 multiplePerSession）、四项 ACP 方法及独立 HTTP 接线；get/open 传递可选槽位；固定目标身份与实时控制权限。
- `client_language_test.go`：验证界面语言在持久操作摘要前提取，切换语言不产生操作冲突，业务元数据保持不变。
- `methods.go`：本机诊断由 runtime_diagnostics 注册。设备按模型 ID 保存协议定义的思考偏好。设备默认资源写入按提交顺序保存并准备技能，旧版整份替换继续兼容。注册握手、连接展示语言提取、同任务专家切换、配置和能力路由；专家切换核对配置观察版本，远程调用另需会话控制权限；进入设计执行还须满足设计策略、持久命令服务和文件读写权限；容器提示词可独立生成标题，会话媒体模型保留到元数据。`_monkeyai/session/flags` 同时承载已读上报：`read: true` 由服务端盖章写入 meta，只前进不后退、不推进 `updatedAt`，已是最新一轮的已读时不再重写也不重复广播。媒体模型写入沿会话配置版本校验并广播结果。 默认目标预算接受正安全整数或 null，null 恢复 2 亿 Token 系统默认值，持久保存并广播配置变更，不重启引擎。 配置同步可限定单类目录。
- `methods_test.go`：验证队列接受全部画布节点类型，仍拒绝未知类型、缺失标识、空/超长标题、重复标识和超量引用。
- `session_context.go`：注册会话工作区查询，返回工作区、项目、模型、能力与活动输入选区；节点 ID 从消息投影读取，不复制正文；空数组表示无引用，无活动轮次时省略。会话存在性与媒体模型读取共用此边界。
- `workspace_branch_test.go`：真实远程 ACP 验证工作区只读 Git／分支、项目身份及原有 files/read 权限门禁；同一 cwd 不因落在项目目录就推断归属。`session_context.go` 沿用工作区查询返回 `git`、`branch`、`projectId`、`projectName?`、`isDefaultWorkspace`。
- `configuration_revision.go`：解析配置写入的 expectedRevision；远程请求必须携带观察版本，比较由会话锁内执行。
- `media_models_test.go`：验证配置视图按用途恢复媒体默认值和失效回退；真实远程 ACP 验证媒体选择的版本、权限、观察端及配置广播、清除与持久恢复，只更新成功修改的用途。
- `configuration_revision_test.go`：实际 ACP 验证旧版本拒绝、模式同步到其他控制端、会话列表的专家身份与配置版本及配置版本重启保留。
- `auth.go`：策略、知识库和云电脑请求复用账号归属核对。 串行执行退出、凭据交接与显式重读。退出准备后拒绝交接。凭据校验后清空账号派生缓存、恢复上报，按原开关核验设备并后台刷新目录。两条路径均广播 `_monkeyai/auth/changed` 供设计能力进程重新签发 respub token。能力进程可读取获准的模型调用凭据。
- `auth_test.go`：经本机能力连接验证交接与退出并发、退出取消重读、凭据读取失败后重试，以及设备发现独立于目录读取。
- `remote.go`：装配远程 ACP、历史正文、上传与签名文件入口；按权限限制方法，默认凭证写入要求会话控制权限，设备级默认目标预算写入要求资源管理权限，本机宿主和能力凭据入口不可代理。
- `remote_design_test.go`：验证没有新版设计提供方时，远程 ACP 在创建、隐式画布创建及专家切换前拒绝；不创建任务、不改变原会话，普通模式设置保持可用。
- `remote_test.go`：经真实签名和 JSON-RPC 验证只读限制、能力角色拒绝、目标校验与撤销断连。
- `remote_slow_reader_test.go`：阻塞远程观察者写入，验证会话锁和其他客户端的队列请求继续推进。
- `remote_capabilities.go`：装配逐工具 MCP 与持久命令受理回调；核对设备、会话和设计准入，提供方变更先撤回旧流。设计会话准入核对同一注册者的私有命令服务、所需依赖与引擎状态。
- `remote_capabilities_test.go`：真实 HTTP 验证只读 MCP、字段大小写、跨连接会话拒绝、凭据替换及断流。
- `mcp_interop_test.go`：显式启用 Node 夹具时验证 MCP SDK 的初始化、工具查询、SSE 与会话终止。
- `devices.go`：宿主专用设备目录、改名、移除和票据入口。改名与移除先核对服务端与账号，允许目标离线。移除还须按大小写无关的 UUID 排除本机。票据附加已核验文件域名，并向独立 CLI 提供实际发布状态。宿主主动刷新可重试待重读的凭据，长期 OAuth 不交给 main 或 renderer。
- `devices_test.go`：通过真实 RPC 与 HTTP 验证改名、移除、宿主角色、账号归属和删除回执。错误身份及删除本机的请求不会发起写入。
- `directories.go`：工作目录浏览、单层创建与能力声明；两者均核对控制和文件读取权限，创建额外要求文件写入权限，canCreate 按授权声明。
- `directories_test.go`：真实 ACP 验证浏览及创建权限、能力声明、重名拒绝，项目与会话采用新建目录；浏览和新建目录均不创建会话。
- `operations.go`：已验证设备的操作信封、查询与创建入口；普通创建在提交引擎前保存会话映射，旧设计提供方或权限不足时，远程设计创建在登记操作前拒绝，普通媒体能力保持可用；查询沿用设备访问权限。
- `queue_operations.go`：消息入队与立即发送的持久受理；保存消息映射和简短回执，成功后另读当前队列，确认丢失不重放。
- `queue_http_test.go`：大队列的控制回执与 HTTP 全文、文件身份和本机兼容；验证读取不广播、写方法拒绝及操作去重。
- `queue_params.go`：队列参数与六类画布节点校验；本机 URI、上传标识和设备文件引用三选一。
- `queue_uploads.go`：校验上传或同会话文件身份及读写权限；去重后按一份消息预算读取，复制时核对摘要。
- `reused_attachments_test.go`：真实 ACP 验证旧文件生成独立副本、原文件删除后去重，以及权限和目标拒绝。
- `draft_files.go`：草稿写入与连接投影；保存完整文件引用，本机响应从可信身份派生 URI。
- `draft_files_test.go`：草稿 RPC、引用持久恢复、本机投影和不修改共享记录的回归。
- `uploads.go`：上传 ACP 与既有 PUT/HEAD；按用途验权及限额，设计完成立即返回持久记录，摘要发布沿原操作查询。
- `file_links.go`：远程文件链接、能力声明与内容入口；核对设备引用及工作区或获准临时根，不回退本机 HMAC。
- `file_refs_test.go`：真实 ACP 验证旧历史、队列、快照和增量引用；检查本机兼容与持久字节不变。
- `uploads_test.go`：真实 ACP、HTTP 和磁盘验证续传、完成受理、消息副本、重复提交及跨会话与权限拒绝。
- `upload_sender_test.go`：启用 Node 夹具时验证真实 Desktop 发送器到 Go 接收端的分块互通和最终附件字节。
- `interaction_operations.go`：审批与提问的持久回答入口；受理前校验观察权限和答案大小，回答与查询共用操作标识。
- `interaction_http.go`：按引用读取当前控制端的待决交互正文；独立交互并发预算，不能提交答案。
- `interaction_http_test.go`：大正文、跨连接和版本拒绝、首答失效、独立并发预算及提问重连。
- `delete_operations.go`：单会话与批量删除的持久受理和结果查询；确认引擎和请求的工作区清理结果。
- `cancel_operations.go`：按 executionId 或 preparationId 持久取消；远程禁止无操作标识的取消，目标不能混用。
- `cancel_preparation_test.go`：真实 ACP 验证准备到执行的确认衔接、旧引擎拒绝降级及迟到请求不误停下一轮。
- `cancel_operations_test.go`：实际 ACP 验证执行标识投影、过期取消与重复取消的引擎调用次数。
- `cancel_execution_integration_test.go`：显式指定真实引擎，验证远程 ACP 执行标识、HTTP 快照恢复、停止模型请求、旧轮次隔离和重连后的持久回执；使用签名测试租约与本地模型服务，不连接正式中转。
- `delete_operations_test.go`：删除中断线、会话移除后查询、失败终态与工作区选项回归。验证显式删除损坏子会话时保留父会话。
- `interaction_operations_test.go`：真实远程 ACP 验证版本、首答、控制端退出和迟到回答；核对引擎调用次数。
- `queue_operations_test.go`：实际 ACP 和引擎输入计数验证出队后去重、断线、确认丢失及远程路径拒绝。
- `operations_test.go`：真实签名租约下验证操作能力与查询权限；旧身份不会取得新操作能力。
- `operation_creation_test.go`：操作测试共用的 App 装配，可注入真实引擎与本地模型目录；复用 App 启动入口，避免每次输入重启引擎；默认替身支持预分配 ID 与本机直接创建，验证创建断线与去重，退出走真实 App 收尾。
- `methods_table.go`：生成全部客户端方法的参数校验，含知识库 all 归属和终端四项方法；gen-go-methods.mjs 从协议源定义同步 JSON 与 Go 表。
- `params.go`：校验 ACP 参数类型，保留字段是否提供的区别。
- `resource_catalog_write_test.go`：阻塞模型、技能、专家和连接器目录，验证写入先返回。首份凭证与定义共用一次连接器目录读取。
- `resource_create_test.go`：阻塞规则和专家目录，验证本机及远程创建只写一次，已确认的新规则在旧响应到达后仍可见。覆盖规则编辑、删除及单类目录同步。
- `resource_delete_test.go`：阻塞专家目录请求，验证删除只提交一次带版本的 DELETE 并及时返回，已展示的同步状态收到完成通知，旧列表不能恢复已删除项。
- `resources.go`：成员策略读取校验账号，仅原端点直接返回 404/405 时标记为旧服务端。 资源写入及热更新；默认凭证仅校验本机目录并落盘，返回两个标识及配置修订，不等待上游发现；知识库共享复用资源授权入口，不刷新配置目录或热更新会话。标签与头像共用本机 ACP 和协商的数据查询入口。图片可携带期望目录路径，技能拒绝保留原因码和有界摘要，响应正文不透传。 规则保存和资源删除在广播前生成配置回执。规则从保存回执发布，回执缺字段时后台补读规则。编辑在后台核对专家依赖，目录变化时通知会话更新。删除回执撤下对应资源。设置页保存按类后台核对目录。连接器可推迟到首份凭证提交后核对。本机 MCP 与专家落盘后异步应用到活动会话。 模型保存回执附带控制面档位确认及审核结果。待审资源不发布到运行目录。
- `resources_errors_test.go`：验证技能拒绝原因经 RPC 保真，本机校验错误沿用原有错误边界。
- `expert_import.go`：本机专家 ZIP 预检和提交接受可选 `reuseOnly` 类型。预检返回受阻资源，提交核验包摘要和依赖映射。进度只通知发起连接，进度模式在后台刷新目录。
- `design_resources.go`：注册设计资源 config/token 方法，并提供只代理 catalog JSON/ZIP 的本机桥接；路径按白名单校验，token 与媒体不经过桥接。 ACP 保留控制面 401 与 403 的区别。
- `design_resources_test.go`：桥接路径白名单、base 前缀保留与错误码不外泄的回归。 覆盖 token 和 config 拒绝的 ACP 原因。
- `sessions.go`：会话列表分别标记仍在运行的后台命令和子代理、当前专家身份、配置版本（通用专家显式为空串）与跨端已读时刻 `readAt`（仅在已读时出现），历史分页、大纲、工具输出、项目与草稿；远程历史经 session 补齐文件身份。列表 _meta.goalSummary 供客户端重连后的目标完成判定。
- `resource_writes.go`：文本资源的有界 HTTP 写入和持久小回执；保留 ETag，写入成功后后台核对本类目录。断线不释放执行预算，连接器凭据不进入此入口。持久回执区分正式版本与待审单号。
- `resource_writes_test.go`：实际控制面验证大正文、重启去重、ETag 冲突、确认丢失、查询权限及断线后的预算归属。 待审回执重复查询不重提。
- `config_view.go`：桌面托管且具备账号资源客户端时声明账号目录写入能力。设置视图与资源投影。规则从当前目录和本机正文构造，设置页可先于会话编译读取。模型视图和偏好写入共用执行设备的模型注册表。模型视图提供对话、图片、视频的可用默认模型；合并模型、能力、本机和服务端资源快照，保留本机及能力专家名称与简介的翻译，默认目标预算读取失败时返回不可用而不是无预算，不承担写入。 accountRecovery 给出本运行时的重试或重新登录动作。
- `read_http.go`：正文读取与权限白名单；会话、配置共享四个名额，交互独立两个，复用字节和期限约束；会话读取记录阶段及实际写出字节，保留写出失败。
- `read_diagnostics.go`：会话 HTTP 的结构化诊断；验证请求标识，沿用可信连接身份，记录阶段及终态；错误响应写出失败仍保留原始 RPC 错误码，不记录正文或错误原文。
- `read_diagnostics_test.go`：验证日志关联、阶段、字节、并发拒绝及取消；成功和错误响应的短写与写入失败均可见，旧客户端缺失标识时生成新标识。
- `config_http.go`：配置回执和资源数据读取。默认资源、目标预算和显示偏好先生成写入回执，再广播配置变更。按连接及写入约定返回完整视图或修订号。复用 ACP 参数校验，仅注册查询，保留缓存准备语义。
- `resource_reads_test.go`：实际资源客户端验证大正文与 ETag 保真、参数校验、写方法拒绝，以及工作目录回执的重启标志；资源读取覆盖专家和连接器标签及头像。
- `config_http_test.go`：验证远程工作台经 ACP 保存思考偏好后可从执行设备的 HTTP 配置读回。验证独立部署与桌面托管身份的账号目录写入声明。大配置、设置落盘、只读方法与权限、共享预算和本机格式的实际入口回归。
- `session_http_test.go`：只读鉴权、诊断元数据兼容、方法白名单、并发回收及大历史不走控制回放的回归。
- `state_details_test.go`：只读状态详情、文件身份、无广播及本机协商隔离。
- `history_refresh_test.go`：隔离引擎接收大输入后，经远程 ACP 通知修订并通过 HTTP 读取原文；本机不能启用远程格式。
- `workspace.go`：工作区目录、文件、Git 和签名地址；聊天引用按会话批量验证，远程文件带设备身份，受 files/read 权限保护；本机 download 用途生成 attachment 链接，浏览器无需先读取整文件字节。
- `workspace_temporary_test.go`：实际远程 ACP 验证临时报告解析、读内容、链接签发与 HTTP 内容接线，继续核对文件权限及设备与会话归属。
- `workspace_references_test.go`：实际远程 ACP 验证引用批次、设备身份、文件权限和 UTF-8 路径预算。

- `expert_import_test.go`：验证策略收紧、预览后依赖被删除与成功复用 ID。沿真实本机 ACP 验证专家 ZIP 只读零 HTTP 预览、完整技能资源与规则新建、专家依赖 UUID、无规则导入、摘要变化与无效输入零写入、部分失败保留已创建资源和配置回执；远程 ACP 即使具备资源与文件权限也不得接收本机路径。

- `session_read_state_test.go`：验证已读时刻跨端广播与持久化；验证列表返回精简目标状态。
- `session_pending_test.go`：验证列表包含待决交互，订阅只登记观察连接，不激活会话；缺失会话拒绝订阅。
- `capability_writes.go`：通过既有 MCP tools/call 受理 20 MiB 命令并立即返回持久操作记录；同注册者路由、修订和权限预检，操作任务独立于观察连接，小回执保留结果未知状态。 提供方明确确认图片模型缺失或预检失败且未提交时，持久记录保留失败原因。
- `capability_writes_test.go`：真实提供方验证大正文、重复编号、回应丢失不重放，以及非法会话、版本和权限在持久受理前拒绝。 覆盖提交前失败、提交后失败及缺失提交证据的回执。

- `knowledge_images_test.go`：真实 ACP 验证知识库图标的账号请求、图片与路径回执、跨账号和非法 ID 零请求，以及远程执行通道拒绝。

- `knowledge_assets_test.go`：真实 ACP 验证正文图片账号读取、跨账号及非法路径拒绝，执行设备通道不能代取账号图片。

- `connector_preferences_test.go`：真实 ACP、账号目录与偏好文件验证确认凭证立即落盘，不启用连接器或请求上游；拒绝失效凭证与只读连接。

- `capability_snapshot.go`：将注册表和引擎状态投影到握手、列表及能力变更事件，公开目标服务的远程工具名。

- `runtime_diagnostics.go`：本机诊断状态、重启与请求日志开关。仅开启时返回指定会话的现存日志路径。引擎就绪时显式应用账号开关，覆盖调试模式的默认值。读取偏好失败时尝试关闭记录并返回诊断错误。

- `request_logging_test.go`：覆盖旧引擎、远程权限、会话日志路径和本机偏好；用真实引擎和回环模型验证默认关闭、会话日志和重启恢复；新会话首轮检查回复标记，避免把后续请求携带的历史回复误算为响应落盘。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
