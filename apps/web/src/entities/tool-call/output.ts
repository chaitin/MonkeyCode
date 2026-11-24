/**
 * [INPUT]: 依赖 ACP 连接与会话正文读取协调器。
 * [OUTPUT]: 按需读取工具全文；远程正文经过数据通道。
 * [POS]: 工具卡片的全文入口，完整输出不写回会话投影。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ToolOutputRequest, ToolOutputResponse } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { clientSessionReads } from '@/services/acp/session-reads'

export async function fetchToolDetail(sessionId: string, toolCallId: string) {
  const agent = await connect()
  return clientSessionReads.request<ToolOutputResponse & { input?: unknown; hasOutput: boolean }>(agent, '_monkeyai/session/tool_output', { sessionId, toolCallId, _meta: { reading: 'detail' } })
}

/** 工具输出超过投影上限时只带头部；展开卡片要看全文时按需向运行时读取，不写回 store */
export async function fetchToolOutput(sessionId: string, toolCallId: string): Promise<string> {
  const agent = await connect()
  const params: ToolOutputRequest = { sessionId, toolCallId }
  const response = await clientSessionReads.request<ToolOutputResponse>(agent, '_monkeyai/session/tool_output', { ...params })
  return response.output
}
