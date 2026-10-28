/**
 * [INPUT]: 依赖 host 的能力连接与 mcp 的回环服务。
 * [OUTPUT]: 导出能力进程连接、MCP 服务、工具结果、截图诊断与截止时间接口。
 * [POS]: 能力工具包公共入口；具体传输由宿主注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export { createPreviewTask, previewError, type PreviewTask } from './preview-task.ts'
export { createPreviewTrace, type PreviewTrace } from './preview-trace.ts'
export { CapabilityHost, type CapabilityHostOptions, type CapabilityProvider } from './host.ts'
export { agentResult, startLoopbackMcp, statelessMcp, structuredResult, UiMcpEndpoint, type LoopbackMcp, type LoopbackMcpOptions, type McpRoute, type McpServiceOptions, type ToolContext, type ToolHandler } from './mcp.ts'
