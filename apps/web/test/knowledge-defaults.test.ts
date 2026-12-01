/**
 * [INPUT]: 依赖真实知识库分区、共享开关和隔离 DOM，注入账号目录与执行配置。
 * [OUTPUT]: 验证分类总数、首版草稿去重与审核入口、目录等待读取与失败回退、布局切换、默认启用和停用库取消。
 * [POS]: 知识库默认偏好的界面回归；设置仓库与 runtime 的落盘另由契约测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import * as protocol from '../../../packages/protocol/src/knowledge-bases.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const dom = createMarkdownDom()
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

test('knowledge counts remain category totals and defaults are independent of ownership and editing', { timeout: UI_TEST_TIMEOUT }, async () => {
  const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
  let failed = true, stopped = false, opens = 0
  let pendingMinePage: Promise<void> | undefined
  const errors: unknown[] = [], queries: { owner: string; q?: string; page_size: number }[] = []
  const totals: Record<string, number> = { team: 23, mine: 2, shared: 7 }
  const useSettings = create(() => ({
    config: { resourcePreferences: { knowledge_base_ids: ['other-default'] } },
    setKnowledgeBaseEnabled: async (id: string, enabled: boolean) => {
      if (failed) throw new Error('save rejected')
      const ids = useSettings.getState().config.resourcePreferences.knowledge_base_ids
      useSettings.setState({ config: { resourcePreferences: { knowledge_base_ids: enabled ? [...ids, id] : ids.filter(value => value !== id) } } })
    },
  }))
  const loader = createSourceLoader({
    './shared': { RefreshResources: () => null },
    '@monkeyai/protocol': protocol, 'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth }, '@/features/settings/store': { useSettings },
    '@/shared/markdown/Markdown': { Markdown: () => null },
    '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async (query: typeof queries[number]) => {
      queries.push(query)
      if (query.owner === 'mine' && query.page_size > 1) await pendingMinePage
      const item = { id: query.owner, name: query.owner, enabled: !stopped, ownership_type: query.owner === 'team' ? 'system' : 'user', user: { id: query.owner === 'mine' ? 'me' : 'other', name: 'Creator' }, document_count: 0, learned_count: 0 }
      const nativeDraft = { id: 'draft', name: 'First edition', has_effective_content: false, enabled: false, review_status: 'rejected', approval_id: 'approval-first', reason: 'Needs citations' }
      return { knowledge_bases: query.q ? [] : query.owner === 'mine' && query.page_size > 1 ? [item, nativeDraft] : [item], total_count: query.q ? 0 : totals[query.owner], page: 1, page_size: query.page_size }
    } }) },
    '@/services/host': { host: { kind: 'electron', knowledgeBases: { open: async () => { opens++ } } } },
    'react-router': { useNavigate: () => () => {} },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: () => null }, '@/features/settings/ExpertAvatarFallback': { ExpertAvatarFallback: () => null },
    '../shared': { useSettingsData: () => ({ config: useSettings(s => s.config) }), SectionHint: ({ children }: { children: React.ReactNode }) => React.createElement('p', null, children) },
    '@/shared/errors': { errorMessage: String, friendlyError: String },
    sonner: { toast: { error: (error: unknown) => errors.push(error), success() {} } },
  })
  const { KnowledgeBasesSection } = loader.load(loader.source('pages/settings/sections/KnowledgeBasesSection.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const counts = () => [...container.querySelectorAll('[role="tab"] > span')].map(node => node.textContent)
  const toggle = () => container.querySelector<HTMLElement>('[role="switch"]')!
  async function click(node: HTMLElement | null) { assert.ok(node); await React.act(async () => { node.click() }) }
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgeBasesSection)) })
    assert.deepEqual(counts(), ['23', '2', '7'])
    assert.equal(container.querySelector('.knowledge-card-menu'), null)
    assert.equal(toggle().getAttribute('aria-checked'), 'false')
    await click(toggle())
    assert.equal(toggle().getAttribute('aria-checked'), 'false', 'failed save must not appear enabled')
    assert.deepEqual(errors, ['Error: save rejected'])
    failed = false
    await click(toggle())
    assert.equal(toggle().getAttribute('aria-checked'), 'true')
    const card = container.querySelector('.knowledge-card')
    const defaultSwitch = toggle()
    const queryCount = queries.length
    for (const layout of ['list', 'grid']) {
      await click(container.querySelector(`button[aria-label="settings.resources.${layout}"]`))
      assert.equal(container.querySelector('[data-resource-layout]')!.getAttribute('data-resource-layout'), layout)
      assert.equal(container.querySelector('.knowledge-card'), card)
      assert.equal(toggle(), defaultSwitch)
      assert.equal(toggle().getAttribute('aria-checked'), 'true')
    }
    assert.equal(queries.length, queryCount, 'layout switching does not reload knowledge or counts')
    assert.deepEqual(useSettings.getState().config.resourcePreferences.knowledge_base_ids, ['other-default', 'team'])
    assert.equal(opens, 0)
    const input = container.querySelector<HTMLInputElement>('input[aria-label="settings.knowledgeBases.search"]')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'no match')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    assert.deepEqual(counts(), ['23', '2', '7'], 'search does not replace category totals')
    assert.equal(queries.filter(query => query.page_size === 1).length, 3, 'typing does not refetch all counts')
    assert.equal(container.querySelector('.knowledge-pagination'), null)
    await click(container.querySelector('[role="tab"][aria-label="settings.resources.categories.shared"]'))
    assert.equal(container.querySelector('.knowledge-card-menu'), null, 'shared resources remain read-only')
    await click(toggle())
    assert.deepEqual(useSettings.getState().config.resourcePreferences.knowledge_base_ids, ['other-default', 'team', 'shared'])
    stopped = true
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    assert.notEqual(toggle().getAttribute('aria-disabled'), 'true', 'a disabled knowledge base can still be removed from defaults')
    await click(toggle())
    assert.deepEqual(useSettings.getState().config.resourcePreferences.knowledge_base_ids, ['other-default', 'team'])
    assert.equal(toggle().getAttribute('aria-disabled'), 'true', 'disabled knowledge cannot be newly enabled')
    await click(container.querySelector('[role="tab"][aria-label="settings.resources.categories.mine"]'))
    const nativeDraft = [...container.querySelectorAll('li')].find(row => row.textContent?.includes('First edition'))
    assert.ok(nativeDraft)
    assert.match(nativeDraft.textContent!, /cardReview\.firstPublication\.rejected/)
    assert.doesNotMatch(nativeDraft.textContent!, /approval-first|Needs citations/)
    await click(nativeDraft.querySelector('.review-trigger'))
    const feedback = document.querySelector('.review-popover')!
    assert.equal(feedback.querySelector('.review-ticket bdi')?.textContent, 'approval-first')
    assert.equal(feedback.querySelector('.review-comment p')?.textContent, 'Needs citations')
    assert.equal(opens, 0)
    assert.equal(nativeDraft.querySelector('[data-knowledge-id], [role="switch"], .knowledge-card-menu'), null)
    const { ResourceReviewContext } = loader.load(loader.source('pages/settings/ResourceReviews.tsx'))
    const inventory = new Map([['draft', { id: 'draft', name: 'First edition', effective: false, status: 'rejected', approvalId: 'approval-first', reason: 'Needs citations' }]])
    await React.act(async () => root.render(React.createElement(ResourceReviewContext.Provider, { value: { inventory } }, React.createElement(KnowledgeBasesSection))))
    let failPage!: (error: Error) => void
    pendingMinePage = new Promise((_, reject) => { failPage = reject })
    await click(container.querySelector('[role="tab"][aria-label="settings.resources.categories.mine"]'))
    assert.ok(container.querySelector('[role=status][aria-label="settings.common.loading"]'))
    assert.equal(container.querySelector('.review-draft'), null)
    await React.act(async () => failPage(new Error('catalog offline')))
    assert.match(container.querySelector('.review-draft')!.textContent!, /First edition/)
    pendingMinePage = undefined
    await click(container.querySelector('button[aria-label="settings.resources.refresh"]'))
    assert.deepEqual(counts(), ['23', '2', '7'])
    assert.equal(container.textContent!.split('First edition').length, 2)
  } finally { await React.act(async () => { root.unmount() }); container.remove() }
})
