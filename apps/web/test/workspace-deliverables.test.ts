/**
 * [INPUT]: 真实成果组件、工作区状态与路由回调，以及隔离 DOM 和宿主替身。
 * [OUTPUT]: 验证查看更多显示完整去重数量并在对话右侧打开窄列居中列表、同款卡片不显示路径且保留三点菜单与返回工作区文件入口、聊天不展开且保留草稿和尺寸、不改全局偏好、文件和网址导航、来源与设备保留、远程回环禁用及内存隔离。
 * [POS]: 成果到工作区的接线回归；不连接账号、目录服务或真实浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { deviceFileKey, type SessionDelivery } from '@monkeyai/protocol'
import type { SessionChatSide } from '../src/shared/session-ui-state.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

async function fixture(t: TestContext, remote = false, side: SessionChatSide = 'right', language?: string) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } })
  const scope = { accountId: 'account', sessionId: 'parent' }
  const added: unknown[][] = [], copies: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (path: string) => { copies.push(path) } } })
  const prefWrites: Record<string, unknown>[] = []
  const prefs = { hydrated: true, workspaceChatSide: side, workspaceChatWidth: 440, workspaceChatHeight: 310, update(patch: Record<string, unknown>) { prefWrites.push(patch) } }
  const container = ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children)
  if (language) await initTestI18n(language)
  const loader = createSourceLoader({
    ...(language ? {} : { 'react-i18next': fakeTranslation() }),
    sonner: { toast: { success() {}, error() {} } },
    '@/shared/prefs/store': { usePrefs: Object.assign((select: (state: typeof prefs) => unknown) => select(prefs), { getState: () => prefs }) },
    'react-router': { useMatch: () => ({ params: { id: scope.sessionId } }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: { id: scope.accountId } }) },
    '@/services/host': { host: { kind: 'browser' }, windowTarget: () => remote ? { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', name: '测试设备', transport: 'relay' } : null },
    '@/services/terminal/index.ts': { clientTerminals: { subscribe: () => () => {}, snapshot: () => false } },
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/tabs': { Tabs: container, TabsContent: container, TabsList: container, TabsTrigger: container },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    './BrowserPane': { BrowserPane: () => null },
    './TerminalPane': { TerminalPane: () => null },
    './embedded-browser-lease': { useEmbeddedBrowserHolder: () => null },
    './FilesWorkspace': { FilesWorkspace: ({ view }: { view: { files?: { path: string } } }) => React.createElement('div', { 'data-reader': view.files?.path ?? '' }) },
  })
  const { useWorkspacePanel: store } = loader.load(loader.source('features/workspace/store.ts')) as typeof import('../src/features/workspace/store')
  const { SessionWorkspace, WorkspaceToolsPortal } = loader.load(loader.source('features/workspace/SessionWorkspace.tsx')) as typeof import('../src/features/workspace/SessionWorkspace')
  const { readSessionUiState } = loader.load(loader.source('shared/session-ui-state.ts')) as typeof import('../src/shared/session-ui-state')
  const { useContextPanel } = loader.load(loader.source('features/workspace/useContextPanel.ts')) as typeof import('../src/features/workspace/useContextPanel')
  const { WorkspacePanel } = loader.load(loader.source('features/workspace/WorkspacePanel.tsx')) as typeof import('../src/features/workspace/WorkspacePanel')
  const { DeliverableCards, DeliverableCard } = loader.load(loader.source('features/sessions/DeliverableCards.tsx')) as typeof import('../src/features/sessions/DeliverableCards')
  const ref = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 'child', path: 'report.pdf' }
  const record: SessionDelivery = { id: 'delivery', turnId: 'turn', messageId: 'reply', toolCallId: 'delivery', at: 1, first: true, revision: 1, failed: [], presentation: { status: 'not_requested' }, items: [
    ...Array.from({ length: 7 }, (_, index) => ({ id: String(index), target: '/source/report' + index + '.pdf', title: '报告 ' + index, kind: 'file' as const, preview: 'pdf' as const, index, verifiedAt: 1, fileRef: ref })),
    { id: 'url', target: 'https://example.com', title: '网页', kind: 'url', index: 7, verifiedAt: 1 },
  ] }
  const revision: SessionDelivery = { ...record, id: 'updated', items: [{ ...record.items[0]!, title: '最新报告' }] }
  function Conversation() {
    const panel = useContextPanel()
    return React.createElement(React.Fragment, null,
      React.createElement(DeliverableCards, { deliveries: [record, revision], sessionId: 'child', cwd: '/source', onOpenFile: panel.openWorkspaceFile, onOpenBrowser: panel.openBrowser }),
      React.createElement('textarea', { defaultValue: '未发送草稿' }),
      React.createElement(WorkspaceToolsPortal, { children: panel.panels.includes('files') && React.createElement(WorkspacePanel, { cwd: '/parent', fixedTab: 'files',
        renderDeliverable: (item, origin) => React.createElement(DeliverableCard, { item, sessionId: origin.sessionId, cwd: origin.cwd, onOpenFile: panel.openWorkspaceFile, onOpenBrowser: panel.openBrowser, onAddToChat: (...args) => { added.push(args) } }),
      }) }),
    )
  }
  function Page() {
    const panel = useContextPanel()
    return React.createElement(SessionWorkspace, { scope: panel.scope, visible: panel.visible, children: React.createElement(Conversation) })
  }
  const mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
  const render = () => React.act(async () => root.render(React.createElement(Page)))
  const click = (selector: string) => React.act(async () => mount.querySelector<HTMLButtonElement>(selector)!.click())
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved); else Reflect.deleteProperty(globalThis, 'localStorage')
    dom.close()
  })
  await render()
  return { mount, store, scope, ref, record, storage, prefs, prefWrites, added, copies, settle: dom.settle, readUi: () => readSessionUiState('account:parent'), render, click, view: () => store.getState().views['account:parent']! }
}

test('查看更多产物打开完整去重列表，文件与网址复用工作区导航且聊天始终一项', async t => {
  const f = await fixture(t, false, 'right', 'ar')
  const count = new Intl.NumberFormat('ar').format(8)
  assert.equal(f.mount.querySelector('.deliverables-toggle')!.textContent, 'عرض كل النتائج (' + count + ')')
  await React.act(async () => f.store.getState().showTool(f.scope, 'terminal'))
  await f.click('.deliverables-toggle')
  assert.equal(f.mount.querySelectorAll('.session-workspace-chat .deliverables-list .deliverable').length, 1)
  assert.equal(f.mount.querySelectorAll('.workspace-deliverable').length, 8)
  assert.equal(f.mount.querySelector('.workspace-deliverables-count')!.textContent, count + ' عناصر')
  assert.equal(f.mount.querySelector('.workspace-deliverable')!.textContent!.includes('最新报告'), true)
  assert.equal(f.view().directory, '')
  assert.deepEqual(f.view().directoryOrigin, { sessionId: 'child', cwd: '/source' })
  assert.deepEqual(f.view().panels, ['terminal', 'files'])
  await f.click('.deliverables-toggle')
  assert.deepEqual(f.view().panels, ['terminal', 'files'], '重复打开不追加第二个文件面板')
  await React.act(async () => (f.mount.querySelectorAll('.workspace-deliverables .deliverable-link')[2] as HTMLButtonElement).click())
  assert.deepEqual(f.view().files, { source: 'workspace', path: '/source/report2.pdf', label: '报告 2', fileRef: f.ref, mode: 'preview', origin: { sessionId: 'child', cwd: '/source' } })
  assert.equal(f.view().deliverables, undefined)
  assert.equal(f.mount.querySelector('[data-reader]')!.getAttribute('data-reader'), '/source/report2.pdf')
  await f.click('.deliverables-toggle')
  await React.act(async () => (f.mount.querySelectorAll('.workspace-deliverables .deliverable-link')[7] as HTMLAnchorElement).click())
  assert.equal(f.view().navigation?.url, 'https://example.com')
  assert.deepEqual(f.view().panels, ['terminal', 'files', 'browser'])
  assert.equal(f.mount.querySelectorAll('.session-workspace-chat .deliverables-list .deliverable').length, 1)
  // 产物区没有重复的目录入口，点击已有「文件」页签返回来源目录。
  await React.act(async () => f.store.getState().replaceTool(f.scope, 'files', 'files'))
  assert.equal(f.view().deliverables, undefined)
  assert.equal(f.view().files, null)
  assert.deepEqual(f.view().directoryOrigin, { sessionId: 'child', cwd: '/source' })
})

test('产物列表不写本地偏好，并按账号和会话隔离，普通文件与目录入口清除总览', async t => {
  const f = await fixture(t)
  await f.click('.deliverables-toggle')
  assert.ok(f.view().deliverables?.length)
  assert.equal([...f.storage.values()].join('').includes('/source/report'), false)
  assert.equal([...f.storage.values()].join('').includes('deliverables'), false)
  for (const other of [{ accountId: 'other', sessionId: 'parent' }, { accountId: 'account', sessionId: 'other' }]) {
    await React.act(async () => f.store.getState().restore(other))
    assert.equal(f.store.getState().views[other.accountId + ':' + other.sessionId]?.deliverables, undefined)
  }
  await React.act(async () => f.store.getState().selectFile(f.scope, { source: 'workspace', path: 'ordinary.md', mode: 'content' }))
  assert.equal(f.view().deliverables, undefined)
  await f.click('.deliverables-toggle')
  await React.act(async () => f.store.getState().openDirectory(f.scope, 'docs'))
  assert.equal(f.view().deliverables, undefined)
})

test('产物区复用无路径卡片及三点菜单，操作保留来源且不误开文件', async t => {
  const f = await fixture(t)
  await f.click('.deliverables-toggle')
  const overview = f.mount.querySelector('.workspace-deliverables')!
  assert.equal(overview.querySelector('summary')?.textContent, 'deliverables.labeldeliverables.itemTotal count=8')
  assert.doesNotMatch(overview.textContent!, /workspace.fileTree.all/)
  assert.equal(overview.querySelectorAll('.deliverable-card').length, 8)
  assert.equal(overview.querySelectorAll('.deliverable-more').length, 8)
  assert.doesNotMatch(overview.textContent!, /\/source\/|https:\/\//)
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const open = async () => { await f.click('.workspace-deliverables .deliverable-more'); await f.settle() }
  const choose = async (index: number) => { await React.act(async () => items()[index]!.click()); await f.settle() }
  await open()
  assert.deepEqual(items().map(item => item.textContent), ['deliverables.openFolder', 'deliverables.addToChat', 'files.reference.copy'])
  await choose(1)
  assert.deepEqual(f.added, [['', [{ name: 'report0.pdf', uri: 'device-file:' + deviceFileKey(f.ref), fileRef: f.ref }]]])
  assert.equal(f.view().files, null)
  assert.equal(f.view().deliverables?.length, 8)
  await open(); await choose(2)
  assert.deepEqual(f.copies, ['/source/report0.pdf'])
  assert.equal(f.added.length, 1)
  await open()
  assert.equal(items()[0].getAttribute('aria-disabled'), 'true', '普通浏览器不能用应用内目录代替系统文件夹')
  assert.equal(f.view().deliverables?.length, 8)
  assert.deepEqual(f.view().directoryOrigin, { sessionId: 'child', cwd: '/source' })
})

for (const side of ['right', 'top', 'bottom'] as const) {
  test(`从 ${side} 停靠打开产物时仅将本会话对话放左侧，并保留草稿与尺寸`, async t => {
    const f = await fixture(t, false, side)
    const chat = f.mount.querySelector<HTMLElement>('.session-workspace-chat')!
    const draft = f.mount.querySelector('textarea')!
    draft.value = '布局切换前的未发送草稿'
    assert.ok(f.mount.querySelector('.session-workspace.is-chat-' + side))
    await f.click('.deliverables-toggle')
    assert.ok(f.mount.querySelector('.session-workspace.is-chat-left'))
    assert.equal(f.mount.querySelector('.session-workspace-chat'), chat)
    assert.equal(f.mount.querySelector('textarea'), draft)
    assert.equal(draft.value, '布局切换前的未发送草稿')
    assert.equal(chat.style.width, '440px')
    assert.equal(f.readUi().workspaceChatSide, 'left')
    assert.equal(f.readUi().workspaceChatWidth, 440)
    assert.equal(f.readUi().workspaceChatHeight, 310)
    assert.equal(f.prefs.workspaceChatSide, side)
    assert.deepEqual(f.prefWrites, [])
  })
}

test('普通文件入口不改变对话停靠位置', async t => {
  const f = await fixture(t)
  await f.click('.deliverable-link')
  assert.ok(f.mount.querySelector('.session-workspace.is-chat-right'))
  assert.equal(f.readUi().workspaceChatSide, 'right')
  assert.deepEqual(f.prefWrites, [])
})

test('工作区完整总览保留远程回环地址但禁用打开', async t => {
  const f = await fixture(t, true)
  f.record.items[7] = { ...f.record.items[7]!, target: 'http://localhost:3000', loopback: true }
  await f.render()
  await f.click('.deliverables-toggle')
  const url = f.mount.querySelectorAll<HTMLButtonElement>('.workspace-deliverables .deliverable-link')[7]!
  assert.equal(url.disabled, true)
  assert.match(f.mount.querySelector('.workspace-deliverables')!.textContent!, /deliverables.remoteLoopback/)
  await React.act(async () => url.click())
  assert.equal(f.view().navigation, null)
  assert.deepEqual(f.view().panels, ['files'])
})
