/**
 * [INPUT]: 真实 BrowserPane 与工作区状态；原生可见性由测试边界控制。
 * [OUTPUT]: 验证原标签选择、预览退场门禁、请求取消、失效标签及不重放导航。
 * [POS]: 附件返回原网页编辑的跨组件回归，不访问用户账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { browserUrl, type BrowserAnnotationCommand, type BrowserTarget } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
const scope = { accountId: 'account', sessionId: 'source-session' }
const request = { requestId: 'request', id: 'capture', itemId: 'note-3', tabId: 'original' }
async function fixture(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const calls: Array<{ target: BrowserTarget; command: BrowserAnnotationCommand }> = [], completed: string[] = [], errors: string[] = []
  const data = { id: 'capture', baseUri: 'file:///base.png' }
  const pages = ['main', 'original'].map(tabId => ({ ...scope, tabId, userOpened: true, url: 'https://example.test/' + tabId, title: tabId, loading: false, documentReady: true, canGoBack: false, canGoForward: false }))
  let viewport: { onVisibilityChange(visible: boolean): void } | undefined
  let restore = async () => ({ tabs: pages, activeTabId: 'main' })
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { error: (error: string) => errors.push(error), info: (error: string) => errors.push(error) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => ({}) }),
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props) },
    '@monkeyai/host-bridge': { browserUrl },
    '@/services/host': { host: { kind: 'electron', browser: {
      restore: () => restore(),
      navigate: () => assert.fail('修改批注不得导航或重新加载'),
      onState: () => () => {}, onFocusAddress: () => () => {},
      annotate: async (target: BrowserTarget, command: BrowserAnnotationCommand) => { calls.push({ target, command }) },
    } } },
    './BrowserChrome': { BrowserChrome: (props: { activeTabId: string }) => React.createElement('div', { 'data-selected-tab': props.activeTabId }), BrowserLoginOffer: () => null },
    './NativeViewport': { NativeViewport: (props: typeof viewport) => { viewport = props; return null } },
  })
  const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (active = true, annotationEdit: typeof request | undefined = request) => {
    await React.act(async () => root.render(React.createElement(BrowserPane, {
      scope, active, navigation: null, annotationEdit,
      annotation: { available: true, find: () => ({ browserAnnotation: data }) },
      onAnnotationEditHandled: (id: string) => completed.push(id),
    })))
  }
  return { container, render, calls, completed, errors,
    holdRestore: () => { restore = () => new Promise(() => {}) },
    visible: async (visible: boolean) => { await React.act(async () => viewport!.onVisibilityChange(visible)) },
  }
}
test('修改选择原标签并等到原生网页实际可见才发出编辑命令', async t => {
  const f = await fixture(t)
  await f.render()
  assert.equal(f.container.querySelector('[data-selected-tab]')!.getAttribute('data-selected-tab'), 'original')
  assert.equal(f.calls.filter(call => call.command.type === 'edit').length, 0)
  await f.visible(false)
  assert.equal(f.completed.length, 0, '预览退场时不得抢先编辑')
  await f.visible(true)
  const edits = f.calls.filter(call => call.command.type === 'edit')
  assert.equal(edits.length, 1)
  assert.deepEqual(edits[0].target, { ...scope, tabId: 'original' })
  assert.equal((edits[0].command as Extract<BrowserAnnotationCommand, { type: 'edit' }>).itemId, 'note-3')
  assert.deepEqual(f.completed, ['request'])
  await f.visible(true)
  assert.equal(f.calls.filter(call => call.command.type === 'edit').length, 1, '可见性重复上报不重复打开')
})
test('等待期间关闭工作区会取消编辑请求', async t => {
  const f = await fixture(t)
  await f.render()
  await f.render(false)
  await f.visible(true)
  assert.equal(f.calls.filter(call => call.command.type === 'edit').length, 0)
  assert.deepEqual(f.completed, ['request'])
})
test('恢复原标签尚未完成时关闭工作区也取消旧请求', async t => {
  const f = await fixture(t)
  f.holdRestore()
  await f.render()
  await f.render(false)
  assert.deepEqual(f.completed, ['request'])
  assert.equal(f.calls.filter(call => call.command.type === 'edit').length, 0)
})
test('标签已关闭时明确失败，不导航到相同网址充当原网页', async t => {
  const f = await fixture(t)
  await f.render(true, { ...request, tabId: 'closed-tab' })
  await f.visible(true)
  assert.equal(f.calls.filter(call => call.command.type === 'edit').length, 0)
  assert.equal(f.errors[0], 'webAnnotation.originalClosed')
  assert.deepEqual(f.completed, ['request'])
})
test('打开批注网页保留原导航，完成后保留原会话，显式导航才退出编辑定位', () => {
  const loader = createSourceLoader({
    '@/services/host': { host: {} },
    '@/shared/session-ui-state': { FILE_TREE_WIDTH: 240, readSessionUiState: () => ({}), writeSessionUiState() {} },
  })
  const { useWorkspacePanel } = loader.load(loader.source('features/workspace/store.ts'))
  const chat = { accountId: 'account', sessionId: 'chat-session' }, target = { ...scope, tabId: 'original' }
  const store = useWorkspacePanel.getState()
  store.browse(chat, 'https://example.test/previous')
  const previous = useWorkspacePanel.getState().views['account:chat-session'].navigation
  store.editAnnotation(chat, target, 'capture', 'note-3')
  let view = useWorkspacePanel.getState().views['account:chat-session']
  assert.deepEqual(view.annotationBrowser.target, target)
  assert.strictEqual(view.navigation, previous)
  assert.deepEqual(view.panels, ['browser'])
  assert.equal(view.browserBackend, 'embedded')
  store.completeAnnotationEdit(chat, 'other-request')
  assert.ok(useWorkspacePanel.getState().views['account:chat-session'].annotationBrowser.edit)
  store.browse({ accountId: 'account', sessionId: 'other-chat' }, 'https://example.test/other')
  store.completeAnnotationEdit(chat, view.annotationBrowser.edit.requestId)
  assert.equal(useWorkspacePanel.getState().scope.sessionId, 'other-chat', '迟到回执只消费旧请求，不切回旧会话')
  view = useWorkspacePanel.getState().views['account:chat-session']
  assert.deepEqual(view.annotationBrowser.target, target)
  assert.equal(view.annotationBrowser.edit, undefined)
  assert.throws(() => store.editAnnotation(chat, { ...target, accountId: 'other' }, 'capture', 'note-3'), /当前账号/)
  store.browse(chat, 'https://example.test/new')
  assert.equal(useWorkspacePanel.getState().views['account:chat-session'].annotationBrowser, undefined)
})
