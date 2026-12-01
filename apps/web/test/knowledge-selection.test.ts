/**
 * [INPUT]: 依赖真实知识库菜单、草稿投影和隔离账号查询。
 * [OUTPUT]: 验证默认库继承与单次覆盖、多选、首版草稿过滤、停用库取消、分页缩减、保存失败、功能缺失和连接器隐藏。
 * [POS]: 会话知识库选择的交互回归；不访问真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import * as knowledge from '../../../packages/protocol/src/knowledge-bases.ts'
import * as resources from '../../../packages/protocol/src/runtime-resources.ts'
import { errorMessage } from '../src/shared/errors.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

test('knowledge choices are independent from connector defaults and snapshots', () => {
  const loader = createSourceLoader({
    '@monkeyai/protocol': { ...knowledge, ...resources },
    '@/features/settings/connector-context': {},
    '@/features/settings/localized': { resourceSearchText: () => '' },
  })
  const { draftPreferences, replaceDraftChange, toolChoices } = loader.load(loader.source('widgets/capabilities/capability-choices.ts'))
  const connector = { id: knowledge.KNOWLEDGE_BASE_CONNECTOR_ID, name: '知识库', runtimeName: 'server_kb', tools: [], authorization_mode: 'none' }
  const config = { resourcePreferences: { enabled: { ['mcp/' + resources.connectorServerKey(connector.id)]: true }, knowledge_base_ids: ['default-kb'], tool_states: {}, builtin_tools: {}, connector_bindings: {} }, mcp: [], server: { connectors: [connector] } }
  const inherited = draftPreferences(config, [])
  assert.deepEqual(inherited.knowledge_base_ids, ['default-kb'])
  inherited.knowledge_base_ids?.push('draft-only')
  assert.deepEqual(config.resourcePreferences.knowledge_base_ids, ['default-kb'], 'draft changes cannot mutate defaults')
  assert.deepEqual(draftPreferences(config, [{ kind: 'knowledge_selection', ids: [] }]).knowledge_base_ids, [], 'explicit clearing overrides defaults')
  assert.deepEqual(draftPreferences(config, [{ kind: 'knowledge_selection' }]).knowledge_base_ids, [], 'legacy chat plans omitted ids when explicitly cleared')
  const changes = replaceDraftChange([{ kind: 'resource', id: 'rule/a', enabled: true }, { kind: 'knowledge_selection', ids: ['a'] }], { kind: 'knowledge_selection', ids: ['a', 'b'] })
  assert.equal(changes.length, 2)
  assert.deepEqual(draftPreferences(config, changes).knowledge_base_ids, ['a', 'b'])
  const state = { connectors: [connector], snapshot: { items: [{ kind: 'mcp_server', name: 'server_kb', enabled: true }, { id: 'mcp-tool/kb_search', kind: 'tool', name: 'kb_search', parent_id: 'mcp-server/server_kb' }] } }
  assert.deepEqual(toolChoices(config, draftPreferences(config, changes), state).connections, [])
  assert.deepEqual(config.resourcePreferences.knowledge_base_ids, ['default-kb'])
  assert.deepEqual(draftPreferences({ ...config, resourcePreferences: { ...config.resourcePreferences, knowledge_base_ids: undefined } }, []).knowledge_base_ids ?? [], [], 'legacy connector toggle cannot choose a knowledge base')
})

test('knowledge picker keeps selections across pages and reports save failures without checking the row', { timeout: UI_TEST_TIMEOUT }, async () => {
  const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
  const queries: Record<string, any>[] = []
  const items = ['Alpha', 'Beta', 'Gamma'].map((name, i) => ({ id: String(i), name, enabled: true, description: name + ' notes', learned_count: 1, document_count: 2 }))
  let fail = false, selected: string[] = []
  const loader = createSourceLoader({
    '@monkeyai/protocol': knowledge, 'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth },
    '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async (query: Record<string, any>) => {
      queries.push(query)
      const page = query.q ? items.filter(item => item.name.includes(query.q)) : query.page === 1 ? items.slice(0, 2) : items.slice(2)
      return { knowledge_bases: [{ id: 'draft', name: 'Unpublished knowledge base', has_effective_content: false }, ...page], total_count: query.q ? page.length + 1 : 22, page: query.page, page_size: 20 }
    } }) },
    '@/shared/errors': { errorMessage: (error: unknown) => String(error) },
  })
  const { KnowledgePicker } = loader.load(loader.source('widgets/capabilities/KnowledgePicker.tsx'))
  const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } = loader.load(loader.source('../../../packages/ui/src/components/dropdown-menu.tsx'))
  function Harness() {
    const [ids, setIds] = React.useState<string[]>([])
    return React.createElement(DropdownMenu, { defaultOpen: true },
      React.createElement(DropdownMenuTrigger, null, 'open'),
      React.createElement(DropdownMenuContent, null, React.createElement(KnowledgePicker, { ids, onManage() {}, onChange: async (change: { ids: string[] }) => {
        if (fail) throw new Error('save rejected')
        selected = change.ids; setIds(change.ids)
      } })))
  }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const row = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(item => item.textContent?.includes(label))!
  async function click(node: HTMLElement | undefined) { assert.ok(node); await React.act(async () => { node.click() }) }
  try {
    await React.act(async () => { root.render(React.createElement(Harness)) })
    assert.equal(queries[0].owner, 'all')
    assert.doesNotMatch(document.body.textContent!, /Unpublished knowledge base/)
    await click(row('Alpha')); await click(row('Beta'))
    assert.deepEqual(selected, ['0', '1'])
    await click([...document.querySelectorAll<HTMLElement>('button')].find(item => item.textContent === 'settings.knowledgeBases.next'))
    await click(row('Gamma'))
    assert.deepEqual(selected, ['0', '1', '2'])
    const input = document.querySelector<HTMLInputElement>('input')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alpha')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    assert.equal(row('Alpha').getAttribute('aria-checked'), 'true')
    fail = true
    await click(row('Alpha'))
    assert.deepEqual(selected, ['0', '1', '2'])
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /save rejected/)
    fail = false
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'settings.knowledgeBases.clearSelection'))
    assert.deepEqual(selected, [])
    assert.equal(row('Alpha').getAttribute('aria-checked'), 'false')
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('knowledge picker can remove a disabled selection and return from a page after the list shrinks', { timeout: UI_TEST_TIMEOUT }, async () => {
  const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
  const queries: number[] = []
  const items = [
    { id: 'selected', name: 'Selected disabled', enabled: false },
    { id: 'disabled', name: 'Unselected disabled', enabled: false },
  ]
  let shrunk = false, selected = ['selected']
  const loader = createSourceLoader({
    '@monkeyai/protocol': knowledge, 'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth }, '@/shared/errors': { errorMessage },
    '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async ({ page }: { page: number }) => {
      queries.push(page)
      shrunk ||= page === 2
      return { knowledge_bases: page === 1 ? items : [], total_count: shrunk ? items.length : 21, page, page_size: 20 }
    } }) },
  })
  const { KnowledgePicker } = loader.load(loader.source('widgets/capabilities/KnowledgePicker.tsx'))
  const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } = loader.load(loader.source('../../../packages/ui/src/components/dropdown-menu.tsx'))
  function Harness() {
    const [ids, setIds] = React.useState(selected)
    return React.createElement(DropdownMenu, { defaultOpen: true },
      React.createElement(DropdownMenuTrigger, null, 'open'),
      React.createElement(DropdownMenuContent, null, React.createElement(KnowledgePicker, { ids, onManage() {}, onChange: async (change: { ids: string[] }) => {
        selected = change.ids; setIds(change.ids)
      } })))
  }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'settings.knowledgeBases.' + name)
  try {
    await React.act(async () => { root.render(React.createElement(Harness)) })
    const rows = document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')
    assert.notEqual(rows[0].getAttribute('aria-disabled'), 'true', 'saved disabled knowledge can be removed')
    assert.equal(rows[1].getAttribute('aria-disabled'), 'true', 'disabled knowledge cannot be added')
    await React.act(async () => { rows[0].click() })
    assert.deepEqual(selected, [])
    await React.act(async () => { button('next')!.click() })
    assert.equal(document.querySelectorAll('[role="menuitemcheckbox"]').length, 0)
    const previous = button('previous')
    assert.ok(previous, 'the previous page remains reachable when total_count drops below one page')
    assert.equal(previous.disabled, false)
    assert.equal(button('next')!.disabled, true)
    await React.act(async () => { previous.click() })
    assert.deepEqual(queries, [1, 2, 1])
    assert.equal(document.querySelectorAll('[role="menuitemcheckbox"]').length, items.length)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('knowledge picker distinguishes unavailable features from retryable failures', { timeout: UI_TEST_TIMEOUT }, async t => {
  for (const scenario of [
    { name: 'unsupported', unavailable: true, ids: [] },
    { name: 'unsupported with saved selection', unavailable: true, ids: ['selected'] },
    { name: 'network failure', unavailable: false, ids: [] },
  ]) await t.test(scenario.name, async () => {
    let requests = 0, failing = true, selected = scenario.ids
    const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
    const loader = createSourceLoader({
      '@monkeyai/protocol': knowledge, 'react-i18next': fakeTranslation(),
      '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
      '@/entities/account/store': { useAuth }, '@/shared/errors': { errorMessage },
      '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async () => {
        requests++
        if (failing) throw scenario.unavailable ? { message: 'Invalid request', data: { reason: 'knowledge_unavailable' } } : new Error('connection_refused')
        return { knowledge_bases: [], total_count: 0, page: 1, page_size: 20 }
      } }) },
    })
    const { KnowledgePicker } = loader.load(loader.source('widgets/capabilities/KnowledgePicker.tsx'))
    const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } = loader.load(loader.source('../../../packages/ui/src/components/dropdown-menu.tsx'))
    function Harness() {
      const [ids, setIds] = React.useState(scenario.ids)
      return React.createElement(DropdownMenu, { defaultOpen: true },
        React.createElement(DropdownMenuTrigger, null, 'open'),
        React.createElement(DropdownMenuContent, null, React.createElement(KnowledgePicker, { ids, onManage() {}, onChange: async (change: { ids: string[] }) => {
          selected = change.ids; setIds(change.ids)
        } })))
    }
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    try {
      await React.act(async () => { root.render(React.createElement(Harness)) })
      const panel = document.querySelector<HTMLElement>('.capability-panel')!
      assert.doesNotMatch(panel.textContent!, /knowledge_unavailable|connection_refused/)
      assert.equal(requests, 1)
      if (scenario.unavailable) {
        assert.match(panel.querySelector('[role="status"]')!.textContent!, /settings\.knowledgeBases\.unavailableTitle/)
        assert.equal(panel.querySelector('[role="alert"]'), null)
        assert.equal(panel.querySelector('input'), null)
        assert.doesNotMatch(panel.textContent!, /session\.retry|settings\.knowledgeBases\.(manage|selectionHint)/)
        if (scenario.ids.length) {
          const clear = panel.querySelector<HTMLElement>('[role="menuitem"]')!
          assert.equal(clear.textContent, 'settings.knowledgeBases.clearSelection')
          await React.act(async () => { clear.click() })
          assert.deepEqual(selected, [])
          assert.equal(panel.querySelector('.capability-panel-footer'), null)
        }
      } else {
        assert.match(panel.querySelector('[role="alert"]')!.textContent!, /settings\.knowledgeBases\.loadError/)
        const retry = [...panel.querySelectorAll('button')].find(button => button.textContent === 'session.retry')!
        assert.ok(retry)
        failing = false
        await React.act(async () => { retry.click() })
        assert.equal(requests, 2)
        assert.equal(panel.querySelector('[role="alert"]'), null)
        assert.match(panel.textContent!, /settings\.knowledgeBases\.empty/)
      }
    } finally { await React.act(async () => root.unmount()); container.remove() }
  })
})
