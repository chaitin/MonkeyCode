/**
 * [INPUT]: 依赖 host 的能力连接与 mcp 的回环服务。
 * [OUTPUT]: 导出能力进程的连接、MCP 服务与工具结果接口。
 * [POS]: 能力工具包公共入口；具体传输由宿主注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export { CapabilityHost, type CapabilityHostOptions, type CapabilityProvider } from './host.ts'
export { agentResult, startLoopbackMcp, statelessMcp, structuredResult, UiMcpEndpoint, type LoopbackMcp, type LoopbackMcpOptions, type McpRoute, type McpServiceOptions, type ToolContext, type ToolHandler } from './mcp.ts'
