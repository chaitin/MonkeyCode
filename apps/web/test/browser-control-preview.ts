/**
 * [INPUT]: 依赖真实浏览器控制界面、ACP/MCP 预览传输与宿主替身。
 * [OUTPUT]: 渲染个人浏览器连接和会话操作的可视化验收页面。
 * [POS]: 浏览器烟测的界面夹具；先打开浏览器工具再选择个人浏览器，状态经 MCP 读取和推送，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { Toaster } from '@monkeyai/ui/components/sonner'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { BrowserHostStatus, BrowserSessionState } from '@monkeyai/protocol/browser'
import { BROWSER_EXTENSION_TOOL_NAMES, BROWSER_UI_CHANGED, BROWSER_UI_MCP_NAME } from '@monkeyai/protocol/browser'
import '../src/app/styles.css'
import { installPreviewCapability, installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'

const hostState: BrowserHostStatus = { available: true, instance: 'preview', stateVersion: 1, registered: true, extensionId: 'preview', connections: [{ id: 'browser', installationId: 'fixture', browser: 'Google Chrome', version: '1.0.0', connectedAt: Date.now(), protocol: 3, tools: BROWSER_EXTENSION_TOOL_NAMES }] }
const sessionState: BrowserSessionState = { sessionId: 'preview-session', instance: 'preview', stateVersion: 1, available: true, enabled: false, mode: 'auto', tabs: [] }
const preview = new URLSearchParams(location.search)
const scenario = preview.get('scenario')
hostState.extensionPath = '/Applications/MonkeyAI.app/Contents/Resources/browser-extension'
if (scenario === 'setup' || scenario === 'install') { hostState.connections = []; hostState.registered = scenario === 'install' }
if (scenario === 'ready') sessionState.enabled = true
const listeners = new Set<(state: BrowserHostStatus) => void>()
installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }
  if (request.method === '_monkeyai/capabilities/list') return { revision: 1, capabilities: [] }
  if (request.method === '_monkeyai/session/resources/set') {
    sessionState.enabled = request.params.change.enabled
    // The agent reaches for a page as soon as it has the tools.
    sessionState.tabs = sessionState.enabled ? [{ id: 'tab1', connectionId: 'browser', title: '订单查询 · Example', url: 'https://example.com/orders', documentVersion: 'doc1', state: 'ready' as const, revision: 1, expiresAt: Date.now() + 300_000 }] : []
    changed()
  } else if (request.method === 'session/set_mode') { sessionState.mode = request.params.modeId; changed() }
  return {}
})
const capability = installPreviewCapability(BROWSER_UI_MCP_NAME, (name, args) => {
  if (name !== 'browser_state' || args.session_id !== sessionState.sessionId) throw new Error('Unexpected preview browser request')
  return structuredClone(sessionState)
})
function changed() {
  hostState.stateVersion++; sessionState.stateVersion++
  for (const listener of listeners) listener(structuredClone(hostState))
  capability.notify(BROWSER_UI_CHANGED, { sessionId: sessionState.sessionId })
}
window.monkeyai = {
  ...createBrowserHost(), kind: 'electron', platform: 'darwin',
  browserControl: {
    status: async () => structuredClone(hostState),
    registerNativeHost: async () => { hostState.registered = true; changed(); return structuredClone(hostState) },
    unregisterNativeHost: async () => { hostState.registered = false; hostState.connections = []; changed(); return structuredClone(hostState) },
    openExtension: async () => {},
    copyExtensionPath: async () => { await navigator.clipboard.writeText(hostState.extensionPath!); return hostState.extensionPath! },
    exportExtension: async () => ({ path: hostState.extensionPath ?? '', remembered: Boolean(hostState.extensionPath) }),
    resetSitePermissions: async () => {},
    chooseUploadFiles: async () => [],
    pause: async () => { sessionState.tabs[0].state = 'paused'; changed() },
    takeOver: async () => { sessionState.tabs[0].state = 'user_control'; changed() },
    resume: async () => { sessionState.tabs[0].state = 'ready'; changed() },
    revoke: async () => { sessionState.tabs[0].state = 'revoked'; changed() },
    focus: async () => {},
    resolveUnknown: async () => { sessionState.tabs[0].state = 'ready'; changed() },
    onState: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
  },
  getRuntimeEndpoint: async () => PREVIEW_ENDPOINT,
}
const { initI18n } = await import('../src/shared/i18n')
await initI18n(preview.get('lang') === 'en' ? 'en-US' : 'zh-CN')
if (preview.get('theme') === 'dark') document.documentElement.classList.add('dark')
const { BrowserControlPanel, BrowserConnectionSettings } = await import('../src/features/browser-control/BrowserControl')
const { WorkspacePanel } = await import('../src/features/workspace/WorkspacePanel')
const { useWorkspacePanel } = await import('../src/features/workspace/store')
const scope = { accountId: '', sessionId: 'preview-session' }
// 工具开关与浏览器类型是独立状态；只切换类型不会打开面板。
useWorkspacePanel.getState().showTool(scope, 'browser')
useWorkspacePanel.getState().selectBrowser(scope, 'personal')
createRoot(document.getElementById('root')!).render(createElement(Fragment, null,
  createElement(Toaster, { theme: preview.get('theme') === 'dark' ? 'dark' : 'light', position: 'top-center', offset: 64, closeButton: true }),
  createElement('main', { style: { maxWidth: preview.has('narrow') ? '360px' : '1100px', margin: '24px auto', padding: '16px', display: 'grid', gridTemplateColumns: preview.has('narrow') ? 'minmax(0, 1fr)' : 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: '32px', alignItems: 'start' } },
  createElement('div', { style: { height: '780px', border: '1px solid var(--border)', borderRadius: '14px', overflow: 'hidden' } },
    createElement(MemoryRouter, { initialEntries: ['/sessions/preview-session'] },
      createElement(WorkspacePanel, { cwd: '/project', browserControl: createElement(BrowserControlPanel, { scope, active: true }) }))),
  !preview.has('narrow') && createElement('div', { style: { padding: '20px' } }, createElement('h1', { style: { fontWeight: 600, marginBottom: '20px' } }, '浏览器连接 · 界面测试'), createElement(BrowserConnectionSettings)),
)))
