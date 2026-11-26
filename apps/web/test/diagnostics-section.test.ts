/**
 * [INPUT]: 依赖真实诊断页、宿主替身和可控的运行状态读取。
 * [OUTPUT]: 验证一次展开即可查看版本、路径和日志开关，覆盖诊断刷新与开关回执。
 * [POS]: Web 设置诊断页的组件回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('diagnostics refreshes local status, reveals paths and confirms request logging changes', async (t) => {
  const dom = createMarkdownDom()
  window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let statusReads = 0
  const state = {
    status: null as { requestLogging: { enabled: boolean } } | null,
    config: null, error: null, load: async () => {}, restartEngine: async () => {},
    loadStatus: async () => {
      if (++statusReads === 1) throw new Error('runtime_status_failed')
      state.status ??= { requestLogging: { enabled: false } }
    },
    setRequestLogging: async (enabled: boolean) => {
      if (!enabled) throw new Error('logging_write_failed')
      state.status = { requestLogging: { enabled } }
    },
  }
  const errors: string[] = []
  const host = {
    platform: 'darwin',
    getDiagnostics: async () => ({ name: 'MonkeyAI', version: '26.913.1', electron: '44.1.1', chrome: '140.0', node: '22.0', runtime: 'ready', packaged: true, userDataDir: '/data', arch: 'arm64', logsDirectory: '/logs/MonkeyAI', logFile: '/logs/MonkeyAI/main.log', logFileSize: 1536 }),
    revealInFolder: async () => {},
  }
  const select = (state: Record<string, unknown>) => (selector: (s: Record<string, unknown>) => unknown) => selector(state)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/sessions/store': { useSessions: select({ ready: true }) },
    '@/features/settings/store': { useSettings: select(state) },
    '@/services/host': { host },
    '../shared': { PathRow: ({ label, path }: { label: string; path: string }) => React.createElement('div', null, `${label}=${path || '-'}`) },
    sonner: { toast: { error: (message: string) => errors.push(message), success: () => {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/alert': { Alert: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children), AlertDescription: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children) },
    '@monkeyai/ui/components/badge': { Badge: ({ children }: { children: React.ReactNode }) => React.createElement('span', null, children) },
    '@monkeyai/ui/components/button': { Button: ({ children, onClick, disabled }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean }) => React.createElement('button', { onClick, disabled }, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span') },
  })
  const { DiagnosticsSection } = loader.load(loader.source('pages/settings/sections/DiagnosticsSection.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(DiagnosticsSection)))
  await React.act(async () => { await Promise.resolve() })
  assert.equal(statusReads, 1)
  assert.match(container.textContent ?? '', /runtime_status_failed/)
  const overview = container.querySelector('section')!
  assert.doesNotMatch(overview.textContent ?? '', /settings\.diagnostics\.(logs|logSize|openLogs|requestLogging)/)
  const details = container.querySelector('details')!
  assert.equal(details.open, false)
  await React.act(async () => details.querySelector('summary')!.click())
  assert.equal(details.open, true)
  const toggle = details.querySelector<HTMLElement>('[role="switch"]')!
  assert.equal(document.getElementById(toggle.getAttribute('aria-labelledby')!)?.textContent, 'settings.diagnostics.requestLogging')
  assert.equal(details.querySelector('details'), null)
  assert.match(details.textContent ?? '', /26\.913\.1/)
  assert.match(details.textContent ?? '', /settings\.diagnostics\.logsDir=\/logs\/MonkeyAI/)
  assert.match(details.textContent ?? '', /settings\.diagnostics\.engineBin=.*settings\.diagnostics\.requestLogging/s)
  assert.equal(toggle.hasAttribute('data-disabled'), true)
  const refresh = [...container.querySelectorAll('button')].find(button => button.textContent === 'settings.diagnostics.refresh')
  assert.ok(refresh)
  await React.act(async () => refresh.click())
  assert.equal(statusReads, 2)
  assert.doesNotMatch(container.textContent ?? '', /runtime_status_failed/)
  assert.equal(toggle.hasAttribute('data-disabled'), false)
  const label = details.querySelector<HTMLLabelElement>('label[for="request-logging"]')!
  assert.equal(label.control, toggle)
  await React.act(async () => label.click())
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  await React.act(async () => toggle.click())
  assert.deepEqual(errors, ['logging_write_failed'])
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
})
