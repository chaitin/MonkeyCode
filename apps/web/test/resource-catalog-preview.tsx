/**
 * [INPUT]: 依赖真实设置页、生产样式、隔离账号和合成专家、规则与技能。
 * [OUTPUT]: 提供卡片与列表、长名称、多标签、必选规则和技能失败状态的中英文预览。reviews 参数可比较规则卡片的审核入口，也可查看技能编辑详情与分享结果。
 * [POS]: 资源目录视觉夹具；默认开关只写内存，拒绝资源写入，不访问真实服务端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ManagedResources } from '@monkeyai/protocol'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { createBrowserHost, type AccountRequestMethod, type AccountResponse } from '@monkeyai/host-bridge'
import type { ConfigView, ServerExpert, ServerRule, ServerSkill } from '../src/features/settings/store'
import type { Theme } from '../src/shared/prefs/store'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
const en = params.get('lang') === 'en'
const theme = params.get('theme') || 'light'
const section = ['experts', 'rules', 'skills'].includes(params.get('section') ?? '') ? params.get('section')! : 'skills'
document.documentElement.classList.toggle('dark', theme === 'dark')
if (['century-blue', 'textured-gray'].includes(theme)) document.documentElement.dataset.theme = theme
window.monkeyai = { ...createBrowserHost(), kind: 'electron', platform: 'darwin' }
const ticket = 'b67baf31-4dea-4001-92af-3a51de812e30'
const note = en ? 'Add a source for each citation.\nInclude one example readers can verify.' : '请为引用内容补充原始出处。\n附上一段可以核查的示例，再次提交。'
const ruleReview = section === 'rules' && params.has('reviews')
if (params.has('reviews')) {
  window.monkeyai.accountRequest = async <T,>(method: AccountRequestMethod): Promise<AccountResponse<T>> => {
    if (ruleReview && method === '_monkeyai/resources/mine') return { result: { total: 2, items: [
      { id: 'rule-mine', name: en ? 'Include verifiable sources' : '提供可核实的引用', has_effective_content: true, review_status: 'rejected', approval_id: ticket, reason: note },
      { id: 'rule-concise', name: en ? 'Keep responses concise' : '简洁表达', has_effective_content: true, review_status: null },
    ] } as T }
    if (method === '_monkeyai/resources/mine') return { result: { total: 3, items: [
      { id: 'skill-mine', name: en ? 'Research report · revised' : '研究报告与引用核查', has_effective_content: true, review_status: 'rejected', approval_id: ticket, reason: note },
      { id: 'draft-a', name: en ? 'Interview summary' : '访谈纪要整理', has_effective_content: false, review_status: 'pending', approval_id: ticket.slice(0, -1) + '1', reason: '' },
      { id: 'draft-b', name: en ? 'Source verification' : '资料来源校对', has_effective_content: false, review_status: 'rejected', approval_id: ticket.slice(0, -1) + '2', reason: '' },
    ] } as T }
    if (method === '_monkeyai/resources/share-history') return { result: { grants: [], pending_shares: [], requests: [
      { id: ticket, requester_id: 'me', resource_type: 'skill', resource_id: 'draft-a', action: 'share', status: 'rejected', reason: note, waiting_for_content: false, summary: { items: [
        { type: 'skill', id: 'draft-a', subject_type: 'group', subject_id: '00000000-0000-0000-0000-000000000000', access_level: 'read_only', withdrawn: true },
      ] } },
    ] } as T }
    return { error: { code: -32601, message: 'unsupported' } }
  }
}
const { initI18n } = await import('../src/shared/i18n')
await initI18n(en ? 'en-US' : 'zh-CN')
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'preview', user: { id: 'me', name: en ? 'Me' : '我' }, server: { kind: 'private', url: 'https://resource-preview.invalid' }, lastUsedAt: '' } })
const owner = { id: 'author', name: en ? 'Alex Chen' : '陈知行' }
const common = { ownership_type: 'system', user: owner, required: false, version: '1', updated_at: '' } as const
const tags = (en ? ['Research', 'Writing', 'Development', 'Data analysis', 'Collaboration'] : ['研究', '写作', '研发', '数据分析', '协作']).map((name, i) => ({ id: String(i), name }))
const descriptions = en ? [
  'Turn research material into structured reports with clear findings, original sources and practical next steps. Supports market analysis, interview synthesis and product decisions.',
  'Review code for correctness, maintainability and security. Explain the risks and propose specific changes.',
  'Create publication-quality charts from data, including scatter plots, distributions and time series.',
  '',
] : [
  '将研究资料整理为结构清晰的报告，保留原始出处、关键发现与下一步建议。适用于市场分析、用户访谈、产品决策和跨团队协作。',
  '检查代码的正确性、可维护性与安全性，说明风险并给出具体的修改建议。',
  '从数据生成出版级图表，支持散点图、分布图、时间序列和多种统计图形。',
  '',
]
const experts: ServerExpert[] = (en ? ['Research partner', 'Code reviewer', 'Data analyst', 'Writing partner'] : ['研究助手', '代码审阅专家', '数据分析师', '写作助手']).map((name, i) => ({ ...common, id: `expert-${i}`, name, description: descriptions[i], available: i !== 3, issues: [], prompt: descriptions[i], default_model_id: '', skills: [], tags: i === 0 ? tags : i === 2 ? [tags[3]] : [] }))
experts.push({ ...experts[0], id: 'expert-mine', name: en ? 'Personal research partner' : '我的研究助手', ownership_type: 'user', user: { id: 'me', name: en ? 'Me' : '我' } })
const rules: ServerRule[] = (en ? ['Protect sensitive information', 'Include verifiable sources', 'Keep responses concise', 'Confirm before changing files'] : ['保护敏感信息', '提供可核实的引用', '简洁表达', '修改文件前确认范围']).map((name, i) => ({ ...common, id: `rule-${i}`, name, required: i === 0, description: '', content: (en ? ['Never include access tokens, credentials or private customer information in responses. When discussing examples, use fictional data.', 'Cite original sources for factual claims. Mark uncertain conclusions and distinguish evidence from assumptions.', 'Start with the conclusion. Use short paragraphs and remove repeated explanations.', 'Explain the affected files and confirm the requested scope before changing data.'] : ['不要在回复中包含访问令牌、凭证或客户隐私。举例时使用虚构数据，不复述原始秘密。', '事实性结论提供原始出处，标明不确定的信息，并区分证据与假设。', '先说结论，使用简短的段落，删除重复解释和不必要的术语。', '修改资料前说明涉及的文件与影响范围，保留用户已有改动。'])[i] }))
rules.push({ ...rules[1], id: 'rule-mine', ownership_type: 'user', user: { id: 'me', name: en ? 'Me' : '我' } })
if (ruleReview) rules.push({ ...rules[2], id: 'rule-concise', ownership_type: 'user', user: rules.at(-1)!.user })
const skills: ServerSkill[] = ['research-report', 'code-review', 'chart-image', 'writing-helper'].map((name, i) => ({ ...common, id: `skill-${i}`, resourceId: `skill/server/skill-${i}`, name, name_i18n: { 'zh-CN': ['研究报告整理与引用核对', '代码审阅与安全检查', '从数据生成出版级图表图片', '写作助手'][i], 'en-US': ['Research reports and source verification', 'Code review and security checks', 'Publication-quality charts from data', 'Writing helper'][i] }, description: descriptions[i], ready: true, tags: i === 0 ? tags : i === 2 ? [tags[3]] : [] }))
skills.push({ ...skills[0], id: 'skill-mine', resourceId: 'skill/server/skill-mine', ownership_type: 'user', user: { id: 'me', name: en ? 'Me' : '我' } })
const { useSettings } = await import('../src/features/settings/store')
const unsupported = async (): Promise<never> => { throw new Error(en ? 'Preview does not save resources.' : '预览不保存资源。') }
useSettings.setState({ config: {
  resourcePreferences: { enabled: { 'skill/server/skill-0': true }, tool_states: {}, builtin_tools: {}, connector_bindings: {}, knowledge_base_ids: [] },
  models: { all: [], status: null, default_model_id: '', thinking: {} },
  resourceSkills: [], resourceRules: [], expertSummaries: [], expertIssues: {}, experts: [], skills: [], mcp: [], capabilities: {},
  server: { rules, skills, experts, connectors: [] },
} as unknown as ConfigView,
  skillPackages: params.has('failed') ? { 'skill/server/skill-0': { resourceId: 'skill/server/skill-0', packageVersion: '1', stateVersion: 1, status: 'failed' } } : {},
  syncNow: async () => {}, getExpertTags: async () => ({ version: '1', tags }), getSkillTags: async () => ({ version: '1', tags }),
  getSkillContent: async id => ({ id, revision: 1, content: `# ${skills.find(skill => skill.id === id)!.name}\n\n${descriptions[0]}` }),
  getExpertDetails: async id => ({ ...experts.find(expert => expert.id === id)!, version: '1', expert_id: id, connectors: [], rules: [], skills: [], issues: [] }),
  setResourceEnabled: async (id, enabled) => { useSettings.setState(s => ({ config: { ...s.config!, resourcePreferences: { ...s.config!.resourcePreferences, enabled: { ...s.config!.resourcePreferences.enabled, [id]: enabled } } } })) },
  retrySkill: unsupported, saveResource: unsupported, deleteResource: unsupported,
  getResource: async (kind, id) => {
    if (ruleReview && kind === 'rule' && id === 'rule-mine') {
      const rule = rules.find(item => item.id === id)!
      return { resource: { ...rule, has_effective_content: true, review_status: 'rejected', approval_id: ticket, reason: note,
        draft: { name: rule.name, content: rule.content } } as unknown as ManagedResources[typeof kind], etag: '"1"' }
    }
    if (!params.has('reviews') || kind !== 'skill' || !['skill-mine', 'draft-a', 'draft-b'].includes(id)) return unsupported()
    const live = id === 'skill-mine', pending = id === 'draft-a'
    const name = live ? (en ? 'Research report · revised' : '研究报告与引用核查') : pending ? (en ? 'Interview summary' : '访谈纪要整理') : (en ? 'Source verification' : '资料来源校对')
    const resource = { id, name, has_effective_content: live, review_status: pending ? 'pending' : 'rejected', reason: live ? note : '',
      approval_id: live ? ticket : ticket.slice(0, -1) + (pending ? '1' : '2'), draft: { name, content: en ? 'Check each source.' : '逐条核对引用来源。' } }
    return { resource: resource as unknown as ManagedResources[typeof kind], ...(live && { etag: '"1"' }) }
  },
})
const { SettingsDialog } = await import('../src/pages/settings/SettingsDialog')
const { Providers } = await import('../src/app/providers')
const { usePrefs } = await import('../src/shared/prefs/store')
usePrefs.setState({ theme: theme as Theme })
const router = createMemoryRouter([{ path: '/', element: <Providers><SettingsDialog /></Providers> }], { initialEntries: [`/?settings=${section}`] })
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />)
