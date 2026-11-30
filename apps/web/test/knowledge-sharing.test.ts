/**
 * [INPUT]: 依赖真实知识库分区与共享弹窗、隔离 DOM，以及账号和请求替身。
 * [OUTPUT]: 验证共享禁用后的接收者查看与撤销。 验证创建者授权、撤销与失败重试，专家部分共享后十语切换时保留原始知识库名和授权范围，摘要刷新、账号隔离及执行设备离线时的账号路由。覆盖混合授权结果和旧 runtime 的回读确认。
 * [POS]: 知识库复用资源共享的交互回归；不向真实账号写入授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import * as knowledge from '../../../packages/protocol/src/knowledge-bases.ts'
import { ROOT_GROUP_ID } from '../../../packages/protocol/src/resources.ts'
import type { ShareTargets, ShareableResourceType } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const dom = createMarkdownDom()
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

test('knowledge sharing uses the account proxy while the execution device is offline and preserves its configuration', async () => {
  for (const relay of [false, true]) {
    let connections = 0
    const calls: unknown[][] = []
    let respond = async (method: string): Promise<unknown> => method.endsWith('/recipients') ? { users: [], groups: [] } : method.endsWith('/search') ? [] : { config: { viewRevision: 99, source: 'account' } }
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => { connections++; throw new Error('execution device offline') } },
      '@/services/host': { windowTarget: () => relay ? { transport: 'relay' } : undefined, host: { kind: 'electron', accountRequest: async (method: string, params: unknown) => {
        calls.push([method, params])
        return { result: await respond(method) }
      } } },
    })
    const { useSettings } = loader.load(loader.source('features/settings/store.ts'))
    const executionConfig = { viewRevision: 11, source: 'execution' }
    useSettings.setState({ config: executionConfig })
    assert.deepEqual(await useSettings.getState().getRecipients('kb', 'mine'), { users: [], groups: [] })
    const outcome = await useSettings.getState().shareResource('kb', 'mine', { user_ids: ['alice'] })
    assert.equal(outcome.results[0].status, 'unconfirmed', '旧 runtime 丢失回执时仅信任已生效的授权')
    await useSettings.getState().searchUsers('Alice')
    await useSettings.getState().searchGroups('')
    await useSettings.getState().searchGroups('Engineering', 20)
    assert.deepEqual(calls, [
      ['_monkeyai/resources/recipients', { kind: 'kb', id: 'mine' }],
      ['_monkeyai/resources/share', { kind: 'kb', id: 'mine', user_ids: ['alice'], remove: false }],
      ['_monkeyai/resources/recipients', { kind: 'kb', id: 'mine' }],
      ['_monkeyai/users/search', { q: 'Alice', limit: 20 }],
      ['_monkeyai/groups/search', { q: '', limit: 100 }],
      ['_monkeyai/groups/search', { q: 'Engineering', limit: 20 }],
    ])
    assert.equal(connections, 0)
    assert.equal(useSettings.getState().config, executionConfig, 'account sharing cannot replace the execution view')
    for (const action of [() => useSettings.getState().getRecipients('kb', 'mine'), () => useSettings.getState().shareResource('kb', 'mine', { group_ids: ['team'] }), () => useSettings.getState().searchUsers('Alice')]) {
      respond = async () => { useSettings.getState().reset(); return { users: [], groups: [] } }
      await assert.rejects(action(), /Account changed/)
      assert.equal(useSettings.getState().config, null)
    }
    assert.equal(connections, 0)
  }
})

test('knowledge owners share with users and groups; recipients remain read-only and account switches close sharing', { timeout: UI_TEST_TIMEOUT }, async () => {
  const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
  const alice = { id: 'alice', name: 'Alice', email: 'alice@example.test' }
  const group = { id: 'engineering', name: 'Engineering' }
  let users: typeof alice[] = [], groups: typeof group[] = [], lists = 0, opens = 0, failShare = false
  const reads: unknown[][] = [], writes: unknown[][] = []
  const team = { id: 'team', name: '团队资料', ownership_type: 'system', user: { id: 'me', name: '我' }, document_count: 1, learned_count: 1, index_job_summary: {} }
  const mine = { ...team, id: 'mine', name: '个人资料', ownership_type: 'user' }
  const received = { ...mine, id: 'received', name: '他人资料', user: { id: 'other', name: '其他人' } }
  const client = { list: async ({ owner }: { owner: string }) => {
    lists++
    return { knowledge_bases: [owner === 'mine' ? { ...mine, shared_users: users, shared_groups: groups } : owner === 'shared' ? received : team], total_count: 1, page: 1, page_size: 20 }
  } }
  const useSettings = create(() => ({
    getRecipients: async (kind: ShareableResourceType, id: string) => { reads.push([kind, id]); return { users, groups } },
    searchUsers: async () => [alice],
    searchGroups: async () => [group],
    shareResource: async (kind: ShareableResourceType, id: string, targets: ShareTargets, remove = false) => {
      writes.push([kind, id, targets, remove])
      if (failShare) throw new Error('connection_refused')
      if (targets.user_ids) users = remove ? [] : [alice]
      if (targets.group_ids) groups = remove ? [] : [group]
      return { results: [
        ...(targets.user_ids ?? []).map(subject_id => ({ subject_type: 'user', subject_id })),
        ...(targets.group_ids ?? []).map(subject_id => ({ subject_type: 'group', subject_id })),
      ].map(row => ({ ...row, resource_type: kind, resource_id: id, status: 'effective' })) }
    },
  }))
  const loader = createSourceLoader({
    './shared': { RefreshResources: () => null },
    '@monkeyai/protocol': { ...knowledge, ROOT_GROUP_ID }, 'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth }, '@/features/settings/store': { useSettings },
    '@/shared/markdown/Markdown': { Markdown: () => null },
    '@/services/knowledge-bases': { knowledgeClient: () => client },
    '@/services/host': { host: { kind: 'electron', knowledgeBases: { open: async () => { opens++ } } } },
    'react-router': { useNavigate: () => () => {} },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: () => null },
    '@/features/settings/ExpertAvatarFallback': { ExpertAvatarFallback: () => null },
    '@/shared/errors': { errorMessage: (error: unknown) => String(error), friendlyError: (error: unknown) => String(error) },
    '../shared': { useSettingsData: () => ({ config: null }), SectionHint: ({ children }: { children: React.ReactNode }) => React.createElement('p', null, children) },
    sonner: { toast: { success() {}, error() {} } },
  })
  const { KnowledgeBasesSection } = loader.load(loader.source('pages/settings/sections/KnowledgeBasesSection.tsx'))
  const { ResourcePolicyContext } = loader.load(loader.source('pages/settings/ResourcePolicy.tsx'))
  const page = (share: string) => React.createElement(ResourcePolicyContext.Provider, { value: { kind: 'kb', policy: { kb: { write: 'allow', share } } } }, React.createElement(KnowledgeBasesSection))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  async function click(label: string) {
    const button = [...document.querySelectorAll<HTMLElement>('button, [role="checkbox"]')].find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label)
    assert.ok(button, `missing control: ${label}`)
    await React.act(async () => { button.click() })
    await dom.settle()
  }
  const shareLabel = 'settings.resources.sharing.title name=个人资料'
  try {
    await React.act(async () => { root.render(page('allow')) })
    assert.equal(container.querySelector('.knowledge-card-menu'), null, 'system resources cannot be shared even when their creator is the current user')
    await click('settings.resources.categories.shared')
    assert.equal(container.querySelector('.knowledge-card-menu'), null, 'received knowledge cannot be shared or edited')
    await click('settings.resources.categories.mine')
    await click(shareLabel)
    assert.equal(opens, 0, 'sharing must not open the native knowledge window')
    assert.deepEqual(reads, [['kb', mine.id]])
    const dialog = document.querySelector('[role="dialog"]')!
    assert.match(dialog.textContent!, /settings.resources.sharing.description/)
    const input = dialog.querySelector<HTMLInputElement>('#resource-share-search')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alice')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    await click('Alice (alice@example.test)')
    await click('settings.resources.sharing.groups')
    await click('Engineering (engineering)')
    failShare = true
    await click('settings.resources.sharing.shareSelected count=2')
    const failure = dialog.querySelector('[role="alert"]')!
    assert.equal(failure.querySelector('p')!.textContent, 'settings.resources.sharing.actionFailed')
    assert.equal(failure.querySelector('summary')!.textContent, 'errors.showDetails')
    assert.equal(failure.querySelector('details')!.open, false, 'technical details stay collapsed')
    assert.match(failure.querySelector('details')!.textContent!, /connection_refused/)
    assert.match(dialog.textContent!, /settings.resources.sharing.selected count=2/)
    assert.match(dialog.textContent!, /settings.resources.sharing.none/, 'failed writes cannot appear as granted')
    assert.equal(dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]'), null)
    failShare = false
    await click('settings.resources.sharing.shareSelected count=2')
    const grant = ['kb', mine.id, { user_ids: ['alice'], group_ids: ['engineering'] }, false]
    assert.deepEqual(writes, [grant, grant], 'retry uses exactly the retained selection')
    assert.equal(dialog.querySelector('[role="alert"]'), null)
    assert.equal(dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!.children.length, 2, 'retry does not duplicate recipients')
    await React.act(async () => root.render(page('deny')))
    assert.equal(dialog.querySelector('#resource-share-search'), null)
    assert.match(dialog.textContent!, /shareDenied/)
    failShare = true
    await click('settings.resources.sharing.revokeUser name=Alice (alice@example.test)')
    assert.equal(dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!.children.length, 2, 'failed revocation retains the current grant')
    failShare = false
    await click('settings.resources.sharing.revokeUser name=Alice (alice@example.test)')
    assert.deepEqual(writes.at(-1), ['kb', mine.id, { user_ids: ['alice'] }, true])
    const beforeClose = lists
    await click('settings.resources.sharing.close')
    assert.ok(lists > beforeClose, 'closing sharing refreshes the separately paged knowledge list')
    assert.match(container.querySelector('.knowledge-card .resource-card-metadata')!.textContent!, /settings.resources.sharing.sharedGroups count=1/)
    await click(shareLabel)
    await React.act(async () => { useAuth.setState({ account: { user: { id: 'next' }, server: { url: 'https://other.test' } } }) })
    await dom.settle()
    assert.equal(document.querySelector('[role="dialog"]'), null, 'old-account sharing is closed')
    assert.equal(container.querySelector('.knowledge-card-menu'), null)
  } finally {
    await React.act(async () => { root.unmount() })
    container.remove()
  }
})

test('专家共享后切换语言会更新知识库列表，撤销只影响选中的分组', async t => {
  const locales = DESKTOP_LOCALES.map(locale => locale.value)
  const i18n = await initTestI18n(...locales)
  const names = ['Roadmap · 2026', '手册 A', 'دليل']
  const group = { id: 'research', name: 'Research' }
  const writes: unknown[][] = []
  const useSettings = create(() => ({
    getRecipients: async () => ({ users: [], groups: [] }),
    searchGroups: async () => [group],
    shareResource: async (...args: unknown[]) => {
      writes.push(args)
      return { results: [{ resource_type: 'expert', resource_id: 'expert', subject_type: 'group', subject_id: group.id, status: 'effective' }], unshared_knowledge_bases: names.map((name, i) => ({ id: String(i), name, reason: 'cannot_manage_visibility' })) }
    },
  }))
  const loader = createSourceLoader({
    '@/entities/account/store': { useAuth: create(() => ({ account: { user: { id: 'owner' } } })) },
    '@/features/settings/store': { useSettings }, sonner: { toast: { success() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { ResourceSharingDialog } = loader.load(loader.source('pages/settings/sections/ResourceSharingDialog.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  await React.act(async () => root.render(React.createElement(ResourceSharingDialog, { resource: { id: 'expert', name: 'Review', kind: 'expert' }, onClose() {} })))
  const dialog = document.querySelector('[role=dialog]')!
  async function click(label: string) {
    const button = [...dialog.querySelectorAll<HTMLElement>('button, [role=checkbox]')].find(el => el.getAttribute('aria-label') === label || el.textContent === label)
    assert.ok(button, label)
    await React.act(async () => button.click())
  }
  const prefix = 'settings.resources.sharing.'
  await click(i18n.t(prefix + 'groups'))
  await click('Research (research)')
  await click(i18n.t(prefix + 'shareSelected', { count: 1 }))
  for (const locale of locales) {
    await React.act(async () => { await i18n.changeLanguage(locale) })
    const books = new Intl.ListFormat(locale).format(names)
    const notice = [...dialog.querySelectorAll('[role=status]')].find(el => el.textContent?.includes(books))
    assert.equal(notice?.textContent, i18n.t('settings.experts.shareSkippedKnowledge', { names: books }), locale)
    if (locale === 'fr-FR') assert.match(notice!.textContent!, /L’expert a été partagé/)
    if (locale === 'es-419') assert.match(notice!.textContent!, /Se compartió el experto/)
    if (locale === 'ru-RU') assert.match(notice!.textContent!, /Доступ к эксперту предоставлен/)
    if (locale === 'ar') assert.ok(dialog.querySelector('button[aria-label^="إيقاف المشاركة مع"]'))
    const total = i18n.t(prefix + 'sharedUsersAndGroups', { users: 12345, groups: 1234 })
    for (const n of [12345, 1234]) assert.ok(total.includes(new Intl.NumberFormat(locale).format(n)), locale)
  }
  assert.deepEqual(writes, [['expert', 'expert', { group_ids: ['research'] }]])
  await click(i18n.t(prefix + 'revokeUser', { name: 'Research (research)' }))
  assert.deepEqual(writes[1], ['expert', 'expert', { group_ids: ['research'] }, true])
  assert.ok(!dialog.textContent?.includes(names[0]))
})

test('sharing shows only effective grants and keeps pending, denied and unpublished targets separate', async t => {
  const statuses = ['effective', 'pending', 'denied', 'waiting_for_content'] as const
  const groups = [...statuses, 'omitted'].map(id => ({ id, name: id }))
  let writes = 0
  const notices: string[] = []
  const useSettings = create(() => ({
    getRecipients: async () => ({ users: [], groups: [] }),
    searchGroups: async () => groups,
    shareResource: async () => {
      writes++
      return { results: statuses.map(status => ({ resource_type: 'rule', resource_id: 'r', subject_type: 'group', subject_id: status, status, ...(status === 'pending' && { approval_id: 'review-1' }) })) }
    },
  }))
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/entities/account/store': { useAuth: create(() => ({ account: { user: { id: 'owner' } } })) },
    '@/features/settings/store': { useSettings }, sonner: { toast: { success(message: string) { notices.push(message) } } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { ResourceSharingDialog } = loader.load(loader.source('pages/settings/sections/ResourceSharingDialog.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  await React.act(async () => root.render(React.createElement(ResourceSharingDialog, { resource: { id: 'r', name: 'rule', kind: 'rule' }, onClose() {} })))
  const dialog = document.querySelector('[role=dialog]')!
  async function click(label: string) {
    const target = [...dialog.querySelectorAll<HTMLElement>('button, [role=checkbox]')].find(el => el.getAttribute('aria-label') === label || el.textContent === label)
    assert.ok(target, label)
    await React.act(async () => target.click())
  }
  await click('settings.resources.sharing.groups')
  for (const group of groups) await click(group.name)
  await click('settings.resources.sharing.shareSelected count=5')
  assert.equal(writes, 1)
  assert.deepEqual(notices, ['settings.resources.sharing.sharedTargets count=1'])
  const effective = dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!
  assert.equal(effective.querySelectorAll('li').length, 1)
  assert.match(effective.textContent!, /effective/)
  const feedback = dialog.querySelector('ul[role=status]')!
  for (const status of statuses.slice(1)) assert.ok(feedback.textContent!.includes('outcome.' + status))
  assert.match(feedback.textContent!, /review-1/)
  assert.match(feedback.textContent!, /omitted.*outcome.unconfirmed/)
})
