import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('the diagnostics section shows the log location and opens the log folder through the host', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const failures: string[] = []
  let opens = 0
  let failOpen = false
  const host = {
    platform: 'darwin',
    getDiagnostics: async () => ({ name: 'MonkeyAI', version: '26.913.1', electron: '44.1.1', chrome: '140.0', node: '22.0', runtime: 'ready', packaged: true, userDataDir: '/data', arch: 'arm64', logsDirectory: '/logs/MonkeyAI', logFile: '/logs/MonkeyAI/main.log', logFileSize: 1536 }),
    openLogsDirectory: async () => {
      opens++
      if (failOpen) throw new Error('logs_open_failed: no file manager')
    },
    revealInFolder: async () => {},
  }
  const select = (state: Record<string, unknown>) => (selector: (s: Record<string, unknown>) => unknown) => selector(state)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/sessions/store': { useSessions: select({ ready: false }) },
    '@/features/settings/store': { useSettings: select({ status: null, config: null, error: null, load: async () => {}, restartEngine: async () => {} }) },
    '@/services/host': { host },
    '@/shared/notify-error': { notifyError: (error: unknown, title: string) => failures.push(`${title}: ${(error as Error).message}`) },
    '../shared': { PathRow: ({ label, path }: { label: string; path: string }) => React.createElement('div', null, `${label}=${path || '-'}`) },
    sonner: { toast: { error: (message: string) => failures.push(message), success: () => {} } },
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
  const text = () => container.textContent ?? ''

  assert.match(text(), /settings\.diagnostics\.logs/)
  assert.match(text(), /settings\.diagnostics\.logSize size=1\.5 KB/, 'the current log size is shown')
  assert.match(text(), /settings\.diagnostics\.logsDir=\/logs\/MonkeyAI/, 'the log folder is listed with the other data folders')

  const button = [...container.querySelectorAll('button')].find((node) => node.textContent === 'settings.diagnostics.openLogs')
  assert.ok(button && !button.disabled, 'the open button is enabled once diagnostics arrived')
  await React.act(async () => button!.click())
  assert.equal(opens, 1)
  assert.deepEqual(failures, [])

  failOpen = true
  await React.act(async () => button!.click())
  assert.equal(opens, 2)
  assert.deepEqual(failures, ['settings.diagnostics.openLogsFailed: logs_open_failed: no file manager'], 'failures are reported through the toast helper')
})
