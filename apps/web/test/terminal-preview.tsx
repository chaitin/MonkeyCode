/**
 * [INPUT]: 依赖真实 ACP、终端服务、组件和样式；端点及控制端平台来自隔离服务。
 * [OUTPUT]: 提供可隐藏和换主题的终端页面，以及跟随选中标签的状态和显示断言入口。
 * [POS]: 原生浏览器验收装配；终端网络和生命周期均使用产品代码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { createBrowserHost, type HostPlatform } from '@monkeyai/host-bridge'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import type { WorkspaceTerminalDisplay } from '../src/features/workspace/terminal-display'
import '../src/app/legacy'
import '../src/app/styles.css'
// 与产品入口一致：命名主题覆盖层在共享样式之后加载；Win7 转换的浮雕回退依赖其中的变量。
import '../src/app/emboss.css'
import '../src/features/workspace/workspace.css'

const response = await fetch('/__terminal-probe-config')
if (!response.ok) throw new Error('terminal probe configuration missing')
const config = await response.json() as { endpoint: RuntimeEndpoint; sessionId: string; controllerPlatform: HostPlatform }
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: config.controllerPlatform, getRuntimeEndpoint: async () => config.endpoint }
const { initI18n } = await import('../src/shared/i18n')
await initI18n('zh-CN')
const { usePrefs } = await import('../src/shared/prefs/store')
usePrefs.setState({ theme: new URLSearchParams(location.search).has('dark') ? 'dark' : 'light' })
const { connect, disconnect } = await import('../src/services/acp')
const { clientTerminals } = await import('../src/services/terminal/index.ts')
const { TerminalPane } = await import('../src/features/workspace/TerminalPane')
const { ThemeProvider } = await import('../src/shared/theme/ThemeProvider')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')
const scope = { accountId: 'terminal-browser', sessionId: config.sessionId }
await connect()
const workspace = clientTerminals.workspace(scope)
const selectedEntry = () => {
  const slot = workspace.snapshot().active
  return slot === null ? null : workspace.entry(slot)
}
const selectedDisplay = () => selectedEntry()?.display as WorkspaceTerminalDisplay | null | undefined
Object.assign(window, { terminalProbe: {
  snapshot: () => selectedEntry()?.snapshot(),
  list: () => clientTerminals.list(),
  buffer: () => selectedDisplay()?.terminal.buffer.active.type,
  lines: () => {
    const buffer = selectedDisplay()?.terminal.buffer.active
    return buffer ? Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? '') : []
  },
} })
window.addEventListener('pagehide', () => disconnect(), { once: true })
function Fixture() {
  const [visible, setVisible] = useState(true)
  return <ThemeProvider><TooltipProvider>
    <main style={{ height: '100vh', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <header style={{ padding: 8, display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
        <button onClick={() => setVisible(value => !value)}>{visible ? '隐藏面板' : '显示面板'}</button>
        <button onClick={() => usePrefs.getState().update({ theme: usePrefs.getState().theme === 'dark' ? 'light' : 'dark' })}>切换主题</button>
      </header>
      <section hidden={!visible} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        <TerminalPane scope={scope} active={visible} />
      </section>
    </main>
  </TooltipProvider></ThemeProvider>
}
const router = createMemoryRouter([{ path: '*', element: createElement(Fixture) }])
createRoot(document.getElementById('root')!).render(createElement(RouterProvider, { router }))
