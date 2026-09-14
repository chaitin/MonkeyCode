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
  env?: Record<string, string>
  headers?: Record<string, string>
  connector?: { id?: string; provider: string }
  tool_filter?: ToolFilter
  enabled?: boolean
  tool_states?: Record<string, boolean>
  maskedKeys?: MaskedMcpKeys
}
