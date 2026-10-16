# packages/protocol/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `billing.ts`：实现 billing 的模块边界；入口 CreditAmount、BILLING_CATEGORIES、BILLING_MODES、CREDIT_ENTRY_TYPES。
- `browser.ts`：浏览器工具与桥接契约；统一参数校验、能力协商、消息分块与控制状态；Agent 搜索/读取不提供 visible 参数或面板可见性工具，客户端界面只由用户控制，面板关闭时持续后台执行。
- `capabilities.ts`：能力协议（docs/RUNTIME-ARCHITECTURE.md 第 4 节）：能力就是一组 MCP 服务加一份清单。
- `design-canvas.ts`：画布契约、工具清单与能力常量；工程自产媒体的 CanvasExportUploadRequest / CanvasMediaImportSource 区分分块写入凭证与外部 dataUrl 上传，CANVAS_EXPORT_CHUNK_BYTES / MAX_CANVAS_EXPORT_BYTES 共用传输预算；group 节点与公共 groupId 表示平级收纳分组，成员保留世界坐标与独立内容，不与图片 layerGroupId 混用；Agent 可创建 Markdown 文本白板；文本支持创作阶段、来源节点/正文快照和 Host 维护的最近 10 个历史版本，旧无格式文本保持纯文本；视频节点的 titleSource 区分提示词自动命名与手动名称；视频水印支持可选九宫格 position（缺省居中，锚点为对应九分区域左上角），视频节点/历史支持非破坏性调色参数、3D LUT 和轻量字幕（归一化中心位置、1080 高度基准字号、原片时间）；CanvasGenerationInput 区分图片/视频，结构化携带画布输入框选定的参数，界面专用 canvas_generate_media/canvas_resume_media 不向 Agent 暴露，生成工具的可选 retry 标志区分取回上一请求与主动新生成；CanvasGetResponse 可携带持久化 CanvasGenerationTask，区分可恢复任务和终态/提交中断；界面更新 HTML 容器属性的 CanvasHtmlUpdateRequest 必须携带读取时的原始正文 expectedContent，服务端据此拒绝覆盖编辑期间被外部改写的文件。
- `design.ts`：实现 design 的模块边界；入口 DESIGN_TYPES、DesignType、DesignTaskPhase、DesignResourceRef。
- `engine-catalog.ts`：内置引擎 internal/provider/models.json 的桌面副本，由 scripts/engine-models.mjs 随引擎一起同步。
- `engine-models.json`：随锁定引擎生成的模型能力表；源码版本、容量、图像支持与思考档位和 Go runtime 同步。
- `errors.ts`：跨进程边界的错误码，只有一处定义。
- `feedback.ts`：用户反馈：取值与上限和服务端 POST /api/v1/feedback 一致。客户端先按同样的规则拦下。
- `html-artifact.ts`：共享原始 HTML 字节预算（2 MiB 减 16 KiB 预览加工预留）与工具超限指引；界面和截图共用基于 parse5 节点与源码位置的图片引用处理，仅改写真实图片属性、模板内容及 CSS；忽略注释、脚本和 CSS 示例字符串，不重排文档且正确转义属性；缺失资源显式失败，大图可回退受保护本机 /files/ 链接，CSP 图片来源限定该路径（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。
- `index.ts`：各客户端共享的协议入口；协议公共导出。
- `mcp.ts`：实现 mcp 的模块边界；入口 MaskedMcpKeys、LocalMcpServer、LocalMcpTestFailure、LocalMcpTestTool。
- `methods.ts`：客户端和 runtime 方法契约的唯一来源；ACP 方法表及导出描述，包含容器提示词的独立标题生成，contentOnly 可选布尔字段请求返回独立摘要标题。
- `model-capabilities.ts`：实现 model-capabilities 的模块边界；入口 catalogCapabilities。
- `model-gateway.ts`：网关调用标识。服务端目录的 model 经历过“等于资源 id”“等于上游型号”“上游型号@资源 id”三种取值。
- `models.ts`：模型目录用于调用，UserModel 用于编辑；model 和 model_id 的语义不同。
- `projects.ts`：实现 projects 的模块边界；入口 PROJECT_SORTS、ProjectSort、DEFAULT_PROJECT_SORT、isProjectSort。
- `reporting.ts`：前端只读统计状态；不包含报告正文或凭据；ReportingStatus 类型。
- `resource-ownership.ts`：实现 resource-ownership 的模块边界；入口 RESOURCE_CATEGORIES、resourceCategory、resourcePresentation、groupResources。
- `resources.ts`：实现 resources 的模块边界；入口 ResourceCategory、ResourceOrigin、ShareableResourceType、GroupSummary。
- `runtime-endpoint.ts`：运行时本机 HTTP 面的连接约定，客户端（页面、main、能力进程、契约套件）共用一处定义；服务端是 Go 内核的 internal/httpserver。
- `runtime-resources.ts`：实现 runtime-resources 的模块边界；入口 ToolFilter、isInfrastructureTool、migrateToolFilter、ConnectorProviderRef、connectorServerKey（连接器在资源选择里的服务键）。
- `sessions.ts`：实现 sessions 的模块边界；入口 NewSessionOptions、SessionPermissionMode、SessionStatus、ToolStatus。
- `text.ts`：跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定）。TS 与 Go 内核都按这里的定义做。
- `thinking.ts`：实现 thinking 的模块边界；入口 ThinkingCapabilities、thinkingCapabilities、thinkingPreference。
- `video-sequence.ts`：视频图片序列转 GIF 的画幅与裁剪计算；节点未设 sequenceCanvas 时按长边上限 800 归一并居中，cover 先按画幅比例裁剪再缩放，避免极宽/极高素材放大出巨型中间位图。

`CanvasActivityNotification` / `DESIGN_CANVAS_ACTIVITY` 提供按会话、带单调 revision 的节点任务快照，区分 generating/processing；`CanvasGetResponse.activity` 用于首次加载及重连恢复。临时运行保护不复用持久 `node.locked`，不等同于会话运行。Agent 媒体工具使用显式 `anchor_node_id` 关联目标，不从当前选区推断。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
