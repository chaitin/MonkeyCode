/**
 * [INPUT]: 依赖真实设置与知识库整页、默认资源偏好、原生窗口入口、全局 Provider 和隔离账号内存资料及支持离开阻止的数据路由。
 * [OUTPUT]: 提供十语知识库预览，支持文档导入、正文与图标图片、双向文字嵌套路径与分组授权，模拟空态和请求失败。
 * [POS]: 知识库浏览器夹具；新增、编辑、删除、移动、批量与共享仅修改内存，不访问真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, Outlet } from 'react-router'
import { createBrowserHost, type HostApi } from '@monkeyai/host-bridge'
import { isDesktopLocale } from '@monkeyai/protocol/desktop-locale'
import type { Theme } from '../src/shared/prefs/store'
import type { ConfigView } from '../src/features/settings/store'
import { ROOT_GROUP_ID, type KnowledgeBase, type KnowledgeBaseInput, type KnowledgeDocument, type KnowledgeDocumentInput, type ShareTargets, type KnowledgeDocumentMove, type KnowledgeDocumentBatch, type KnowledgeGrant, type KnowledgeGrantInput } from '@monkeyai/protocol'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const nativeKnowledge = (window as Window & { knowledgeSmokeHost?: HostApi }).knowledgeSmokeHost?.knowledgeBases
const params = new URLSearchParams(location.search)
const knowledgeId = params.get('kb') ?? /^\/knowledge-bases\/([^/]+)$/.exec(location.pathname)?.[1]
const theme = params.get('theme') || 'light'
document.documentElement.classList.toggle('dark', theme === 'dark')
if (['century-blue', 'textured-gray'].includes(theme)) document.documentElement.dataset.theme = theme
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const userId = uuid(1), serverUrl = 'https://knowledge-preview.invalid'
const language = params.get('lang')
const locale = language === 'en' ? 'en-US' : isDesktopLocale(language) ? language : 'zh-CN'
const en = locale === 'en-US'
const shareUsers = [{ id: uuid(200), name: en ? 'Lin Xia' : '林夏', email: 'lin.xia@example.test' }, { id: uuid(201), name: en ? 'Zhou Ning' : '周宁', email: 'zhou.ning@example.test' }]
const shareGroups = [
  { id: ROOT_GROUP_ID, name: en ? 'All members' : '全部成员' },
  { id: uuid(202), name: en ? 'Product & design' : '产品设计组', parent_id: ROOT_GROUP_ID },
  { id: uuid(203), name: en ? 'Product team' : '产品组', parent_id: uuid(202) },
  { id: uuid(204), name: en ? 'Design team' : '设计组', parent_id: uuid(202) },
  { id: uuid(205), name: en ? 'Interaction design' : '交互设计组', parent_id: uuid(204) },
  { id: uuid(206), name: en ? 'Engineering' : '研发组', parent_id: ROOT_GROUP_ID },
]
const names = en ? ['Product & design', 'Engineering handbook', 'Customer insights', 'Brand & content', 'Research notebook', 'Writing references', 'Team playbook'] : ['产品与设计', '工程实践手册', '客户洞察', '品牌与内容', '研究笔记', '写作素材', '团队协作指南']
const descriptions = en ? ['Decisions, interaction patterns and design guidelines for a consistent product.', 'Architecture decisions, API references and our development workflow.', 'Turn customer interviews and product feedback into shared understanding.', 'One source for brand voice, messaging and content standards.', 'Articles, observations and ideas worth returning to.', 'Notes and references for the next good story.', 'How we work together, from onboarding to delivery.'] : ['汇集产品决策、交互规范与设计原则，让每一次协作都有据可循。', '架构决策、接口约定与研发流程，记录团队共同积累的工程经验。', '整理用户访谈与产品反馈，让真实的声音成为决策的依据。', '品牌语言、传播策略与内容规范，保持一致而清晰的表达。', '收集值得重读的文章、观察与想法，为下一次探索留下线索。', '灵感、素材与引用，让好故事从积累开始。', '从新人入职到项目交付，我们如何一起把事情做好。']
let bases: KnowledgeBase[] = names.map((name, i) => ({
  id: uuid(i + 10), name, description: descriptions[i], ownership_type: i < 4 ? 'system' : 'user',
  user: { id: i < 4 || i === 6 ? uuid(2) : userId, name: i < 4 || i === 6 ? (en ? 'Alex Chen' : '陈知行') : (en ? 'Me' : '我') },
  enabled: true, revision: 1, embedding_configured: i !== 3,
  document_count: [48, 32, 16, 12, 8, 5, 24][i], learned_count: [48, 29, 16, 10, 8, 5, 24][i],
  tags: i < 4 ? [{ id: uuid(100 + i), name: (en ? ['Design', 'Engineering', 'Research', 'Brand'] : ['设计', '研发', '用户研究', '品牌'])[i] }] : [],
  index_job_summary: { pending: i === 1 ? 1 : 0, running: i === 1 ? 2 : 0, failed: i === 3 ? 2 : 0 },
}))
if (params.get('scene') === 'long-header') bases = bases.map(kb => ({
  ...kb,
  name: `${kb.name} · ${en ? 'Shared references for product research and design collaboration' : '产品研究与设计协作的长期参考资料合集'}`,
  description: Array.from({ length: 12 }, (_, i) => `${i + 1}. ${kb.description}`).join('\n\n'),
}))
if (params.has('permissions')) bases = bases.map((kb, i) => {
  const owner = kb.user?.id === userId && kb.ownership_type === 'user'
  const write = owner || i === 1 || i === 6
  return { ...kb, permissions: { effective_access_level: write ? 'read_write' : 'read_only', can_read: true, can_write_content: write, can_manage_permissions: owner, can_manage_knowledge_base: owner, can_delete_knowledge_base: owner } }
})
// ---- 图标夹具：矩形位图验证等比显示，不访问远端图片 ----
if (params.has('icons')) bases = bases.map((kb, i) => ({ ...kb, avatar_path: i === 3 ? undefined : `/api/v1/kb/${kb.id}/avatar?v=preview` }))
const iconCanvas = document.createElement('canvas')
iconCanvas.width = 48; iconCanvas.height = 32
const iconContext = iconCanvas.getContext('2d')!
iconContext.fillStyle = '#dc7c32'; iconContext.fillRect(0, 0, 48, 32)
iconContext.fillStyle = '#ffffff'; iconContext.fillRect(12, 8, 10, 16); iconContext.fillRect(26, 8, 10, 16)
const iconDataUrl = iconCanvas.toDataURL('image/png')
const avatars = new Map<string, string>()
// ---- 正文图片夹具：复用账号取图链路，不依赖浏览器 Cookie ----
const assetName = 'a'.repeat(64) + '.png'
const assetCanvas = document.createElement('canvas')
assetCanvas.width = 640; assetCanvas.height = 240
const assetContext = assetCanvas.getContext('2d')!
assetContext.fillStyle = '#eaf2ff'; assetContext.fillRect(0, 0, 640, 240)
assetContext.fillStyle = '#2457a7'; assetContext.font = 'bold 30px sans-serif'; assetContext.fillText('Knowledge image', 40, 65)
for (let i = 0; i < 3; i++) {
  assetContext.fillStyle = ['#2457a7', '#398476', '#d59639'][i]
  assetContext.fillRect(40 + i * 195, 105, 170, 90)
}
const assetDataUrl = assetCanvas.toDataURL('image/png')
const grants = new Map<string, KnowledgeGrant[]>(bases.filter(kb => kb.user?.id === userId).map(kb => [kb.id, [{ id: uuid(800), user_id: shareUsers[0].id, user: shareUsers[0], access_level: 'read_only' }]]))
let documents: KnowledgeDocument[] = bases.flatMap(kb => Array.from({ length: 6 }, (_, i) => ({
  id: uuid(Number(kb.id.slice(-2)) * 100 + i), kb_id: kb.id,
  title: (en ? ['Product design principles', 'Interaction & motion guidelines', 'Component usage and accessibility', 'Research insights — November', 'Design review checklist', 'Long-form content and editorial guidelines for multilingual teams'] : ['产品设计原则', '交互与动效规范', '组件使用与无障碍指南', '用户研究洞察 · 十一月', '设计评审检查清单', '多语言团队的长篇内容编辑规范与写作参考资料'])[i],
  node_type: 'document', parent_id: i < 3 ? uuid(Number(kb.id.slice(-2)) * 100 + 20) : i < 5 ? uuid(Number(kb.id.slice(-2)) * 100 + 21) : null, position: i,
  source_type: i % 2 ? 'file' : 'text', file_name: i % 2 ? `design-reference-${i}.md` : null,
  mime_type: 'text/plain', size_bytes: 2400 + i * 512, revision: 1, updated_at: '2026-11-12T05:00:00Z',
  status: i === 3 ? 'learning' : i === 4 ? 'pending' : i === 5 ? 'failed' : 'learned',
  error_message: i === 5 ? (en ? 'Learning was interrupted. Check the document content and save again.' : '学习暂时中断，请检查文档内容后重新保存。') : null,
  chunk_count: i < 3 ? 12 : 0,
  content: en ? '# Design principles\n\nMake the next step clear.\n\nGood interfaces help people find the information they need, understand the current state and act with confidence.' : '# 产品设计原则\n\n让下一步清晰可见。\n\n好的界面帮助人们找到需要的信息，理解当前状态，并从容地完成工作。\n\n## 清楚地表达\n\n- 使用具体的对象与动作。\n- 保留必要的上下文。\n- 让每一个状态都有明确的反馈。',
})))
documents.push(...bases.flatMap(kb => Array.from({ length: 3 }, (_, i): KnowledgeDocument => ({
  ...documents.find(doc => doc.kb_id === kb.id)!, id: uuid(Number(kb.id.slice(-2)) * 100 + 20 + i),
  title: (en ? ['Design foundations', 'Research & review', 'Archive'] : ['设计基础', '研究与评审', '归档'])[i],
  node_type: 'folder', parent_id: i === 2 ? uuid(Number(kb.id.slice(-2)) * 100 + 21) : null, position: i,
  source_type: 'text', file_name: null, content: '', status: 'learned', error_message: null,
}))))
for (const doc of documents.filter(doc => doc.node_type === 'document')) doc.content += '\n\n> **重点说明**\n\n| 场景 | 能力 |\n| --- | --- |\n| 办公 | 文档 |\n\n```ts\nconst ready = true\n```'
if (params.get('scene') === 'mixed-path') {
  for (const doc of documents) {
    if (doc.node_type === 'folder' && doc.position === 0) doc.title = 'أرشيف'
    if (doc.node_type === 'document' && doc.position === 0) doc.title = 'Release-2026.pdf'
  }
}
if (params.get('scene') === 'images') {
  for (const doc of documents.filter(doc => doc.node_type === 'document')) doc.content = `# 首页\n\n个人学习知识库的入口。\n\n![知识结构](/api/kb/${doc.kb_id}/assets/${assetName})\n\n## 正在学\n\n图片引用保留服务端原始地址。`
}
if (params.get('scene') === 'empty-directory') documents = []
if (params.get('scene') === 'long') {
  const first = documents[0]
  first.content = Array.from({ length: 40 }, (_, i) => `## ${en ? 'Release notes' : '版本更新日志'} ${i + 1}\n\n${first.content}`).join('\n\n')
  documents.push(...Array.from({ length: 30 }, (_, i) => ({ ...first, id: uuid(5000 + i), title: `${en ? 'Reference' : '参考资料'} ${i + 1}`, content: '', position: i + 6 })))
}
if (params.get('scene') === 'empty') bases = []
window.monkeyai = {
  ...createBrowserHost(), kind: 'electron', platform: 'darwin',
  knowledgeBases: nativeKnowledge ?? { open: async (_scope, id) => { const url = new URL(location.href); url.searchParams.set('kb', id); location.assign(url) } },
  accountRequest: async (method, input) => {
    const p = input as ShareTargets & { remove?: boolean; grants?: KnowledgeGrantInput[]; expectedRevision?: number; id?: string; name?: string; documentId?: string; page: number; page_size: number; owner?: string; q?: string; status?: string; etag?: string; input: KnowledgeBaseInput & KnowledgeDocumentInput & Partial<KnowledgeDocumentMove> & KnowledgeDocumentBatch }
    await new Promise(resolve => setTimeout(resolve, params.get('scene') === 'loading' ? 60000 : 160))
    if (params.get('scene') === 'error') return { error: { code: -32600, message: 'Invalid request', data: { reason: 'knowledge_unavailable' } } }
    if (params.get('scene') === 'network-error') return { error: { code: -32603, message: 'connection_refused' } }
    let result: unknown
    if (method === '_monkeyai/kb/assets/get') {
      if (!bases.some(kb => kb.id === p.id) || p.name !== assetName || params.has('fail-asset')) return { error: { code: -32603, message: 'knowledge_image_unavailable' } }
      result = { path: `/api/kb/${p.id}/assets/${p.name}`, dataUrl: assetDataUrl }
    } else if (method === '_monkeyai/kb/image') {
      const kb = bases.find(kb => kb.id === p.id)
      if (!kb?.avatar_path || params.has('fail-image')) return { error: { code: -32603, message: 'resource_image_unavailable' } }
      result = { path: kb.avatar_path, dataUrl: avatars.get(kb.id) ?? iconDataUrl }
    } else if (method === '_monkeyai/users/search') result = shareUsers.filter(user => !p.q || [user.name, user.email].join(' ').toLowerCase().includes(p.q.toLowerCase()))
    else if (method === '_monkeyai/groups/search') result = shareGroups.filter(group => !p.q || group.name.toLowerCase().includes(p.q.toLowerCase()))
    else if (method === '_monkeyai/kb/permissions/list' || method === '_monkeyai/kb/permissions/update') {
      const kb = bases.find(kb => kb.id === p.id)!
      if (method.endsWith('/update')) {
        if (params.has('fail-permissions') || p.etag !== `"${kb.revision}"`) return { error: { code: -32600, message: 'Invalid request', data: { reason: 'kb_permissions_conflict' } } }
        grants.set(kb.id, p.grants!.map((grant, i) => ({ ...grant, id: uuid(800 + i), user: shareUsers.find(user => user.id === grant.user_id), group: shareGroups.find(group => group.id === grant.group_id) })))
        kb.revision++
        kb.shared_users = shareUsers.filter(user => p.grants!.some(grant => grant.user_id === user.id))
        kb.shared_groups = shareGroups.filter(group => p.grants!.some(grant => grant.group_id === group.id))
      }
      result = { grants: grants.get(kb.id) ?? [], revision: kb.revision, etag: `"${kb.revision}"` }
    } else if (method === '_monkeyai/resources/recipients' || method === '_monkeyai/resources/share') {
      const kb = bases.find(kb => kb.id === p.id && kb.ownership_type === 'user' && kb.user?.id === userId)
      if (!kb) return { error: { code: -32600, message: 'Resource not owned' } }
      if (method.endsWith('/share')) {
        if (params.has('fail-share')) return { error: { code: -32603, message: 'connection_refused' } }
        const users = new Set(kb.shared_users?.map(user => user.id)), groups = new Set(kb.shared_groups?.map(group => group.id))
        for (const id of p.user_ids ?? []) { if (p.remove) users.delete(id); else users.add(id) }
        for (const id of p.group_ids ?? []) { if (p.remove) groups.delete(id); else groups.add(id) }
        kb.shared_users = shareUsers.filter(user => users.has(user.id))
        kb.shared_groups = shareGroups.filter(group => groups.has(group.id))
        result = {}
      } else result = { users: kb.shared_users ?? [], groups: kb.shared_groups ?? [] }
    } else if (method.endsWith('/documents/list')) {
      const items = documents.filter(doc => doc.kb_id === p.id && (!p.status || doc.status === p.status) && (!p.q || [doc.title, doc.file_name].join(' ').toLowerCase().includes(p.q.toLowerCase())))
      result = { items: items.slice((p.page - 1) * p.page_size, p.page * p.page_size).map(({ content: _content, ...summary }) => summary), total_count: items.length, page: p.page, page_size: p.page_size }
    } else if (method.endsWith('/documents/restudy')) {
      const doc = documents.find(doc => doc.id === p.documentId)!
      doc.status = 'pending'; result = doc
    } else if (method.endsWith('/documents/move')) {
      const doc = documents.find(doc => doc.id === p.documentId)!
      const prev = documents.find(doc => doc.id === p.input.prev_id), next = documents.find(doc => doc.id === p.input.next_id)
      doc.parent_id = p.input.parent_id
      doc.position = prev && next ? (prev.position! + next.position!) / 2 : prev ? prev.position! + 1000 : next ? next.position! - 1000 : Math.max(0, ...documents.filter(item => item.kb_id === p.id && item.parent_id === doc.parent_id).map(item => item.position ?? 0)) + 1000
      result = doc
    } else if (method.endsWith('/documents/batch')) {
      const succeeded: string[] = [], failed: { id: string; reason: string }[] = []
      for (const id of p.input.ids) {
        if (params.has('fail-batch') && id === p.input.ids.at(-1)) { failed.push({ id, reason: '预览失败：请重试' }); continue }
        const node = documents.find(doc => doc.id === id)
        if (!node) { failed.push({ id, reason: '内容不存在' }); continue }
        if (p.input.action === 'move') { node.parent_id = p.input.parent_id; node.position = Math.max(0, ...documents.map(item => item.position ?? 0)) + 1000 }
        else {
          const removed = new Set([id])
          let size = 0
          while (size !== removed.size) { size = removed.size; for (const doc of documents) if (doc.parent_id && removed.has(doc.parent_id)) removed.add(doc.id) }
          documents = documents.filter(doc => !removed.has(doc.id))
        }
        succeeded.push(id)
      }
      result = { succeeded, failed }
    } else if (method.endsWith('/documents/get')) result = documents.find(doc => doc.id === p.documentId)
    else if (method.endsWith('/documents/save')) {
      const previous = documents.find(doc => doc.id === p.documentId)
      if (previous && params.has('permissions') && (params.has('fail-document') || p.input.expected_revision !== previous.revision)) return { error: { code: -32600, message: 'Invalid request', data: { reason: 'document_revision_conflict' } } }
      const sameContent = previous?.content === p.input.content && previous !== undefined
      const status = p.input.node_type === 'folder' ? 'learned' : sameContent ? previous.status : 'pending'
      const doc: KnowledgeDocument = { ...documents[0], parent_id: null, node_type: 'document', ...previous, ...p.input, id: p.documentId || crypto.randomUUID(), kb_id: p.id!, revision: (previous?.revision ?? 0) + 1, status, error_message: sameContent ? previous.error_message : null }
      documents = [doc, ...documents.filter(value => value.id !== doc.id)]; result = doc
    } else if (method.endsWith('/documents/delete')) { documents = documents.filter(doc => doc.id !== p.documentId); result = {} }
    else if (method.endsWith('/list')) {
      const items = bases.filter(kb => (p.owner === 'all' || (p.owner === 'team' ? kb.ownership_type === 'system' : p.owner === 'mine' ? kb.user?.id === userId : kb.ownership_type === 'user' && kb.user?.id !== userId)) && (!p.q || [kb.name, kb.description].join(' ').toLowerCase().includes(p.q.toLowerCase())))
      result = { knowledge_bases: items.slice((p.page - 1) * p.page_size, p.page * p.page_size), total_count: items.length, page: p.page, page_size: p.page_size, version: 'preview' }
    } else if (method.endsWith('/get')) { const resource = bases.find(kb => kb.id === p.id)!; result = { resource, etag: `"${resource.revision}"` } }
    else if (method.endsWith('/save')) {
      if (params.has('fail-save')) return { error: { code: -32603, message: 'HTTP 412' } }
      const previous = bases.find(kb => kb.id === p.id)
      const { avatar, ...metadata } = p.input
      const resource: KnowledgeBase = { ...bases[0], ...previous, ...metadata, avatar_path: previous?.avatar_path, id: p.id || crypto.randomUUID(), user: { id: userId, name: en ? 'Me' : '我' }, ownership_type: 'user', enabled: true, embedding_configured: true, revision: (previous?.revision || 0) + 1, document_count: previous?.document_count || 0, learned_count: previous?.learned_count || 0, tags: previous?.tags || [], index_job_summary: { pending: 0, running: 0, failed: 0 } }
      if (avatar) { avatars.set(resource.id, avatar); resource.avatar_path = `/api/v1/kb/${resource.id}/avatar?v=${resource.revision}` }
      bases = [resource, ...bases.filter(kb => kb.id !== resource.id)]; result = { resource, etag: `"${resource.revision}"` }
    } else if (method.endsWith('/delete')) { bases = bases.filter(kb => kb.id !== p.id); result = {} }
    else throw new Error('Unexpected preview account request')
    return { result: result as never }
  },
}
const { initI18n } = await import('../src/shared/i18n')
await initI18n(locale)
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: userId, user: { id: userId, name: '预览账号' }, server: { kind: 'private', url: serverUrl }, lastUsedAt: '' } })
const { useSettings } = await import('../src/features/settings/store')
useSettings.setState({ config: {
  resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {}, knowledge_base_ids: params.has('defaults') ? [uuid(10)] : [] },
  resourceSkills: [], resourceRules: [], expertSummaries: [], experts: [], mcp: [], capabilities: {},
  server: { rules: [], skills: [], experts: [], connectors: [] },
} as unknown as ConfigView, setKnowledgeBaseEnabled: async (id, enabled) => {
  if (params.has('fail-default')) throw new Error(en ? 'Could not save default selection' : '暂时无法保存默认选择')
  const config = useSettings.getState().config!
  const ids = new Set(config.resourcePreferences.knowledge_base_ids)
  if (enabled) ids.add(id); else ids.delete(id)
  useSettings.setState({ config: { ...config, resourcePreferences: { ...config.resourcePreferences, knowledge_base_ids: [...ids] } } })
} })
const { SettingsDialog } = await import('../src/pages/settings/SettingsDialog')
const { KnowledgeBasePage } = await import('../src/pages/KnowledgeBasePage')
const { Providers } = await import('../src/app/providers')
const { usePrefs } = await import('../src/shared/prefs/store')
usePrefs.setState({ theme: theme as Theme })
const { OhosTitlebar } = await import('../src/app/ohos-titlebar')
const { applyWindowChrome } = await import('../src/app/window-chrome')
applyWindowChrome(window.monkeyai)
const SelectionPreview = params.get('mode') === 'selection' ? (await import('./knowledge-selection-preview')).KnowledgeSelectionPreview : null
const router = createMemoryRouter([{ element: <><OhosTitlebar /><Providers><Outlet /></Providers></>, children: [
  { path: '/', element: SelectionPreview ? <SelectionPreview /> : <SettingsDialog /> },
  { path: '/knowledge-bases/:id', element: <KnowledgeBasePage /> },
] }], { initialEntries: [knowledgeId ? `/knowledge-bases/${knowledgeId}` : '/?settings=knowledgeBases'] })
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />)
