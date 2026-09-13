import type { ToolOutputRequest, ToolOutputResponse } from '@monkeyai/protocol'
import { connect } from '@/services/acp'

/** 工具输出超过投影上限时只带头部；展开卡片要看全文时按需向运行时读取，不写回 store */
export async function fetchToolOutput(sessionId: string, toolCallId: string): Promise<string> {
  const agent = await connect()
  const params: ToolOutputRequest = { sessionId, toolCallId }
  const response = await agent.request<ToolOutputResponse>('_monkeyai/session/tool_output', params)
  return response.output
}
