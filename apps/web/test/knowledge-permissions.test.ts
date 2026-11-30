/**
 * [INPUT]: 依赖真实权限规则、账号客户端、文档/授权表单与隔离 DOM。缺省图标客户端保持隔离且不读取图片。
 * [OUTPUT]: 禁止扩大共享时只提交原授权的撤销与降权。 验证权限与管理隔离、原版本提交、根分组继承、搜索边界，以及十语切换后冲突、批量失败与授权草稿的状态。验证未改授权不提交，部分生效时显示逐项结果。
 * [POS]: 知识库协作权限回归；选择操作限定当前展开的菜单，所有账号与 HTTP 写入均由替身承接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import * as knowledge from '../../../packages/protocol/src/knowledge-bases.ts'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { ROOT_GROUP_ID, type GroupSummary } from '../../../packages/protocol/src/resources.ts'
import type { GroupNode } from '../src/features/settings/resource-groups.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const dom = createMarkdownDom()
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
const user = { id: 'alice', name: 'Alice', email: 'alice@example.test' }
const group = { id: 'team', name: 'Product' }
const search: { searchUsers(query: string): Promise<typeof user[]>; searchGroups(query: string, limit?: number): Promise<GroupSummary[]> } = {
  searchUsers: async () => [user], searchGroups: async () => [{ id: ROOT_GROUP_ID, name: 'Root' }, group],
}
const dependencies = {
  './shared': { RefreshResources: () => null },
  '@monkeyai/protocol': { ...knowledge, ROOT_GROUP_ID },
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('div', null, text) },
  '@/services/knowledge-bases': {}, '@/features/settings/store': { useSettings: (selector: (s: typeof search) => unknown) => selector(search) },
  // 上游已用空图标组件隔离取图；这里不再提供客户端替身，避免重复覆盖真实组件。
  '@/features/settings/KnowledgeBaseIcon': { KnowledgeBaseIcon: () => null },
  '@/shared/notify-error': { notifyError() {} },
  '@/shared/errors': { errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error), friendlyError: (error: unknown) => error instanceof Error ? error.message : String(error) },
  sonner: { toast: { success() {}, error() {} } },
}
const loader = createSourceLoader({ ...dependencies, 'react-i18next': fakeTranslation() })
const { knowledgePermissions, knowledgeGrantInput } = loader.load(loader.source('features/settings/knowledge-permissions.ts'))
const readonly = { effective_access_level: 'read_only', can_read: true, can_write_content: false, can_manage_permissions: false, can_manage_knowledge_base: false, can_delete_knowledge_base: false }
const readwrite = { ...readonly, effective_access_level: 'read_write', can_write_content: true }
const kb = { id: 'kb', name: 'KB', enabled: true, ownership_type: 'user', user: { id: 'me' } }
const doc = { id: 'doc', kb_id: 'kb', title: 'Original', content: 'Original content', revision: 7, source_type: 'text', status: 'learned', size_bytes: 16 }

async function click(label: string) {
  // 关闭动画中的旧浮层仍在 DOM；重开顺序不等于节点顺序，只点击展开的菜单。
  const option = [...document.querySelectorAll<HTMLElement>('[data-slot="select-content"][data-open] [role="option"]')].find(node => node.textContent?.trim() === label)
  if (label.startsWith('settings.knowledgeBases.access.') || ['inheritedAccess', 'inheritedRootAccess', 'stopSharing'].some(key => label === `settings.knowledgeBases.${key}`)) assert.ok(option, 'Missing select option: ' + label)
  const button = option ?? [...document.querySelectorAll<HTMLElement>('button')].find(node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label)
  assert.ok(button, `missing ${label}`)
  await React.act(async () => { if (option) option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0, detail: 1 })) })
  await dom.settle()
}
async function submit() {
  await React.act(async () => { document.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
}
async function fill(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
  assert.ok(input, selector)
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(input instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

test('explicit permissions override ownership; legacy fallback never promotes shared or system content', () => {
  assert.equal(knowledgePermissions(kb, 'me').can_write_content, true)
  for (const input of [{ ...kb, user: { id: 'other' } }, { ...kb, ownership_type: 'system' }, { ...kb, enabled: false }, { ...kb, permissions: readonly }, { ...kb, permissions: null }]) {
    assert.equal(knowledgePermissions(input, 'me').can_write_content, false)
  }
  for (const ownership_type of ['user', 'system']) {
    const permissions = knowledgePermissions({ ...kb, ownership_type, user: { id: 'other' }, permissions: readwrite }, 'me')
    assert.equal(permissions.can_write_content, true)
    assert.equal(permissions.can_manage_permissions, false)
    assert.equal(permissions.can_manage_knowledge_base, false)
    assert.equal(permissions.can_delete_knowledge_base, false)
  }
  assert.deepEqual(knowledgeGrantInput({ group_id: ROOT_GROUP_ID, access_level: 'read_write' }), { all_users: true, access_level: 'read_write' })
})

test('new permission and revision methods use the account channel and reject stale account responses', async () => {
  const calls: unknown[][] = []
  let current = true, invalidate = false
  const services = createSourceLoader({ '@monkeyai/protocol': knowledge, './account': { requestAccount: async (...args: unknown[]) => { calls.push(args); if (invalidate) current = false; return {} } } })
  const { knowledgeClient } = services.load(services.source('services/knowledge-bases.ts'))
  const scope = { userId: 'me', serverUrl: 'https://server.test' }, client = knowledgeClient(scope, () => current)
  await client.permissions('kb')
  await client.savePermissions('kb', [], '"7"')
  await client.removeDocument('kb', 'doc', 7)
  await client.restudyDocument('kb', 'doc')
  assert.deepEqual(calls, [
    ['_monkeyai/kb/permissions/list', { ...scope, id: 'kb' }],
    ['_monkeyai/kb/permissions/update', { ...scope, id: 'kb', grants: [], etag: '"7"' }],
    ['_monkeyai/kb/documents/delete', { ...scope, id: 'kb', documentId: 'doc', expectedRevision: 7 }],
    ['_monkeyai/kb/documents/restudy', { ...scope, id: 'kb', documentId: 'doc' }],
  ])
  invalidate = true
  await assert.rejects(client.permissions('kb'), /account_changed/)
  await assert.rejects(client.savePermissions('kb', [], '"7"'), /account_changed/)
  assert.equal(calls.length, 5)
})

test('document conflict preserves draft and its read revision; revocation disables saving without losing content', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgeDocumentEditor } = loader.load(loader.source('pages/settings/sections/KnowledgeDocumentEditor.tsx'))
  const writes: Record<string, unknown>[] = []
  let reads = 0, failures = 0, closed = 0
  const client = { document: async () => { reads++; return doc }, saveDocument: async (_id: string, input: Record<string, unknown>) => { writes.push(input); throw new Error('document_revision_conflict') } }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const props = { client, id: 'kb', documentId: 'doc', versioned: true, onClose() { closed++ }, onSaved() {}, onFailure() { failures++ } }
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgeDocumentEditor, props)) })
    await fill('#kb-doc-title', 'My unsaved title')
    await submit()
    assert.equal(writes[0].expected_revision, 7)
    assert.equal(writes[0].title, 'My unsaved title')
    assert.equal(reads, 1, 'conflict must not overwrite the draft with latest content')
    assert.equal(failures, 1)
    assert.equal(closed, 0)
    assert.match(document.body.textContent!, /settings.knowledgeBases.versionConflict/)
    assert.equal(document.querySelector<HTMLTextAreaElement>('#kb-doc-title')!.value, 'My unsaved title')
    await React.act(async () => { root.render(React.createElement(KnowledgeDocumentEditor, { ...props, writeAllowed: false })) })
    assert.equal(document.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled, true)
    assert.equal(document.querySelector<HTMLTextAreaElement>('#kb-doc-title')!.value, 'My unsaved title')
    await submit()
    assert.equal(writes.length, 1)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('batch operations keep original versions after directory polling and partial failure', { timeout: UI_TEST_TIMEOUT }, async () => {
  const languages = DESKTOP_LOCALES.map(item => item.value)
  const locale = await initTestI18n(...languages)
  const live = createSourceLoader(dependencies)
  const { KnowledgeBatchDialog } = live.load(live.source('pages/settings/sections/KnowledgeBatchDialog.tsx'))
  const writes: Record<string, unknown>[] = []
  const client = { batchDocuments: async (_id: string, input: Record<string, unknown>) => {
    writes.push(input); return { succeeded: ['second'], failed: [{ id: 'doc', reason: 'document_revision_conflict' }] }
  } }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const nodes = [{ ...doc, children: [] }, { ...doc, id: 'second', revision: 4, children: [] }]
  const props = { client, kbId: 'kb', tree: nodes, ids: ['doc', 'second'], action: 'delete', versioned: true, onClose() {}, onResult() {} }
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgeBatchDialog, props)) })
    await React.act(async () => { root.render(React.createElement(KnowledgeBatchDialog, { ...props, tree: nodes.map(node => ({ ...node, revision: 99 })) })) })
    await submit()
    for (const language of languages) {
      await React.act(async () => { await locale.changeLanguage(language) })
      const summary = document.querySelector('[role=alert] p')?.textContent
      assert.equal(summary, locale.t('settings.knowledgeBases.batchPartial', { succeeded: 1, failed: 1 }))
      const one = new Intl.NumberFormat(language).format(1)
      assert.ok(summary?.includes(one))
      const confirmation = locale.t('settings.knowledgeBases.batchDeleteHint', { count: 1 })
      assert.ok(document.body.textContent?.includes(confirmation))
      assert.ok(confirmation.includes(one))
      if (language === 'en-US') assert.doesNotMatch(confirmation, /1 items\b/)
      assert.ok(document.querySelector('.knowledge-operation-failures')?.textContent?.includes(locale.t('settings.knowledgeBases.operationConflict')))
      assert.equal(writes.length, 1)
    }
    await submit()
    assert.deepEqual(writes[0].expected_revisions, { doc: 7, second: 4 })
    assert.deepEqual(writes[1].expected_revisions, { doc: 7 })
    assert.deepEqual(writes[1].ids, ['doc'])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('共享权限冲突随窗口语言显示，切换时保留已选授权和原 ETag', { timeout: UI_TEST_TIMEOUT }, async () => {
  const languages = DESKTOP_LOCALES.map(locale => locale.value)
  const locale = await initTestI18n(...languages)
  const live = createSourceLoader(dependencies)
  const { KnowledgePermissionsDialog } = live.load(live.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  let reads = 0
  const writes: unknown[][] = []
  let rejectSave!: (reason: Error) => void
  const client = {
    permissions: async () => { reads++; return { grants: [{ id: 'grant', user_id: user.id, user, access_level: 'read_write' }], etag: '"7"', revision: 7 } },
    savePermissions: (...args: unknown[]) => { writes.push(args); return new Promise((_resolve, reject) => { rejectSave = reject }) },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} })) })
    await click(locale.t('settings.knowledgeBases.subjectPermission', { name: user.name }))
    await click(locale.t('settings.knowledgeBases.access.read_only'))
    await submit()
    await React.act(async () => { await locale.changeLanguage('ar'); rejectSave(new Error('kb_permissions_conflict')) })
    for (const language of languages) {
      await React.act(async () => { await locale.changeLanguage(language) })
      assert.equal(document.querySelector('[role=alert] p')?.textContent, locale.t('settings.knowledgeBases.permissionsConflict'))
      const label = locale.t('settings.knowledgeBases.subjectPermission', { name: user.name })
      assert.ok(document.querySelector(`[aria-label="${label}"]`)?.textContent?.includes(locale.t('settings.knowledgeBases.access.read_only')))
    }
    assert.equal(reads, 1)
    assert.deepEqual(writes, [['kb', [{ user_id: user.id, access_level: 'read_only' }], '"7"']])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('shared and system editors can edit documents; refreshed read-only permission removes write controls', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgeBaseDetails } = loader.load(loader.source('pages/settings/sections/KnowledgeBaseDetails.tsx'))
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const client = { directory: async () => [doc], document: async () => doc }
  try {
    for (const ownership_type of ['user', 'system']) {
      await React.act(async () => { root.render(React.createElement(KnowledgeBaseDetails, { key: ownership_type, client, kb: { ...kb, ownership_type, user: { id: 'other' }, permissions: readwrite }, userId: 'me' })) })
      assert.equal(container.querySelector('[data-node-id=doc]')?.getAttribute('draggable'), 'true')
      assert.match(container.textContent!, /settings.knowledgeBases.createDocument/)
      await React.act(async () => { (container.querySelector('[data-node-id=doc]') as HTMLElement).click() })
      assert.ok(container.querySelector('.knowledge-document-actions'))
      await React.act(async () => { root.render(React.createElement(KnowledgeBaseDetails, { key: ownership_type, client, kb: { ...kb, permissions: readonly }, userId: 'me' })) })
      assert.equal(container.querySelector('.knowledge-document-actions'), null)
      assert.equal(container.querySelector('[draggable=true]'), null)
    }
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('permission editor saves a full snapshot with original ETag; root-group access is selectable; conflict keeps choices', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  let reads = 0, closed = 0
  const writes: unknown[][] = []
  const client = {
    permissions: async () => { reads++; return { revision: 7, etag: '"7"', grants: [{ id: 'grant', user_id: 'alice', user, access_level: 'read_write' }, { id: 'unknown', group_id: 'hidden', access_level: 'read_only' }] } },
    savePermissions: async (...args: unknown[]) => { writes.push(args); throw new Error('kb_permissions_conflict') },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() { closed++ }, onSaved() {} })) })
    await click('settings.knowledgeBases.subjectPermission name=Alice')
    assert.equal(writes.length, 0, 'opening select must not submit')
    await click('settings.knowledgeBases.access.read_only')
    assert.equal(writes.length, 0, 'selecting access must not submit')
    assert.match(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Alice"]')!.textContent!, /read_only/, 'first selection applied')
    await click('settings.knowledgeBases.groups')
    assert.equal(writes.length, 0, 'switching tabs must not submit')
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    assert.match(document.body.textContent!, /Root/)
    assert.ok(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Root"]'), 'root-group access is selectable like other resources')
    await click('settings.knowledgeBases.subjectPermission name=Product')
    await click('settings.knowledgeBases.access.read_write')
    await click('settings.knowledgeBases.users')
    assert.match(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Alice"]')!.textContent!, /read_only/, 'Alice choice before save')
    await click('settings.knowledgeBases.groups')
    assert.match(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Product"]')!.textContent!, /read_write/, 'Product choice before save')
    await submit()
    assert.deepEqual(writes, [['kb', [
      { user_id: 'alice', access_level: 'read_only' }, { group_id: 'hidden', access_level: 'read_only' }, { group_id: 'team', access_level: 'read_write' },
    ], '"7"']])
    assert.equal(reads, 1)
    assert.equal(closed, 0)
    assert.match(document.body.textContent!, /settings.knowledgeBases.permissionsConflict/)
    assert.match(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Product"]')!.textContent!, /read_write/)
    await submit()
    assert.deepEqual(writes[1], writes[0], 'explicit retry must not read or replace versions')
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('shared group tree retains nested groups, missing parents and cycles without duplicate nodes', () => {
  const { groupTree } = loader.load(loader.source('features/settings/resource-groups.ts'))
  const nodes: GroupNode[] = groupTree([
    { id: 'child', name: 'Child', parent_id: 'team' }, { ...group, parent_id: ROOT_GROUP_ID },
    { id: ROOT_GROUP_ID, name: 'Root' }, { id: 'orphan', name: 'Orphan', parent_id: 'missing' },
    { id: 'a', name: 'Cycle A', parent_id: 'b' }, { id: 'b', name: 'Cycle B', parent_id: 'a' },
    { id: 'self', name: 'Self', parent_id: 'self' },
  ])
  assert.equal(nodes[0].group.id, ROOT_GROUP_ID)
  assert.equal(nodes[0].children[0].children[0].group.id, 'child')
  const ids: string[] = []
  const visit = (items: GroupNode[]) => { for (const node of items) { ids.push(node.group.id); visit(node.children) } }
  visit(nodes)
  assert.deepEqual(ids.sort(), [ROOT_GROUP_ID, 'a', 'b', 'child', 'orphan', 'self', 'team'].sort())
})

test('group hierarchy, search and tab changes preserve direct grants and inherited access', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const originalSearch = search.searchGroups
  const groups = [
    { id: ROOT_GROUP_ID, name: 'Root' }, { ...group, parent_id: ROOT_GROUP_ID },
    { id: 'design', name: 'Design', parent_id: 'team' }, { id: 'research', name: 'Research', parent_id: 'design' },
    { id: 'orphan', name: 'Orphan', parent_id: 'missing' },
  ]
  const queries: [string, number | undefined][] = [], writes: unknown[][] = []
  search.searchGroups = async (query, limit) => { queries.push([query, limit]); return groups.filter(item => item.name.toLowerCase().includes(query.toLowerCase())) }
  const client = {
    permissions: async () => ({ revision: 7, etag: '"7"', grants: [
      { id: 'alice', user_id: user.id, user, access_level: 'read_only' },
      { id: 'hidden', group_id: 'hidden', access_level: 'read_only' },
    ] }),
    savePermissions: async (...args: unknown[]) => { writes.push(args) },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const waitSearch = () => React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  const permission = (name: string) => document.querySelector<HTMLButtonElement>(`[aria-label="settings.knowledgeBases.subjectPermission name=${name}"]`)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} })) })
    await click('settings.knowledgeBases.groups')
    await waitSearch()
    assert.ok(document.querySelector(`[data-group-id="${ROOT_GROUP_ID}"] [data-group-id="team"] [data-group-id="design"] [data-group-id="research"]`))
    assert.ok(permission('hidden'), 'unlisted existing grants remain editable')
    assert.ok(permission('Orphan'), 'missing parents do not hide groups')
    assert.equal(permission('Alice'), null, 'each tab shows its own recipient type')
    assert.ok(permission('Root'), 'root-group access remains selectable')
    await click('settings.knowledgeBases.subjectPermission name=Product')
    await click('settings.knowledgeBases.access.read_only')
    assert.match(permission('Research')!.textContent!, /inheritedAccess/)
    assert.match(permission('Research')!.title, /read_only/)
    await click('settings.knowledgeBases.subjectPermission name=Design')
    await click('settings.knowledgeBases.access.read_write')
    assert.match(permission('Research')!.title, /read_write/)
    await click('settings.knowledgeBases.subjectPermission name=Design')
    await click('settings.knowledgeBases.inheritedAccess')
    assert.match(permission('Research')!.title, /read_only/, 'removing a direct grant preserves ancestor access')
    await click('settings.knowledgeBases.subjectPermission name=Design')
    await click('settings.knowledgeBases.access.read_write')
    await click('settings.knowledgeBases.collapseGroup name=Product')
    assert.equal(permission('Design'), null)
    await click('settings.knowledgeBases.expandGroup name=Product')
    assert.match(permission('Design')!.textContent!, /read_write/)
    await click('settings.knowledgeBases.collapseGroup name=Design')
    await fill('[aria-label="settings.knowledgeBases.searchGroups"]', 'Research')
    await waitSearch()
    assert.equal(document.querySelector('[aria-label="settings.resources.sharing.groupTree"]'), null)
    assert.ok(permission('Research'), 'search reaches collapsed descendants')
    await fill('[aria-label="settings.knowledgeBases.searchGroups"]', '')
    await dom.settle()
    assert.equal(permission('Research'), null, 'clearing search restores the collapsed tree')
    assert.match(permission('Design')!.textContent!, /read_write/)
    await click('settings.knowledgeBases.users')
    assert.match(permission('Alice')!.textContent!, /read_only/)
    await click('settings.knowledgeBases.groups')
    assert.match(permission('Design')!.textContent!, /read_write/)
    await click('settings.knowledgeBases.collapseGroup name=Product')
    await submit()
    assert.deepEqual(writes, [['kb', [
      { user_id: 'alice', access_level: 'read_only' }, { group_id: 'hidden', access_level: 'read_only' },
      { group_id: 'team', access_level: 'read_only' }, { group_id: 'design', access_level: 'read_write' },
    ], '"7"']])
    assert.deepEqual(queries, [['', undefined], ['Research', 100]], 'only keyword searches have a limit, and clearing search reuses the full list')
  } finally { search.searchGroups = originalSearch; await React.act(async () => root.unmount()); container.remove() }
})

test('new root-group grants use the knowledge contract and remain selected if the server rejects them', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const writes: unknown[][] = []
  let closed = 0
  const client = {
    permissions: async () => ({ revision: 7, etag: '"7"', grants: [] }),
    savePermissions: async (...args: unknown[]) => { writes.push(args); throw new Error('个人知识库不支持新增全员授权') },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() { closed++ }, onSaved() {} })) })
    await click('settings.knowledgeBases.groups')
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    await click('settings.knowledgeBases.subjectPermission name=Root')
    await click('settings.knowledgeBases.access.read_write')
    assert.match(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Product"]')!.textContent!, /inheritedAccess/)
    await submit()
    assert.deepEqual(writes, [['kb', [{ all_users: true, access_level: 'read_write' }], '"7"']])
    assert.equal(closed, 0)
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /个人知识库不支持新增全员授权/)
    assert.match(document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Root"]')!.textContent!, /read_write/)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('existing root-group access can be changed or removed without creating duplicate all-users grants', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const writes: unknown[][] = []
  const client = {
    permissions: async () => ({ revision: 7, etag: '"7"', grants: [
      { id: 'all', all_users: true, access_level: 'read_only' },
      { id: 'alice', user_id: user.id, user, access_level: 'read_only' },
    ] }),
    savePermissions: async (...args: unknown[]) => { writes.push(args) },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} })) })
    await click('settings.knowledgeBases.groups')
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    const product = () => document.querySelector('[aria-label="settings.knowledgeBases.subjectPermission name=Product"]')!
    assert.match(product().textContent!, /inheritedAccess/)
    await click('settings.knowledgeBases.subjectPermission name=Root')
    await click('settings.knowledgeBases.stopSharing')
    assert.match(product().textContent!, /unshared/)
    await click('settings.knowledgeBases.subjectPermission name=Root')
    await click('settings.knowledgeBases.access.read_write')
    assert.match(product().getAttribute('title')!, /read_write/)
    await submit()
    assert.deepEqual(writes, [['kb', [
      { user_id: 'alice', access_level: 'read_only' }, { all_users: true, access_level: 'read_write' },
    ], '"7"']])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('removing a user grant keeps root-group access visible and saves only the root grant', { timeout: UI_TEST_TIMEOUT }, async () => {
  const languages = DESKTOP_LOCALES.map(locale => locale.value)
  const locale = await initTestI18n(...languages)
  const live = createSourceLoader(dependencies)
  const { KnowledgePermissionsDialog } = live.load(live.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const writes: unknown[][] = []
  const client = {
    permissions: async () => ({ revision: 7, etag: '"7"', grants: [
      { id: 'all', all_users: true, access_level: 'read_write' },
      { id: 'alice', user_id: user.id, user, access_level: 'read_only' },
    ] }),
    savePermissions: async (...args: unknown[]) => { writes.push(args) },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} })) })
    const prefix = 'settings.knowledgeBases.'
    function permission() {
      const label = locale.t(prefix + 'subjectPermission', { name: user.name })
      return document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
    }
    function checkInheritance() {
      const level = locale.t(prefix + 'access.read_write')
      const expected = locale.t(prefix + 'inheritedRootAccessHint', { level })
      const hint = document.getElementById(permission().getAttribute('aria-describedby')!)
      assert.ok(hint && permission().closest('.knowledge-permissions-row')?.contains(hint))
      assert.equal(hint.textContent, expected)
      assert.equal(permission().title, expected)
    }
    for (const language of languages) {
      await React.act(async () => { await locale.changeLanguage(language) })
      checkInheritance()
      assert.equal(permission().textContent, locale.t(prefix + 'access.read_only'))
    }
    await click(permission().getAttribute('aria-label')!)
    await click(locale.t(prefix + 'inheritedRootAccess'))
    checkInheritance()
    assert.equal(permission().textContent, locale.t(prefix + 'inheritedRootAccess'))
    assert.equal(writes.length, 0)
    await submit()
    assert.deepEqual(writes, [['kb', [{ all_users: true, access_level: 'read_write' }], '"7"']])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('recipient search validates UTF-8 bytes before sending and recovers when shortened', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const originalUsers = search.searchUsers, originalGroups = search.searchGroups
  const calls: string[] = []
  search.searchUsers = async query => { calls.push(query); return [user] }
  search.searchGroups = async query => { calls.push(query); return query ? [group] : [] }
  const client = { permissions: async () => ({ revision: 7, etag: '"7"', grants: [] }), savePermissions: async () => {} }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} })) })
    for (const kind of ['Users', 'Groups']) {
      if (kind === 'Groups') await click('settings.knowledgeBases.groups')
      const selector = `[aria-label="settings.knowledgeBases.search${kind}"]`
      const long = '中'.repeat(67)
      await fill(selector, long)
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
      assert.equal(calls.includes(long), false, '201-byte input must not reach the account API')
      assert.equal(document.querySelector(selector)?.getAttribute('aria-invalid'), 'true')
      assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.resources.sharing.queryTooLong/)
      const short = '中'.repeat(66)
      await fill(selector, short)
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
      assert.ok(calls.includes(short))
      assert.equal(document.querySelector(selector)?.hasAttribute('aria-invalid'), false)
      assert.equal(document.querySelector('[role="alert"]'), null)
    }
  } finally { search.searchUsers = originalUsers; search.searchGroups = originalGroups; await React.act(async () => root.unmount()); container.remove() }
})

test('unsupported group listing retains keyword search and permission drafts', { timeout: UI_TEST_TIMEOUT }, async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const originalSearch = search.searchGroups
  search.searchGroups = async query => { if (!query) throw { data: { reason: 'group_list_unsupported' } }; return [group] }
  const writes: unknown[][] = []
  const client = { permissions: async () => ({ revision: 7, etag: '"7"', grants: [] }), savePermissions: async (...args: unknown[]) => { writes.push(args) } }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => { root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} })) })
    await click('settings.knowledgeBases.groups')
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    assert.match(document.body.textContent!, /settings.resources.sharing.groupListUnsupported/)
    assert.equal(document.querySelector('[role="alert"]'), null)
    await fill('[aria-label="settings.knowledgeBases.searchGroups"]', 'Product')
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    await click('settings.knowledgeBases.subjectPermission name=Product')
    await click('settings.knowledgeBases.access.read_write')
    await submit()
    assert.deepEqual(writes, [['kb', [{ group_id: 'team', access_level: 'read_write' }], '"7"']])
  } finally { search.searchGroups = originalSearch; await React.act(async () => root.unmount()); container.remove() }
})

test('mixed KB permission receipt displays each recipient and never reports a pending grant as saved', async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  let closed = 0, saved = 0
  const client = {
    permissions: async () => ({ etag: '"4"', grants: [{ id: 'a', user_id: user.id, user, access_level: 'read_only' }, { id: 'b', group_id: group.id, group, access_level: 'read_write' }] }),
    savePermissions: async () => ({ resource_id: 'kb', approval_id: 'review-1', results: [
      { subject_type: 'user', subject_id: user.id, status: 'pending', approval_id: 'review-1' },
      { subject_type: 'group', subject_id: group.id, status: 'effective' },
    ] }),
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'owner', onClose() { closed++ }, onSaved() { saved++ } })))
    const saveButton = document.querySelector<HTMLButtonElement>('button[type=submit]')!
    assert.equal(saveButton.disabled, true)
    await submit()
    const alice = 'settings.knowledgeBases.subjectPermission name=Alice'
    await click(alice)
    await click('settings.knowledgeBases.access.read_write')
    assert.equal(saveButton.disabled, false)
    await click(alice)
    await click('settings.knowledgeBases.access.read_only')
    assert.equal(saveButton.disabled, true, 'reverting an edit must preserve outstanding requests')
    await submit()
    assert.equal(saved, 0)
    await click(alice)
    await click('settings.knowledgeBases.access.read_write')
    await submit()
    const feedback = document.querySelector('[role=status]')!
    assert.match(feedback.textContent!, /Alice.*outcome.pending.*review-1/)
    assert.match(feedback.textContent!, /Product.*outcome.effective/)
    assert.equal(saved, 1)
    assert.equal(closed, 0)
    assert.equal(document.querySelector('form'), null)
  } finally { await React.act(async () => root.unmount()); container.remove() }
})

test('禁止扩大共享时可降低已授予的权限，刷新策略后不能提交先前草拟的升级', async () => {
  const { KnowledgePermissionsDialog } = loader.load(loader.source('pages/settings/sections/KnowledgePermissionsDialog.tsx'))
  const { ResourcePolicyContext } = loader.load(loader.source('pages/settings/ResourcePolicy.tsx'))
  const writes: unknown[][] = []
  const b = { id: 'bob', name: 'Bob' }
  const client = {
    permissions: async () => ({ grants: [
      { id: 'a', user_id: user.id, user, access_level: 'read_only' },
      { id: 'b', user_id: b.id, user: b, access_level: 'read_write' },
    ], etag: '"9"' }),
    savePermissions: async (...args: unknown[]) => { writes.push(args) },
  }
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  const render = (share: string) => React.act(async () => root.render(React.createElement(ResourcePolicyContext.Provider, { value: { kind: 'kb', policy: { kb: { write: 'deny', share } } } },
    React.createElement(KnowledgePermissionsDialog, { client, id: 'kb', name: 'KB', userId: 'me', onClose() {}, onSaved() {} }))))
  const field = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-slot=select-trigger]')].find(node => node.getAttribute('aria-label')?.includes(name))!
  const openField = async (name: string) => { await click(field(name).getAttribute('aria-label')!) }
  try {
    await render('allow')
    await openField(user.name)
    await click('settings.knowledgeBases.access.read_write')
    await render('deny')
    await submit()
    assert.equal(writes.length, 0)
    await openField(user.name)
    const upgrade = [...document.querySelectorAll<HTMLElement>('[data-slot="select-content"][data-open] [role="option"]')].find(node => node.textContent === 'settings.knowledgeBases.access.read_write')
    assert.equal(upgrade?.getAttribute('aria-disabled'), 'true')
    await click('settings.knowledgeBases.access.read_only')
    await openField(b.name)
    await click('settings.knowledgeBases.access.read_only')
    await submit()
    assert.deepEqual(writes, [['kb', [{ user_id: user.id, access_level: 'read_only' }, { user_id: b.id, access_level: 'read_only' }], '"9"']])
  } finally { await React.act(async () => root.unmount()); container.remove() }
})
