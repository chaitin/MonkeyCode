# packages/protocol/src/

`runtimeSetRequestLogging` 以必填布尔值切换本机当前账号的模型请求日志。`runtimeGetRequestLogging` 查询开关，传入 `sessionId` 时一并查询该会话的日志路径。

`configDisplaySet` 保留旧展示偏好 `tool_summaries`；`tool_use_summaries` 仅控制当前和后续会话的执行中进度摘要生成，默认关闭，执行后批次小结不再生成；修改后同步生成方法表。

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `member-resource-policy.ts`：校验六类资源的 write 和 share 枚举，Web 与移动设置共用。
- `desktop-locale.ts`：普通桌面构建开放十种语言。设备偏好、宿主菜单和扩展共用语言标签、自称、系统匹配与书写方向。中文按文种及地区匹配，忽略扩展及私用段。
- `client-theme.ts`：服务端皮肤 v1 的明暗色板类型和 JSON Schema；不读取偏好、不应用颜色。

- `browser-annotations.ts`：截图批注版本、稳定编号、归一化选区及消息预算的共享校验；可选目标只接收元素标签/角色、短名称、定位路径和附近文字，区域不能带元素字段；模型投影将 JSON 转义的不可信网页证据与用户意见分区，地址去掉登录信息、查询和片段，旧无目标记录保持原投影。

- `deliverables.ts`：独立交付事实、逐项结果、展示通知和回执；不向模型开放会话或轮次自报字段；dispatched 不表示内容已渲染。

- `message-quotes.ts`：MessageQuote 快照和单段/多段转换与校验；最多 16 段，正文合计上限 64000 Unicode 码点，编号上限 256 码点并拒绝控制字符；选段为规范化显示文字的 UTF-16 偏移。
- sessions 的草稿、队列及历史独立保存引用；单段沿用 quote，多段使用 quotes，禁止同时提供；update 的省略表示保留，quote: null 或 quotes: [] 表示全部移除；messages 可用 messageId 定位，不能保存旧 cursor。

知识库查询支持 all 权限范围；资源默认偏好保存 knowledge_base_ids，新会话继承，未配置时不启用；会话通过独立 knowledge_selection 覆盖，空数组清空。


- `knowledge-bases.ts`：列表区分正式知识库与首版占位行。首版授权快照可缺省版本。可选 avatar 草稿随元信息保存，限制 PNG/JPEG/WebP、256 KiB 和 512×512；省略保留，不支持 null 删除。可选 avatar_path 保留服务端图标版本；`_monkeyai/kb/image` 按账号和库 ID 取图；`_monkeyai/kb/assets/get` 按库 ID 和文件名读取正文图片，返回 data URL 与原始路径。有效权限分开内容写入与整库管理；授权快照带 ETag，文档修改、移动、删除及批量写入携带读取版本。权限缺省兼容旧服务端。目录节点包含父节点、类型和同级位置；缺省兼容平铺旧服务端。账号知识库、文档学习状态、分页、排序移动及批量逐项回执契约（单次最多 200 项）；内置连接器 ID 与文本导入预算由客户端共用。原件格式与正文可编辑性分别建模，正文上限 16 MiB，替换草稿的本地文件上限 1 MiB，提供 JPEG、PNG、WebP 原件的 MIME 映射，原件导入上限 100 MiB。 导入标题独立于原件名称，文档可单独改标题。

- `environments.ts`：账号云电脑规格、系统镜像、宿主、账务、运行时与幂等变更契约。按服务端单价做整小时定点估价，兼容旧版计费开关。支持旧版创建原参数恢复。列表与详情复用生命周期判断，宿主确认当前目标前显示操作进度。
- `goal.ts`：新目标默认 Token 预算与 null 恢复系统默认额度的语义、引擎目标快照、版本化控制和回执契约；持久版本在同一会话跨目标递增，不用流式事件序号排序。SessionGoalSummary 只保留状态、当前标记和持久版本。

- `video-audio.ts`：附加音轨上限 8；`videoAudioProjectTracks` 将原视频时间上的音轨与片段裁剪区间取交集，映射为工程中独立音频轨并保留音量/静音；调用方可为无标题音轨传入创建语言的默认名称。`design-canvas.ts` 的 `VideoAudioTrack` 同时保存视频挂载位置和音频素材入出点/可用时长；视频节点和历史版本非破坏性持久化，工程视频片段的同名字段仅作再次导入的源快照，不能重复播放。

- `production-video-review.ts`：校验视频复核快照，按分镜顺序推导素材区间与尾帧；输入变化使旧复核失效。

- `billing.ts`：实现 billing 的模块边界；入口 CreditAmount、BILLING_CATEGORIES、BILLING_MODES、CREDIT_ENTRY_TYPES。
- `browser.ts`：内置/扩展浏览器工具与桥接契约；URL 与工具校验默认限 HTTP(S)，仅内置宿主显式准入 file://，工作目录及 /tmp 边界由主进程逐请求校验，下载及外部扩展不放宽；browser_wait 摘要明确必填 condition 与各条件的 value 要求，超时不代替条件；browser_screenshot 无需元素快照，stale_ref 后只重试观察、不重放成功操作；统一参数校验、browser_research 必填 queries 数组且拒绝 query、browser_tabs 返回 id 到入参 tabId 的准确映射与无默认标签页约束、browser_download 必填 tabId/url 与文件名边界、browser_evaluate 必填 tabId/expression、真实页面来源与示例指引、内置/扩展浏览器下载说明、编码后 URL 的 65,536 字符上限、能力协商、消息分块与控制状态；browser_open_tab 默认沿用会话浏览器，可显式选择 builtin/external 或会话点名连接；browser_mentions 为界面只读查询；页面引用供现有 tabId 使用，不充当授权；browser_recover 可在新快照后省略 operationId，未知结果回执明确返回原 unknownOperationId；协议 4 支持密码与结构化表单、路径上传、组合键、脚本、分页正文及未知结果恢复；browser_tabs 发现当前会话全部内置页与弹窗，以共用 BROWSER_BUILTIN_CONNECTION_ID（builtin-browser）及 active 标识当前展示页，沿用快照与交互工具；BrowserHostStatus.builtinAvailable 独立报告内置能力，不冒充扩展连接或原生扩展注册；BrowserHostStatus.warnings 报告个别浏览器登记失败，其余浏览器仍视为已注册；Agent 不提供 visible 参数或面板可见性工具，客户端界面只由用户控制，面板关闭时持续后台执行。
- `capabilities.ts`：能力清单与生命周期协议；界面服务可显式声明远程只读，引擎服务不得同时声明。能力快照可携带公开服务的远程工具名。
- `design-canvas.ts`：媒体请求可指定结果标题与去背景质量不足时的复核标题。画布契约、工具清单与能力常量；Agent 的 canvas_export_pptx 是无参数、当前会话绑定的 workflow 导出动作，成功回执供流程自动推进，不开放任意输出路径；媒体工程用共用 MEDIA_PROJECT_BLEND_MODES / MediaProjectBlendMode 定义原版12种混合，片段级 blendMode 与 0–100 的 blendOpacity 支持视频、图片和文字，缺省普通/100且与变换透明度独立，音频不接受；媒体工程视频/图片的可选 chromaKey 保存启用、归一化 RGB、容差/柔边/溢色抑制（0–1），停用仍保留参数，不向音频或文字开放；视频片段的可选 `subtitles` 保存容器字幕的独立快照，沿用归一化位置、1080 高度基准字号和原片时间，跟随裁剪与变速；视频/图片片段 masks（最多MAX_MEDIA_PROJECT_MASKS=8）保存矩形/椭圆/多边形的源素材归一化点坐标、羽化0–100px、扩展±100px、不透明度0–1与反转，矩形/椭圆2点、多边形3–16点，不伪装手绘或轨道遮罩；CanvasExportUploadRequest / CanvasMediaImportSource 支持 MP4/WebM/WAV/MP3/M4A 分块写入凭证与 dataUrl 上传，purpose=import 保留本地 30 MiB 限额，工程导出使用 MAX_CANVAS_EXPORT_BYTES 的独立预算，CANVAS_EXPORT_CHUNK_BYTES 约束每块大小，CANVAS_UPLOAD_ID_HEADER / CANVAS_UPLOAD_OFFSET_HEADER 为界面二进制块传递凭证与偏移，会话沿用 CAPABILITY_SESSION_HEADER，文件内容不进入 MCP JSON；CanvasExtractedMediaImport 用一次请求原子提交分离的音视频；group 节点与公共 groupId 表示平级收纳分组，成员保留世界坐标与独立内容，不与图片 layerGroupId 混用；Agent 可创建 Markdown 文本白板，通过 canvas_group_story_assets 按真实来源文本与类别原子收纳独立分镜/参考图、保留已有其他分组，并通过 canvas_compose_media_project 按真实节点和素材区间创建可编辑视频工程（含静帧动态分镜预览），不修改原素材或宣称已导出；新建文稿/媒体/工程及收纳工具可用 placement_node_id 指定当前触发文稿附近的空位，它不改动 source_node_id 的真实来源，不与替换媒体用的 anchor_node_id 混用；文本支持创作阶段、来源节点/正文快照和 Host 维护的最近 10 个历史版本，旧无格式文本保持纯文本；视频节点的 titleSource 区分提示词自动命名与手动名称；视频水印支持可选九宫格 position（缺省居中，锚点为对应九分区域左上角），视频节点/历史支持非破坏性调色参数、3D LUT 和轻量字幕（归一化中心位置、1080 高度基准字号、原片时间）；CanvasGenerationInput 区分图片/视频，结构化携带画布输入框选定的参数；视频参考区分图片/音频/视频及首尾帧角色，视频参考项可携带 start_seconds/require_audio（非负有限秒数/布尔，省略使用默认值），可选 seed 在请求、节点和历史中保留（0 是合法种子），界面专用 canvas_generate_media/canvas_resume_media 不向 Agent 暴露，生成工具的可选 retry 标志区分取回上一请求与主动新生成；CanvasGetResponse 可携带持久化 CanvasGenerationTask，区分可恢复任务和终态/提交中断；界面更新 HTML 容器属性的 CanvasHtmlUpdateRequest 必须携带读取时的原始正文 expectedContent，服务端据此拒绝覆盖编辑期间被外部改写的文件。 图片能力增加 design_features 与可选 features；任务投影可携带原图路径与后处理阻塞原因。
- 海报沿用独立 image 底图与 `HtmlCanvasNode.passThrough=true` 的透明文字层，不提供纯文字海报模式；创建、提交和通用补丁均不新增绕过分层的模式参数。文字旋转等技巧保留在 HTML/CSS 内容，不转成整张海报图片。
- `config-reads.ts`：配置回执、资源查询白名单与读取协商；校验最低视图修订，变更结果与显示同步分开。
- `resource-reviews.ts`：校验分页作者清单；区分正式资源和审核中的修订。分别解析有效授权和逐对象的 pending_shares。旧服务端从该资源的历史明细回退。 编辑投影仅覆盖可编辑字段；脱敏地址留空。EditVersion 区分正式 ETag 与首版审核单。 readEditReview 提取当前详情的审核意见；知识库分享快照保留接收方的直接权限。
- `resource-writes.ts`：文本资源写入能力、方法与小回执校验；限制正文预算，排除连接器凭据。待审回执按资源 ID 和审核 ID 校验。
- `design.ts`：实现 design 的模块边界；入口 DESIGN_TYPES、DesignType、DesignTaskPhase、DesignResourceRef。设计资源来源有 respub（带 token 的云端 hub）、monkeyai（服务端快照）与 ohmyinspire（拿不到 hub 凭据时改走的匿名公开目录）；`DEFAULT_DESIGN_RESPUB_BASE_URL` 与 `DEFAULT_DESIGN_OHMYINSPIRE_BASE_URL` 都是内置常量，CSP 与客户端共用；匿名源没有快照端点，`DesignResourceSnapshot.assetSnapshotId` 保存上游 `asset_snapshot_id` 作为 ref.version。
- `devices.ts`：设备身份、窗口目标和文件引用的类型、校验及 JSON Schema；缓存键包含服务端、账号和安装作用域。
- `directories.ts`：会话创建前的目录分页、单层创建及回执校验；canCreate 独立于浏览能力，兼容旧运行时。目标身份完整，控制端不转换平台路径。
- `device-directory.ts`：设备目录、别名校验与目标票据的宿主契约；别名最多 128 UTF-8 字节，拒绝空白与控制字符；目录保留设备状态、协议兼容和相对有效期。runtimeVersion 可缺省。
- `device-tunnel.ts`：设备证明消息与 Schema；协议版本数组有界且升序，签名覆盖能力声明并固定用途与字符串转义。
- `engine-catalog.ts`：内置引擎 internal/provider/models.json 的桌面副本，由 scripts/engine-models.mjs 随引擎一起同步。
- `engine-models.json`：随锁定引擎生成的模型能力表；源码版本、容量、图像支持与思考档位和 Go runtime 同步。
- `errors.ts`：跨进程错误码，包含网页批注的页面遮挡、目标失效与保存忙碌；fileReadTimeout 区分卡住的文件读取；pptxValidationStale 表示保存前产物已不同于校验快照；runtimeDownloadFailed、runtimeDownloadInvalid、runtimeReleaseChanged 分别表示安装包下载失败、内容与签名清单不符、确认时发行已变化。certificateUntrusted 区分证书校验失败与普通网络错误。 安全存储不可用按系统、Linux 和 WSL 返回稳定原因码，供桌面渲染层解释。 登录子进程失败携带登录专用前缀，宿主和窗口共用。 invalidUpdateSource 表示更新源地址无效，宿主不回传原地址。
- `feedback.ts`：用户反馈：取值与上限和服务端 POST /api/v1/feedback 一致。客户端先按同样的规则拦下。
- `html-artifact.ts`：共享原始 HTML 字节预算（2 MiB 减 16 KiB 预览加工预留）与工具超限指引；界面和截图共用基于 parse5 节点与源码位置的图片引用处理，仅改写真实图片属性、模板内容及 CSS；忽略注释、脚本和 CSS 示例字符串，不重排文档且正确转义属性；引用图片失败时返回错误类型、素材路径、原因码和原始异常，大图可回退受保护本机 /files/ 链接，CSP 图片来源限定该路径（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。 桌面与浏览器共用知识库单文件 HTML 的内嵌资源策略。 knowledgeHtmlPolicy 禁止正文设置基准地址，按显式授权开放内嵌脚本。
- `files.ts`：文件链接、用途和消费边界校验；签发链接校验 origin、设备、会话、路径和用途后，统一归一到可信 httpBase 的 files/；保留服务器路径前缀，返回链接不含 ticket。
- `index.ts`：各客户端共享的协议入口；协议公共导出。导出 SessionGoalSummary。
- `interactions.ts`：交互正文与投递校验；答案按 Go JSON 转义规则计量，限制提交字节。
- `mcp.ts`：实现 mcp 的模块边界；入口 MaskedMcpKeys、LocalMcpServer、LocalMcpTestFailure、LocalMcpTestTool。本机 MCP 配置包含显式 tls_insecure_skip_verify 与凭据遮蔽标记。
- `methods.ts`：图片请求可用 expectedPath 指明期望目录版本。默认资源单项写入使用 DefaultResourceChange，知识库按 ID 增减。计划支持按源修订复制附件，通知标明是否发起写入及是否需要刷新会话列表。客户端和 runtime 方法契约的唯一来源；ACP 方法表及导出描述，设备改名与移除携带完整的服务端、账号和设备身份；包含容器提示词的独立标题生成，contentOnly 可选布尔字段请求返回独立摘要标题。媒体模型设置接受配置观察版本。默认凭证经独立方法写入，仅传连接器和凭证标识。session/workspace 可返回活动轮次已消费消息的 inputSelection；空引用与无活动轮次分别用空数组和省略字段表达。 配置同步可指定模型或一种托管资源。目录写入可通过 _meta.catalogRefresh 约定回执时机。知识库账号方法区分原件读取与模型、上传、转换和结果查询。 账号知识库进度查询按库和上传键返回发送字节。 包含本人资源与指定资源分享审核的只读方法。
- `model-capabilities.ts`：实现 model-capabilities 的模块边界；入口 catalogCapabilities。
- `model-gateway.ts`：网关调用标识。服务端目录的 model 经历过“等于资源 id”“等于上游型号”“上游型号@资源 id”三种取值。
- `models.ts`：桌面与手机共用新建对话模型容量默认值和接入地址解析。发现、试调用与写入使用校验后的 HTTP(S) 地址。模型目录用于调用，UserModel 用于编辑；个人输入区分对话与图片/视频配置，不向媒体强加 Token 能力，model 和 model_id 的语义不同。 配置同步可选标记 connectionError 供工作台展示恢复入口。 两端共用档位校验规则。新建默认选中 low、medium、high、xhigh，默认强度为 medium。
- `video-parameters.ts`：视频平台上限与大小写分辨率、条件匹配、模式/型号约束交集及参数类型校验，由设置、画布和媒体网关共用。
- `projects.ts`：实现 projects 的模块边界；入口 PROJECT_SORTS、ProjectSort、DEFAULT_PROJECT_SORT、isProjectSort。
- `reporting.ts`：前端只读统计状态；不包含报告正文或凭据；ReportingStatus 类型。
- `remote-service.ts`：本机远程开关、生命周期与授时诊断。区分当前故障、后台重试与服务端撤销待恢复状态。
- `operations.ts`：持久操作、队列回执和互斥的准备/执行取消目标；参数摘要由执行端计算。
- `uploads.ts`：既有槽位、用途与文件引用契约；聊天 64 MiB、设计导入 30 MiB、设计导出 16 GiB，块上限 1 MiB；缺省用途兼容旧记录。
- `resource-ownership.ts`：共享资源分类、展示归属与分组；本机来源优先归个人，服务端按所有者区分团队、本人和他人分享。调用方先筛选需要展示的资源，再计算分类。
- `resources.ts`：资源、授权、凭证与导入契约；ShareableResourceType 以 kb 表示整库共享，用户和分组授权分别保留，根组表示全部成员。含专家 ZIP 预检摘要、依赖清单和个人资源导入的部分成功结果。预检可带角色设定正文（过长时由 runtime 截断并标记）与头像 data URL，头像完成校验后用于预览，并随专家正文导入保存。个人连接器写入与详情共享可选布尔字段 skip_tls_verify。AgentConnector 带可选 slug，只用于展示名被翻译时补出原始标识。 专家导入声明逐项进度、依赖复用和可继续状态。区分正式资源、审核单及逐项分享状态。 专家 ZIP 请求可声明 `reuseOnly`，预览通过 `dependencyCheck` 确认已核对受限依赖。
- `runtime-endpoint.ts`：运行时地址与子协议；远程 ACP 请求按 JSON-RPC 信封的 UTF-8 大小限制为 1 MiB；端点另携带中转能力写入版本及票据权限，与 Go 入口一致。
- `terminal.ts`：终端能力、会话内槽位生命周期与独立 WebSocket 帧；槽位 0–7、默认 0，列表允许同会话不同槽位；固定解析配置、2000 行滚动历史、尺寸与字节预算。
- `runtime-resources.ts`：资源偏好、工具筛选、连接器服务键与会话快照；配置版本随观察到的资源选择返回。
- `sessions.ts`：会话、消息、队列和工作区契约；`session/update` 的 `_meta.fileChanges` 仅携带本次成功工具操作的文件条目，客户端按路径及 messageId 合并，历史与状态仍提供完整文件清单；可选 taskSubjects 保存全会话任务 ID 与真实名称映射，历史与状态同步且不随消息分页裁剪，超大映射支持状态详情补读；history_notice 为独立的非阻塞历史兼容提醒，保存原文且不作为模型正文或错误；ErrorPart.rawError 可选，独立保留原始报错供详情和复制，兼容旧运行时；压缩记录携带可选展示状态（含跳过），缺省仍表示成功；成功记录保留用量、触发阈值、目标及达标结果；聊天文件引用按批次返回状态、规范路径、类型与远程设备引用。队列与历史修订通知不携带正文，准备步骤只出现在不落盘的队列快照里，远程文件携带完整设备引用。媒体选择随会话配置版本进入历史和状态通知。助手消息带起止时间，状态通知在轮次收尾时按 id 补发用时；SessionTask.userStops 保存已确认的手动停止时间，客户端据此展示分隔提示，不从 stopped 状态猜测操作者。状态通知通过可选 goalSummary 向未订阅正文的窗口同步目标状态，null 表示没有目标。
- `text.ts`：跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定）。TS 与 Go 内核都按这里的定义做。
- `thinking.ts`：从原生协议确定能否关闭，解析目录推荐档与原生默认值，保留目录外的显式选择。
- `video-sequence.ts`：视频图片序列转 GIF 的画幅与裁剪计算；节点未设 sequenceCanvas 时按长边上限 800 归一并居中，cover 先按画幅比例裁剪再缩放，避免极宽/极高素材放大出巨型中间位图。

`CanvasActivityNotification` / `DESIGN_CANVAS_ACTIVITY` 提供按会话、带单调 revision 的节点任务快照，区分 generating/processing；`CanvasGetResponse.activity` 用于首次加载及重连恢复。临时运行保护不复用持久 `node.locked`，不等同于会话运行。Agent 媒体工具使用显式 `anchor_node_id` 关联目标，不从当前选区推断。

`production.ts` 保留 CanvasProduction 历史类型、严格解析、真实产物、来源快照和分镜文稿状态。工作台可按语言呈现分镜制作方案的前置条件。productionExecution、productionActiveChain 等逐段调度投影已移除。生产工具只负责分镜与按组绑定的方案文稿，旧媒体请求仅 read / resume_task(node_id)，没有新生成、批准、选段或修订动作。历史设置、确认、版本、输入与真实验收记录保持可读，不迁移数据。


片段卡片不提供验收与续作；原任务恢复只查询已保存完整输入对应的供应商任务，不制造采用或尾帧，不改变当前其他版本。

`production-start.ts`、`production-revision.ts`、`production-confirmation.ts`、`production-continuity.ts` 保留历史格式解析与静态数据校验，不再驱动新生成。桌面展示与执行端共用原始分镜题干和有序选项模板。可信 UI 只保存 storyboard 操作的 duration / script_review 回答，旧媒体问题不能授权或重新提交。




`production-duration.ts` 定义绑定完整来源/真实剧本正文的内容估时与推荐整片时长；时间线最晚结束点为内容预算，真实并行不重复相加，推荐值不得小于预算，notes保存依据，来源或完整剧本的叙事变化即失效。normalizeScriptTargetDuration仅规范唯一、独立的目标片长秒数元数据，用户已确认目标下更正此行不使内容估时或scriptSnapshot失效；对白、动作与分段预算仍严格绑定。recommend_duration不设置用户目标，来源初估仅内部规划，完整剧本保存并估时后才确认一次片长；有明确目标的旧记录不被假造建议或重复计费。内容预算大于目标时timing.issues阻断采用/新计费，建议本身不等于用户许可或实测。productionPacingWarnings仅提示连续3个短于3秒镜头的碎切风险，不设镜长硬下限、不自动合并或加时。

`production-timing.ts` 提供目标片长、唯一正文时长、逐项对白/动作/停顿/反应估时时间线与精确正文复核快照的共享校验；允许确可并行的事件重叠，禁止时间线越镜长；按事件区间并集检查完整镜长覆盖，头/中/尾空档以 production_shot_unbudgeted_time 报出具体区间及已覆盖毫秒，防止只加长秒数而未安排起势、动作或反应，并行动作相加不能掩盖空白。`targetDurationMs` 仅用户确认，旧无目标记录可读但不凭分镜合计补值；时长问题携带镜号、期望和实际毫秒，阻止完成确认、费用授权和新生成，组装按独立目标核验。复核只证明已记录审查，不等于实测表演可行。normalizeStoryboardDuration 只规范化与登记镜长相符的元数据，保留叙事正文；歧义/数值冲突拒绝，缺元数据仅补录登记值，不能更改原任务镜长。历史视频估时与输入快照只读保留，原任务恢复不补录或改写旧输入，不恢复 repair_timing / advance 动作。

`resources.ts` 的个人专家写入允许可选 avatar：PNG/JPEG/WebP data URL，最多 256 KiB、512×512；省略保留，null 删除。所有者详情以 avatar_path 返回读取地址，私有存储键不进入协议。ResourceSupport.expertAvatar=1 表示 runtime 支持头像保存，expertImportAvatar=1 表示支持本机 ZIP 头像导入；ExpertImportPreview.avatar 与导入图片一致。ResourceImage 是专家、连接器和知识库图标的共用回执；path 是实际读取路径，旧 runtime 可缺省，客户端不得按预期路径缓存。

- `image-processing.ts`：纯图片状态、执行端和错误信封；严格解包 UI/Agent 返回值，不加载原生模块。

- `capability-policy.ts`：逐工具远程授权、读写方式和修订空间；同步解析器与 JSON Schema，内部命令服务须同一注册者。
- `capability-writes.ts`：持久能力命令方法、20 MiB 正文与 64 MiB 待确认预算、小回执身份校验。
- `design-remote.ts`：设计工具唯一权限分类；声明画布/设计状态修订、私有命令服务及二进制上传。

会话状态通知的 taskSummary 区分命令与子代理。旧运行时可省略 processesRunning。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
