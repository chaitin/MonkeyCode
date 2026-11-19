/**
 * [INPUT]: 真实 BrowserPane 与宿主批注事件替身。
 * [OUTPUT]: 验证截图完成不触发遮挡网页的全局提示，且不保存或发送批注。
 * [POS]: 相机复制完成的界面回归，不调用原生剪贴板或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { BrowserAnnotationEvent } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('截图完成由原生工具条提示，不用全局 Toast 隐藏网页，也不经过保存和发送回执', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const scope = { accountId: 'account', sessionId: 'session' }, notices: string[] = [], commands: unknown[] = []
  let emit: (event: BrowserAnnotationEvent) => void = () => {}
  const browser = {
    restore: async () => ({ tabs: [{ ...scope, tabId: 'main', url: 'https://example.test/', title: '页面', loading: false }], activeTabId: 'main' }),
    onState: () => () => {}, onFocusAddress: () => () => {},
    onAnnotationEvent: (listener: typeof emit) => { emit = listener; return () => { emit = () => {} } },
    annotate: async (...args: unknown[]) => { commands.push(args) },
  }
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key === 'workspace.browser.copiedCapture' ? '截图已保存到剪贴板' : key }) },
    sonner: { toast: { success: (message: string) => notices.push(message), error: () => assert.fail('不应进入批注回执') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: () => null },
    '@monkeyai/ui/components/tooltip': {},
    '@monkeyai/host-bridge': { browserUrl: (value: string) => value },
    '@/services/host': { host: { kind: 'electron', features: { chromeImport: false }, browser } },
    './BrowserChrome': { BrowserChrome: () => null },
    './NativeViewport': { NativeViewport: () => null },
    '@/entities/image-preview/browser-annotation': { annotationError: String, renderBrowserAnnotation: () => assert.fail('通知不能生成批注附件') },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const container = document.createElement('div'), root = createRoot(container)
  document.body.append(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = (active: boolean) => React.act(async () => root.render(React.createElement(BrowserPane,{ scope, active, navigation: null })))
  await render(true)
  const send = (patch = {}) => emit({ ...scope, tabId: 'main', type: 'captured', ...patch })
  send({ accountId: 'other' }); send({ sessionId: 'other' }); send({ tabId: 'other' })
  assert.deepEqual(notices,[])
  send()
  assert.deepEqual(notices,[])
  assert.deepEqual(commands,[])
  await render(false)
  send()
  assert.equal(notices.length,0)
})
