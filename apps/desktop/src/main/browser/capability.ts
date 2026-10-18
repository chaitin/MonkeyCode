/**
 * [INPUT]: 依赖浏览器服务、工具定义与能力生命周期。
 * [OUTPUT]: 声明引擎工具和可远程读取的界面服务，同步会话访问状态。
 * [POS]: 浏览器到 runtime 的能力适配；远程界面只读取状态、记录和产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BROWSER_AGENT_TOOL_NAMES, BROWSER_MCP_NAME, BROWSER_UI_MCP_NAME, BROWSER_UI_TOOLS, type BrowserPermissionMode } from '@monkeyai/protocol/browser'
import type { CapabilityManifest, CapabilitySessionRequest } from '@monkeyai/protocol'
import type { CapabilityProvider } from '@monkeyai/capability-kit'
import type { BrowserService } from './service'

// 浏览器能力（docs/RUNTIME-ARCHITECTURE.md 4.1）：引擎经 monkeyai_browser 操作用户的浏览器，界面经 monkeyai_browser_ui 读状态。
// 装进每个会话（用户可按会话关闭）；会话的访问随 capability/session 收放，引擎重启时换一把 bearer 重新注册。

export function browserCapability(service: () => BrowserService | null, version: string): CapabilityProvider {
  return {
    id: 'browser',
    manifest(): CapabilityManifest | null {
      const browser = service(), descriptor = browser?.hostDescriptor
      if (!browser || !descriptor) return null
      const headers = { Authorization: 'Bearer ' + descriptor.bearer }
      return {
        schema_version: 1,
        kind: 'capability',
        id: 'browser',
        version,
        provides: {
          mcp: [
            { name: BROWSER_MCP_NAME, url: descriptor.endpoint, headers, agent: true, tools: [...BROWSER_AGENT_TOOL_NAMES] },
            { name: BROWSER_UI_MCP_NAME, url: browser.uiEndpoint, headers, agent: false, remote_read: true, tools: BROWSER_UI_TOOLS.map(tool => tool.name) },
          ],
        },
        lifecycle: true,
        session: { auto: true, profiles: { default: { preload_tools: ['mcp__' + BROWSER_MCP_NAME + '__browser_tabs', 'mcp__' + BROWSER_MCP_NAME + '__browser_research', 'mcp__' + BROWSER_MCP_NAME + '__browser_builtin_open'] } } },
      }
    },
    session(request: CapabilitySessionRequest) {
      const browser = service()
      if (!browser) throw new Error('browser_unavailable')
      if (request.phase === 'closed' || request.phase === 'released') {
        browser.revokeSession(request.sessionId, request.phase === 'released')
        return {}
      }
      const access = request.servers[BROWSER_MCP_NAME] ?? { enabled: false, tools: [] }
      browser.register({ sessionId: request.sessionId, mode: request.mode as BrowserPermissionMode, enabled: access.enabled, tools: access.tools, supportsImages: request.model.supportsImages, stopped: request.stopped })
      return {}
    },
    reset() {
      service()?.resetEngine()
    },
  }
}
