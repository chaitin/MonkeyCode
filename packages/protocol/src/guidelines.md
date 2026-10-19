# packages/protocol/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `billing.ts`：实现 billing 的模块边界；入口 CreditAmount、BILLING_CATEGORIES、BILLING_MODES、CREDIT_ENTRY_TYPES。
- `browser.ts`：浏览器工具与桥接契约；统一参数校验、能力协商、消息分块与控制状态；Agent 搜索/读取不提供 visible 参数或面板可见性工具，客户端界面只由用户控制，面板关闭时持续后台执行。
- `capabilities.ts`：能力清单与生命周期协议；界面服务可显式声明远程只读，引擎服务不得同时声明。
- `design-canvas.ts`：画布契约、工具清单与能力常量；工程自产媒体的 CanvasExportUploadRequest / CanvasMediaImportSource 区分分块写入凭证与外部 dataUrl 上传，CANVAS_EXPORT_CHUNK_BYTES / MAX_CANVAS_EXPORT_BYTES 共用传输预算；group 节点与公共 groupId 表示平级收纳分组，成员保留世界坐标与独立内容，不与图片 layerGroupId 混用；Agent 可创建 Markdown 文本白板；文本支持创作阶段、来源节点/正文快照和 Host 维护的最近 10 个历史版本，旧无格式文本保持纯文本；视频节点的 titleSource 区分提示词自动命名与手动名称；视频水印支持可选九宫格 position（缺省居中，锚点为对应九分区域左上角），视频节点/历史支持非破坏性调色参数、3D LUT 和轻量字幕（归一化中心位置、1080 高度基准字号、原片时间）；CanvasGenerationInput 区分图片/视频，结构化携带画布输入框选定的参数，界面专用 canvas_generate_media/canvas_resume_media 不向 Agent 暴露，生成工具的可选 retry 标志区分取回上一请求与主动新生成；CanvasGetResponse 可携带持久化 CanvasGenerationTask，区分可恢复任务和终态/提交中断；界面更新 HTML 容器属性的 CanvasHtmlUpdateRequest 必须携带读取时的原始正文 expectedContent，服务端据此拒绝覆盖编辑期间被外部改写的文件。
- `config-reads.ts`：配置回执、资源查询白名单与读取协商；校验最低视图修订，变更结果与显示同步分开。
- `resource-writes.ts`：文本资源写入能力、方法与小回执校验；限制正文预算，排除连接器凭据。
- `design.ts`：实现 design 的模块边界；入口 DESIGN_TYPES、DesignType、DesignTaskPhase、DesignResourceRef。
- `devices.ts`：设备身份、窗口目标和文件引用的类型、校验及 JSON Schema；缓存键包含服务端、账号和安装作用域。
- `directories.ts`：会话创建前的目录请求与分页校验；目标身份完整，控制端不转换平台路径。
- `device-directory.ts`：设备目录与目标票据的宿主类型，保留设备状态、协议兼容和相对有效期。
- `device-tunnel.ts`：设备证明消息与 Schema；协议版本数组有界且升序，签名覆盖能力声明并固定用途与字符串转义。
- `engine-catalog.ts`：内置引擎 internal/provider/models.json 的桌面副本，由 scripts/engine-models.mjs 随引擎一起同步。
- `engine-models.json`：随锁定引擎生成的模型能力表；源码版本、容量、图像支持与思考档位和 Go runtime 同步。
- `errors.ts`：跨进程边界的错误码，只有一处定义。
- `feedback.ts`：用户反馈：取值与上限和服务端 POST /api/v1/feedback 一致。客户端先按同样的规则拦下。
- `html-artifact.ts`：共享原始 HTML 字节预算（2 MiB 减 16 KiB 预览加工预留）与工具超限指引；界面和截图共用基于 parse5 节点与源码位置的图片引用处理，仅改写真实图片属性、模板内容及 CSS；忽略注释、脚本和 CSS 示例字符串，不重排文档且正确转义属性；缺失资源显式失败，大图可回退受保护本机 /files/ 链接，CSP 图片来源限定该路径（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。
- `files.ts`：文件链接、用途、能力与消费边界校验；核对可信 HTTP/HTTPS origin、设备、会话、路径和用途，有效期按剩余寿命消费。
- `index.ts`：各客户端共享的协议入口；协议公共导出。
- `interactions.ts`：交互正文与投递校验；答案按 Go JSON 转义规则计量，限制提交字节。
- `mcp.ts`：实现 mcp 的模块边界；入口 MaskedMcpKeys、LocalMcpServer、LocalMcpTestFailure、LocalMcpTestTool。
- `methods.ts`：客户端和 runtime 方法契约的唯一来源；ACP 方法表及导出描述，包含容器提示词的独立标题生成，contentOnly 可选布尔字段请求返回独立摘要标题。媒体模型设置接受配置观察版本。
- `model-capabilities.ts`：实现 model-capabilities 的模块边界；入口 catalogCapabilities。
- `model-gateway.ts`：网关调用标识。服务端目录的 model 经历过“等于资源 id”“等于上游型号”“上游型号@资源 id”三种取值。
- `models.ts`：模型目录用于调用，UserModel 用于编辑；model 和 model_id 的语义不同。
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
- `sessions.ts`：会话、消息、队列和工作区契约；队列与历史修订通知不携带正文，远程文件携带完整设备引用。媒体选择随会话配置版本进入历史和状态通知。助手消息带起止时间，状态通知在轮次收尾时按 id 补发用时。
- `text.ts`：跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定）。TS 与 Go 内核都按这里的定义做。
- `thinking.ts`：实现 thinking 的模块边界；入口 ThinkingCapabilities、thinkingCapabilities、thinkingPreference。
- `video-sequence.ts`：视频图片序列转 GIF 的画幅与裁剪计算；节点未设 sequenceCanvas 时按长边上限 800 归一并居中，cover 先按画幅比例裁剪再缩放，避免极宽/极高素材放大出巨型中间位图。

`CanvasActivityNotification` / `DESIGN_CANVAS_ACTIVITY` 提供按会话、带单调 revision 的节点任务快照，区分 generating/processing；`CanvasGetResponse.activity` 用于首次加载及重连恢复。临时运行保护不复用持久 `node.locked`，不等同于会话运行。Agent 媒体工具使用显式 `anchor_node_id` 关联目标，不从当前选区推断。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
