import { BROWSER_UI_CHANGED, BROWSER_UI_MCP_NAME, type BrowserMention, type BrowserArtifactContent, type BrowserOperation, type BrowserSessionState } from '@monkeyai/protocol/browser'
import type { CapabilitiesSnapshot } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { connect } from '@/services/acp'
import { callCapability, onCapabilityNotification } from '@/services/capabilities'

// 浏览器能力的界面接口：控制状态、操作记录与产物经 runtime 的 /cap 向浏览器能力的 MCP 服务读取。

/** 浏览器能力自己不知道 runtime 那边的问题：本机工具占了 monkeyai_browser 这个名字时，引擎拿不到浏览器工具，要如实说明 */
export async function browserState(sessionId: string): Promise<BrowserSessionState> {
  const [state, capabilities] = await Promise.all([
    callCapability<BrowserSessionState>(BROWSER_UI_MCP_NAME, 'browser_state', { session_id: sessionId }),
    connect().then(agent => agent.request<CapabilitiesSnapshot>(M.capabilitiesList.name, {})).catch(() => null),
  ])
  const browser = capabilities?.capabilities.find(item => item.id === 'browser')
  return browser?.reason === 'mcp_name_conflict' ? { ...state, enabled: false, reason: 'browser_mcp_name_conflict' } : state
}
export function browserMentions(sessionId: string): Promise<BrowserMention[]> { return callCapability(BROWSER_UI_MCP_NAME, 'browser_mentions', { session_id: sessionId }) }
export async function browserOperation(sessionId: string, toolCallId: string): Promise<BrowserOperation | null> { return callCapability(BROWSER_UI_MCP_NAME, 'browser_operation', { session_id: sessionId, tool_call_id: toolCallId }) }
export async function browserArtifact(sessionId: string, artifactId: string): Promise<BrowserArtifactContent> { return callCapability(BROWSER_UI_MCP_NAME, 'browser_artifact', { session_id: sessionId, artifact_id: artifactId }) }
export async function enableBrowser(sessionId: string, enabled: boolean): Promise<void> { await (await connect()).request(M.sessionResourcesSet.name, { sessionId, change: { kind: 'resource', id: 'mcp/monkeyai_browser', enabled } }) }

/** 读一次会话的浏览器状态，之后每次变化重读；返回取消函数 */
export function watchBrowserState(sessionId: string, listener: (state: BrowserSessionState) => void): () => void {
  let disposed = false
  const refresh = () => { void browserState(sessionId).then(state => { if (!disposed) listener(state) }).catch(() => {}) }
  const stop = onCapabilityNotification(BROWSER_UI_MCP_NAME, (method, params) => {
    if (method === BROWSER_UI_CHANGED && (params.sessionId === undefined || params.sessionId === sessionId)) refresh()
  })
  refresh()
  return () => { disposed = true; stop() }
}
