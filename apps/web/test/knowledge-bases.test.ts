/**
 * [INPUT]: 依赖知识库客户端、真实 React 页面与隔离 DOM，替换账号传输。
 * [OUTPUT]: 验证账号隔离、按类别刷新总数与分页、导入的精确边界及五种失败、只读权限、原生窗口与目录、原 ETag，以及功能缺失空态、网络重试和轮询刷新。 修改简介时保留待审名称并使用详情版本。
 * [POS]: 桌面知识库资源接入回归；不写真实服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create } from 'zustand'
import * as protocol from '../../../packages/protocol/src/knowledge-bases.ts'
import { errorMessage } from '../src/shared/errors.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const dom = createMarkdownDom()
const { createRoot } = await import('react-dom/client')
after(() => dom.close())

test('knowledge client pins account, discards late responses and never retries writes', async () => {
  let current = true, calls = 0
  let resolve!: (value: unknown) => void
  const loader = createSourceLoader({
    '@monkeyai/protocol': protocol,
    './account': { requestAccount: (method: string, params: Record<string, unknown>) => {
      calls++
      assert.equal(method, '_monkeyai/kb/save')
      assert.equal(params.serverUrl, 'https://server.test')
      assert.equal(params.userId, 'owner')
      assert.equal(params.etag, '"3"')
      return new Promise(done => { resolve = done })
    } },
  })
  const { knowledgeClient } = loader.load(loader.source('services/knowledge-bases.ts'))
  const client = knowledgeClient({ userId: 'owner', serverUrl: 'https://server.test' }, () => current)
  const saved = client.save({ name: '资料', description: '' }, 'kb', '"3"')
  current = false
  resolve({ resource: { id: 'kb' }, etag: '"4"' })
  await assert.rejects(saved, /account_changed/)
  await assert.rejects(client.save({ name: '资料', description: '' }), /account_changed/)
  assert.equal(calls, 1)
})

test('knowledge import preserves UTF-8 Markdown and rejects binary, oversized and empty input', async () => {
  const loader = createSourceLoader({ '@monkeyai/protocol': protocol, './account': {} })
  const { readKnowledgeFile, KnowledgeFileError } = loader.load(loader.source('services/knowledge-bases.ts'))
  const content = '# 规则\n\n保持原文。'
  const result = await readKnowledgeFile(new File([content], '规则.md', { type: 'text/markdown' }))
  assert.equal(result.content, content)
  assert.equal(result.source_type, 'file')
  assert.equal(result.size_bytes, new TextEncoder().encode(content).length)
  for (const name of ['规则.md', '规则.MARKDOWN', '规则.txt']) {
    for (const type of ['', 'text/plain', 'text/markdown']) {
      const imported = await readKnowledgeFile(new File([content], name, { type }))
      assert.equal(imported.mime_type, name.endsWith('.txt') ? 'text/plain' : 'text/markdown', 'preview format follows the accepted extension, regardless of OS MIME metadata')
      assert.equal(imported.content, content)
    }
  }
  const limit = protocol.KNOWLEDGE_DRAFT_FILE_MAX_BYTES
  const boundary = new File(['é'.repeat(limit / 2)], 'guide.MARKDOWN')
  assert.equal((await readKnowledgeFile(boundary)).size_bytes, limit)
  const unreadable = new File(['valid'], 'closed.txt')
  Object.defineProperty(unreadable, 'arrayBuffer', { value: async () => { throw new Error('NotReadableError') } })
  for (const [file, reason] of [
    [new File(['pdf'], 'a.pdf'), 'extension'], [new File([' \n'], 'a.txt'), 'empty'],
    [new File([new Uint8Array([255])], 'a.md'), 'text'], [new File(['a\0b'], 'a.txt'), 'text'],
    [new File([boundary, 'a'], 'large.txt'), 'size'], [unreadable, 'unreadable'],
  ] as const) {
    await assert.rejects(readKnowledgeFile(file), error => error instanceof KnowledgeFileError &&
      (error as { reason: string }).reason === reason)
  }
})

test('knowledge UI opens a native window, preserves the catalog and reads documents on a separate page', { timeout: UI_TEST_TIMEOUT }, async () => {
  const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
  const requests: Record<string, unknown>[] = [], writes: unknown[][] = [], opened: unknown[][] = []
  const countReads: unknown[] = []
  let detailReads = 0
  let pendingName: string | undefined
  const team = { id: 'team-kb', name: '团队资料', description: '团队文档', ownership_type: 'system', user: { id: 'admin', name: '管理员' }, document_count: 1, learned_count: 1, tags: [], index_job_summary: { pending: 0, running: 0 }, embedding_configured: false }
  const mine = { ...team, id: 'my-kb', name: '个人资料', ownership_type: 'user', user: { id: 'me', name: '我' } }
  const client = {
    list: async (query: Record<string, unknown>) => { if (query.page_size === 1) countReads.push(query.owner); else requests.push(query); return { knowledge_bases: [query.owner === 'mine' ? mine : team], total_count: query.owner === 'mine' ? 3 : query.owner === 'shared' ? 7 : 21, page: query.page, page_size: query.page_size } },
    get: async () => { detailReads++; return { resource: pendingName ? { ...mine, draft: { name: pendingName, description: '' } } : mine, etag: '"3"' } },
    save: async (...args: unknown[]) => { writes.push(args); return { resource: mine, etag: '"4"' } },
    directory: async () => [{ id: 'doc', kb_id: team.id, title: '指南', status: 'learned', parent_id: 'folder' }, { id: 'folder', title: '参考', node_type: 'folder' }],
    document: async () => ({ id: 'doc', title: '指南', content: '共享正文', source_type: 'text' }),
  }
  const loader = createSourceLoader({
    './shared': { RefreshResources: () => null },
    '@monkeyai/protocol': protocol,
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth },
    'react-router': { useNavigate: () => () => {}, useParams: () => ({ id: team.id }), useBlocker: () => ({ state: 'unblocked' }) },
    '@/services/host': { host: { kind: 'electron', knowledgeBases: { open: async (...args: unknown[]) => { opened.push(args) } } } },
    '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('div', null, text) },
    '@/services/knowledge-bases': { knowledgeClient: () => client },
    '@/features/settings/store': { useSettings: () => undefined },
    '../shared': { useSettingsData: () => ({ config: null }), SectionLoading: () => React.createElement('span', null, 'loading'), SectionHint: ({ children }: { children: React.ReactNode }) => React.createElement('p', null, children) },
    '@/features/settings/resources': { RESOURCE_CATEGORIES: ['team', 'mine', 'shared'], resourceSharingSummary: () => '', resourceOwnerSummary: () => '' },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: () => null },
    '@/features/settings/ExpertAvatarFallback': { ExpertAvatarFallback: () => null },
    '@/shared/notify-error': { notifyError() {} },
    '@/shared/errors': { errorMessage: (value: unknown) => String(value), friendlyError: (value: string) => value },
    sonner: { toast: { success() {}, error() {} } },
  })
  const { KnowledgeBasesSection } = loader.load(loader.source('pages/settings/sections/KnowledgeBasesSection.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  async function click(text: string) {
    const node = Array.from(document.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === text || button.textContent?.trim() === text)
    assert.ok(node, `missing button: ${text}`)
    await React.act(async () => { node.click() })
  }
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgeBasesSection)) })
    assert.equal(requests.find(request => request.page_size === 20)?.owner, 'team')
    assert.deepEqual([...container.querySelectorAll('[role="tab"] > span')].map(node => node.textContent), ['21', '3', '7'])
    assert.doesNotMatch(container.querySelector('.knowledge-pagination')!.textContent!, /settings\.knowledgeBases\.page/)
    await click('settings.knowledgeBases.next')
    assert.equal(requests.at(-1)?.page, 2)
    const card = document.querySelector('[data-knowledge-id]')
    await click('团队资料')
    assert.equal(document.querySelector('[data-knowledge-id]'), card, 'catalog remains mounted')
    assert.deepEqual(opened, [[{ userId: 'me', serverUrl: 'https://server.test' }, team.id]])
    assert.equal(document.querySelector('[role=tree]'), null, 'the catalog must not mount a knowledge dialog')
    await React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
    assert.equal(requests.filter(request => request.page_size === 20).at(-1)?.page, 2, 'refocusing preserves pagination')
    await click('settings.resources.categories.mine')
    assert.equal(requests.at(-1)?.page, 1)
    assert.equal(container.querySelector('.knowledge-pagination'), null, 'single-page categories have no footer statistics')
    await click('settings.knowledgeBases.create')
    const input = document.querySelector<HTMLInputElement>('#kb-name')!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '新建资料')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    const listsBefore = requests.length, countsBefore = countReads.length
    await click('settings.common.save')
    assert.equal(writes.length, 1)
    assert.deepEqual(requests.slice(listsBefore).map(row => row.owner), ['mine'])
    assert.deepEqual(countReads.slice(countsBefore), ['mine'])
    const { KnowledgeBaseDetails } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDetails.tsx'))
    let finishDirectory!: (rows: Awaited<ReturnType<typeof client.directory>>) => void
    const waitingClient = { ...client, directory: () => new Promise<Awaited<ReturnType<typeof client.directory>>>(resolve => { finishDirectory = resolve }) }
    const details = (source: typeof client) => React.createElement(KnowledgeBaseDetails, { client: source, kb: team, userId: 'me' })
    await React.act(async () => { root.render(details(waitingClient)) })
    assert.ok(container.querySelector('.knowledge-reader-header h2'))
    assert.equal(container.querySelector('.knowledge-reader-header p'), null, '目录返回前不宣告零项')
    await React.act(async () => { finishDirectory([]) })
    assert.ok(container.querySelector('.knowledge-reader-header p'), '已加载的空目录显示计数')
    await React.act(async () => { root.render(details(client)) })
    assert.equal(document.querySelector('[role=dialog]'), null, 'the whole knowledge base is a page')
    assert.equal(document.querySelector('[data-node-id=doc]')?.getAttribute('aria-level'), '2')
    assert.ok(document.body.textContent?.includes('settings.knowledgeBases.readOnly'))
    assert.ok(!document.body.textContent?.includes('settings.knowledgeBases.createDocument'))
    await React.act(async () => { (document.querySelector('[data-node-id=doc]') as HTMLButtonElement).click() })
    assert.ok(document.body.textContent?.includes('共享正文'))
    assert.equal(document.querySelectorAll('textarea').length, 0)
    assert.ok(document.querySelector('[role=tree]'), 'tree stays visible while reading')
    // 真实编辑弹窗核对详情的原始版本；不依赖页面菜单的浮层定位。
    const { KnowledgeBaseDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDialogs.tsx'))
    await React.act(async () => { root.render(React.createElement(KnowledgeBaseDialog, { client, id: mine.id, onClose() {}, onSaved() {} })) })
    await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
    assert.deepEqual(writes.at(-1), [{ name: mine.name, description: mine.description }, mine.id, '"3"'])
    const before = detailReads
    pendingName = '审核中的新名称'
    await React.act(async () => { root.render(React.createElement(KnowledgeBaseDialog, { key: 'listed', client, id: mine.id, initial: { ...mine, revision: 8 }, onClose() {}, onSaved() {} })) })
    const description = document.querySelector<HTMLTextAreaElement>('#kb-description')!
    assert.equal(description.value, '')
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(description, '补充简介')
      description.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
    assert.equal(detailReads, before + 1)
    assert.deepEqual(writes.at(-1), [{ name: pendingName, description: '补充简介' }, mine.id, '"3"'])
  } finally { await React.act(async () => { root.unmount() }); container.remove() }
})

test('knowledge settings hide unsupported actions and stale cards, but retain retries for network failures', { timeout: UI_TEST_TIMEOUT }, async () => {
  const useAuth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
  let mode = 'unsupported'
  const kb = { id: 'kb', name: 'Team references', description: '', ownership_type: 'system', document_count: 1, learned_count: 1, tags: [], index_job_summary: {} }
  const loader = createSourceLoader({
    './shared': { RefreshResources: () => null },
    '@monkeyai/protocol': protocol, 'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/entities/account/store': { useAuth },
    '@/shared/markdown/Markdown': { Markdown: () => null },
    'react-router': { useNavigate: () => () => {} }, '@/services/host': { host: { kind: 'browser' } },
    '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async () => {
      if (mode === 'unsupported') throw { message: 'Invalid request', data: { reason: 'knowledge_unavailable' } }
      if (mode === 'network') throw new Error('connection_refused')
      return { knowledge_bases: [kb], total_count: 1, page: 1, page_size: 20 }
    } }) },
    '@/features/settings/store': { useSettings: () => undefined },
    '../shared': { useSettingsData: () => ({ config: null }), SectionHint: ({ children }: { children: React.ReactNode }) => React.createElement('p', null, children) },
    '@/features/settings/resources': { RESOURCE_CATEGORIES: ['team', 'mine', 'shared'], resourceSharingSummary: () => '', resourceOwnerSummary: () => '' },
    '@/features/settings/ResourceAvatar': { ResourceAvatar: () => null },
    '@/features/settings/ExpertAvatarFallback': { ExpertAvatarFallback: () => null },
    '@/shared/errors': { errorMessage, friendlyError: errorMessage }, sonner: { toast: { success() {}, error() {} } },
  })
  const { KnowledgeBasesSection } = loader.load(loader.source('pages/settings/sections/KnowledgeBasesSection.tsx'))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const refocus = () => React.act(async () => { window.dispatchEvent(new window.Event('focus')) })
  function assertUnavailable() {
    assert.match(container.querySelector('[role="status"]')!.textContent!, /settings\.knowledgeBases\.unavailableTitle/)
    assert.equal(container.querySelector('[role="alert"]'), null)
    assert.equal(container.querySelector('.resource-header-actions'), null)
    assert.equal(container.querySelector('.resource-toolbar'), null)
    assert.equal(container.querySelector('input, button, [role="tab"], [data-knowledge-id]'), null)
    assert.doesNotMatch(container.textContent!, /knowledge_unavailable|connection_refused/)
  }
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgeBasesSection)) })
    assertUnavailable()
    mode = 'success'; await refocus()
    assert.ok(container.querySelector('[data-knowledge-id="kb"]'))
    mode = 'unsupported'; await refocus()
    assertUnavailable()
    mode = 'network'; await refocus()
    assert.match(container.querySelector('[role="alert"]')!.textContent!, /settings\.knowledgeBases\.loadError/)
    assert.doesNotMatch(container.textContent!, /connection_refused/)
    const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'settings.resources.reload')!
    assert.ok(retry)
    mode = 'success'; await React.act(async () => { retry.click() })
    assert.equal(container.querySelector('[role="alert"]'), null)
    assert.ok(container.querySelector('[data-knowledge-id="kb"]'))
    assert.ok(container.querySelector('.resource-toolbar'))
  } finally { await React.act(async () => { root.unmount() }); container.remove() }
})

test('knowledge refresh keeps the current list during loading and failure, but clears it for a new query', async () => {
  const loader = createSourceLoader({})
  const { useKnowledgeQuery } = loader.load(loader.source('features/settings/useKnowledgeQuery.ts'))
  let resolve!: (value: string) => void, reject!: (error: Error) => void
  const load = () => new Promise<string>((done, fail) => { resolve = done; reject = fail })
  const next = () => new Promise<string>(() => {})
  function View({ query }: { query: () => Promise<string> }) {
    const state = useKnowledgeQuery(query)
    return React.createElement('button', { onClick: state.refresh }, JSON.stringify({ data: state.data, loading: state.loading, failed: Boolean(state.error) }))
  }
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  const read = () => JSON.parse(container.textContent!)
  try {
    await React.act(async () => { root.render(React.createElement(View, { query: load })) })
    await React.act(async () => { resolve('existing documents') })
    await React.act(async () => { container.querySelector('button')!.click() })
    assert.deepEqual(read(), { data: 'existing documents', loading: true, failed: false })
    await React.act(async () => { reject(new Error('offline')) })
    assert.deepEqual(read(), { data: 'existing documents', loading: false, failed: true })
    await React.act(async () => { root.render(React.createElement(View, { query: next })) })
    assert.deepEqual(read(), { loading: true, failed: false })
  } finally { await React.act(async () => { root.unmount() }); container.remove() }
})

test('built-in knowledge connector displays catalog tools without unsupported connector APIs', { timeout: UI_TEST_TIMEOUT }, async () => {
  const connector = { id: protocol.KNOWLEDGE_BASE_CONNECTOR_ID, name: '知识库', authorization_mode: 'none', tools: [{ name: 'kb_search', description: '检索资料' }] }
  let calls = 0
  const unsupported = async () => { calls++; throw new Error('unsupported connector API') }
  const loader = createSourceLoader({
    './shared': { RefreshResources: () => null },
    '@monkeyai/protocol': protocol, 'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: (select: (state: object) => unknown) => select({ listCredentials: unsupported, testConnector: unsupported, refreshConnectors: unsupported, getConnectorTools: unsupported }) },
    '@/features/settings/useLocalized': { useLocalizedConfig: () => ({ server: { connectors: [connector] } }) },
    '@/entities/tool-call/ToolCatalogItem': { ToolCatalogItem: ({ name }: { name: string }) => React.createElement('span', null, name) },
    '@/services/host': { host: {} },
    '@/shared/errors': { errorMessage: String },
  })
  const { ConnectorToolsDialog } = loader.load(loader.source('pages/settings/sections/ConnectorAccess.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(ConnectorToolsDialog, { connector, onClose() {} })) })
    assert.ok(document.body.textContent?.includes('kb_search'))
    assert.ok(!Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'settings.tools.test'))
    assert.equal(calls, 0)
  } finally { await React.act(async () => { root.unmount() }); container.remove() }
})

test('knowledge reads discard a previous page and stop polling after learning', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const loader = createSourceLoader({})
  const { useKnowledgeQuery } = loader.load(loader.source('features/settings/useKnowledgeQuery.ts'))
  let oldDone!: (value: string) => void, polls = 0
  const first = () => new Promise<string>(resolve => { oldDone = resolve })
  const second = async () => ++polls === 1 ? 'pending' : 'learned'
  const pending = (value: string) => value === 'pending'
  function View({ load }: { load: () => Promise<string> }) {
    const state = useKnowledgeQuery(load, pending)
    return React.createElement('div', null, state.data ?? 'loading')
  }
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(View, { load: first })) })
    await React.act(async () => { root.render(React.createElement(View, { load: second })) })
    await React.act(async () => { oldDone('wrong page') })
    assert.equal(container.textContent, 'pending')
    await React.act(async () => { t.mock.timers.tick(3000) })
    assert.equal(container.textContent, 'learned')
    await React.act(async () => { t.mock.timers.tick(9000) })
    assert.equal(polls, 2)
  } finally { await React.act(async () => { root.unmount() }); container.remove(); t.mock.timers.reset() }
})

test('knowledge directory joins all summary pages and aborts before another page', async () => {
  const calls: number[] = []
  const controller = new AbortController()
  let abort = false
  const first = Array.from({ length: protocol.KNOWLEDGE_DIRECTORY_PAGE_SIZE }, (_, i) => ({ id: `doc-${i}`, title: `资料 ${i}`, parent_id: 'folder', node_type: 'document', status: 'learned' }))
  const loader = createSourceLoader({
    '@monkeyai/protocol': protocol,
    './account': { requestAccount: async (method: string, params: { page: number; page_size: number }) => {
      assert.equal(method, '_monkeyai/kb/documents/list')
      assert.equal(params.page_size, protocol.KNOWLEDGE_DIRECTORY_PAGE_SIZE)
      calls.push(params.page)
      if (abort) controller.abort()
      return { items: params.page === 1 ? first : [{ id: 'folder', title: '跨页目录', node_type: 'folder' }], total_count: first.length + 1 }
    } },
  })
  const { knowledgeClient } = loader.load(loader.source('services/knowledge-bases.ts'))
  const { buildKnowledgeTree } = loader.load(loader.source('features/settings/knowledge-tree.ts'))
  const client = knowledgeClient({ userId: 'me', serverUrl: 'https://example.test' }, () => true)
  const tree = buildKnowledgeTree(await client.directory('kb'))
  assert.deepEqual(calls, [1, 2])
  assert.equal(tree.length, 1)
  assert.equal(tree[0].children.length, first.length)
  abort = true; calls.length = 0
  await assert.rejects(client.directory('kb', controller.signal), { name: 'AbortError' })
  assert.deepEqual(calls, [1])
})

test('knowledge tree preserves ancestors in search, sibling order, orphans and cycle safety', () => {
  const loader = createSourceLoader({})
  const { buildKnowledgeTree, filterKnowledgeTree, knowledgeNodePath } = loader.load(loader.source('features/settings/knowledge-tree.ts'))
  const tree = buildKnowledgeTree([
    { id: 'd', parent_id: 'nested', title: '无障碍', status: 'failed', position: 2 },
    { id: 'e', parent_id: 'nested', title: '动效', status: 'learned', position: 1 },
    { id: 'nested', parent_id: 'root', title: '设计规范', node_type: 'folder' },
    { id: 'root', title: '资料', node_type: 'folder' },
    { id: 'orphan', title: '旧资料', parent_id: 'missing' },
    { id: 'a', parent_id: 'b', title: '环 A', node_type: 'folder' },
    { id: 'b', parent_id: 'a', title: '环 B', node_type: 'folder' },
  ])
  assert.deepEqual(tree.map((node: { id: string }) => node.id), ['root', 'orphan', 'a', 'b'])
  assert.deepEqual(tree[0].children[0].children.map((node: { id: string }) => node.id), ['e', 'd'])
  const match = filterKnowledgeTree(tree, '无障碍', 'failed')
  assert.equal(match.length, 1)
  assert.deepEqual(knowledgeNodePath(match, 'd').map((node: { id: string }) => node.id), ['root', 'nested', 'd'])
  assert.equal(filterKnowledgeTree(tree, '设计规范', '')[0].children[0].children.length, 2)
  assert.equal(filterKnowledgeTree(tree, '无障碍', 'learned').length, 0)
})
