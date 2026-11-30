/**
 * [INPUT]: 真实创建中页面、交接状态、连接器目录、桌面十语词表与受控路由。
 * [OUTPUT]: 仅在显示失败时签收错误回执。验证创建中沿用正式会话的导航占位、日期分隔、消息留白与页头入口，立即展示原文附件与禁用的共享输入框、成功替换路由且交接期间不误回首页、真实路由落地回收、失败原位保留和离开后不抢导航。
 * [POS]: 创建中对话页行为回归；验证连接器失败后的设置往返与草稿保留。页面自身不发请求，重挂不会重复创建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { i18n } from 'i18next'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

async function fixture(t: any, realRouting = false, locale?: i18n) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const navigations: { path: string; options: any }[] = []
  const receipts: unknown[] = []
  let token = ''
  const navigate = (path: string, options: any) => { navigations.push({ path, options }) }
  const routing = await import('react-router')
  const config = { server: { connectors: [{ id: 'test-connector', name: '文档搜索', name_i18n: { en: 'Document search' } }] } }
  const loader = createSourceLoader({
    'react-router': realRouting ? routing : { useParams: () => ({ id: token }), useLocation: () => ({ search: '' }), useNavigate: () => navigate, Navigate: ({ to }: any) => React.createElement('div', { 'data-redirect': to }) },
    'react-i18next': locale ? { useTranslation: () => useTranslation(undefined, { i18n: locale }) } : fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg') },
    '@hugeicons/core-free-icons': new Proxy({}, { get: () => [] }),
    '@monkeyai/ui/components/button': { Button: ({ variant, size, ...props }: any) => React.createElement('button', props) },
    '@/shared/layout/PageHeader': { PageHeader: ({ title, sidebarTrigger = true }: any) => React.createElement('header', { 'data-sidebar-trigger': String(sidebarTrigger) }, title) },
    '@/features/sessions/MessageMetadata': { MessageDateSeparator: ({ at }: any) => React.createElement('div', { className: 'message-date-separator', 'data-at': at }) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config }) },
    '@/services/acp/operations': { acknowledgeOperation: async (receipt: unknown) => { receipts.push(receipt) } },
    '@/shared/notify-error': { notifyError() {} },
    '@/services/host': { host: { kind: 'electron', platform: 'darwin' }, windowTarget: () => undefined },
    '@/services/acp/uploads': { clientUploads: { subscribe: () => () => {}, getSnapshot: () => true } },
    './ComposerMenu': { ComposerMenu: () => React.createElement('button', { type: 'button', 'aria-label': 'composer.actions' }) },
    './ComposerControls': {
      PermissionControl: ({ mode, disabled }: any) => React.createElement('button', { disabled, 'data-mode': mode }),
      ContextUsage: () => null,
    },
    '@/features/sessions/TranscriptView': { UserMessage: ({ parts, local, children }: any) => React.createElement('div', { 'data-local': local }, ...parts.map((part: any, index: number) => React.createElement('span', { key: index }, part.text ?? part.name)), children) },
  })
  const creations = loader.load(loader.source('features/sessions/creation.ts'))
  token = creations.beginSessionCreation({ text: 'Task', attachments: [{ name: '图.png', uri: 'file:///图.png' }], returnTo: '/projects/p', mode: 'auto', modelName: 'Test Model' })
  const { SessionCreationPage } = loader.load(loader.source('pages/SessionCreationPage.tsx'))
  const container = document.createElement('div')
  const root = createRoot(container)
  function Landing() {
    const { id = '' } = routing.useParams()
    React.useEffect(() => { creations.finishSessionCreation(id) }, [id])
    return React.createElement('div', { 'data-session': id }, '对话页')
  }
  const router = realRouting ? routing.createMemoryRouter([
    { path: '/', element: React.createElement('div', { 'data-home': true }, '创建任务') },
    { path: '/sessions/creating/:id', element: React.createElement(SessionCreationPage) },
    { path: '/sessions/:id', element: React.createElement(Landing) },
  ], { initialEntries: ['/', `/sessions/creating/${token}`] }) : undefined
  const render = () => React.act(async () => root.render(React.createElement(React.StrictMode, null, router ? React.createElement(routing.RouterProvider, { router }) : React.createElement(SessionCreationPage))))
  t.after(async () => { await React.act(async () => root.unmount()); router?.dispose(); dom.close() })
  return { container, navigations, receipts, router, render, creations, token, unmount: () => React.act(async () => root.render(null)), update: (value: any) => React.act(async () => creations.updateSessionCreation(token, value)) }
}

test('请求尚未返回时已展示原文和附件，并显示创建状态', async t => {
  const f = await fixture(t)
  await f.render()
  assert.match(f.container.textContent!, /Task/)
  assert.match(f.container.textContent!, /图.png/)
  assert.equal(f.container.querySelector('[role="status"]')?.textContent, 'composer.activity.creating')
  assert.equal(f.navigations.length, 0)
  assert.ok(f.container.querySelector('[data-local="true"]'))
  assert.ok(f.container.querySelector('.chat-body > .conversation-outline[aria-hidden="true"]'), '与正式会话保留相同导航列')
  const column = f.container.querySelector('.chat-scroll > .chat-column')!
  assert.ok(column.classList.contains('gap-4') && column.classList.contains('py-6'), '消息列间距与正式会话一致')
  assert.ok(column.firstElementChild?.classList.contains('chat-sentinel'))
  assert.ok(column.lastElementChild?.classList.contains('chat-sentinel'))
  assert.equal(Number(column.querySelector('.message-date-separator')?.getAttribute('data-at')), f.creations.useSessionCreations.getState().entries[f.token].createdAt)
  assert.equal(f.container.querySelector('header')?.getAttribute('data-sidebar-trigger'), 'true', '创建期间仍可从页头展开侧栏')
  const composer = f.container.querySelector('.conversation-composer')!
  assert.ok(composer, '创建期间保留真实共享输入框')
  assert.equal(composer.querySelector<HTMLTextAreaElement>('textarea')?.value, '', '已发送的原文不能再次填入输入框')
  assert.ok(composer.querySelector('textarea')?.matches(':disabled'))
  assert.ok(composer.querySelector('.composer-send')?.matches(':disabled'))
  assert.ok(Array.from(composer.querySelectorAll('button')).every(button => button.matches(':disabled')), '创建期间配置、附件与展开按钮都不可操作')
  assert.equal(composer.querySelector('[data-mode]')?.getAttribute('data-mode'), 'auto')
  assert.match(composer.textContent!, /Test Model/)
  assert.equal(composer.closest('.overflow-y-auto'), null, '长消息独立滚动，不将输入框挤出视口')
})

test('创建成功替换真实路由，不新增一次返回历史', async t => {
  const f = await fixture(t)
  await f.render()
  await f.update({ sessionId: 'actual' })
  assert.deepEqual(f.navigations, [{ path: '/sessions/actual', options: { replace: true } }])
  assert.equal(f.container.querySelector('[data-redirect="/"]'), null, '导航已发起但旧页面还未卸载时，不能再触发回首页')
  assert.ok(f.container.querySelector('.conversation-composer textarea')?.matches(':disabled'), '路由交接完成前输入框保持可见且禁用')
  assert.equal(f.creations.useSessionCreations.getState().entries[f.token].sessionId, 'actual', '交接由真实会话页接管后清理')
})

test('真实路由先落到对话页再回收交接，返回键不会停在创建中页面', async t => {
  const f = await fixture(t, true)
  await f.render()
  await f.update({ sessionId: 'actual' })
  assert.equal(f.router!.state.location.pathname, '/sessions/actual')
  assert.equal(f.container.querySelector('[data-session]')?.getAttribute('data-session'), 'actual')
  assert.equal(f.container.querySelector('[data-home]'), null)
  assert.equal(f.creations.useSessionCreations.getState().entries[f.token], undefined)
  await React.act(async () => { await f.router!.navigate(-1) })
  assert.equal(f.router!.state.location.pathname, '/')
})

test('回收只移除已经落地的会话交接，重复挂载不影响其他任务', async t => {
  const f = await fixture(t)
  const other = f.creations.beginSessionCreation({ text: 'Other', attachments: [], returnTo: '/' })
  f.creations.updateSessionCreation(f.token, { sessionId: 'actual' })
  f.creations.finishSessionCreation('actual')
  f.creations.finishSessionCreation('actual')
  assert.equal(f.creations.useSessionCreations.getState().entries[f.token], undefined)
  assert.equal(f.creations.useSessionCreations.getState().entries[other].text, 'Other')
})

test('失败保留原文附件，返回原来的项目输入，不自动发送', async t => {
  const f = await fixture(t)
  await f.render()
  const error = new Error('creation failed')
  await f.update({ error })
  assert.deepEqual(f.receipts, [error])
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /creation failed/)
  assert.match(f.container.textContent!, /Task/)
  assert.match(f.container.textContent!, /图.png/)
  assert.equal(f.container.querySelector('[role="status"]'), null)
  assert.ok(f.container.querySelector('.conversation-composer textarea')?.matches(':disabled'), '失败时不接受会丢失的新草稿')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.equal(f.navigations[0].path, '/projects/p')
  assert.equal(f.creations.useSessionCreations.getState().entries[f.token], undefined)
})

for (const language of ['zh-CN', 'en-US'] as const) test(`${language} 必需连接器失败点名目录资源，可从设置回到同一份原稿`, async t => {
  const f = await fixture(t, true, await initTestI18n(language))
  await f.render()
  const error = Object.assign(new Error('Internal error'), { data: { details: 'required connector provider "test-connector" has no connected instance' } })
  await f.update({ error })
  const alert = f.container.querySelector('[role="alert"]')!
  assert.ok(alert.textContent?.includes(language === 'zh-CN' ? '文档搜索' : 'Document search'))
  assert.doesNotMatch(alert.textContent!, /test-connector|required connector provider/)
  const settings = Array.from(alert.querySelectorAll('button')).find(button => button.textContent === (language === 'zh-CN' ? '打开连接器设置' : 'Open connector settings'))!
  await React.act(async () => settings.click())
  assert.equal(f.router!.state.location.search, '?settings=tools')
  await React.act(async () => { await f.router!.navigate(-1) })
  assert.equal(f.router!.state.location.pathname, `/sessions/creating/${f.token}`)
  assert.equal(f.creations.useSessionCreations.getState().entries[f.token].text, 'Task')
  assert.match(f.container.textContent!, /图.png/)
  assert.deepEqual(f.receipts, [error])
})

test('专家依赖失败时在原稿上切换十语，按钮进入对应设置', async t => {
  const languages = DESKTOP_LOCALES.map(item => item.value)
  const locale = await initTestI18n(...languages)
  const f = await fixture(t, true, locale)
  await f.render()
  const cases = [
    { provider: 'test-connector', section: 'tools', action: 'capabilities.tools.openSettings', message: 'offlineConnector', detail: 'connected instance' },
    { provider: 'unlisted', section: 'experts', action: 'settings.experts.openSettings', message: 'missingUnknownConnector', detail: 'supplied server' },
    { provider: KNOWLEDGE_BASE_CONNECTOR_ID, section: 'knowledgeBases', action: 'settings.knowledgeBases.manage', message: 'offlineKnowledgeBase', detail: 'connected instance' },
  ]
  for (const [index, c] of cases.entries()) {
    const error = new Error(`required connector provider "${c.provider}" has no ${c.detail}`)
    await f.update({ error })
    for (const language of languages) {
      await React.act(async () => { await locale.changeLanguage(language) })
      const alert = f.container.querySelector('[role="alert"]')!
      const name = language === 'en-US' ? 'Document search' : '文档搜索'
      assert.ok(alert.textContent?.includes(locale.t('settings.experts.' + c.message, { name })), language)
      const action = [...alert.querySelectorAll('button')].find(button => button.textContent === locale.t(c.action))
      assert.ok(action, language)
      if (language === 'ja-JP') assert.ok(action.textContent?.includes(['コネクタ', 'エキスパート', 'ナレッジベース'][index]!))
      await React.act(async () => action.click())
      assert.equal(f.router!.state.location.search, '?settings=' + c.section)
      await React.act(async () => { await f.router!.navigate(-1) })
      assert.equal(f.creations.useSessionCreations.getState().entries[f.token].text, 'Task')
      assert.match(f.container.textContent!, /图.png/)
      assert.equal(f.receipts.length, index + 1)
    }
  }
})

test('账号错误已有通知时，首条消息下面只说明原稿去向', async t => {
  const f = await fixture(t)
  await f.render()
  await f.update({ error: '需要重新登录', accountErrorReported: true })
  assert.equal(f.container.querySelector('[role="alert"]'), null)
  assert.match(f.container.querySelector('[role="status"]')!.textContent!, /session.creationDraftKept/)
  assert.doesNotMatch(f.container.textContent!, /需要重新登录|session.creationFailedHint/)
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('button')!.click())
  assert.equal(f.navigations[0].path, '/projects/p')
})

test('用户离开后迟到的创建结果不抢回当前页面', async t => {
  const f = await fixture(t)
  await f.render()
  await f.unmount()
  await f.update({ error: new Error('creation failed') })
  assert.deepEqual(f.receipts, [])
  await f.update({ sessionId: 'actual' })
  assert.equal(f.navigations.length, 0)
})

test('刷新后交接不存在则返回首页，不重放创建请求', async t => {
  const f = await fixture(t)
  f.creations.useSessionCreations.setState({ entries: {} })
  await f.render()
  assert.equal(f.container.querySelector('[data-redirect]')?.getAttribute('data-redirect'), '/')
})
