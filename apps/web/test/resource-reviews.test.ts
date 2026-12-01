/**
 * [INPUT]: 依赖六类资源的分页、批次审核明细和账号管理页展示组件。
 * [OUTPUT]: 验证卡片按需打开审核意见、离线作者清单、逐对象授权状态、聚焦刷新期间的名单与写入状态，以及跨页读取。
 * [POS]: 服务端审核状态到管理视图的回归，不依赖线上账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readResourceInventory, resourceShareState } from '@monkeyai/protocol/resource-reviews'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const iconStubs = { '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} }
const dom = createMarkdownDom()
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
after(() => dom.close())

test('草稿跨页读取，目录中已有的修订按资源编号显示一次', async () => {
  const pending = { id: 'new', name: 'New resource', approval_id: 'receipt', reason: '', review_status: 'pending', has_effective_content: false }
  const rejected = { ...pending, id: 'live', name: 'Updated name', review_status: 'rejected', has_effective_content: true, reason: 'reviewer comment' }
  const pages: number[] = []
  const results = await readResourceInventory(async page => {
    pages.push(page)
    return { total: 101, items: page === 1 ? [...Array(99).fill({ id: 'published', name: 'Published resource', has_effective_content: true, review_status: null }), pending] : [rejected] }
  })
  assert.deepEqual(pages, [1, 2])
  const loader = createSourceLoader({ ...iconStubs, 'react-i18next': fakeTranslation() })
  const { ResourceReviewContext, DraftRows, DraftStatus, useDraftRows } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
  function View({ mine, search }: { mine: boolean; search: string }) {
    const { rows } = useDraftRows(mine, search, false, new Set(['live']))
    return React.createElement('ul', {}, React.createElement(DraftRows, { rows }), mine && React.createElement(DraftStatus, { id: 'live' }))
  }
  const view = (mine: boolean, search = '') => renderToStaticMarkup(React.createElement(ResourceReviewContext.Provider,
    { value: { inventory: new Map(results.map(row => [row.id, row])) } }, React.createElement(View, { mine, search })))
  assert.match(view(true), /New resource/)
  assert.match(view(true), /Published resource/)
  assert.match(view(true), /sharing\.published/)
  assert.doesNotMatch(view(true), /review\.null/)
  assert.match(view(true), /cardReview\.firstPublication\.pending/)
  assert.match(view(true), /cardReview\.revision\.rejected/)
  assert.doesNotMatch(view(true), /reviewer comment|sharing\.comment|Updated name|receipt/)
  assert.doesNotMatch(view(false), /New resource|reviewer comment/)
  assert.doesNotMatch(view(true, 'other'), /New resource/)
  await assert.rejects(readResourceInventory(async () => ({ total: 1, items: [{}] })))
  await assert.rejects(readResourceInventory(async () => ({ total: 1, items: [{ ...pending, review_status: null }] })))
  assert.deepEqual(await readResourceInventory(async () => null), [])
})

test('点击卡片标识才能看到对应意见、送审名称与可复制单号，编辑器直接展示意见', async () => {
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ ...iconStubs, 'react-i18next': fakeTranslation() })
  const { AuthorReview } = loader.load(loader.source('pages/settings/ReviewFeedback.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const reason = '请补上依据。\n保留原始引用。'
  const props = { status: 'rejected', reason, id: 'ticket-1', effective: true, submittedName: 'New name' }
  try {
    await React.act(async () => root.render(React.createElement(AuthorReview, { ...props, compact: true })))
    assert.doesNotMatch(container.textContent!, /请补上依据|ticket-1|New name/)
    const trigger = container.querySelector('button')!
    assert.match(trigger.textContent!, /cardReview\.revision\.rejected/)
    await React.act(async () => trigger.click())
    const popup = document.querySelector('[role=dialog]')!
    assert.equal(popup.querySelector('.review-comment p')?.textContent, reason)
    assert.equal(popup.querySelector('.review-ticket bdi')?.textContent, 'ticket-1')
    assert.equal(popup.querySelector('.review-submitted-name bdi')?.textContent, 'New name')
    assert.ok(popup.querySelector('button[aria-label="settings.resources.sharing.copyTicket"]'))
    assert.equal(container.querySelector('.review-ticket'), null)
    await React.act(async () => root.render(React.createElement(AuthorReview, props)))
    assert.equal(container.querySelector('.review-comment p')?.textContent, reason)
    assert.equal(document.querySelector('[role=dialog]'), null)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('六类资源的分享记录只保留当前资源的对象，已审核和已授权分别展示', () => {
  for (const kind of ['model', 'skill', 'rule', 'kb', 'connector', 'expert'] as const) {
    const target = { type: kind, id: 'resource', subject_type: 'group', subject_id: 'group', access_level: 'read_only', withdrawn: false }
    const request = { id: 'approval', requester_id: 'owner', status: 'approved', reason: '', waiting_for_content: true,
      resource_type: 'expert', resource_id: 'other', action: 'share', summary: { name: 'Expert', items: [target, { ...target, id: 'other' }] } }
    const response = { grants: [], requests: [request] }
    assert.throws(() => resourceShareState({ requests: [] }, 'owner', kind, 'resource'))
    assert.equal(resourceShareState(null, 'owner', kind, 'resource'), null)
    const [row] = resourceShareState(response, 'owner', kind, 'resource')!.reviews
    assert.deepEqual(row!.targets, [target])
    assert.equal(row!.status, 'approved')
    assert.equal(row!.waiting, false)
    assert.equal(resourceShareState(response, 'owner', kind, 'resource', true)!.reviews[0]!.waiting, true)
    assert.equal(resourceShareState({ ...response, pending_shares: [] }, 'owner', kind, 'resource', true)!.reviews[0]!.waiting, false)
    const pending = { subject_type: 'group', subject_id: 'group', name: 'Reviewers', requested_access_level: 'read_write',
      effective_access_level: 'read_only', approval_id: 'approval', status: 'waiting_for_content' }
    const snapshot = resourceShareState({ ...response, pending_shares: [pending] }, 'owner', kind, 'resource')!
    assert.deepEqual(snapshot.pending, [pending])
    assert.deepEqual(snapshot.recipients, { users: [], groups: [] })
    assert.equal(snapshot.reviews[0]!.waiting, true)
    assert.throws(() => resourceShareState({ ...response, pending_shares: [{ ...pending, effective_access_level: 'admin' }] }, 'owner', kind, 'resource'))
    assert.equal(resourceShareState({ grants: [], requests: [{ ...request, summary: { items: [{ ...target, withdrawn: true }, { ...target, id: 'other' }] } }] }, 'owner', kind, 'resource', true)!.reviews[0]!.waiting, false)
    assert.deepEqual(resourceShareState(response, 'owner', kind, 'unrelated')!.reviews, [])
    assert.throws(() => resourceShareState(response, 'recipient', kind, 'resource'))
    const only = { ...request, summary: { items: [target, { ...target, subject_id: 'removed', withdrawn: true }] } }
    const [single] = resourceShareState({ grants: [], requests: [only] }, 'owner', kind, 'resource')!.reviews
    assert.equal(single!.waiting, true)
    assert.equal(single!.targets[1]?.withdrawn, true)
  }
})

test('知识库的同一份批量申请按接收人展示等待状态、申请权限与现有权限', () => {
  const loader = createSourceLoader({ ...iconStubs, 'react-i18next': fakeTranslation() })
  const { ShareHistory } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
  const target = { type: 'kb', id: 'kb1', subject_type: 'user', subject_id: 'alice', access_level: 'read_write', withdrawn: false }
  for (const published of [true, false]) {
    const snapshot = resourceShareState({
      grants: published ? [{ user_id: 'alice', user: { id: 'alice', name: 'Alice' }, access_level: 'read_only' }] : [],
      requests: [{ id: 'review1', requester_id: 'owner', resource_type: 'kb', resource_id: 'kb1',
        status: published ? 'pending' : 'approved', action: 'permissions', waiting_for_content: !published,
        summary: { items: [target, { ...target, subject_id: 'bob', withdrawn: true }] } }],
      pending_shares: [{ subject_type: 'user', subject_id: 'alice', name: 'Alice', approval_id: 'review1',
        status: published ? 'pending' : 'waiting_for_content', requested_access_level: 'read_write', effective_access_level: published ? 'read_only' : null }],
    }, 'owner', 'kb', 'kb1')!
    const node = document.createElement('div')
    node.innerHTML = renderToStaticMarkup(React.createElement(ShareHistory, { history: { kind: 'kb', data: snapshot.reviews, pending: snapshot.pending }, names: new Map([['user/bob', 'Bob']]) }))
    const [alice, bob] = node.querySelectorAll('.review-target')
    assert.equal(node.querySelector('.review-record .review-status-line > .review-badge')?.getAttribute('data-status'), published ? 'pending' : 'approved')
    assert.match(alice!.textContent!, published ? /Alice.*requestedAccess.*read_write.*currentAccess.*read_only/ : /Alice.*waiting_for_content.*read_write.*noAccess/)
    assert.match(bob!.textContent!, /Bob.*revoked/)
    assert.doesNotMatch(bob!.textContent!, /waiting_for_content|alreadyShared/)
  }
})

test('驳回结论与撤回对象分别呈现，保留多行意见和当前直接权限', () => {
  const loader = createSourceLoader({ ...iconStubs, 'react-i18next': fakeTranslation() })
  const { ShareHistory } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
  const target = { type: 'kb', id: 'book', subject_type: 'user', subject_id: 'alice', access_level: 'read_write', withdrawn: true }
  const reason = '请缩小分享范围。\n只读权限已经够用。'
  const snapshot = resourceShareState({
    grants: [{ user_id: 'alice', access_level: 'read_only' }], pending_shares: [],
    requests: [{ id: 'ticket', requester_id: 'owner', resource_type: 'kb', resource_id: 'book',
      action: 'permissions', status: 'rejected', reason, waiting_for_content: false, summary: { items: [target] } }],
  }, 'owner', 'kb', 'book')!
  const node = document.createElement('div')
  node.innerHTML = renderToStaticMarkup(React.createElement(ShareHistory, { history: { data: snapshot.reviews, directAccess: snapshot.directAccess, pending: [] } }))
  assert.ok(node.querySelector('.review-record [data-status="rejected"]'))
  assert.ok(node.querySelector('.review-target [data-status="revoked"]'))
  assert.match(node.querySelector('.review-access')!.textContent!, /requestedAccess.*read_write.*currentAccess.*read_only/)
  assert.equal(node.querySelector('.review-comment p')!.textContent, reason)
  assert.equal(node.querySelector('.review-ticket bdi')!.textContent, 'ticket')
})

test('设备目录缺失时仍显示作者清单，获批后保留条目并移除原审核单', async () => {
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { ResourceReviewContext, OwnerInventoryFallback } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
  const node = document.body.appendChild(document.createElement('div')), root = createRoot(node)
  const initial = { id: 'skill-1', name: 'Author skill', has_effective_content: false, approval_id: 'review-ticket', review_status: 'pending' }
  try {
    for (const row of [initial, { ...initial, approval_id: null, review_status: null, has_effective_content: true }]) {
      const records = await readResourceInventory(async () => ({ total: 1, items: [row] }))
      await React.act(async () => root.render(React.createElement(ResourceReviewContext.Provider,
        { value: { inventory: new Map(records.map(item => [item.id, item])) } }, React.createElement(OwnerInventoryFallback))))
      assert.match(node.textContent!, /Author skill/)
      assert.equal(Boolean(node.querySelector('.review-trigger')), row.review_status === 'pending')
      assert.doesNotMatch(node.textContent!, /review-ticket/)
      assert.equal(node.textContent!.includes('sharing.published'), row.review_status === null)
      assert.equal(node.querySelector('[role=switch]'), null)
    }
  } finally { await React.act(async () => root.unmount()); node.remove() }
})

test('重开资源分区会重新读取六类资源的草稿和分享记录，状态变化后可见最新结果', async () => {
  const { createRoot } = await import('react-dom/client')
  const calls: string[] = []
  let status = 'pending'
  const scope = { user: { id: 'owner' }, server: { url: 'https://example.test' } }
  const loader = createSourceLoader({
    ...iconStubs, 'react-i18next': fakeTranslation(),
    '@/entities/account/store': { useAuth: (select: (s: { account: typeof scope }) => unknown) => select({ account: scope }) },
    '@/services/account': {
      readMemberResourcePolicy: async () => null,
      readResourceReview: async (method: string, p: { kind: string; id?: string; userId: string }) => {
        assert.equal(p.userId, 'owner')
        calls.push(method + '/' + p.kind)
        if (method.endsWith('/mine')) return { total: 1, items: [{ id: 'draft', name: 'Unpublished', approval_id: 'draft-request', review_status: status, has_effective_content: false }] }
        return { grants: [], requests: [{ id: p.id + '-share-request', requester_id: 'owner', action: 'share', resource_type: p.kind,
          resource_id: p.id, status, reason: status === 'rejected' ? 'Review note' : '', waiting_for_content: false,
          summary: { items: [{ type: p.kind, id: p.id, subject_type: 'user', subject_id: 'recipient', access_level: 'read_only', withdrawn: false }] } }] }
      },
    },
  })
  const { ResourceSettings } = loader.load(loader.source('pages/settings/ResourceSettings.tsx'))
  const { ShareHistory, useShareHistory, useDraftRows, DraftRows } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
  function Lists({ kind }: { kind: string }) {
    const history = useShareHistory(kind, 'published')
    const { rows } = useDraftRows(true)
    return React.createElement(React.Fragment, {}, React.createElement('ul', {}, React.createElement(DraftRows, { rows })),
      React.createElement(ShareHistory, { history, names: new Map([['user/recipient', 'Alex']]) }))
  }
  const node = document.body.appendChild(document.createElement('div')), root = createRoot(node)
  try {
    for (const kind of ['model', 'rule', 'kb', 'connector', 'skill', 'expert']) {
      for (const decision of ['pending', 'rejected']) {
        status = decision
        await React.act(async () => root.render(React.createElement(ResourceSettings, { kind, key: kind + decision }, React.createElement(Lists, { kind }))))
        assert.match(node.textContent!, /Unpublished/)
        assert.match(node.textContent!, /Alex/)
        assert.match(node.textContent!, /published-share-request/)
        assert.doesNotMatch(node.textContent!, /draft-share-request/)
        await React.act(async () => node.querySelector<HTMLButtonElement>('.review-disclosure')!.click())
        assert.match(node.textContent!, /draft-share-request/)
        assert.match(node.textContent!, new RegExp('review\\.' + decision))
        if (decision === 'rejected') assert.match(node.textContent!, /Review note/)
        assert.equal(node.querySelector('[role=switch]'), null)
      }
      assert.equal(calls.filter(path => path === '_monkeyai/resources/share-history/' + kind).length, 4)
    }
  } finally { await React.act(async () => root.unmount()); node.remove() }
})

test('分享弹窗在同一份账号快照中读取授权和申请，聚焦后丢弃已变为待审的选择', async () => {
  const { createRoot } = await import('react-dom/client')
  const group = { id: 'research', name: 'Research' }
  let pending = false, legacyReads = 0, writes = 0
  const store = {
    getRecipients: async () => { legacyReads++; return { users: [], groups: [] } },
    searchGroups: async () => [group],
    shareResource: async () => { writes++ },
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(), sonner: { toast: { success() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth: (select: (value: unknown) => unknown) => select({ account: { user: { id: 'me' } } }) },
    '@/features/settings/store': { useSettings: (select: (value: typeof store) => unknown) => select(store) },
  })
  const { ResourceSharingDialog } = loader.load(loader.source('pages/settings/sections/ResourceSharingDialog.tsx'))
  const { ResourceReviewContext } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
  let finishRefresh!: () => void
  const refresh = new Promise<void>(resolve => { finishRefresh = resolve })
  const snapshot = () => resourceShareState({
    grants: [{ user_id: 'existing', user: { id: 'existing', name: 'Existing member', email: 'existing@test.invalid' } }],
    pending_shares: pending ? [{ subject_type: 'group', subject_id: group.id, name: group.name, requested_access_level: 'read_only',
      effective_access_level: null, approval_id: 'review-2', status: 'waiting_for_content' }] : [],
    requests: [],
  }, 'me', 'rule', 'rule-1')
  const readShares = async () => {
    if (pending) await refresh
    return snapshot()
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(ResourceReviewContext.Provider,
      { value: { inventory: new Map(), readShares } }, React.createElement(ResourceSharingDialog, {
        resource: { kind: 'rule', id: 'rule-1', name: 'Rule' }, onClose() {},
      }))))
    const dialog = document.querySelector('[role=dialog]')!
    const click = async (label: string) => {
      const el = [...dialog.querySelectorAll<HTMLElement>('button,[role=checkbox]')].find(item => item.getAttribute('aria-label') === label || item.textContent === label)
      assert.ok(el, label)
      await React.act(async () => el.click())
    }
    const grants = () => dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!
    assert.match(grants().textContent!, /Existing member/)
    await click('settings.resources.sharing.groups')
    await click('Research (research)')
    assert.match(dialog.textContent!, /shareSelected count=1/)
    const existing = grants()
    pending = true
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    assert.equal(grants(), existing)
    assert.ok(existing.querySelector<HTMLButtonElement>('button')!.disabled)
    assert.doesNotMatch(dialog.textContent!, /settings.resources.sharing.loading/)
    await React.act(async () => finishRefresh())
    assert.equal(grants(), existing)
    assert.equal(existing.querySelector<HTMLButtonElement>('button')!.disabled, false)
    assert.match(dialog.textContent!, /review-2/)
    assert.doesNotMatch(dialog.textContent!, /shareSelected count=1/)
    assert.doesNotMatch(grants().textContent!, /Research/)
    assert.equal(legacyReads, 0)
    assert.equal(writes, 0)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})
