/**
 * [INPUT]: 依赖真实首页、React 提交阶段与可控的项目、路由及会话创建边界。
 * [OUTPUT]: 设计能力提示只出现于远程设计专家。验证未选凭证时发送前打开配置入口、不创建等待页，确认即保存默认绑定，失败重试、新草稿复用与再次发送携带绑定；验证发送先跳转、失败保留与迟到结果不抢导航；验证项目身份和目录同步；首页直接展示设计类型、选择类型提交真实设计角色及参数、取消类型恢复原专家与任务参数、专家入口位于输入框内，切入设计专家立即显示风格与设计系统且切出隐藏，普通任务不被强制转成设计任务；宿主关闭能力时不展示类型。 验证首页协商 Goal 后传递持续目标创建选项，计划模式和未支持时禁用。
 * [POS]: 首页创建项目会话的行为回归，覆盖连接授权提示与副作用执行前的提交窗口。
 * 未定设计类型时，首条消息仍携带已选偏好，并交接给后续会话；媒体默认值只作回显，创建仅提交显式选择，另一用途继续跟随配置更新。
 * 回执草稿允许使用尚未在本机准备的可选专家；目录刷新完成前不误报。创建失败的草稿返回地址保留实际提交的专家。凭证检查使用真实资源选择投影，配置请求和会话创建使用可控边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createInstance } from 'i18next'
import zh from '../src/shared/i18n/locales/zh-CN.ts'
import type { Project, DesignTaskSelection, AgentConnector, ExpertSummary } from '@monkeyai/protocol'
import type { ConnectorSetupRequest } from '../src/features/settings/connector-setup.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const first: Project = { id: 'first', name: 'First', cwd: '/workspace/first', createdAt: '' }
const second: Project = { id: 'second', name: 'Second', cwd: '/workspace/second', createdAt: '' }

function independentConnector(ids = ['work', 'personal']): AgentConnector {
  return { id: 'docs', name: '致用', authorization_mode: 'independent', capabilities: ['catalog', 'invoke'],
    credentials: ids.map(id => ({ id, connector_id: 'docs', user: null, name: id, revision: 1,
      authorization_status: 'authorized', connection_status: 'unknown', tools: [],
      mcp_gateway: { url: 'https://example.invalid/mcp', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' } })) }
}

async function fixture(t: any, initialProjectId?: string, features?: { design: boolean }, remote = false) {
  const dom = createMarkdownDom()
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: window.localStorage })
  const { createRoot } = await import('react-dom/client')
  let goalSupported = true
  let wordmark: string | null = null
  const i18n = createInstance()
  await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: { design: { preference: zh.design.preference }, session: { connectError: zh.session.connectError }, settings: { devices: zh.settings.devices } } } }, interpolation: { escapeValue: false } })
  let projectId = initialProjectId
  let search = ''
  let projects = [first, second]
  let composer: any
  let onCommit: ((props: any) => void) | undefined
  let pickedFolder: string | null = null
  let locationState: unknown = null
  const texts: string[] = []
  const navigations: { path: string; options: any }[] = []
  const setups: ConnectorSetupRequest[] = []
  let setupRequest: ConnectorSetupRequest | null = null
  const remembered: [string, string][] = []
  let rememberError: Error | undefined
  let creationWait: Promise<void> | undefined
  const requests: { cwd: string; text: string; options: { projectId?: string; resourceChanges?: unknown[]; profile?: string; design?: DesignTaskSelection } }[] = []
  const sessions = {
    ready: true,
    connectError: null as string | null,
    init: async () => {},
    create: async (cwd: string, text: string, options: { projectId?: string }, _attachments: unknown[], onCreated: (id: string) => void) => {
      assert.match(navigations.at(-1)!.path, /^\/sessions\/creating\//)
      requests.push({ cwd, text, options })
      await creationWait
      onCreated('created')
      return 'created'
    },
  }
  const emptyDetails = { default_model_id: '', available: true, rules: [], skills: [], connectors: [] }
  const settings = { getExpertDetails: async (_id: string): Promise<any> => emptyDetails, config: {
    experts: [], expertIssues: {}, expertSummaries: [] as ExpertSummary[],
    models: { all: [{ id: 'model', model: 'test-model', protocol: 'openai_responses', ready: true }], default_model_id: 'model', default_image_model_id: '', default_video_model_id: '' },
    resourceSkills: [], resourceRules: [], mcp: [],
    resourcePreferences: { connector_bindings: {} as Record<string, string>, enabled: {} as Record<string, boolean>, tool_states: {}, builtin_tools: {} },
    server: { experts: [] as { id: string; available: boolean; prepared: boolean }[], skills: [], rules: [], connectors: [] as AgentConnector[] },
  }, load: async () => {}, syncNow: async () => {}, error: null, rememberConnectorCredential: async (id: string, credentialId: string) => {
    if (rememberError) throw rememberError
    remembered.push([id, credentialId])
    settings.config = { ...settings.config, resourcePreferences: { ...settings.config.resourcePreferences,
      connector_bindings: { ...settings.config.resourcePreferences.connector_bindings, [id]: credentialId } } }
  } }
  const empty = () => null
  const loader = createSourceLoader({
    'react-router': { useLocation: () => ({ pathname: projectId ? `/projects/${projectId}` : '/', search, state: locationState }), useNavigate: () => (path: string, options: any) => { navigations.push({ path, options }) }, useParams: () => ({ projectId }) },
    'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
    '@monkeyai/ui/components/button': { Button: ({ onClick, children }: any) => React.createElement('button', { onClick }, children) },
    '@monkeyai/ui/components/sidebar': { SidebarTrigger: empty, useSidebar: () => ({ open: true, isMobile: false }) },
    '@monkeyai/protocol/models': { isChatModel: () => true },
    '@/entities/branding/BrandLogo': { BrandLogo: empty },
    '@/entities/branding/oem': { oemBrandLogoUrl: () => wordmark },
    '@/features/sessions/store': { useSessions: (select: any) => select(sessions) },
    '@/features/settings/store': { useSettings: (select: any) => select(settings) },
    '@/features/settings/connector-setup': { useConnectorSetup: Object.assign((select: any) => select({ show: (request: ConnectorSetupRequest) => { setupRequest = request; setups.push(request) } }), { getState: () => ({ request: setupRequest }) }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: () => {} }) },
    '@/widgets/capabilities/ConversationCapabilities': { ConversationCapabilities: empty },
    '@/widgets/capabilities/ExpertChip': { ExpertChip: (props: any) => React.createElement('button', { 'data-expert-picker': true, 'data-expert-id': props.expertId, onClick: () => props.onSelect(props.expertId ? '' : 'monkeyai-design') }) },
    '@/widgets/capabilities/usePrepareSkillCommand': { usePrepareSkillCommand: () => async () => {} },
    '@/features/settings/useLocalized': { useLocalizedConfig: () => settings.config, useLocalizedExpert: (expert: unknown) => expert },
    '@/entities/account/store': { useAuth: (select: any) => select({ account: { id: 'account' } }) },
    '@/entities/branding/useBranding': { useBranding: () => ({ productName: 'MonkeyAI' }) },
    '@/entities/workspace-search/search': { searchWorkspaceFiles: async () => [] },
    '@/services/host': { host: { kind: 'electron', features }, windowTarget: () => remote ? { transport: 'relay' } : undefined },
    '@/features/projects/useFolderPicker': { useFolderPicker: () => ({ available: true, pick: async () => pickedFolder, dialog: null }) },
    '@/widgets/session-controls/SessionControls': { SessionControls: empty },
    '@/features/sessions/ConversationComposer': { ConversationComposer: React.forwardRef((props: any, ref) => {
      React.useImperativeHandle(ref, () => ({ setText: () => {}, setTextIfEmpty: () => {}, setTextIfEmptyOrMatching: (text: string) => texts.push(text), focus() {}, insertMessage() {}, editQueuedMessage: async () => {} }))
      React.useLayoutEffect(() => { composer = props; onCommit?.(props) })
      return React.createElement('div', { 'data-composer': true }, props.headerSlot, props.expertControl, props.designControls)
    }) },
    '@/shared/expert-workflows/builtin-design/DesignFlowLauncher': { DesignFlowLauncher: empty },
    '@/features/sessions/DesignResourcePicker': { DesignResourcePicker: (props: any) => React.createElement('button', { 'data-design-resource': props.resource }), styleContextForPrimary: (primary?: string) => primary },
    '@/features/sessions/thinking': await import('../src/features/sessions/thinking.ts'),
    '@/features/projects/store': { useProjects: (select: any) => select({ projects, loaded: true, error: null }) },
    '@/features/projects/ProjectFolderSelect': { ProjectFolderSelect: empty },
    '@/features/sessions/DesignTaskPicker': {
      DesignCategoryPicker: (props: any) => React.createElement('div', { 'data-design-picker': true }, ...['poster', 'logo', 'image', 'prototype', 'pptx', 'video'].map(primary => React.createElement('button', { key: primary, 'data-design-primary': primary, 'aria-pressed': props.primary === primary, disabled: props.disabled, onClick: () => props.onPrimaryChange(primary, primary) }, primary))),
      DesignExamples: empty, DesignSelectionChip: (props: any) => React.createElement('button', { 'data-clear-design': true, onClick: props.onRemove }), useDesignCatalog: () => ({ loading: false }),
    },
  })
  const acp = loader.load(loader.source('services/acp/index.ts'))
  acp.supportsGoalMode = () => goalSupported
  const { HomePage } = loader.load(loader.source('pages/HomePage.tsx'))
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = () => React.act(async () => root.render(React.createElement(HomePage)))
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    dom.close()
  })
  return {
    render, requests, container, texts, navigations, setups, remembered, sessions,
    setWordmark: (url: string) => { wordmark = url },
    failRemember: (error?: Error) => { rememberError = error },
    waitForCreation: (promise: Promise<void>) => { creationWait = promise },
    creations: loader.load(loader.source('features/sessions/creation.ts')),
    notifications: loader.load(loader.source('shared/notify-error.ts')) as typeof import('../src/shared/notify-error'),
    settings: () => settings.config,
    expertModel: (id: string) => { settings.getExpertDetails = async () => ({ ...emptyDetails, default_model_id: id }) },
    details: (get: typeof settings.getExpertDetails) => { settings.getExpertDetails = get },
    onSync: (sync: () => Promise<void>) => { settings.syncNow = sync },
    builder: (token: string) => { locationState = { expertBuilder: token } },
    composer: () => composer,
    supportGoal: (available: boolean) => { goalSupported = available },
    selectExpert: (id: string, source: 'chip' | 'capabilities' = 'chip') => React.act(async () => {
      if (source === 'capabilities') composer.capabilityControl(() => {}, () => {}).props.draft.onExpertChange(id)
      else composer.expertControl.props.onSelect(id)
    }),
    project: (id?: string) => { projectId = id },
    search: (value: string) => { search = value },
    projects: (values: Project[]) => { projects = values },
    onCommit: (callback?: typeof onCommit) => { onCommit = callback },
    choose: (project: Project | null) => React.act(async () => composer.workspaceControl.props.onSelect(project)),
    pick: (path: string) => React.act(async () => { pickedFolder = path; composer.workspaceControl.props.onPickFolder(); await Promise.resolve() }),
    submit: () => React.act(async () => composer.onSubmit('Task', [])),
  }
}

test('回执进入创建页不发送：独立新草稿、不可用不代发，目录就绪后按指定专家创建', async t => {
  const f = await fixture(t, 'first')
  await f.render()
  const originalDraft = f.composer().draftKey
  f.search('?expert=personal-a&draft=fresh')
  await f.render()
  assert.equal(f.container.querySelector('[data-expert-picker]')?.getAttribute('data-expert-id'), 'personal-a')
  assert.notEqual(f.composer().draftKey, originalDraft)
  assert.equal(f.composer().disabled, true)
  await assert.rejects(async () => { await f.composer().onSubmit('Task', []) })
  assert.equal(f.requests.length, 0)
  f.settings().expertSummaries.push({ id:'personal-a',name:'视觉设计专家',description:'',skills:[] })
  await f.render()
  assert.equal(f.composer().disabled, false)
  assert.equal(f.requests.length, 0)
  await f.submit()
  assert.equal(f.requests[0]?.options.profile,'personal-a')
  assert.equal(f.requests[0]?.options.projectId,'first')
})

test('同一专家的下一份回执草稿不继承放宽的权限、目录和媒体选择', async t => {
  const f = await fixture(t, first.id)
  f.settings().expertSummaries.push({ id: 'tea', name: '茶', description: '', skills: [] })
  f.search('?expert=tea&draft=one'); await f.render()
  await f.choose(second)
  await React.act(async () => f.composer().onModeChange('bypassPermissions'))
  await React.act(async () => f.composer().modelControl.props.media.onChange({ image: 'private-image' }))
  f.search('?expert=tea&draft=two'); await f.render()
  assert.equal(f.composer().mode, 'auto')
  assert.equal(f.composer().workspaceControl.props.workspace, first.cwd)
  await f.submit()
  assert.equal(f.requests[0].cwd, first.cwd)
  assert.equal((f.requests[0].options as any).mediaModels, undefined)
})

test('回执首次使用目录可选但尚未在本机准备的专家，不误报或改用通用助理', async t => {
  const f = await fixture(t)
  const id = 'green-tea'
  f.search('?expert=green-tea&draft=fresh')
  f.settings().server.experts.push({ id, available: true, prepared: false })
  f.settings().expertSummaries.push({ id, name: '绿茶鉴别专家', description: '', skills: [] })
  Object.assign(f.settings().expertIssues, { [id]: 'expert_unavailable' })
  await f.render()
  assert.equal(f.composer().error, null)
  assert.equal(f.composer().disabled, false)
  assert.equal(f.requests.length, 0)
  await f.submit()
  assert.equal(f.requests[0]?.options.profile, id)
  assert.equal(Object.hasOwn(f.requests[0]!.options, 'model'), false)
  assert.equal(Object.hasOwn(f.requests[0]!.options, 'thinking'), false)
  assert.equal(f.composer().modelControl.props.modelId, 'model', '无指定模型时回显具体的账号模型')
  f.settings().models.all.push({ ...f.settings().models.all[0]!, id: 'tea-model' })
  f.expertModel('tea-model')
  await f.render()
  assert.equal(f.composer().modelControl.props.modelId, 'tea-model', '首次读取专家详情后显示指定的模型')
  await React.act(async () => f.composer().modelControl.props.onModelChange('model', null))
  await f.submit()
  assert.equal((f.requests[1]?.options as any).model, 'model')
  f.search('?expert=green-tea&draft=another')
  await f.render()
  await f.submit()
  assert.equal(Object.hasOwn(f.requests[2]!.options, 'model'), false, '另一份独立草稿不携带先前的显式选择')
})

test('回执目录未命中时先刷新，刷新结束前不把加载或缺失当作输入框错误', async t => {
  const f = await fixture(t)
  const errors: unknown[] = []
  f.onCommit(props => errors.push(props.error))
  f.search('?expert=removed&draft=fresh')
  await f.render()
  assert.equal(errors[0], null)
  assert.ok(!errors.includes('settings.common.loading'))
  assert.equal(f.composer().error, 'session.receiptExpertUnavailable')
  assert.equal(f.composer().disabled, true)
  await assert.rejects(f.composer().onSubmit('Task', []))
  assert.equal(f.requests.length, 0)
})

test('首次使用等详情就绪后展示专家资源，并在发送前要求选择必需连接凭证', async t => {
  const f = await fixture(t)
  f.settings().server.connectors = [independentConnector()]
  f.settings().server.experts.push({ id: 'tea', available: true, prepared: false })
  f.settings().expertSummaries.push({ id: 'tea', name: '茶', description: '', skills: [] })
  let done!: (value: unknown) => void
  f.details(() => new Promise(resolve => { done = resolve }))
  f.search('?expert=tea&draft=first'); await f.render()
  assert.equal(f.composer().disabled, true)
  await assert.rejects(f.composer().onSubmit('Task', []))
  await React.act(async () => done({ available: true, rules: [{ id: 'rule1' }], knowledge_base_ids: ['kb1'],
    skills: [{ id: 's', name: '鉴别', command_name: 'taste', description: '' }], connectors: [{ id: 'docs', required: true }] }))
  assert.equal(f.composer().disabled, false)
  assert.ok(f.composer().skillCommands.some((skill: { name: string }) => skill.name === 'taste'))
  assert.equal(f.composer().resourceCount, 2)
  await assert.rejects(f.composer().onSubmit('Task', []), (e: any) => e.reported === true)
  assert.equal(f.requests.length, 0)
  assert.equal(f.setups[0].connectorId, 'docs')
})

test('目录刷新失败保留网络或授权原因，再次刷新成功后可使用原专家', async t => {
  const f = await fixture(t)
  const reasons = ['网络连接中断', '需要重新登录']
  f.onSync(async () => {
    const reason = reasons.shift()
    if (reason) throw new Error(reason)
    f.settings().expertSummaries.push({ id: 'tea', name: '茶', description: '', skills: [] })
  })
  f.search('?expert=tea&draft=retry')
  await f.render()
  for (const expected of ['网络连接中断', '需要重新登录']) {
    assert.equal(f.composer().error, expected)
    await assert.rejects(f.composer().onSubmit('Task', []), { message: expected })
    const retry = [...f.container.querySelectorAll('button')].find(b => b.textContent === 'settings.resources.reload')!
    await React.act(async () => retry.click())
  }
  assert.equal(f.composer().error, null)
  assert.equal(f.requests.length, 0)
  await f.submit()
  assert.equal(f.requests[0].options.profile, 'tea')
})

test('旧草稿迟到的目录错误不会覆盖当前专家', async t => {
  const f = await fixture(t)
  let reject!: (error: Error) => void
  f.onSync(() => new Promise<void>((_, fail) => { reject = fail }))
  f.search('?expert=old&draft=old')
  await f.render()
  f.settings().expertSummaries.push({ id: 'new', name: '新专家', description: '', skills: [] })
  f.search('?expert=new&draft=new')
  await f.render()
  await React.act(async () => reject(new Error('旧登录错误')))
  assert.equal(f.composer().error, null)
  await f.submit()
  assert.equal(f.requests[0].options.profile, 'new')
})

test('已准备的专家技能包无效时发送前提示；修复后同一草稿可发送', async t => {
  const f = await fixture(t)
  const id = 'tea'
  f.settings().server.experts.push({ id, available: true, prepared: true })
  f.settings().expertSummaries.push({ id, name: '茶', description: '', skills: [], missingKnowledgeAccess: true })
  const issues: Record<string, string> = f.settings().expertIssues
  issues[id] = 'expert_skill_unavailable'
  f.search('?expert=tea&draft=check')
  await f.render()
  assert.equal(f.composer().disabled, true)
  await assert.rejects(f.composer().onSubmit('Task', []), { message: 'settings.experts.detailIssues.skill_disabled' })
  assert.ok([...f.container.querySelectorAll('button')].some(button => button.textContent === 'settings.experts.openSettings'))
  assert.equal(f.requests.length, 0)
  delete issues[id]
  await f.render()
  assert.equal(f.composer().disabled, false, '不把知识库访问提醒当编译错误')
  await f.submit()
  assert.equal(f.requests[0].options.profile, id)
})

test('远程票据被拒时首页显示目标设备的授权原因', async t => {
  const f = await fixture(t, undefined, undefined, true)
  f.sessions.ready = false
  f.sessions.connectError = 'device_revoked'
  await f.render()
  assert.equal(f.composer().error, '无法连接运行时: 服务器未能确认目标设备的远程访问授权。')
})

test('首页品牌标题图替换整行，未配置时仍显示产品名', async t => {
  const f = await fixture(t)
  await f.render()
  assert.equal(f.container.querySelector('h1')?.textContent, 'MonkeyAI')
  f.setWordmark('/oem/brand-logo.png')
  await f.render()
  const heading = f.container.querySelector('h1')!
  assert.equal(heading.textContent, '')
  assert.equal(heading.children.length, 1)
  assert.equal(heading.querySelector('img')?.getAttribute('src'), '/oem/brand-logo.png')
  assert.equal(heading.querySelector('img')?.alt, 'MonkeyAI')
})

test('已启用连接器未选凭证时立即打开选择入口，确认后再次发送才创建会话', async t => {
  const f = await fixture(t)
  f.settings().server.connectors = [independentConnector()]
  f.settings().resourcePreferences.enabled['mcp/server/docs'] = true
  await f.render()
  const attachments = [{ name: '图.png', uri: 'file:///图.png' }]
  await assert.rejects(f.composer().onSubmit('hello', attachments), (error: any) => error.reported === true)
  assert.equal(f.navigations.length, 0)
  assert.equal(f.requests.length, 0)
  assert.deepEqual(Object.keys(f.creations.useSessionCreations.getState().entries), [])
  assert.equal(f.composer().disabled, false)
  assert.equal(f.setups[0].connectorId, 'docs')
  assert.equal(f.setups[0].credentialId, '')
  await React.act(async () => f.setups[0].onEnable('personal'))
  assert.equal(f.requests.length, 0, '选择凭证不自动发送原稿')
  assert.deepEqual(f.remembered, [['docs', 'personal']], '确认时保存，不等会话创建')
  assert.deepEqual(f.settings().resourcePreferences.connector_bindings, { docs: 'personal' })
  await React.act(async () => f.composer().onSubmit('hello', attachments))
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.requests[0].options.resourceChanges, [{ kind: 'connector_credential', connectorId: 'docs', credentialId: 'personal' }])
  const token = f.navigations[0].path.split('/').at(-1)!
  const entry = f.creations.useSessionCreations.getState().entries[token]
  assert.equal(entry.text, 'hello')
  assert.deepEqual(entry.attachments, attachments)
})

test('凭证记忆保存失败时保留选择入口，重试成功后后续草稿沿用选择', async t => {
  const f = await fixture(t)
  f.settings().server.connectors = [independentConnector()]
  f.settings().resourcePreferences.enabled['mcp/server/docs'] = true
  await f.render()
  await assert.rejects(f.composer().onSubmit('hello', []))
  f.failRemember(new Error('Save failed'))
  await assert.rejects(f.setups[0].onEnable('personal'), /Save failed/)
  assert.deepEqual(f.remembered, [])
  assert.deepEqual(f.settings().resourcePreferences.connector_bindings, {})
  f.failRemember()
  await React.act(async () => f.setups[0].onEnable('personal'))
  f.project(second.id)
  await f.render()
  await f.submit()
  assert.equal(f.setups.length, 1, '新草稿不再重复询问')
  assert.equal(f.requests.length, 1)
})

for (const kind of ['disabled', 'bound', 'unique'] as const) {
  test(`连接器 ${kind} 不要求重复选择凭证`, async t => {
    const f = await fixture(t)
    f.settings().server.connectors = [independentConnector(kind === 'unique' ? ['work'] : undefined)]
    f.settings().resourcePreferences.enabled['mcp/server/docs'] = kind !== 'disabled'
    if (kind === 'bound') f.settings().resourcePreferences.connector_bindings.docs = 'personal'
    await f.render()
    await f.submit()
    assert.equal(f.requests.length, 1)
    assert.deepEqual(f.setups, [])
  })
}

for (const kind of ['deleted', 'revoked', 'missing'] as const) {
  test(`已启用连接器凭证 ${kind} 时发送前配置，不擅自替换凭证`, async t => {
    const f = await fixture(t)
    const connector = independentConnector(kind === 'missing' ? [] : undefined)
    if (kind === 'revoked') connector.credentials![0].authorization_status = 'revoked'
    f.settings().server.connectors = [connector]
    f.settings().resourcePreferences.enabled['mcp/server/docs'] = true
    if (kind !== 'missing') f.settings().resourcePreferences.connector_bindings.docs = kind === 'deleted' ? 'gone' : 'work'
    await f.render()
    await assert.rejects(f.composer().onSubmit('hello', []), (error: any) => error.reported === true)
    assert.deepEqual(f.requests, [])
    assert.deepEqual(f.navigations, [])
    assert.equal(f.setups[0].connectorId, 'docs')
  })
}

test('专家必需连接器也在发送前要求选择凭证', async t => {
  const f = await fixture(t)
  f.settings().server.connectors = [independentConnector()]
  f.settings().expertSummaries = [{ id: 'writer', name: 'Writer', description: '', skills: [], connectors: [{ connector_id: 'docs', required: true }] }]
  await f.render()
  await f.selectExpert('writer')
  await assert.rejects(f.composer().onSubmit('hello', []), (error: any) => error.reported === true)
  assert.deepEqual(f.requests, [])
  assert.deepEqual(f.navigations, [])
  assert.equal(f.setups[0].connectorId, 'docs')
})

test('首页回显媒体默认模型，创建时交给运行时继承', async t => {
  const f = await fixture(t)
  await f.render()
  f.settings().models.default_image_model_id = 'remembered-image'
  f.settings().models.default_video_model_id = 'remembered-video'
  await f.render()
  assert.deepEqual(f.composer().modelControl.props.media.value, { image: 'remembered-image', video: 'remembered-video' })
  await f.submit()
  assert.equal((f.requests[0]!.options as any).mediaModels, undefined)
})

test('首页显式媒体选择不被配置刷新覆盖，切换项目后恢复默认值', async t => {
  const f = await fixture(t, first.id)
  f.settings().models.default_image_model_id = 'remembered-image'
  f.settings().models.default_video_model_id = 'remembered-video'
  await f.render()
  const media = f.composer().modelControl.props.media
  await React.act(async () => media.onChange({ image: 'chosen-image' }))
  f.settings().models.default_image_model_id = 'new-default-image'
  await f.render()
  assert.deepEqual(f.composer().modelControl.props.media.value, { image: 'chosen-image', video: 'remembered-video' })
  f.project(second.id)
  await f.render()
  assert.deepEqual(f.composer().modelControl.props.media.value, { image: 'new-default-image', video: 'remembered-video' })
})

test('只选择图片时，视频继续跟随另一会话更新的默认值', async t => {
  const f = await fixture(t)
  f.settings().models.default_image_model_id = 'remembered-image'
  f.settings().models.default_video_model_id = 'old-video'
  await f.render()
  const media = f.composer().modelControl.props.media
  await React.act(async () => media.onChange({ image: 'chosen-image' }))
  f.settings().models.default_video_model_id = 'latest-video'
  await f.render()
  assert.deepEqual(f.composer().modelControl.props.media.value, { image: 'chosen-image', video: 'latest-video' })
  await f.submit()
  assert.deepEqual((f.requests[0]!.options as any).mediaModels, { image: 'chosen-image' })
})

test('两类媒体逐项选择时保留两次显式选择', async t => {
  const f = await fixture(t)
  await f.render()
  await React.act(async () => f.composer().modelControl.props.media.onChange({ video: 'chosen-video' }))
  await React.act(async () => f.composer().modelControl.props.media.onChange({ image: 'chosen-image' }))
  await f.submit()
  assert.deepEqual((f.requests[0]!.options as any).mediaModels, { image: 'chosen-image', video: 'chosen-video' })
})

test('首页按能力和权限提供 Goal，提交时保留目标选项', async t => {
  const f = await fixture(t)
  await f.render()
  assert.equal(f.composer().goalControl.available, true)
  await React.act(async () => f.composer().onSubmit('完成登录流程重构', [], { goal: true }))
  assert.equal((f.requests[0]?.options as any).goal, true)
  assert.equal(f.requests[0]?.text, '完成登录流程重构')
  const creationId = f.navigations[0]!.path.split('/').at(-1)!
  assert.equal(f.creations.useSessionCreations.getState().entries[creationId].goal, true, '创建交接保留目标标记，避免首条气泡标签丢失')
  await React.act(async () => f.composer().onModeChange('plan'))
  assert.equal(f.composer().goalControl.available, false)
})

test('未支持 Goal 的运行时不会被首页误报可用', async t => {
  const f = await fixture(t)
  f.supportGoal(false)
  await f.render()
  assert.equal(f.composer().goalControl.available, false)
})

test('首页未定设计类型时首条消息携带已选风格和系统，并保存后续消息的选择', async t => {
  const f = await fixture(t)
  await f.render()
  await f.selectExpert('monkeyai-design')
  const style = { ref: { kind: 'style', id: 'organic' }, name: '有机自然', description: '' }
  const system = { ref: { kind: 'design-system', id: 'apple' }, name: 'Apple', description: '' }
  await React.act(async () => { f.composer().designControls.props.children[0].props.onSelect(style) })
  await React.act(async () => { f.composer().designControls.props.children[1].props.onSelect(system) })
  await f.submit()
  assert.equal(f.requests[0]!.options.design?.designType, undefined)
  assert.match(f.requests[0]!.text, /视觉风格「有机自然」/)
  assert.match(f.requests[0]!.text, /设计系统「Apple」/)
  const saved = JSON.parse(localStorage.getItem('design-preferences:account:created')!)
  assert.deepEqual(saved.style, style)
  assert.deepEqual(saved.designSystem, system)
})

for (const source of ['chip', 'capabilities'] as const) {
  test(`通过 ${source} 切入设计专家即显示设计偏好入口，不必先选类型`, async t => {
    const f = await fixture(t)
    await f.render()
    const resources = () => [...f.container.querySelectorAll('[data-design-resource]')].map(node => node.getAttribute('data-design-resource'))
    assert.deepEqual(resources(), [])
    await f.selectExpert('monkeyai-design', source)
    assert.deepEqual(resources(), ['style', 'design-system'])
    assert.equal(f.container.querySelector('[aria-pressed="true"]'), null)
    await f.selectExpert('writer', source)
    assert.deepEqual(resources(), [])
    await f.selectExpert('monkeyai-design', source)
    assert.deepEqual(resources(), ['style', 'design-system'])
  })
}

test('创建尚未完成就先进入对话页，完成后首页不再抢回导航', async t => {
  const f = await fixture(t, first.id)
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  f.waitForCreation(pending)
  await f.render()
  let submission!: Promise<void>
  await React.act(async () => { submission = f.composer().onSubmit('Task', [{ name: '图.png', uri: 'file:///图.png' }]) })
  assert.equal(f.navigations.length, 1)
  assert.equal(f.navigations[0].options.flushSync, true)
  const token = f.navigations[0].path.split('/').at(-1)!
  const entry = f.creations.useSessionCreations.getState().entries[token]
  assert.equal(entry.text, 'Task')
  assert.equal(entry.attachments[0].name, '图.png')
  assert.equal(entry.returnTo, '/projects/first')
  assert.equal(entry.sessionId, undefined)
  await React.act(async () => { resolve(); await submission })
  assert.equal(f.creations.useSessionCreations.getState().entries[token].sessionId, 'created')
  assert.equal(f.navigations.length, 1, '真实路由的切换只由仍停留在创建页的组件负责')
})

test('远程设备只在进入设计专家时提示设计不可用', async t => {
  const f = await fixture(t, undefined, undefined, true)
  await f.render()
  assert.equal(f.container.querySelector('.new-session-intro p'), null)
  f.search('?expert=monkeyai-design')
  await f.render()
  assert.ok(f.container.querySelector('.new-session-intro p')?.textContent)
})

test('创建失败保留交接内容和返回地址，不自动重试', async t => {
  const f = await fixture(t)
  let reject!: (error: Error) => void
  f.waitForCreation(new Promise<void>((_done, fail) => { reject = fail }))
  await f.render()
  let submission!: Promise<void>
  await React.act(async () => { submission = f.composer().onSubmit('Task', []) })
  const rejected = assert.rejects(submission, /creation failed/)
  const failure = new Error('creation failed')
  await React.act(async () => { reject(failure); await rejected })
  const token = f.navigations[0].path.split('/').at(-1)!
  const entry = f.creations.useSessionCreations.getState().entries[token]
  assert.equal(entry.text, 'Task')
  assert.equal(entry.error, failure)
  assert.equal(entry.returnTo, '/')
  assert.equal(f.requests.length, 1)
})

test('编辑失败的草稿时按实际提交的专家恢复，保留项目和其他查询参数', async t => {
  const f = await fixture(t, first.id)
  for (const selected of ['docs & search', '']) {
    f.search('?source=team&expert=original')
    await f.render()
    await f.selectExpert(selected)
    await React.act(async () => {
      f.waitForCreation(Promise.reject(new Error('connector unavailable')))
      await assert.rejects(f.composer().onSubmit('Task', []), /connector unavailable/)
    })
    const id = f.navigations.at(-1)!.path.split('/').at(-1)!
    const url = new URL(f.creations.useSessionCreations.getState().entries[id].returnTo, 'https://app.test')
    assert.equal(url.pathname, '/projects/first')
    assert.equal(url.searchParams.get('source'), 'team')
    assert.equal(url.searchParams.get('expert'), selected || null)
  }
})

test('创建请求先于账号快照报出登录过期时，只提交一次并保留原稿', async t => {
  const f = await fixture(t)
  const reports: string[] = []
  const stop = f.notifications.handleAccountErrors((message, owner) => {
    assert.equal(owner, 'account')
    reports.push(message)
    return true
  })
  t.after(stop)
  await f.render()
  await React.act(async () => {
    f.waitForCreation(Promise.reject(new Error('需要重新登录')))
    await assert.rejects(f.composer().onSubmit('保留这段输入', []), (err: any) => err.reported)
  })
  const entry = f.creations.useSessionCreations.getState().entries[f.navigations[0].path.split('/').at(-1)!]
  assert.deepEqual(reports, ['需要重新登录'])
  assert.equal(entry.text, '保留这段输入')
  assert.equal(entry.accountErrorReported, true)
  assert.equal(f.requests.length, 1)
})

test('project route submits its project and directory before passive effects run', async t => {
  const f = await fixture(t, first.id)
  f.onCommit(props => {
    f.onCommit()
    assert.equal(props.workspaceControl.props.workspace, first.cwd)
    assert.equal(props.disabled, false)
    void props.onSubmit('Task', [])
  })
  await f.render()
  assert.equal(f.requests[0]?.cwd, first.cwd)
  assert.equal(f.requests[0]?.options.projectId, first.id)
})

test('switching project routes never exposes the previous directory to submission', async t => {
  const f = await fixture(t, first.id)
  await f.render()
  f.project(second.id)
  f.onCommit(props => {
    f.onCommit()
    assert.equal(props.workspaceControl.props.workspace, second.cwd)
    void props.onSubmit('Task', [])
  })
  await f.render()
  assert.equal(f.requests[0]?.cwd, second.cwd)
  assert.equal(f.requests[0]?.options.projectId, second.id)
})

test('manual project selection retains identity across relocation and can be explicitly cleared', async t => {
  const f = await fixture(t)
  await f.render()
  await f.choose(first)
  f.projects([{ ...first, cwd: '/workspace/relocated' }, second])
  await f.render()
  assert.equal(f.composer().workspaceControl.props.workspace, '/workspace/relocated')
  await f.submit()
  assert.equal(f.requests[0]?.cwd, '/workspace/relocated')
  assert.equal(f.requests[0]?.options.projectId, first.id)
  await f.choose(null)
  await f.submit()
  assert.equal(f.requests[1]?.cwd, '')
  assert.equal(f.requests[1]?.options.projectId, undefined)
})

test('an unavailable selected project blocks creation instead of falling back to a default session', async t => {
  const f = await fixture(t, first.id)
  f.projects([])
  await f.render()
  assert.equal(f.composer().disabled, true)
  await assert.rejects(f.composer().onSubmit('Task', []), /projects.notFound/)
  assert.equal(f.requests.length, 0)
  f.projects([first])
  await f.render()
  await f.submit()
  assert.equal(f.requests[0]?.options.projectId, first.id)
  assert.equal(f.requests[0]?.cwd, first.cwd)
})

test('folder selection keeps independent folders separate and associates saved project folders', async t => {  const f = await fixture(t)
  await f.render()
  await f.pick('/workspace/independent')
  await f.submit()
  assert.equal(f.requests[0]?.cwd, '/workspace/independent')
  assert.equal(f.requests[0]?.options.projectId, undefined)
  await f.pick(second.cwd)
  await f.submit()
  assert.equal(f.requests[1]?.cwd, second.cwd)
  assert.equal(f.requests[1]?.options.projectId, second.id)
})


test('AI 创建专家预填需求，只关联可用技能并关掉规则与连接器', async t => {
  const f = await fixture(t)
  Object.assign(f.settings(), {
    resourceSkills: [
      { id: 'skill/a', name: 'A', description: '', version: '1', enabled: true },
      { id: 'skill/broken', name: 'Broken', description: '', version: '1', enabled: true, error: 'invalid_skill_package' },
    ],
    resourceRules: [
      { id: 'rule/team', name: 'Team', content: '', required: false, source: 'team' },
      { id: 'rule/required', name: 'Required', content: '', required: true, source: 'team' },
    ],
    mcp: [{ name: 'local', runtimeName: 'local' }],
    server: { experts: [], skills: [], rules: [], connectors: [{ id: 'c1', name: 'Docs', runtimeName: 'c1' }] },
  })
  f.builder('token-1')
  await f.render()
  assert.deepEqual(f.texts, ['/expert-builder\nsettings.experts.aiPrompt'], '输入框预填命令与需求说明，只填一次')
  await f.render()
  assert.equal(f.texts.length, 1, '重新渲染不会覆盖用户已经改过的输入')
  await f.submit()
  assert.equal(f.requests[0]?.options.projectId, undefined, '不关联项目')
  assert.deepEqual(f.requests[0]?.options.resourceChanges, [
    { kind: 'skill_selection', ids: ['skill/a'] },
    { kind: 'resource', id: 'rule/team', enabled: false },
    { kind: 'resource', id: 'mcp/local', enabled: false },
    { kind: 'resource', id: 'mcp/server/c1', enabled: false },
  ])
})

test('分类自动切换后打开 AI 创建专家，仍切回普通任务', async t => {
  const f = await fixture(t)
  await f.render()
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="poster"]')!.click())
  f.builder('token-after-design')
  await f.render()
  assert.equal(f.composer().appearance, 'default')
  assert.equal(f.container.querySelector('[aria-pressed="true"]'), null)
  await f.submit()
  assert.equal(f.requests[0]?.options.profile, undefined)
  assert.equal(f.requests[0]?.options.design, undefined)
})

for (const design of [undefined, true, false]) {
  test(`宿主设计能力 ${design} 决定首页是否显示入口`, async t => {
    const f = await fixture(t, undefined, design === undefined ? undefined : { design })
    await f.render()
    assert.equal(f.container.querySelector('.new-session-intro [data-expert-picker]'), null, '标题下面不再孤立放通用助理按钮')
    assert.ok(f.container.querySelector('.new-session-entry [data-expert-picker]'), '专家入口留在输入框内')
    assert.equal(Boolean(f.container.querySelector('[data-design-picker]')), design !== false, '首页直接展示设计类型，不必先打开专家菜单')
    await f.submit()
    assert.equal(f.requests[0]?.options.design, undefined, '仅展示设计类型不强制改变普通任务')
    assert.equal(f.requests[0]?.options.profile, undefined)
  })
}

for (const [primary, designType] of [['poster', 'image'], ['logo', 'image'], ['image', 'image'], ['prototype', 'prototype'], ['pptx', 'slide_deck'], ['video', 'video']] as const) {
  test(`直接选择 ${primary} 时提交对应设计类型与设计专家`, async t => {
    const f = await fixture(t, first.id)
    await f.render()
    const button = f.container.querySelector<HTMLButtonElement>(`[data-design-primary="${primary}"]`)!
    await React.act(async () => button.click())
    assert.equal(f.composer().appearance, primary === 'video' ? 'video' : 'canvas')
    assert.deepEqual([...f.container.querySelectorAll('[data-design-resource]')].map(node => node.getAttribute('data-design-resource')), ['style', 'design-system'])
    assert.equal(f.container.querySelector('[data-expert-picker]')?.getAttribute('data-expert-id'), 'monkeyai-design')
    await f.submit()
    assert.equal(f.requests[0]?.options.profile, 'monkeyai-design')
    assert.equal(f.requests[0]?.options.design?.designType, designType)
    assert.equal(f.requests[0]?.options.design?.initialArtifactType, primary)
    assert.equal(f.requests[0]?.options.projectId, first.id)
  })
}

for (const expert of ['', 'writer', 'monkeyai-design']) {
  for (const primary of ['poster', 'logo', 'image', 'prototype', 'pptx', 'video']) {
    test(`取消 ${primary} 后恢复原专家 ${expert || '通用助理'}，提交不残留分类参数`, async t => {
      const f = await fixture(t)
      await f.render()
      await f.selectExpert(expert)
      const button = f.container.querySelector<HTMLButtonElement>(`[data-design-primary="${primary}"]`)!
      await React.act(async () => button.click())
      assert.equal(f.container.querySelector('[data-expert-picker]')?.getAttribute('data-expert-id'), 'monkeyai-design')
      assert.equal(button.getAttribute('aria-pressed'), 'true')
      await React.act(async () => button.click())
      assert.equal(button.getAttribute('aria-pressed'), 'false')
      assert.equal(f.container.querySelector('[data-expert-picker]')?.getAttribute('data-expert-id'), expert)
      assert.equal(f.composer().appearance, expert === 'monkeyai-design' ? 'canvas' : 'default')
      await f.submit()
      assert.equal(f.requests[0]?.options.profile, expert || undefined)
      assert.deepEqual(f.requests[0]?.options.design, expert === 'monkeyai-design'
        ? { templateRef: null, designSystemRef: null, styleRef: null, mediaModelId: null }
        : undefined)
    })
  }
}

test('连续切换设计分类后取消，仍恢复最初手动选择的专家', async t => {
  const f = await fixture(t)
  await f.render()
  await f.selectExpert('writer')
  for (const primary of ['poster', 'logo', 'image', 'prototype', 'pptx', 'video']) {
    await React.act(async () => f.container.querySelector<HTMLButtonElement>(`[data-design-primary="${primary}"]`)!.click())
    assert.equal(f.container.querySelector('[data-expert-picker]')?.getAttribute('data-expert-id'), 'monkeyai-design')
  }
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="video"]')!.click())
  assert.equal(f.container.querySelector('[data-expert-picker]')?.getAttribute('data-expert-id'), 'writer')
  await f.submit()
  assert.equal(f.requests[0]?.options.profile, 'writer')
  assert.equal(f.requests[0]?.options.design, undefined)
})

for (const source of ['chip', 'capabilities'] as const) {
  test(`通过 ${source} 手动改选专家后，取消分类不恢复过期专家`, async t => {
    const f = await fixture(t)
    await f.render()
    await f.selectExpert('writer')
    await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="poster"]')!.click())
    await f.selectExpert('researcher', source)
    assert.equal(f.composer().appearance, 'default')
    assert.equal(f.container.querySelector('[aria-pressed="true"]'), null)
    await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="logo"]')!.click())
    await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="logo"]')!.click())
    await f.submit()
    assert.equal(f.requests[0]?.options.profile, 'researcher')
    assert.equal(f.requests[0]?.options.design, undefined)
  })
}

test('分类自动切换后手动确认设计专家，取消分类仍保留设计专家', async t => {
  const f = await fixture(t)
  await f.render()
  await f.selectExpert('writer')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="prototype"]')!.click())
  await f.selectExpert('monkeyai-design')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="prototype"]')!.click())
  await f.submit()
  assert.equal(f.requests[0]?.options.profile, 'monkeyai-design')
  assert.equal(f.requests[0]?.options.design?.designType, undefined)
})

test('切换项目后取消设计分类，不恢复上一项目的专家', async t => {
  const f = await fixture(t, first.id)
  await f.render()
  await f.selectExpert('writer')
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="poster"]')!.click())
  f.project(second.id)
  await f.render()
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="poster"]')!.click())
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="poster"]')!.click())
  await f.submit()
  assert.equal(f.requests[0]?.options.profile, undefined)
  assert.equal(f.requests[0]?.options.design, undefined)
  assert.equal(f.requests[0]?.options.projectId, second.id)
})

test('从输入框切回通用助理后保留设计类型入口，但不携带旧设计参数', async t => {
  const f = await fixture(t)
  await f.render()
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-design-primary="prototype"]')!.click())
  await React.act(async () => f.container.querySelector<HTMLButtonElement>('[data-expert-picker]')!.click())
  assert.ok(f.container.querySelector('[data-design-picker]'))
  assert.equal(f.composer().appearance, 'default')
  assert.equal(f.container.querySelector('[data-clear-design]'), null)
  await f.submit()
  assert.equal(f.requests[0]?.options.profile, undefined)
  assert.equal(f.requests[0]?.options.design, undefined)
})

test('宿主关闭浏览器控制后设置目录不提供该入口，旧宿主仍保留', () => {
  for (const browserControl of [undefined, true, false]) {
    const loader = createSourceLoader({ '@hugeicons/core-free-icons': {} })
    const { settingsSections } = loader.load(loader.source('features/settings/sections.ts'))
    const features = browserControl === undefined ? undefined : { browserControl }
    assert.equal(settingsSections('win32', features).some((section: { id: string }) => section.id === 'browser'), browserControl !== false)
  }
})
