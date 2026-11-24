# apps/runtime/internal/store/

`localconfig.go` 的 `display` 同时保存独立的 `tool_summaries` 展示开关和 `tool_use_summaries` 生成开关；缺省开启展示、关闭生成，已保存的布尔值保持不变；部分修改保留另一项。`display_preferences_test.go` 验证默认、持久化和独立修改。

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `opening.go`：首屏只在权威页可以直接取得时使用它；否则不等重建锁，在固定预算内核对检查点和日志末尾，只摘取已知格式的原文，不写盘。

- `browser_annotations.go` / `browser_annotations_test.go`：批注元数据、可选有界目标和总量校验；模型文字将转义后的不可信网页证据与用户意见分区，旧记录保持原投影；底图和几何不进入模型输入。
- `browser_annotation_targets_test.go`：与 TS 共用固定投影样本，验证恶意字段、Unicode/总量预算、草稿和真实历史重建中的目标保真。
- `browser_annotation_points_test.go`：实际归一化点击点的边界校验和草稿往返；编号点位保留在应用元数据，不进入模型正文。

- `deliveries.go` / `deliveries_test.go`：独立 deliveries.json 保存交付事实与首次规则；校验真实活动工具、参数幂等和冲突，持久后通知；恢复最大修订，不向原始事件写伪记录；历史按真实轮次返回。只有交付轮次补 turnId，无交付旧历史保持原样。

- `message_quotes.go`：同会话单段/多段引用快照校验和统一模型输入封装；最多 16 段且正文合计 64000 Unicode 码点；单段保留 v1，多段用 v2 数组，引用与新要求分别 JSON 编码，快照仅作参考材料；附件封装在外层。
- `message_quotes_multi_test.go`：多段数量与总预算、互斥字段、历史重建、普通/插话去重及草稿和队列重启保真。
- `message_quotes_test.go`：校验、附件隔离、普通/插话回放去重、重建、稳定来源定位和草稿/队列重启恢复。
- `history.go` 的 MessageID 重新定位当前 replay 边界，不接受旧 cursor 组合；引用快照不依赖原文仍在。

- `knowledge_test.go`：独立选库的去重、输入校验、克隆隔离、清空；会话范围与本机默认库的读取、其他偏好修改和磁盘重启恢复。

- `knowledge.go`：知识库会话选择的 UUID 校验、去重与 50 项上限；空选择不继承连接器总开关。

- `resource_preferences.go`：资源偏好校验、克隆和变更的纯函数；知识库选择、技能、连接器凭证及工具过滤共用，本机与会话存储负责落盘。

- `eventlog.go`：历史重建、活动时间和标题查询共用的事件解码；兼容带毫秒时间的旧原生事件与新版信封混存，只转换内存视图；原生标记区分真实输入与新版回声，旧 turn_done 收尾轮次，新版损坏记录不得降级。
- `eventlog_test.go`：使用冻结样本验证混合格式升级、纯旧格式、工具内容、活动时间、自动标题和继续追加；中断后新输入独立成轮，插话保留原轮工具，新版回声不重复；缺字段、坏时间及序号断裂均拒绝且保留文件。

- `expertavatar.go`：ZIP 导入和个人专家保存共用的图片校验；PNG/JPEG/WebP 上限 256 KiB、512×512，先校验尺寸再完整解码，输出 data URL。
- `expertavatar_test.go`：验证三种格式、尺寸及体积边界，拒绝损坏图片和不支持的格式。

- `activity.go`：活动时间投影规则；销毁请求和回执不刷新 updatedAt；倒读尾部并校验时间、方法与序号，未完成轮次不顺扫；检查点不足时沿用摘要，日志读取或校验失败时保留原时间并上报。
- `activity_bench_test.go`：短轮次与长轮次的活动时间读取基准，核对列表读取耗时和分配不随未完成轮次长度增长。
- `activity_test.go`：验证关闭和重建不刷新活动时间；旧列表首次读取即恢复，打开后只写回时间；无效时间或方法不覆盖摘要，未完成轮次恢复和完整重建也拒绝这些记录。
- `attachments.go`：拆分消息末尾由本应用生成的附件行与全部六种画布节点引用（image/html/video/audio/text/media-project），统一投影为气泡上方的标签；统一导出本机路径到文件 URI 的转换；助手发送的正文与附件共用有序投影，不因文件已删除而丢弃历史入口；`PromptText` 供上报提取不含附件及节点行的输入正文。
- `sent_attachments_test.go`：验证发送正文、多个附件与文件 URI，非法附件不生成伪记录；实时、重开和版本 6 升级后保持顺序，原始事件不变。
- `attachments_test.go`：覆盖全部节点类型、混合多选和附件关联、非法引用保留、实时投影及旧检查点重建后的标签与正文分离。
- `connectorkeys.go`：服务端连接器在资源选择里的服务键（server/<id>），以及把旧版按服务名记的连接器选择迁到服务键。
- `connectorkeys_test.go`：验证旧选择按已知 ID 精确迁移、新旧并存时旧键优先、认不出的旧键不动，迁移后写回 prefs.json。
- `display.go`：引擎事件的展示投影：工具标题与类别、任务通知文案、压缩记录、错误原因码、批次小结；apply_patch 与 Write/Edit 共用 edit 类别；压缩开始仅临时通知客户端，历史保存成功、失败、停止与跳过的最终状态，只有成功携带规模、阈值与目标达成情况。错误同时保存原因码和原始报错，供详情与复制。
- `compaction_status_test.go`：验证压缩开始不进入历史，成功、失败和停止各只保存一条结果。
- `compaction_details_test.go`：验证历史重开保留成功详情与 false 达标结果，跳过、失败和停止不携带成功规模。
`display.go` 校验历史提醒的非空原文；`projector.go` 独立保存 history_notice，同一回复内去重，轮次外提醒直接收尾而不启动执行。

- `history_notices_test.go`：验证历史兼容提醒独立保存、同回复去重、重开与版本 7 升级恢复，轮次外提醒不启动执行。
- `error_details_test.go`：验证错误原文在实时历史、重开和版本 5 升级恢复后保真；重建不改写原始事件。
- `display_test.go`：验证网关把请求被拒包成 5xx 时仍归为请求被拒，工具名被拒单独成码。
- `filechanges.go`：投影与统计共同使用的文件变更规则；成功文件改动的统一提取，旧工作目录下的绝对路径换到当前目录。
- `files.go`：JSON 编码与读写；文件替换与 JSON 读取委托 atomicfile（Windows 上替换瞬间的共享冲突会重试），WriteDurable 为统计提交提供可确认落盘。
- `expertpackage.go`：专家发布 ZIP 的 manifest、完整依赖及头像预检；内存拆包，不写用户目录。头像校验后用于预览并随专家保存，缺失或损坏即拒绝；角色设定预览超过 100 KiB 时按字符边界截断，导入保留全文。
- `expertpackage_test.go`：验证两种 prompt 路径、可选规则、顺序、完整文件权限、超过 5000 文件的技能拆包及附属 SKILL.md 保留、依赖名称与校验原因、独立技能根拒绝、ZIP 安全及大小预算；头像预览与提交一致，缺图或坏图拒绝导入。
- `interactions.go`：按持久 JSON 转义计算答案预算；先保存唯一回答，再记录引擎确认或未知结果。
- `interactions_test.go`：唯一答案、版本隔离、重复回答和持久化失败回归。
- `index.go`：含当前专家身份、配置版本与跨端已读时刻的会话摘要读取与列表排序；读取时修正旧活动时间及搬家路径，打开会话时才落盘，不加载全部历史。列表附后台子代理运行标记，未载入的磁盘会话不算运行。列表附带 GoalSummary。
- `jsonl.go`：JSONL 顺读、倒读与边界校验；原始日志可显式跳过未完成尾行，历史游标保持严格校验。Line 的 [Start, End) 含换行，Raw 不含换行。
- `jsonl_test.go`：验证完整与未完成尾行、UTF-8 截断、历史游标拒绝及尾部定位不扫描历史前缀。
- `goal_preferences_test.go`：验证 2 亿 Token 系统默认预算、旧配置回退、自定义保存与恢复默认、严格读取和其他偏好保留。
- `localconfig.go`：读取 resources 时保留 knowledge_base_ids，配置回执、其他偏好写入与重启均不丢默认库。新目标默认 Token 预算存于 prefs.json，未自定义、旧值为 null 或恢复默认时使用 200000000 Token，读取失败不退回无预算；本机偏好（prefs.json）、本机规则、本机 MCP（加密）与草稿；明确选择的凭证立即记成默认绑定，切换只清除该连接器的工具选择；建会话只初始化缺省绑定。模型定义由服务端管理，不在这里保存。
- `localconfig_test.go`：验证草稿、项目及各用途模型偏好的并发写入不丢数据；媒体偏好重启恢复、账号隔离，清除单类不影响其他模型；凭证默认值重启恢复、初始化不覆盖明确选择，工具选择按连接器隔离。
- `profile.go`：项目书签与草稿类型、校验和读取；草稿附件可保存严格校验的完整设备文件引用。
- `projector.go`：成功任务结果同步完整会话名称；投影：直接消费引擎原始 JSON-RPC 事件，生成展示用的消息与工具记录；实时持久化和恢复重放共用，不依赖 ACP 通知；历史重放同样保留代码模式的父调用 id。助手消息记建立时间，轮次结束、被 steer 接管或被新输入打断时记结束时间，不早于起点。旧原生输入直接确认新轮次，缺结束事件时先收尾上轮；插话与当前格式回声保留原轮次规则。任务停止回执只更新任务状态，不创建消息或延长回复用时。 Goal 创建的真实目标先于思考入历史，自动续跑指令按来源排除，真实 steer 保留。
- `queue.go`：待发送列表 queue.json：独立加载，历史与列表不读取它的正文；首次加载是本次 runtime 的恢复边界。InputSelection 从活动轮次最近用户消息提取节点 ID；未消费插话不改变结果，空数组表示无引用，nil 表示无活动轮次，读取失败返回错误。
- `input_selection_test.go`：验证输入引用随消费事件更新，提交、ACK 和拒收不换目标；空引用与会话隔离保留；runtime 重启结束活动选区但保留历史引用。
- `relocate.go`：数据目录搬家后修正普通对话的工作目录（workspaces/chat-*），每次搬家记下旧工作目录与它在用期间的事件区间，只把区间内事件里落在那个旧目录下的绝对路径换到当前目录。
- `relocate_test.go`：验证 profile 整体搬家后列表只改内存、打开时重建投影并写回 meta、会话信息除路径外不变、检查点落后于事件日志时会话信息与没搬家时一致、搬家后写到旧位置的文件不被换算、多次搬家各按自己的区间换算，以及子会话与不该修正的工作区。
- `present_files_history_test.go`：验证交付请求与回执保留原始协议，重建不生成正文或派生成果。
- `sessions.go`：会话创建、事件回放与元信息保存；允许 delivery/respond 的真实会话交互记录；重建先清空派生名称，再从原始事件恢复，避免陈旧名称残留；记录结果带本次收尾的助手消息用时；上报队列独立于会话目录；读取时恢复旧活动时间，修正随数据目录搬家的工作目录并按新目录重建投影。
- `state.go`：应用状态补丁，专家身份、能力负载、模型、媒体模型、模式、思考和资源选择共用持久配置版本；普通状态不递增该版本，落盘失败返回错误。
- `goal_test.go`：验证真实目标、思考与自动续跑的对话顺序，普通同文输入和 steer 不被误隐藏；检查点与旧版重建不重复目标且保留原始事件。
- `history.go`：读取历史分页、游标和大纲。首屏可在最近两次普通用户输入处停下，轮中补充指令不算新轮；普通分页游标及持久格式不变。
- `configuration_revision_test.go`：配置版本与状态版本独立，组合变更只递增一次；重启保留，列表同步专家身份与配置版本，落盘失败不能报成功。
- `sessions_race_test.go`：改状态只写真正变了的字段：会话记录与管理器里的实例共享同一个对象，会话 id、cwd 这类不变的字段不被重写。
- `sessions_test.go`：验证 sessions 的行为；入口 newHistoryFixture、open、create、path。
- `skillpackage.go`：技能包读写、发现和预检。预检、上传与下载共用 ZIP/ZIP64 解析器。上传前校验入口，目录导入忽略 macOS 元数据。目录打包按需生成 ZIP64。CheckSkillDirectorySize 为导入、编译和旧缓存迁移校验累计内容字节数。
- `skillmanifest.go`：导入、上传和下载共用入口契约；选取唯一技能根目录，允许根内附属 SKILL.md，分别报告结构、UTF-8、YAML、必填字段和 512 KiB 指令上限。
- `skillmanifest_test.go`：三条入口的一致性回归；覆盖小型 ZIP64、附属入口、独立技能冲突、具体校验原因、macOS 元数据清理、普通文件保真及压缩流损坏与截断。
- `skillzip.go`：技能与专家包共用有界原包校验，拒绝路径冲突并核对 CRC、描述符与目录负载；技能在完整性校验后移除 __MACOSX 和 .DS_Store，必要时保留压缩内容与权限重写。ReadSkillArchive 供预检和下载复用字节限额和入口校验。专家发布包在外层单独校验条目总数。
- `skillpackage_test.go`：验证 YAML 元信息、UTF-8 解码和文件 URL 转换。
- `skillzip_test.go`：验证技能 ZIP 的 Windows 路径兼容、内容保真和不安全路径拒绝。
- `skillzip_validation_test.go`：验证目录负载、原始校验和及重写字节上限。覆盖 5001 文件的目录上传和 65536 文件的 ZIP64 计数。
- `task_notifications_test.go`：验证停止通知在父会话空闲、运行中或错误时只更新命令与子代理状态；正常完成、失败及就绪通知保留，旧检查点重建移除停止思考且不改原始日志。
- `task_user_stops_test.go`：验证后台命令与子代理的用户停止记录在检查点升级重建后保留。
- `task_subjects.go`：从成功的 TaskCreate/TaskGet、TaskUpdate 重命名及 TaskList 清单结果投影全会话名称，不把 manual 任务混入后台任务，不解析脚本或进程预览；仅变化时替换映射。
- `task_subjects_test.go`：验证名称来源和失败隔离、创建记录不在最新页时的名称保留、分页、重开、检查点升级及原始事件不变。
- `tasks.go`：会话任务的投影：后台命令和子代理的身份与状态，从父会话自己的工具调用、结果和任务通知里得出；列表和状态通知共用 TaskSummary，后台命令不阻止完成提醒；子代理续跑保留已确认的用户停止记录。
- `types.go`：与 packages/protocol/src/sessions.ts 对应的存储类型；摘要恢复和日志重放共用事件元信息校验；事件的 native 标记仅供内存中的兼容投影使用，不改变日志形状。检查点版本 12 从原始事件补全全会话任务名称和定时任务短正文，恢复以往因时间或网址冒号而截断的摘要，并保留版本 9 的引用快照、历史兼容提醒、助手附件、错误详情、Goal 输入与任务停止回执投影规则。可省略的键用指针或 omitempty 表达"没有这个键"；工具记录带 `parentToolCallId`，标识代码模式里发起它的程序。GoalSummary 从持久目标提取状态、当前标记和持久版本。

`localconfig.go` 将对话、图片和视频默认模型分别保存在账号 `prefs.json` 的 `default_model_id`、`default_image_model_id`、`default_video_model_id`。媒体写入只修改指定用途，空字符串清除；会话快照仍由 `state.go` 保存。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
