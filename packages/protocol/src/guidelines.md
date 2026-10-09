# packages/protocol/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `billing.ts`：实现 billing 的模块边界；入口 CreditAmount、BILLING_CATEGORIES、BILLING_MODES、CREDIT_ENTRY_TYPES。
- `browser.ts`：实现 browser 的模块边界；入口 BROWSER_PROTOCOL_VERSION、BROWSER_MCP_NAME、BROWSER_UI_MCP_NAME、BROWSER_UI_CHANGED。
- `capabilities.ts`：能力协议（docs/RUNTIME-ARCHITECTURE.md 第 4 节）：能力就是一组 MCP 服务加一份清单。
- `design-canvas.ts`：实现 design-canvas 的模块边界；入口 DESIGN_CANVAS_SCHEMA_VERSION、DESIGN_CANVAS_TOOLS、DESIGN_CAPABILITY_ID、DESIGN_CANVAS_MCP_NAME。
- `design.ts`：实现 design 的模块边界；入口 DESIGN_TYPES、DesignType、DesignTaskPhase、DesignResourceRef。
- `engine-catalog.ts`：内置引擎 internal/provider/models.json 的桌面副本，由 scripts/engine-models.mjs 随引擎一起同步。
- `engine-models.json`：本目录的配置或资源文件。
- `errors.ts`：跨进程边界的错误码，只有一处定义。
- `feedback.ts`：用户反馈：取值与上限和服务端 POST /api/v1/feedback 一致。客户端先按同样的规则拦下。
- `html-artifact.ts`：设计产物 HTML 的纯字符串处理：界面渲染与设计能力截图共用（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。
- `index.ts`：各客户端共享的协议入口；协议公共导出。
- `mcp.ts`：实现 mcp 的模块边界；入口 MaskedMcpKeys、LocalMcpServer、LocalMcpTestFailure、LocalMcpTestTool。
- `methods.ts`：客户端和 runtime 方法契约的唯一来源；ACP 方法表及导出描述。
- `model-capabilities.ts`：实现 model-capabilities 的模块边界；入口 catalogCapabilities。
- `model-gateway.ts`：网关调用标识。服务端目录的 model 经历过“等于资源 id”“等于上游型号”“上游型号@资源 id”三种取值。
- `models.ts`：模型目录用于调用，UserModel 用于编辑；model 和 model_id 的语义不同。
- `projects.ts`：实现 projects 的模块边界；入口 PROJECT_SORTS、ProjectSort、DEFAULT_PROJECT_SORT、isProjectSort。
- `reporting.ts`：前端只读统计状态；不包含报告正文或凭据；ReportingStatus 类型。
- `resource-ownership.ts`：实现 resource-ownership 的模块边界；入口 RESOURCE_CATEGORIES、resourceCategory、resourcePresentation、groupResources。
- `resources.ts`：实现 resources 的模块边界；入口 ResourceCategory、ResourceOrigin、ShareableResourceType、GroupSummary。
- `runtime-endpoint.ts`：运行时本机 HTTP 面的连接约定，客户端（页面、main、能力进程、契约套件）共用一处定义；服务端是 Go 内核的 internal/httpserver。
- `runtime-resources.ts`：实现 runtime-resources 的模块边界；入口 ToolFilter、isInfrastructureTool、migrateToolFilter、ConnectorProviderRef。
- `sessions.ts`：实现 sessions 的模块边界；入口 NewSessionOptions、SessionPermissionMode、SessionStatus、ToolStatus。
- `text.ts`：跨实现一致的字符串规则（docs/RUNTIME-ARCHITECTURE.md 11.1 的移植约定）。TS 与 Go 内核都按这里的定义做。
- `thinking.ts`：实现 thinking 的模块边界；入口 ThinkingCapabilities、thinkingCapabilities、thinkingPreference。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
