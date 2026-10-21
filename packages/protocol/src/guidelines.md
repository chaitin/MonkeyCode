# packages/protocol/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `billing.ts`：实现 billing 的模块边界；入口 CreditAmount、BILLING_CATEGORIES、BILLING_MODES、CREDIT_ENTRY_TYPES。
- `browser.ts`：内置/扩展浏览器工具与桥接契约；统一参数校验、能力协商、消息分块与控制状态；browser_tabs 发现当前会话用户已打开的内置页，以共用 BROWSER_BUILTIN_CONNECTION_ID（builtin-browser）及 active 标识当前展示页，沿用快照与交互工具；BrowserHostStatus.builtinAvailable 独立报告内置能力，不冒充扩展连接或原生扩展注册；Agent 不提供 visible 参数或面板可见性工具，客户端界面只由用户控制，面板关闭时持续后台执行。
- `capabilities.ts`：能力清单与生命周期协议；界面服务可显式声明远程只读，引擎服务不得同时声明。
- `design-canvas.ts`：画布契约、工具清单与能力常量；媒体工程用共用 MEDIA_PROJECT_BLEND_MODES / MediaProjectBlendMode 定义原版12种混合，片段级 blendMode 与 0–100 的 blendOpacity 支持视频、图片和文字，缺省普通/100且与变换透明度独立，音频不接受；媒体工程视频/图片的可选 chromaKey 保存启用、归一化 RGB、容差/柔边/溢色抑制（0–1），停用仍保留参数，不向音频或文字开放；视频/图片片段 masks（最多MAX_MEDIA_PROJECT_MASKS=8）保存矩形/椭圆/多边形的源素材归一化点坐标、羽化0–100px、扩展±100px、不透明度0–1与反转，矩形/椭圆2点、多边形3–16点，不伪装手绘或轨道遮罩；工程自产媒体的 CanvasExportUploadRequest / CanvasMediaImportSource 区分分块写入凭证与外部 dataUrl 上传，CANVAS_EXPORT_CHUNK_BYTES / MAX_CANVAS_EXPORT_BYTES 共用传输预算；group 节点与公共 groupId 表示平级收纳分组，成员保留世界坐标与独立内容，不与图片 layerGroupId 混用；Agent 可创建 Markdown 文本白板，通过 canvas_group_story_assets 按真实来源文本与类别原子收纳独立分镜/参考图、保留已有其他分组，并通过 canvas_compose_media_project 按真实节点和素材区间创建可编辑视频工程（含静帧动态分镜预览），不修改原素材或宣称已导出；新建文稿/媒体/工程及收纳工具可用 placement_node_id 指定当前触发文稿附近的空位，它不改动 source_node_id 的真实来源，不与替换媒体用的 anchor_node_id 混用；文本支持创作阶段、来源节点/正文快照和 Host 维护的最近 10 个历史版本，旧无格式文本保持纯文本；视频节点的 titleSource 区分提示词自动命名与手动名称；视频水印支持可选九宫格 position（缺省居中，锚点为对应九分区域左上角），视频节点/历史支持非破坏性调色参数、3D LUT 和轻量字幕（归一化中心位置、1080 高度基准字号、原片时间）；CanvasGenerationInput 区分图片/视频，结构化携带画布输入框选定的参数；视频参考区分图片/音频/视频及首尾帧角色，视频参考项可携带 start_seconds/require_audio（非负有限秒数/布尔，省略使用默认值），可选 seed 在请求、节点和历史中保留（0 是合法种子），界面专用 canvas_generate_media/canvas_resume_media 不向 Agent 暴露，生成工具的可选 retry 标志区分取回上一请求与主动新生成；CanvasGetResponse 可携带持久化 CanvasGenerationTask，区分可恢复任务和终态/提交中断；界面更新 HTML 容器属性的 CanvasHtmlUpdateRequest 必须携带读取时的原始正文 expectedContent，服务端据此拒绝覆盖编辑期间被外部改写的文件。
- `config-reads.ts`：配置回执、资源查询白名单与读取协商；校验最低视图修订，变更结果与显示同步分开。
- `resource-writes.ts`：文本资源写入能力、方法与小回执校验；限制正文预算，排除连接器凭据。
- `design.ts`：实现 design 的模块边界；入口 DESIGN_TYPES、DesignType、DesignTaskPhase、DesignResourceRef。
- `devices.ts`：设备身份、窗口目标和文件引用的类型、校验及 JSON Schema；缓存键包含服务端、账号和安装作用域。
- `directories.ts`：会话创建前的目录请求与分页校验；目标身份完整，控制端不转换平台路径。
- `device-directory.ts`：设备目录与目标票据的宿主类型，保留设备状态、协议兼容和相对有效期。
- `device-tunnel.ts`：设备证明消息与 Schema；协议版本数组有界且升序，签名覆盖能力声明并固定用途与字符串转义。
- `engine-catalog.ts`：内置引擎 internal/provider/models.json 的桌面副本，由 scripts/engine-models.mjs 随引擎一起同步。
- `engine-models.json`：随锁定引擎生成的模型能力表；源码版本、容量、图像支持与思考档位和 Go runtime 同步。
- `errors.ts`：跨进程边界的错误码，只有一处定义；pptxValidationStale 表示保存前产物已不同于校验快照。
- `feedback.ts`：用户反馈：取值与上限和服务端 POST /api/v1/feedback 一致。客户端先按同样的规则拦下。
- `html-artifact.ts`：共享原始 HTML 字节预算（2 MiB 减 16 KiB 预览加工预留）与工具超限指引；界面和截图共用基于 parse5 节点与源码位置的图片引用处理，仅改写真实图片属性、模板内容及 CSS；忽略注释、脚本和 CSS 示例字符串，不重排文档且正确转义属性；缺失资源显式失败，大图可回退受保护本机 /files/ 链接，CSP 图片来源限定该路径（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。
- `files.ts`：文件链接、用途和消费边界校验；签发链接校验 origin、设备、会话、路径和用途后，统一归一到可信 httpBase 的 files/；保留服务器路径前缀，返回链接不含 ticket。
- `index.ts`：各客户端共享的协议入口；协议公共导出。
- `interactions.ts`：交互正文与投递校验；答案按 Go JSON 转义规则计量，限制提交字节。
- `mcp.ts`：实现 mcp 的模块边界；入口 MaskedMcpKeys、LocalMcpServer、LocalMcpTestFailure、LocalMcpTestTool。
- `methods.ts`：客户端和 runtime 方法契约的唯一来源；ACP 方法表及导出描述，包含容器提示词的独立标题生成，contentOnly 可选布尔字段请求返回独立摘要标题。媒体模型设置接受配置观察版本。
- `model-capabilities.ts`：实现 model-capabilities 的模块边界；入口 catalogCapabilities。
- `model-gateway.ts`：网关调用标识。服务端目录的 model 经历过“等于资源 id”“等于上游型号”“上游型号@资源 id”三种取值。
- `models.ts`：模型目录用于调用，UserModel 用于编辑；个人输入区分对话与图片/视频配置，不向媒体强加 Token 能力，model 和 model_id 的语义不同。
- `video-parameters.ts`：视频平台上限与大小写分辨率、条件匹配、模式/型号约束交集及参数类型校验，由设置、画布和媒体网关共用。
- `projects.ts`：实现 projects 的模块边界；入口 PROJECT_SORTS、ProjectSort、DEFAULT_PROJECT_SORT、isProjectSort。
- `reporting.ts`：前端只读统计状态；不包含报告正文或凭据；ReportingStatus 类型。
- `remote-service.ts`：本机远程开关、生命周期与授时诊断；设备身份完整，不包含 token 或私钥。
- `operations.ts`：持久操作、队列回执和互斥的准备/执行取消目标；参数摘要由执行端计算。
- `uploads.ts`：上传能力、槽位、完成请求与消息文件引用；声明同会话文件复用能力及互斥来源类型。
- `resource-ownership.ts`：实现 resource-ownership 的模块边界；入口 RESOURCE_CATEGORIES、resourceCategory、resourcePresentation、groupResources。
- `resources.ts`：实现 resources 的模块边界；入口 ResourceCategory、ResourceOrigin、ShareableResourceType、GroupSummary。
- `runtime-endpoint.ts`：运行时地址与子协议；远程请求按 JSON-RPC 信封的 UTF-8 大小限制为 1 MiB，与 Go 入口一致。
- `terminal.ts`：终端能力、生命周期与独立 WebSocket 帧；固定解析配置、2000 行滚动历史、尺寸与字节预算。
- `runtime-resources.ts`：资源偏好、工具筛选、连接器服务键与会话快照；配置版本随观察到的资源选择返回。
- `sessions.ts`：会话、消息、队列和工作区契约；聊天文件引用按批次返回状态、规范路径、类型与远程设备引用。队列与历史修订通知不携带正文，远程文件携带完整设备引用。媒体选择随会话配置版本进入历史和状态通知。助手消息带起止时间，状态通知在轮次收尾时按 id 补发用时。
- `text.ts`：跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定）。TS 与 Go 内核都按这里的定义做。
- `thinking.ts`：实现 thinking 的模块边界；入口 ThinkingCapabilities、thinkingCapabilities、thinkingPreference。
- `video-sequence.ts`：视频图片序列转 GIF 的画幅与裁剪计算；节点未设 sequenceCanvas 时按长边上限 800 归一并居中，cover 先按画幅比例裁剪再缩放，避免极宽/极高素材放大出巨型中间位图。

`CanvasActivityNotification` / `DESIGN_CANVAS_ACTIVITY` 提供按会话、带单调 revision 的节点任务快照，区分 generating/processing；`CanvasGetResponse.activity` 用于首次加载及重连恢复。临时运行保护不复用持久 `node.locked`，不等同于会话运行。Agent 媒体工具使用显式 `anchor_node_id` 关联目标，不从当前选区推断。

`production.ts` 定义三阶段 CanvasProduction、逐项任务与媒体依赖、运行时校验、真实产物及来源快照检查；productionStoryboardRoot 统一按真实成员任务匹配唯一制作归属，productionVideoBlockReason 供画布按钮与 Host 分镜交付共用，保留封板、真实产物、时长复核和来源变化门槛；productionExecution 明确区分已授权、待授权、可运行、恢复和装配任务，按当前视频依赖而非所有图片优先排程，payment_required=false 不能当成没有授权；productionResultUnknown 区分未知结果与明确失败，reconcile_job_ids 不进入自动恢复或新费用批准；productionPlanEntries 将真实制作状态投影为固定三阶段 Plan（带制作ID与阶段metadata），不另存一套临时进度；TextCanvasNode.production 随画布持久保存，专用 canvas_production 在 Agent 侧允许 initialize（不带目标）/read/recommend_duration/prepare_confirmation/plan/repair_video_strategy/write/repair_timing/review_timing/run/fail；真实用户确认仍只由可信UI的answer_confirmation落盘，Agent不能直接批准。生成输入的 image.referenceNodeId 表示单张真实图生图参考，不能冒充多参考支持；持久请求、费用批准与成功产物绑定，不随文稿复制继承。

片段卡片控制验收与续作：`CanvasProduction.selectedVideoJobId`记录用户当前选段，`productionActiveChain`与`productionDependencyIds`仅限制本次处理范围，不强制按镜序生成；纯镜序视频依赖不阻塞新请求，真实素材依赖仍必须满足。`productionBlockingContinuityIssues`只保留输入/模式/引用等技术错误，衔接与同源问题通过`continuity_warnings`提示。生成单段不要求整片封板/预算复核，原任务始终可恢复；装配仍验证全部视频和镜头覆盖。

可信UI通过 `accept_segment` 保存实际视频验收和真实剪辑尾帧，`reject_segment`保存退回修改，另点 `continue_segment` 才保存前段 `nextSegmentRequested`，末段 `preview_film` 直接装配工程；Agent不能调用这些动作。productionExecution 在前段验收但未点击续作时返回 `next_video_job_id`，不暴露未来图片/视频的新授权、运行或验收。修改视频后原确认失效，重验时清除续作标记；不迁移历史数据。

`production-start.ts` 定义逐段起始方式 startChoice（new_image/previous_tail/text/paused），仅由可信UI回答 segment_start 保存，不能经Agent的plan伪写；缺选择、暂停或本段已重新签发且尚未回答segment_start时不返回新run任务，未决原供应商任务仍可查询。选项列出具体任务与参数时选择同时授权所列本段生成，不替代结果验收；改选仅影响本段未提交计划，旧素材保留，变更请求撤销旧授权；退出计划但已有请求/产物的图片用retired保留，不再阻塞完成或请求重生成，原任务查询仍可用。新修订图片可以显式引用被拒绝原图进行图生图，但视频仍必须等待新版图片验收。无首帧模式仅在模型和已确认画幅/时长等参数支持、且为片头/换场/时间省略时提供；连续动作仍须实际尾帧或其派生首帧。

`production-revision.ts` 定义任意片段的明确范围、首尾来源、受支持配置与实际入点绑定；`CanvasProduction.revisions` 保存完整旧任务图、请求和取帧源，当前视频以新node/segmentGroupId分离版本，revisionSettings只来自可信方案，不更改全局旧设置。严格解析修订与最多两侧真实入点；帧相等比较字段值而非JSON属性顺序。普通Agent plan不能注入修订ID/配置或用旧采用授权新素材；已确认目标的首尾、模式/时长和成员归属保持锁定。当前工作图未封口不阻止原请求恢复，历史节点仍可解析到原root。`productionOriginalFirstFrame` 为Host与预览共用的原首帧解析：已提交段按完整submitted参考路径与primary位置绑定原文件，未提交已授权段按referenceSources绑定；只有未绑定的计划才解析当前符号引用。原文件不在画布就拒绝，不沿tailOfJobId漂移到前段新版或将替换图当原图。

`production-confirmation.ts`：Host签发的原生问答契约、严格题干/选项匹配、明确秒/分钟解析与目录费用估算；confirmation绑定来源、版本和实际内容。videoSettings保存用户确认的模式、模型、比例、分辨率及声音，未知能力不得猜；endFrameControl只记录真实选择的首尾帧终点控制例外，Agent传video_mode不等于用户授权。未提交视频模式与确认值不同产生production_video_mode_mismatch，阻断清单封口/新生成并引导内部修订，已接单请求仍按原输入恢复；角色图 reviewedSource/rejectedSource绑定具体文件，未确认或拒绝阻止依赖视频，换图旧确认失效。image_review的generationJobIds限定合并授权的视频任务，“只采用，暂不生成”以generationPaused持久暂停；video_review旧问答已删除。唯一合法参数无需用户确认，其余原生问答保存失败不能返回成功或放行Agent，取消不是授权。

`production-continuity.ts` 定义视频任务的 sceneId、前序任务、边界类型、可见起终状态及入出镜交接；默认每段新视频必须实际首帧；用户通过segment_start明确选择、且模型支持及剧情允许的text模式例外，不能由Agent擅自切换文生视频，同场首帧须经图生图共享真实图像祖先。同场连续边界按实体比较前镜终点/后镜起点，换机位不改身份、豆种、布局或动作进度。productionMediaPrompt 同时供费用展示与实际发送使用，将前段交出信息、本段脚本、状态、交接及 members 实际剪辑出点编入视频请求；前段交接在实片验收后生效，不以计划冒充实际观测，不重演已完成动作/对白、不倒退或抢演后段。前段文生视频没有计划首帧时，仍以tailOfJobId建立同场图像祖先，允许实片尾帧直接/派生续接，不放行独立无依据新图。boundary=action必须用前段tailOfJobId或其图生图派生首帧；已验收且实际文件仍匹配的真实尾帧nodeId亦认可，仅继承前段首帧则production_actual_tail_required阻断新计费，不把正常换机位、时间省略或换场强行续成同构图；首帧只编入起点，尾帧只编入终点，不把收尾留在工程丢弃的余段。完整视频正文限2000字符，超限阻断而非截断。execution.continuity_issues 给出明确缺口并阻断新计费，已接单原任务仍按原请求恢复，不强制重生成。角色、场景与首帧图片均绑定 reviewedSource/rejectedSource 确认，输入约束不等于实际视频连续性通过。

`production-duration.ts` 定义绑定完整来源/真实剧本正文的内容估时与推荐整片时长；时间线最晚结束点为内容预算，真实并行不重复相加，推荐值不得小于预算，notes保存依据，来源或完整剧本的叙事变化即失效。normalizeScriptTargetDuration仅规范唯一、独立的目标片长秒数元数据，用户已确认目标下更正此行不使内容估时或scriptSnapshot失效；对白、动作与分段预算仍严格绑定。recommend_duration不设置用户目标，来源初估仅内部规划，完整剧本保存并估时后才确认一次片长；有明确目标的旧记录不被假造建议或重复计费。内容预算大于目标时timing.issues阻断采用/新计费，建议本身不等于用户许可或实测。productionPacingWarnings仅提示连续3个短于3秒镜头的碎切风险，不设镜长硬下限、不自动合并或加时。

`production-timing.ts` 提供目标片长、唯一正文时长、逐项对白/动作/停顿/反应估时时间线与精确正文复核快照的共享校验；允许确可并行的事件重叠，禁止时间线越镜长；按事件区间并集检查完整镜长覆盖，头/中/尾空档以 production_shot_unbudgeted_time 报出具体区间及已覆盖毫秒，防止只加长秒数而未安排起势、动作或反应，并行动作相加不能掩盖空白。`targetDurationMs` 仅用户确认，旧无目标记录可读但不凭分镜合计补值；时长问题携带镜号、期望和实际毫秒，阻止完成确认、费用授权和新生成，组装按独立目标核验。复核只证明已记录审查，不等于实测表演可行。normalizeStoryboardDuration 只规范化与登记镜长相符的元数据，保留叙事正文；歧义/数值冲突拒绝，缺元数据仅补录登记值，不能更改原任务镜长。成片旧稿通过 repair_timing 原子补录并更新对应快照，不清空媒体任务、授权、submitted 或供应商任务 ID；只手动规范了等价格式时 advance 引导补录而非破坏性回退，实际内容/来源/素材变化仍阻断。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
