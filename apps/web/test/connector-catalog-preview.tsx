/**
 * [INPUT]: 依赖真实设置页、生产样式、隔离账号与合成连接器目录。
 * [OUTPUT]: 预览授权、凭证、标签和缺失描述的卡片与列表，以及本机配置、工具检索和长名称展开，支持语言与主题参数。
 * [POS]: 连接器信息层级的浏览器夹具；默认开关仅写内存，凭证与资源写入拒绝执行，不连接外部服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { AgentCredential } from '@monkeyai/protocol'
import type { ConfigView, ServerConnector } from '../src/features/settings/store'
import type { Theme } from '../src/shared/prefs/store'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
const en = params.get('lang') === 'en'
const theme = params.get('theme') || 'light'
document.documentElement.classList.toggle('dark', theme === 'dark')
if (['century-blue', 'textured-gray'].includes(theme)) document.documentElement.dataset.theme = theme
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin' }
const { initI18n } = await import('../src/shared/i18n')
await initI18n(en ? 'en-US' : 'zh-CN')
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'preview', user: { id: 'me', name: en ? 'Me' : '我' }, server: { kind: 'private', url: 'https://connector-preview.invalid' }, lastUsedAt: '' } })
const gateway = { url: 'https://connector-preview.invalid/mcp', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' } as const
const credential = (id: string): AgentCredential => ({ id, connector_id: 'work', user: null, name: id, revision: 1, authorization_status: 'authorized', connection_status: 'unknown', tools: [{ name: 'search', description: en ? 'Search documents' : '搜索资料' }], mcp_gateway: gateway })
const common = { runtimeName: '', ownership_type: 'system', user: { id: 'author', name: en ? 'Alex Chen' : '陈佳' }, authorization_mode: 'centralized', authorization_status: 'authorized', capabilities: ['catalog', 'invoke'], mcp_gateway: gateway } as const
const toolExamples = [
  ['aircraft_location', '查询飞机的实时位置和飞行状态。', 'Look up an aircraft’s current location and flight status.'],
  ['airport_search', '按城市、机场名称或代码查找机场。', 'Find airports by city, name or airport code.'],
  ['airport_weather', '获取指定机场的天气预报与当前气象信息。', 'Get forecasts and current weather conditions for an airport.'],
  ['browser_control', '操作浏览器页面，支持点击、输入、滚动和截图。返回当前页面的可访问内容，供后续任务继续使用。', 'Interact with a browser page: click, type, scroll and take screenshots. Returns accessible page content for the next step.'],
  ['browser_create_session', '创建浏览器会话，连接到指定工作环境。', 'Create a browser session for the selected workspace.'],
  ['browser_download_content', '下载页面中的文件或指定链接的内容。', 'Download page attachments or content from a URL.'],
  ['browser_get_session', '查看浏览器会话状态与已打开的页面。', 'Inspect browser session status and open pages.'],
  ['browser_get_session_with_a_very_long_workspace_identifier_and_current_page', '', ''],
]
const tools = (count: number) => Array.from({ length: count }, (_, i) => ({ name: toolExamples[i]?.[0] ?? `tool_${i + 1}`, description: toolExamples[i]?.[en ? 2 : 1] ?? (en ? 'Example tool description' : '示例工具说明') }))
const connectors: ServerConnector[] = [
  { ...common, capabilities: [...common.capabilities], id: 'baizhi', name: en ? 'Baizhi agent toolkit' : '百智 agent 集合包', description: en ? 'Search the web, analyze images, parse documents and create presentations with Baizhi Cloud.' : '联网搜索、图像分析、文档解析与 PPT 制作，连接百智云的常用服务。', tools: tools(89), tags: [{ id: 'agent', name: 'Agent' }] },
  { ...common, capabilities: [...common.capabilities], id: 'work', name: en ? 'Work services' : '致用', description: en ? 'Access internal company systems.' : '长亭科技内部系统调用', authorization_mode: 'independent', credentials: [credential('工作账号'), credential('项目账号'), { ...credential('已过期'), authorization_status: 'authorization_required' }] },
  { ...common, capabilities: [...common.capabilities], id: 'github', name: 'GitHub', authorization_mode: 'independent', authorization_method: 'oauth', credentials: [], tags: [{ id: 'dev', name: en ? 'Development' : '开发' }] },
  { ...common, capabilities: [...common.capabilities], id: 'search', name: 'AnySearch', description: en ? 'Search infrastructure for AI applications.' : 'AI 时代的搜索基础设施', tools: tools(4), tags: ['Agent', en ? 'Life services' : '生活服务', en ? 'Research' : '研发', 'API', 'Web', 'Data', 'AI'].map((name, i) => ({ id: 'search-' + i, name })) },
  { ...common, capabilities: [...common.capabilities], id: 'info', name: 'Info', description: en ? 'Search your internal knowledge base.' : '用于查询长亭内部知识库', tools: tools(1) },
  { ...common, capabilities: [...common.capabilities], id: 'pending', name: en ? 'Business data' : '业务数据', description: en ? 'Query customer records and support cases.' : '查询客户记录与工单。', authorization_status: 'authorization_required' },
  { ...common, capabilities: [...common.capabilities], id: 'mine', name: en ? 'Research documents and project references — personal connection with a long name' : '产品研究与项目参考资料 · 用于检查长名称和说明的个人连接器', description: en ? 'Find project briefs, product decisions and research reports across the shared document spaces, with a longer description to verify truncation.' : '检索项目资料、产品决策与研究报告，在多个资料空间中查找内容。这是一段较长的说明，用于检查卡片截断后是否仍然方便查看完整内容。', ownership_type: 'user', user: { id: 'me', name: en ? 'Me' : '我' }, authorization_mode: 'independent', credentials: [credential('个人')] },
  { ...common, capabilities: [...common.capabilities], id: 'shared', name: en ? 'Shared documents' : '共享资料', ownership_type: 'user', tools: [] },
]
const { useSettings } = await import('../src/features/settings/store')
const unsupported = async (): Promise<never> => { throw new Error(en ? 'This preview does not save resources.' : '预览不保存资源。') }
useSettings.setState({ config: {
  resourcePreferences: { enabled: { 'mcp/server/baizhi': true }, tool_states: {}, builtin_tools: {}, connector_bindings: {}, knowledge_base_ids: [] },
  models: { all: [], status: null, default_model_id: '', thinking: {} },
  resourceSkills: [], resourceRules: [], expertSummaries: [], expertIssues: {}, experts: [], skills: [], capabilities: {},
  mcp: [{ name: 'Filesystem', transport: 'stdio', command: 'npx', args: ['@modelcontextprotocol/server-filesystem', '/projects'], enabled: false }, { name: 'Project API', transport: 'streamable-http', url: 'https://connector-preview.invalid/mcp', enabled: false }],
  server: { rules: [], skills: [], experts: [], connectors },
} as unknown as ConfigView, needsRestart: false, syncNow: async () => {}, refreshConnectors: async () => {},
getConnectorTags: async () => ({ version: '1', tags: [{ id: 'dev', name: en ? 'Development' : '开发' }] }),
listCredentials: async id => connectors.find(c => c.id === id)?.credentials ?? [],
getConnectorTools: async (id, credentialId) => { const c = connectors.find(c => c.id === id); return credentialId ? c?.credentials?.find(v => v.id === credentialId)?.tools ?? [] : c?.tools ?? [] },
testConnector: async id => ({ connection_status: 'connected', tool_count: connectors.find(c => c.id === id)?.tools?.length ?? 0 }),
setResourceEnabled: async (id, enabled) => { useSettings.setState(s => ({ config: { ...s.config!, resourcePreferences: { ...s.config!.resourcePreferences, enabled: { ...s.config!.resourcePreferences.enabled, [id]: enabled } } } })) },
getResource: unsupported, saveResource: unsupported, deleteResource: unsupported, saveMcp: unsupported, testMcp: unsupported,
createCredential: unsupported, updateCredential: unsupported, revokeCredential: unsupported, authorizeConnector: unsupported, getCredential: unsupported,
})
const { SettingsDialog } = await import('../src/pages/settings/SettingsDialog')
const { Providers } = await import('../src/app/providers')
const { usePrefs } = await import('../src/shared/prefs/store')
usePrefs.setState({ theme: theme as Theme })
const router = createMemoryRouter([{ path: '/', element: <Providers><SettingsDialog /></Providers> }], { initialEntries: ['/?settings=tools'] })
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />)
