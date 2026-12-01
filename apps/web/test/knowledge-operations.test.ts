/**
 * [INPUT]: 依赖知识库目录纯函数、账号客户端、真实页面和隔离 DOM。缺省图标客户端保持隔离且不读取图片。
 * [OUTPUT]: 验证排序邻居、循环拒绝、批量祖先合并、格式兼容和部分失败重试。核对学习失败文档的重试权限、重复提交与入队刷新。
 * [POS]: 知识库写入与阅读回归；替换传输，不写真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import * as protocol from '../../../packages/protocol/src/knowledge-bases.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'
const dom = createMarkdownDom()
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const loader = createSourceLoader({
  '@/features/settings/KnowledgeBaseIcon': { KnowledgeBaseIcon: () => null },
  '@/shared/notify-error': { notifyError() {} },
  './shared': { RefreshResources: () => null },
  '@monkeyai/protocol': protocol, 'react-i18next': fakeTranslation(),
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('div', { className: 'markdown' }, text) },
  '@/services/knowledge-bases': { knowledgeClient: () => ({ image: () => assert.fail('未设置图标时不应读取图片') }) },
  '@/features/settings/store': { useSettings: () => undefined },
  '@/shared/errors': { errorMessage: String, friendlyError: String },
  sonner: { toast: { success() {}, error() {} } },
})
const { buildKnowledgeTree, filterKnowledgeTree } = loader.load(loader.source('features/settings/knowledge-tree.ts'))
const { knowledgeDrop, knowledgeSelectionRoots, canMoveKnowledgeNodes, knowledgeSelectableIds } = loader.load(loader.source('features/settings/knowledge-operations.ts'))
const nodes = [
  { id: 'a', title: 'A', position: 1 }, { id: 'b', title: 'B', position: 2 },
  { id: 'f', title: 'Folder', node_type: 'folder', position: 3 },
  { id: 'nested', title: 'Nested', node_type: 'folder', parent_id: 'f' },
  { id: 'child', title: 'Child', parent_id: 'nested' },
]
const tree = buildKnowledgeTree(nodes)

test('knowledge drop calculates adjacent IDs, suppresses no-ops and rejects cycles', () => {
  assert.deepEqual(knowledgeDrop(tree, 'a', 'b', 'after'), { parent_id: null, prev_id: 'b', next_id: 'f' })
  assert.equal(knowledgeDrop(tree, 'a', 'b', 'before'), null)
  assert.deepEqual(knowledgeDrop(tree, 'b', 'a', 'before'), { parent_id: null, next_id: 'a' })
  assert.deepEqual(knowledgeDrop(tree, 'a', 'f', 'inside'), { parent_id: 'f', prev_id: 'nested' })
  assert.deepEqual(knowledgeDrop(tree, 'child', null, 'inside'), { parent_id: null, prev_id: 'f' })
  for (const [id, target, position] of [['f', 'nested', 'inside'], ['f', 'child', 'after'], ['a', 'a', 'after'], ['a', 'b', 'inside']]) assert.equal(knowledgeDrop(tree, id, target, position), null)
  assert.deepEqual(knowledgeSelectionRoots(tree, ['child', 'f', 'nested', 'a', 'a', 'missing']), ['f', 'a'])
  assert.equal(canMoveKnowledgeNodes(tree, ['f', 'a'], 'nested'), false)
  assert.equal(canMoveKnowledgeNodes(tree, ['a'], 'b'), false)
  assert.deepEqual(knowledgeSelectableIds([tree[2]], 'child', ''), ['child'])
  assert.deepEqual(knowledgeSelectableIds([tree[2]], '', 'failed'), ['child'])
})

test('knowledge format honors Markdown extensions and text documents despite historical plain MIME', () => {
  const { isPlainKnowledgeDocument } = loader.load(loader.source('features/settings/knowledge-document-format.ts'))
  for (const file_name of ['guide.md', 'guide.MARKDOWN']) assert.equal(isPlainKnowledgeDocument({ file_name, source_type: 'file', mime_type: 'text/plain' }), false)
  assert.equal(isPlainKnowledgeDocument({ source_type: 'text', mime_type: 'text/plain' }), false)
  assert.equal(isPlainKnowledgeDocument({ file_name: 'guide.txt', source_type: 'file', mime_type: 'text/markdown' }), true)
  assert.equal(isPlainKnowledgeDocument({ source_type: 'file', mime_type: 'text/plain; charset=utf-8' }), true)
})

test('目录筛选与批量选择识别等价的重音和韩文写法并保留原名', () => {
  const folder = 'Études'.normalize('NFD')
  const filename = '보고서.md'.normalize('NFD')
  const directory = buildKnowledgeTree([
    { id: 'folder', node_type: 'folder', title: folder },
    { id: 'doc', parent_id: 'folder', title: 'draft', file_name: filename },
    { id: 'other', title: 'Etudes' },
  ])
  const folders = filterKnowledgeTree(directory, 'ÉTUDES', '')
  assert.equal(folders[0].title, folder)
  assert.deepEqual(knowledgeSelectableIds(folders, 'ÉTUDES', ''), ['folder', 'doc'])
  const files = filterKnowledgeTree(directory, '보고서.MD', '')
  assert.equal(files[0].children[0].file_name, filename)
  assert.deepEqual(knowledgeSelectableIds(files, '보고서.MD', ''), ['doc'])
  assert.deepEqual(filterKnowledgeTree(directory, 'Etudes', '').map((node: { id: string }) => node.id), ['other'])
})

test('knowledge move and batch use distinct account methods without reading or rewriting content', async () => {
  const calls: unknown[][] = []
  const services = createSourceLoader({ '@monkeyai/protocol': protocol, './account': { requestAccount: async (...args: unknown[]) => { calls.push(args); return {} } } })
  const { knowledgeClient } = services.load(services.source('services/knowledge-bases.ts'))
  const client = knowledgeClient({ userId: 'me', serverUrl: 'https://server.test' }, () => true)
  await client.moveDocument('kb', 'doc', { parent_id: null, next_id: 'next' })
  await client.batchDocuments('kb', { action: 'delete', ids: ['a', 'b'] })
  assert.deepEqual(calls, [
    ['_monkeyai/kb/documents/move', { id: 'kb', documentId: 'doc', input: { parent_id: null, next_id: 'next' }, userId: 'me', serverUrl: 'https://server.test' }],
    ['_monkeyai/kb/documents/batch', { id: 'kb', input: { action: 'delete', ids: ['a', 'b'] }, userId: 'me', serverUrl: 'https://server.test' }],
  ])
})

test('batch dialog keeps partial failures and retries only failed roots', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgeBatchDialog } = loader.load(loader.source('pages/settings/sections/KnowledgeBatchDialog.tsx'))
  const requests: { action: string; ids: string[] }[] = [], results: unknown[] = []
  let closed = 0
  const client = { batchDocuments: async (_id: string, input: { action: string; ids: string[] }) => {
    requests.push(input)
    return requests.length === 1 ? { succeeded: ['a'], failed: [{ id: 'nested', reason: 'not allowed' }] } : { succeeded: ['nested'], failed: [] }
  } }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  async function submit() { await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) }) }
  const mixedTree = buildKnowledgeTree(nodes.map(node => node.id === 'f' ? { ...node, title: 'أرشيف' } : node))
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgeBatchDialog, { client, kbId: 'kb', tree: mixedTree, ids: ['nested', 'child', 'a'], action: 'delete', onClose() { closed++ }, onResult(value: unknown) { results.push(value) } })) })
    await submit()
    assert.deepEqual(requests[0].ids, ['nested', 'a'])
    assert.equal(closed, 0)
    const path = document.querySelector('.knowledge-operation-failures bdi[dir=ltr]')
    assert.deepEqual(Array.from(path!.querySelectorAll('bdi[dir=auto]'), part => part.textContent), ['أرشيف', 'Nested'])
    assert.equal(path?.textContent, 'أرشيف / Nested')
    assert.equal(path?.nextElementSibling?.textContent, 'not allowed')
    await submit()
    assert.deepEqual(requests[1].ids, ['nested'])
    assert.equal(closed, 1)
    assert.equal(results.length, 2)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('writable directory offers selection and moves editing into the fixed toolbar; shared directory cannot mutate', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgeBaseDetails } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDetails.tsx'))
  const client = { directory: async () => nodes, document: async () => ({ ...nodes[0], source_type: 'text', mime_type: 'text/plain', content: '# Heading' }) }
  const kb = { id: 'kb', name: 'KB', ownership_type: 'user', user: { id: 'me' } }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  async function click(label: string) {
    const button = [...document.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
    assert.ok(button, label); await React.act(async () => button.click())
  }
  try {
    await React.act(async () => root.render(React.createElement(KnowledgeBaseDetails, { client, kb, userId: 'me' })))
    assert.equal(container.querySelector('[data-node-id=a]')?.getAttribute('draggable'), 'true')
    await React.act(async () => (container.querySelector('[data-node-id=a]') as HTMLElement).click())
    assert.ok(container.querySelector('.knowledge-document-toolbar .knowledge-document-actions'))
    assert.equal(container.querySelector('.knowledge-reader button'), null)
    assert.ok(container.querySelector('.knowledge-reader .markdown'))
    await click('settings.knowledgeBases.batch')
    const checkboxes = container.querySelectorAll('[role=checkbox]')
    assert.equal(checkboxes.length, 5)
    await React.act(async () => (checkboxes[0] as HTMLElement).click())
    const move = [...container.querySelectorAll('button')].find(node => node.textContent === 'settings.knowledgeBases.move')!
    assert.equal(move.disabled, false)
    await React.act(async () => root.render(React.createElement(KnowledgeBaseDetails, { key: 'shared', client, kb: { ...kb, ownership_type: 'system' }, userId: 'me' })))
    assert.equal(container.querySelector('[role=checkbox]'), null)
    assert.equal(container.querySelector('[draggable=true]'), null)
    assert.doesNotMatch(container.textContent!, /settings.knowledgeBases.batch/)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('学习失败就地重试沿用写权限；请求在途与入队刷新期间防止重复提交', async t => {
  const { KnowledgeBaseDetails } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDetails.tsx'))
  const doc = { id: 'doc', title: '资料.txt', file_type: 'txt', content_editable: false, status: 'failed' }
  const calls: string[][] = []
  let finishRequest!: () => void, rejectRequest!: (error: Error) => void
  let finishRefresh!: () => void, refreshPermissions = 0
  const client = {
    directory: async () => {
      if (calls.length === 2) await new Promise<void>(resolve => { finishRefresh = resolve })
      return [{ ...doc }]
    },
    document: async () => ({ ...doc, content: '文档正文' }),
    restudyDocument: (kbId: string, docId: string) => {
      calls.push([kbId, docId])
      return new Promise<void>((resolve, reject) => { finishRequest = resolve; rejectRequest = reject })
    },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove() })
  const render = (canWrite?: boolean) => React.act(async () => root.render(React.createElement(KnowledgeBaseDetails, {
    client, userId: 'me', onRefresh: () => { refreshPermissions++ },
    kb: { id: 'kb', name: 'KB', ownership_type: 'user', user: { id: canWrite === undefined ? 'me' : 'other' },
      permissions: canWrite === undefined ? undefined : { can_read: true, can_write_content: canWrite } },
  })))
  const retry = () => container.querySelector<HTMLButtonElement>('.knowledge-reader button[aria-label="settings.knowledgeBases.restudy"]')
  await render()
  await React.act(async () => container.querySelector<HTMLElement>('[data-node-id=doc]')!.click())
  assert.ok(container.querySelector('.knowledge-reader-meta [data-status=failed]'))
  assert.equal(retry(), null)
  await render(false)
  assert.equal(retry(), null)
  await render(true)
  const button = retry()!
  assert.ok(button.previousElementSibling?.matches('[data-status=failed]'))
  await React.act(async () => { button.click(); button.click() })
  assert.deepEqual(calls, [['kb', 'doc']])
  assert.ok(button.disabled)
  await React.act(async () => rejectRequest(new Error('kb_write_forbidden')))
  assert.equal(refreshPermissions, 1)
  await render(false)
  assert.equal(retry(), null)
  await render(true)
  assert.equal(retry()!.disabled, false)
  await React.act(async () => retry()!.click())
  await React.act(async () => finishRequest())
  assert.ok(retry()!.disabled)
  await React.act(async () => retry()!.click())
  assert.equal(calls.length, 2)
  doc.status = 'pending'
  await React.act(async () => finishRefresh())
  assert.ok(container.querySelector('.knowledge-reader-meta [data-status=pending]'))
  assert.equal(retry(), null)
})

test('超过批量上限时标明前几项，取消一项后可改选另一项', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgeBaseDetails } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDetails.tsx'))
  const limit = protocol.KNOWLEDGE_BATCH_LIMIT
  const rows = Array.from({ length: limit + 1 }, (_, i) => ({ id: String(i), title: String(i), position: i, status: 'learned' }))
  const client = { directory: async () => rows }
  const kb = { id: 'kb', name: 'KB', ownership_type: 'user', user: { id: 'me' } }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(KnowledgeBaseDetails, { client, kb, userId: 'me' })))
    await React.act(async () => container.querySelector<HTMLButtonElement>('.knowledge-selection-toggle')!.click())
    const select = container.querySelector<HTMLButtonElement>('.knowledge-selection-summary button')!
    assert.equal(select.textContent, 'settings.knowledgeBases.selectFirst count=' + limit)
    await React.act(async () => select.click())
    const boxes = Array.from(container.querySelectorAll<HTMLElement>('[role=checkbox]'))
    assert.equal(boxes.filter(box => box.getAttribute('aria-checked') === 'true').length, limit)
    const last = boxes[limit]!
    assert.ok(last.matches(':disabled,[aria-disabled=true]'))
    await React.act(async () => boxes[0]!.click())
    assert.ok(!last.matches(':disabled,[aria-disabled=true]'))
    await React.act(async () => last.click())
    assert.equal(last.getAttribute('aria-checked'), 'true')
  } finally { await React.act(async () => root.unmount()); container.remove() }
})
