/**
 * [INPUT]: 依赖断线横幅、React DOM、窗口目标和连接状态替身。
 * [OUTPUT]: 验证重试反馈及远程任务状态等待同步的提示。
 * [POS]: 连接故障的界面回归，不将观察中断写成执行终止。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

for (const remote of [false, true]) test(`${remote ? 'remote' : 'local'} disconnected banner shows retry state and the appropriate execution hint`, async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const state: any = { ready: false, connectError: null, reconnectAt: null, retryConnect: async () => { state.retries++ }, retries: 0 }
  const listeners = new Set<() => void>()
  const useSessions = (select: (s: any) => unknown) => React.useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => select(state))
  const update = (patch: Record<string, unknown>) => React.act(async () => { Object.assign(state, patch); listeners.forEach((listener) => listener()) })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    './store': { useSessions },
    '@/services/host': { windowTarget: () => remote ? { transport: 'relay' } : null },
    '@monkeyai/ui/components/alert': { Alert: ({ children }: any) => React.createElement('div', { role: 'status' }, children), AlertDescription: ({ children }: any) => React.createElement('div', null, children) },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick }: any) => React.createElement('button', { onClick }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span') },
  })
  const { DisconnectedBanner } = loader.load(loader.source('features/sessions/DisconnectedBanner.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DisconnectedBanner)))
  const text = () => container.textContent ?? ''

  assert.match(text(), /session\.reconnecting/)
  assert.doesNotMatch(text(), /reconnectIn/)
  assert.equal(text().includes('session.remoteDisconnectedHint'), remote)

  await update({ connectError: 'runtime exited', reconnectAt: Date.now() + 5000 })
  assert.match(text(), /session\.connectError: runtime exited/)
  assert.match(text(), /session\.reconnectIn seconds=5/)

  await update({ connectError: 'acp_timeout', reconnectAt: null })
  assert.match(text(), /session\.connectError: errors\.timeout/, 'timeouts are translated instead of shown raw')
  assert.doesNotMatch(text(), /reconnectIn/)

  await update({ connectError: 'runtime_failed', reconnectAt: Date.now() + 30000 })
  assert.match(text(), /session\.runtimeFailed/)
  assert.doesNotMatch(text(), /connectError/)
  assert.match(text(), /seconds=30/)

  await React.act(async () => container.querySelector('button')!.click())
  assert.equal(state.retries, 1)

  await update({ ready: true })
  assert.equal(text(), '')
})
