/**
 * [INPUT]: 依赖 runtime-resources 的工具筛选契约。
 * [OUTPUT]: 导出本机 MCP 配置（含显式 TLS 兼容开关）、凭据遮蔽标记与连接测试结果类型。
 * [POS]: 客户端与运行时的本机 MCP 契约；配置视图只暴露凭据是否已保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolFilter } from './runtime-resources'

/** 磁盘上有非空值、但在配置视图里被遮蔽的键 */
export interface MaskedMcpKeys {
  headers: string[]
  env: string[]
}

/**
 * 本机 MCP 服务器在 `_monkeyai/config/get` 里的形状。
 * `headers` 和 `env` 的值一律为空字符串，真正的值只在运行时的加密文件里；`maskedKeys` 告诉编辑器哪些键已有保存值。
 * 经 `_monkeyai/config/mcp/set` 写回时，同名服务器里值为空字符串的键保留磁盘上的旧值，非空覆盖，缺失即删除。
 */
export interface LocalMcpServer {
  name: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  url?: string
  tls_insecure_skip_verify?: boolean
  env?: Record<string, string>
  headers?: Record<string, string>
  connector?: { id?: string; provider: string }
  tool_filter?: ToolFilter
  enabled?: boolean
  tool_states?: Record<string, boolean>
  maskedKeys?: MaskedMcpKeys
}

/** `_monkeyai/config/mcp/test` 失败原因的分类；界面按它翻译，原文放在 error 里 */
export type LocalMcpTestFailure =
  | 'command_not_found'
  | 'process_exited'
  | 'timeout'
  | 'connection_refused'
  | 'unauthorized'
  | 'http_error'
  | 'protocol_error'
  | 'unknown'

export interface LocalMcpTestTool {
  name: string
  description?: string
}

/**
 * 本机 MCP 连接测试的结果。运行时用磁盘上真实的 headers/env 做一次 initialize → tools/list 握手；
 * 结果里的错误文本与进程输出都已把这些值抹掉，凭据不进 renderer（不变量 5）。
 */
export interface LocalMcpTestResult {
  ok: boolean
  code?: LocalMcpTestFailure
  /** 失败的原始描述（已去除凭据） */
  error?: string
  server?: { name: string; version: string }
  protocolVersion?: string
  tools: LocalMcpTestTool[]
  /** stdio 服务器最后一段标准错误输出（已去除凭据），失败时用来定位原因 */
  stderr?: string
  durationMs: number
}
