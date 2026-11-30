/**
 * [INPUT]: 依赖真实输入框、工作台、首页和会话页及活动动效样式，以及隔离的模型与运行时夹具。
 * [OUTPUT]: goal 参数通过真实首页、会话和 ACP 控制装配目标设置、暂停、编辑与清除，目标输入沿用运行时的 u-goal- 消息标识；uncertain 展示部分用量及默认折叠的验收记录，数据为隔离夹具，不连接真实模型；提供控件、home、session、session-creation、design-session 场景；reply-fold 提供已结束回复的过程默认折叠预览；recall 演示三条输入的方向键浏览与编辑保护，发送只追加本机示例消息，attachment 可附普通文件；media-models 提供媒体分类目录，idle 提供空闲会话；session-creation 用同一首条消息核对交接位置并通过预览事件完成创建；devices 支持 platform 宿主平台、device-name 长名称、single-device 单设备、device-list-failure 目录失败、开关、别名保存、many-devices 密集列表与 installer=ready（按目标架构返回安装包），保留主题、语言、侧栏和 background 偏好恢复。 budgeted、budget-complete、budget-uncertain 提供预算用量夹具；blocked 提供用量缺失停止原因与恢复操作，long-objective 验证多段长目标的单行摘要与下方滚动正文；device-config 走目标代理读取独立配置，device-offline 模拟首次连接失败。goal-settings 提供默认预算配置预览，未自定义或留空恢复 2 亿 Token。
 * mention-files 提供带索引截断的目录与文件。lang 接受十种正式语言标签。resource-locale 暴露本窗口的消息读取与语言入口，兼容构建可复用同一组交互验收。
 * [POS]: test 的浏览器验收入口；select-scope 接入正式文字选择边界，供真实对话历史与输入隔离回归；long-history 注入 120 轮含表格、长回复与代码块的历史，供真实输入性能回归。工作区目录默认返回完整空目录协议，tool-surfaces 提供隔离示例文件用于四工具壁纸验收；真实页面只替换数据与宿主，背景验收在隔离浏览器中持久化。
 * account-recovery 使用正式 Providers，支持连接故障、账号过期和恢复。devices 的账号目录返回空云电脑清单，可分别指定本机和远程执行设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement, Fragment, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { createBrowserHost, type AccountRequestMethod } from '@monkeyai/host-bridge'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { DESIGN_CANVAS_SCHEMA_VERSION, DESIGN_CAPABILITY_ID, DESIGN_UI_MCP_NAME, type SessionGoal, type ModelListing, type DeviceTarget, type RemoteDevice, type RemoteServiceStatus, type ModelThinking, type SessionPermissionMode } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types'
import { installPreviewCapability, installPreviewRuntime, PREVIEW_ENDPOINT } from './helpers/preview-runtime'
import { isDesktopLocale } from '@monkeyai/protocol/desktop-locale'
import '../src/app/styles.css'
import '../src/shared/ui/activity.css'
import { applyWindowChrome } from '../src/app/window-chrome'
import { installSelectScope } from '../src/shared/select-scope'

const params = new URLSearchParams(location.search)
const pickerPreview = params.has('conversation-list')
if (pickerPreview) document.title = '任务切换与设备胶囊预览'
const readDeviceConfig = params.has('device-config')
if (params.has('select-scope')) installSelectScope()
let handleGoal: ((request: { action: string; objective?: string }) => { goal: SessionGoal | null; execution_stopped: boolean }) | undefined
if (params.has('background')) installPreviewCapability(DESIGN_UI_MCP_NAME, () => ({}))
installPreviewRuntime(request => {
  if (request.method === 'initialize') return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { _meta: {
    ...(params.has('goal') && params.get('goal') !== 'unsupported' ? { goalMode: { version: 1 } } : {}),
    ...(readDeviceConfig ? { configReads: { version: 1, maxBytes: 1_048_576, resources: 1 } } : {}),
  } } }
  if (request.method === '_monkeyai/session/goal' && handleGoal) return handleGoal(request.params)
  if (request.method === '_monkeyai/config/get') return useSettings.getState().config ?? previewConfig
  if (request.method === '_monkeyai/config/goals/set') {
    const config = useSettings.getState().config!
    const goals = { default_token_budget: request.params.default_token_budget as number | null ?? 200_000_000 }
    localStorage.setItem('preview-goal-default-budget', JSON.stringify(goals.default_token_budget))
    document.documentElement.dataset.savedGoalBudget = JSON.stringify(goals.default_token_budget)
    return { ...config, viewRevision: config.viewRevision + 1, goals }
  }
  if (request.method.includes('/billing/')) return { data: null, error: 'unsupported' }
  if (request.method === '_monkeyai/projects/list') return []
  if (request.method === '_monkeyai/workspace/changes') return { git: true, files: [] }
  if (params.has('mention-files') && request.method === '_monkeyai/workspace/search') {
    const matches = [{ path: 'reports', kind: 'directory' }, { path: 'reports/Q4-版本.pdf', kind: 'file' }]
    return { entries: matches.filter(entry => entry.path.startsWith(request.params.query)), indexed: 12345, truncated: true }
  }
  if (request.method === '_monkeyai/workspace/list') return { path: request.params.path ?? '', entries: params.has('tool-surfaces') ? [{ name: '.gitignore', path: '.gitignore', kind: 'file' }] : [], nextOffset: null }
  if (params.has('tool-surfaces') && request.method === '_monkeyai/workspace/read') return { path: request.params.path, kind: 'text', content: 'node_modules/\ndist/\n.cache/\n.env.local\n' }
  if (request.method === 'skill/list') return { skills: [] }
  return {}
})
const platformParam = params.get('platform')
const previewPlatform = platformParam === 'win32' || platformParam === 'linux' ? platformParam : 'darwin'
window.monkeyai = { ...createBrowserHost(), kind: params.has('account-recovery') ? 'browser' : 'electron', platform: previewPlatform,
  getBranding: async () => ({ productName: 'MonkeyAI', workspaceName: '研发团队' }),
  getRuntimeEndpoint: async () => PREVIEW_ENDPOINT,
  pickFiles: async () => [], pickFolder: async () => '/workspace',
  ...(params.has('corner') ? { pairing: {
    create: async () => { throw new Error('预览不连接真实手机，请在桌面客户端配对。') },
    status: async () => { throw new Error('预览没有真实配对会话。') },
    approve: async () => { throw new Error('预览不支持授权。') }, cancel: async () => {},
  } } : {}),
}
let previewUserId = 'me'
if (params.has('devices')) {
  // 设备列表先用账号目录区分云电脑与自有设备。本场景只提供自有设备。
  const accountRequest = window.monkeyai.accountRequest
  window.monkeyai.accountRequest = async <T>(method: AccountRequestMethod, input: unknown) => {
    if (method === '_monkeyai/environments/list') {
      const { page, page_size } = input as { page: number; page_size: number }
      return { result: { data: { items: [], page, page_size } } as T }
    }
    if (method === '_monkeyai/environments/specifications') return { result: { data: { revision: 1, items: [] } } as T }
    return accountRequest<T>(method, input)
  }
  const common = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002' }
  previewUserId = common.userId
  const local: DeviceTarget = { ...common, machineId: '10000000-0000-4000-8000-000000000003', transport: 'local', name: 'MacBook Pro' }
  const remote: DeviceTarget = { ...common, machineId: '10000000-0000-4000-8000-000000000004', transport: 'relay', name: params.get('device-name') || 'Windows 工作站' }
  if (readDeviceConfig && params.get('device') === 'win') {
    window.monkeyai.getRuntimeEndpoint = async () => ({
      httpBase: new URL('/api/v1/endpoints/' + remote.machineId + '/proxy/', location.origin).href,
      target: remote, token: 'preview-device-ticket', connectionId: '10000000-0000-4000-8000-000000000009',
    })
  }
  const aliases = new Map<string, string>()
  const named = (target: DeviceTarget): DeviceTarget => ({ ...target, name: aliases.get(target.machineId) ?? target.name })
  const extra: RemoteDevice[] = ['m-dev', 'studio-MacBook-Pro.local', 'skylar10-client-production-node', 'DESKTOP-K4OOK11', 'MacBook-Pro-2019', 'm-dev'].map((name, index) => ({
    target: { ...remote, machineId: `20000000-0000-4000-8000-00000000000${index}`, name }, platform: ['linux', 'macos', 'macos', 'windows', 'macos', 'linux'][index], arch: 'amd64', deploymentMode: index === 0 || index === 5 ? 'standalone' : 'desktop_managed', status: 'offline', accessState: index === 1 || index === 2 ? 'disabled' : index === 4 ? 'revoked' : 'enabled', executionSupported: true, compatible: true,
  }))
  let remoteEnabled = false
  const remoteStatus = (): RemoteServiceStatus => ({ phase: remoteEnabled ? 'online' : 'disabled', supported: true, device: { identity: { ...common, machineId: local.machineId }, publicKey: 'preview', enabled: remoteEnabled, pendingRevoke: false, generation: 1, registrationVersion: 1, grantVersion: 1 } })
  window.monkeyai.remoteAccess = { status: async () => remoteStatus(), setEnabled: async enabled => { remoteEnabled = enabled; return remoteStatus() }, onChanged: () => () => {} }
  const record = (action: unknown) => { document.documentElement.dataset.deviceAction = JSON.stringify(action) }
  window.monkeyai.devices = {
    ...createBrowserHost().devices,
    installation: async (arch = 'x64') => params.get('installer') === 'ready'
      ? { available: true, arch, version: '26.1023.2', url: `https://download.test/linux/${arch}/monkeyai-runtime`, sha256: (arch === 'arm64' ? 'b' : 'a').repeat(64), size: 100, server: 'http://server.test', serverId: common.serverId, userId: common.userId, command: `curl --fail https://download.test/linux/${arch}/monkeyai-runtime -o monkeyai-runtime && chmod +x monkeyai-runtime && sudo ./monkeyai-runtime setup --server http://server.test` }
      : { available: false, reason: 'download_not_configured' },
    downloadInstaller: async () => ({ saved: true, localCommand: 'chmod +x monkeyai-runtime && sudo ./monkeyai-runtime setup --server http://server.test' }),
    target: async () => params.get('device') === 'win' ? remote : local,
    list: async () => {
      if (params.has('device-list-failure') && document.documentElement.dataset.deviceListFailure !== 'false') throw new Error('remote_access_unavailable')
      const devices: RemoteDevice[] = [
        { target: named(local), platform: previewPlatform, arch: 'arm64', deploymentMode: 'desktop_managed', status: 'online', accessState: 'enabled', executionSupported: true, compatible: true },
        { target: named(remote), platform: 'windows', arch: 'amd64', deploymentMode: 'desktop_managed', status: 'online', accessState: 'enabled', executionSupported: true, compatible: true },
        { target: named({ ...remote, machineId: '10000000-0000-4000-8000-000000000005', name: 'Linux 开发机' }), platform: 'linux', arch: 'amd64', deploymentMode: 'standalone', status: document.documentElement.dataset.installedDeviceOnline === 'true' ? 'online' : 'offline', accessState: 'enabled', executionSupported: true, compatible: true },
        ...(params.has('many-devices') ? extra.map(device => ({ ...device, target: named(device.target) })) : []),
      ]
      return { supported: true, serverId: common.serverId, devices: devices.filter(device => !params.has('single-device') || document.documentElement.dataset.additionalDevice === 'true' || device.target.transport === 'local') }
    },
    rename: async (target, alias) => {
      if (document.documentElement.dataset.renameFailure === 'true') throw new Error('remote_access_unavailable')
      aliases.set(target.machineId, alias)
      record({ rename: target.machineId, alias })
    },
    open: async (id, options) => record({ open: id, newWindow: options?.newWindow === true }),
    local: async () => record({ local: true }),
    close: async () => record({ close: true }),
    onActivated: () => () => {},
  }
  window.monkeyai.applicationSettings = { open: async section => record({ settings: section }), closed: async () => {}, onOpen: () => () => {} }
}
const { initializeWindowTarget } = await import('../src/services/host')
applyWindowChrome(window.monkeyai)
await initializeWindowTarget()
const { initI18n } = await import('../src/shared/i18n')
const language = params.get('lang')
await initI18n(language === 'en' ? 'en-US' : isDesktopLocale(language) ? language : 'zh-CN')
if (params.has('dark')) document.documentElement.classList.add('dark')
// 预览不挂 ThemeProvider，主题色和明暗一样直接写到根元素上；认不出的参数退回墨色，偏好里也记一份
const { ACCENTS, usePrefs: previewPrefs } = await import('../src/shared/prefs/store')
if (params.has('background')) {
  await previewPrefs.getState().hydrate()
  await import('../src/app/emboss.css')
  const theme = params.get('theme')
  if (['light', 'dark', 'century-blue', 'textured-gray', 'system'].includes(theme ?? '')) previewPrefs.setState({ theme: theme as import('../src/shared/prefs/store').Theme })
}
const accent = params.get('accent') === 'custom' ? 'custom' : ACCENTS.find(id => id === params.get('accent')) ?? 'ink'
previewPrefs.setState({ accent })
document.documentElement.dataset.accent = accent
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'preview-account', server: { kind: 'official', url: 'https://preview.invalid' }, user: { id: previewUserId, name: '小马', email: 'me@example.invalid' }, lastUsedAt: new Date().toISOString() } })

const base = { protocol: 'openai_responses' as const, ownership_type: 'user' as const, source: 'mine' as const, user: { id: 'me', name: '小马' }, ready: true, context_window_tokens: 128000, max_output_tokens: 32000, supports_vision: true }
const models: ModelListing[] = [
  { ...base, id: 'grok', model: 'grok-4.7', display_name: 'grok-4.7', credit_multiplier: 1 },
  { ...base, id: 'deepseek-mine', model: 'deepseek-v4-flash', display_name: 'deepseek-flash', credit_multiplier: 0.5 },
  { ...base, id: 'deepseek-shared', model: 'deepseek-v4-flash', display_name: 'deepseek-flash', source: 'shared', user: { id: 'chen', name: '小陈', email: 'chen@example.invalid' }, credit_multiplier: 0.25 },
  { ...base, id: 'deepseek-team', model: 'deepseek-v4-flash', display_name: 'deepseek-v4-flash', ownership_type: 'system', source: 'system', credit_multiplier: 0.5 },
  { ...base, id: 'kimi', model: 'kimi-k3', display_name: 'kimi-k3', protocol: 'anthropic', source: 'shared', user: { id: 'lin', name: '林晓', email: 'lin@example.invalid' }, credit_multiplier: 1.5 },
  { ...base, id: 'long', model: 'house-blend-7', display_name: '团队代码审查与长文档分析专用模型', source: 'shared', user: { id: 'design', name: '产品设计与研发协作团队' }, credit_multiplier: 2 },
]
if (params.has('media-models')) models.push(
  { ...base, id: 'agnes-image', model: 'agnes-image', display_name: 'Agnes Image', kind: 'image', protocol: 'image_generation', credit_multiplier: 1 },
  { ...base, id: 'flux', model: 'flux-2', display_name: 'Flux 2', kind: 'image', protocol: 'image_generation', credit_multiplier: 1 },
  { ...base, id: 'agnes-video', model: 'agnes-video', display_name: 'Agnes Video', kind: 'video', protocol: 'video_generation', credit_multiplier: 1 },
  { ...base, id: 'veo', model: 'veo-3.1', display_name: 'Veo 3.1', kind: 'video', protocol: 'video_generation', credit_multiplier: 1 },
)
const { useSettings } = await import('../src/features/settings/store')
const previewConfig: NonNullable<ReturnType<typeof useSettings.getState>['config']> = {
  viewRevision: 1, accountResourceWrites: true, defaultResourceChanges: true, resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} }, resourceSkills: [], resourceRules: [], rulesReady: true,
  expertIssues: {}, expertSummaries: [], models: { default_model_id: 'grok', all: models, thinking: {}, status: null },
  mcp: [], rules: '', server: { rules: [], skills: [], experts: [], connectors: [] },
  goals: { default_token_budget: params.has('goal-settings') ? Number(localStorage.getItem('preview-goal-default-budget')) || 200_000_000 : null },
  workspace: { additional_directories: [], last_workspace: '' }, display: { tool_summaries: true }, experts: [], skills: [], skillsDir: '', engineDir: '',
}
useSettings.setState({
  config: readDeviceConfig ? null : previewConfig,
  rememberThinking: async (id, thinking) => {
    useSettings.setState(({ config }) => {
      if (!config) return {}
      const preferences = { ...config.models.thinking }
      if (thinking) preferences[id] = thinking
      else delete preferences[id]
      return { config: { ...config, models: { ...config.models, thinking: preferences } } }
    })
  },
})

const { SessionControls } = await import('../src/widgets/session-controls/SessionControls')
const { ConversationComposer } = await import('../src/features/sessions/ConversationComposer')
const { TooltipProvider } = await import('@monkeyai/ui/components/tooltip')

function Preview() {
  const [modelId, setModelId] = useState('grok')
  const [thinking, setThinking] = useState<ModelThinking | null>({ enabled: true, effort: 'medium' })
  const [mode, setMode] = useState<SessionPermissionMode>('auto')
  const [media, setMedia] = useState<{ image?: string; video?: string }>({})
  return createElement('main', { style: { width: 'min(760px, calc(100% - 32px))', margin: '0 auto', paddingTop: 'max(420px, 55vh)' } },
    createElement(ConversationComposer, {
      draftKey: 'model-controls-preview', placeholder: '输入消息或引用文件…', mode, onModeChange: setMode, onSubmit: async () => {},
      modelControl: createElement(SessionControls, { models, modelId, thinking,
        media: { value: media, onChange: setMedia },
        onModelChange: (id, next) => { setModelId(id); setThinking(next) }, onThinkingChange: setThinking,
      }),
    }),
    createElement('p', { style: { marginTop: '14px', color: 'var(--muted-foreground)', fontSize: '12px', textAlign: 'center' } }, '模型名称、Owner 与倍率均为预览数据'),
  )
}

const scene = params.get('scene')
let routes = [{ path: '/', element: createElement(Preview) }]
let initialEntries = ['/']
if (scene === 'home' || scene === 'session' || scene === 'session-creation' || scene === 'design-session') {
  const { useSessions } = await import('../src/features/sessions/store')
  if (params.has('resource-locale')) {
    const { setLocale } = await import('../src/shared/i18n')
    const { userMessageDraft } = await import('../src/features/sessions/transcript')
    const { searchText } = await import('../src/features/sessions/conversation-search')
    const { messageQuote } = await import('../src/features/sessions/MessageQuote')
    Object.assign(window, { resourceLocalePreview: { useSessions, setLocale, userMessageDraft, searchText, messageQuote } })
  }
  const { useProjects } = await import('../src/features/projects/store')
  const { usePrefs } = await import('../src/shared/prefs/store')
  const view: SessionView = {
    id: 'preview-session', cwd: '/workspace', title: '编写贪吃蛇游戏', mode: 'auto', model: 'grok',
    thinking: { enabled: true, effort: 'medium' }, configuring: false, status: params.has('idle') ? 'idle' : 'running',
    tasks: [], plan: [], files: [], toolCalls: {}, ask: null, question: null,
    olderCursor: null, newerCursor: null, pages: [], loading: null, newMessages: false, sending: false,
    messages: [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: '给我写个贪吃蛇' }], at: Date.now() - 60_000 },
      { id: 'assistant', role: 'assistant', parts: [{ type: 'text', text: '我来写一个可以直接玩的贪吃蛇，先看一下工作区里适合放文件的位置。' }], at: Date.now() - 30_000 },
    ],
    queue: { paused: false, messages: [
      { id: 'queued-1', text: '加上计分和重新开始按钮', attachments: [] },
      { id: 'queued-2', text: '支持方向键控制', attachments: [] },
    ] },
  }
  if (scene === 'session-creation') {
    view.status = 'idle'
    view.messages = view.messages.slice(0, 1)
    view.queue = { paused: false, messages: [] }
  } else if (params.has('reply-fold')) {
    view.title = '对话结束后折叠预览'
    view.status = 'idle'
    view.queue = { paused: false, messages: [] }
    view.toolCalls = { inspect: { id: 'inspect', name: 'Read', title: 'Read', kind: 'read', status: 'completed', input: { file_path: '/workspace/说明.md' }, output: '检查完成。' } }
    view.messages = [
      { id: 'user', role: 'user', at: Date.now() - 60_000, parts: [{ type: 'text', text: '你折叠一下我看看效果' }] },
      { id: 'assistant', role: 'assistant', at: Date.now(), startedAt: Date.now() - 30_000, endedAt: Date.now(), parts: [
        { type: 'text', text: '我先检查现有的对话展示方式。' },
        { type: 'thought', text: '保留最终答复，把检查和操作过程放进可展开的入口。' },
        { type: 'tool_call', toolCallId: 'inspect' },
        { type: 'text', text: '检查完成，准备收起前面的过程内容。' },
        { type: 'thought', text: '确认收起后仍可查看完整过程。' },
        { type: 'text', text: '已经折叠。现在默认只显示最后这条回复。\n\n点击上方「执行过程」可以展开查看。' },
      ] },
    ]
  } else if (params.has('recall')) {
    view.title = '↑↓ 浏览三条输入 · 交互演示'
    view.status = 'interrupted'
    view.queue = { paused: false, messages: [] }
    view.messages = [
      { id: 'recall-first', role: 'user', at: Date.now() - 180_000, parts: [{ type: 'text', text: '给首页加一个任务输入框。' }] },
      { id: 'recall-first-reply', role: 'assistant', at: Date.now() - 150_000, parts: [{ type: 'text', text: '首页已经放好任务输入框。' }] },
      { id: 'recall-second', role: 'user', at: Date.now() - 120_000, parts: [{ type: 'text', text: '附件入口放在左上角，模型选择放在底部。' }] },
      { id: 'recall-second-reply', role: 'assistant', at: Date.now() - 90_000, parts: [{ type: 'text', text: '附件和模型选择已按这个位置排列。' }] },
      { id: 'recall-user', role: 'user', at: Date.now() - 60_000, parts: [
        { type: 'text', text: '把首页输入框改成两行。\n保留现有的附件入口和模型选择。' },
        ...(params.has('attachment') ? [{ type: 'file' as const, name: '需求说明.md', uri: 'file:///workspace/requirements.md' }] : []),
      ] },
      { id: 'recall-assistant', role: 'assistant', at: Date.now() - 30_000, parts: [{ type: 'text', text: '点进空输入框，连续按 ↑ 查看这三条输入，↓ 返回较新的内容。\n试着把“左上角”改成“右上角”，再按 ↓，修改后的文字会保留。\n点击正文定位或开始修改后就结束历史浏览，方向键恢复移动光标。\n\n这是本地交互演示，发送只更新示例对话。' }] },
    ]
  }
  if (params.has('long-history')) {
    view.title = '长对话输入性能回归'
    view.queue = { paused: false, messages: [] }
    const startedAt = Date.now() - 120 * 60_000
    view.messages = Array.from({ length: 120 }, (_, index) => [
      { id: `history-user-${index}`, role: 'user' as const, at: startedAt + index * 60_000,
        parts: [{ type: 'text' as const, text: `第 ${index + 1} 轮：检查输入、滚动与历史跳转。` }] },
      { id: `history-assistant-${index}`, role: 'assistant' as const, at: startedAt + index * 60_000 + 30_000,
        parts: [{ type: 'text' as const, text: [
          `### 第 ${index + 1} 轮检查结果`,
          ...Array.from({ length: index === 119 ? 80 : 4 }, () => '保留 **历史正文**、`代码引用` 和列表。输入时检查响应速度，向上滚动后保持阅读位置。'),
          '| 场景 | 检查项 |\n| --- | --- |\n| 输入 | 中文和英文 |\n| 历史 | 定位和复制 |',
          ...(index % 20 === 0 ? ['```typescript\nconst message = "长对话输入测试"\nconsole.info(message)\n```'] : []),
        ].join('\n\n') }] },
    ]).flat()
  }
  if (scene === 'design-session') {
    view.title = '设计任务输入区预览'
    view.design = {
      designType: 'image', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null,
      phase: 'DESIGNING', designSessionId: 'preview-design', canvasId: 'preview-canvas', localDesignPath: '.monkeyai/design/preview',
      snapshot: { localVersion: 1, remoteVersion: 1, status: 'synced' }, provider: { status: 'ready' },
    }
    installPreviewCapability(DESIGN_CAPABILITY_ID, () => ({}))
    const { useDesignCanvas } = await import('../src/entities/design-canvas/store')
    useDesignCanvas.setState({
      documents: { [view.id]: { schemaVersion: DESIGN_CANVAS_SCHEMA_VERSION, id: 'preview-canvas', title: '预览画布', nodes: [], createdAt: Date.now(), updatedAt: Date.now() } },
      selected: { [view.id]: { nodeIds: [] } }, load: async () => {}, resync: async () => {}, syncSelection: async () => {},
    })
  }
  const updateView = (changes: Partial<SessionView>) => useSessions.setState(state => ({ views: { ...state.views, [view.id]: { ...state.views[view.id]!, ...changes } } }))
  if (params.has('goal')) {
    view.status = 'idle'
    view.queue = { paused: false, messages: [] }
    view.goalModeAvailable = params.get('goal') !== 'unsupported'
    const newGoal = (objective: string): SessionGoal => ({
      goal_id: 'preview-goal', generation: 1, state_version: 1, objective,
      status: 'active', phase: 'runnable', is_current: true, active_seconds: 0, auto_turns: 0,
      effective_limits: { max_auto_turns: 100, token_budget: useSettings.getState().config?.goals?.default_token_budget ?? undefined }, usage: { charged_tokens: 0 },
    })
    if (params.get('goal') === 'paused') view.goal = { ...newGoal('完成登录流程重构，并确保现有测试全部通过'), status: 'paused', active_seconds: 540, auto_turns: 3 }
    if (params.get('goal') === 'long-objective') view.goal = {
      ...newGoal('完成登录流程重构，并确保现有测试全部通过。保留现有权限校验，覆盖登录、退出和令牌刷新。记录每一步测试结果，确认旧入口不再可用，错误提示仍然清楚。\n\n验收要求：\n' + Array.from({ length: 18 }, (_, index) => (index + 1) + '. 保留现有权限校验，覆盖登录、退出、令牌刷新及错误提示，记录测试步骤与结果。').join('\n') + '\n输出一份测试记录，并写入项目。'),
      status: 'paused', active_seconds: 540,
    }
    if (params.get('goal') === 'blocked-long') view.goal = {
      ...newGoal('完成基线测试，并记录模型和工具耗时'), status: 'blocked',
      reason: '请提供测试环境与测试数据，当前无法确认测试结果。'.repeat(80),
    }
    if (params.get('goal') === 'blocked') view.goal = {
      ...newGoal('完成基线测试，并记录模型和工具耗时'),
      status: 'blocked', active_seconds: 360, usage_uncertain: true,
      reason_code: 'usage_unknown', reason: 'Provider usage could not be determined; inspect the previous invocation before resuming.',
    }
    if (params.get('goal') === 'uncertain') view.goal = {
      ...newGoal('制作产品横幅并补充品牌 Logo'), status: 'complete', active_seconds: 2112,
      usage: { charged_tokens: 219977 }, usage_uncertain: true,
      acceptance_requirements: ['完成横幅设计', '包含品牌标识'],
      requirements_evidence: [{ requirement: '完成横幅设计', result: 'satisfied', evidence_refs: ['out/banner-1920x640.png', 'out/banner-3840x1280.png'] }, { requirement: '包含品牌标识', result: 'satisfied', evidence_refs: ['out/logo-mark.svg', 'out/logo-mark.png'] }],
      final_response: '横幅与品牌标识已完成，输出文件已保存。',
    }
    if (['budgeted', 'budget-complete', 'budget-uncertain'].includes(params.get('goal') ?? '')) view.goal = {
      ...newGoal('完成登录流程重构，并确保现有测试全部通过'),
      status: params.get('goal') === 'budget-complete' ? 'complete' : 'active',
      active_seconds: 120,
      effective_limits: { max_auto_turns: 100, token_budget: 50_000 },
      usage: { charged_tokens: params.get('goal') === 'budget-complete' ? 40_000 : 12_500 },
      usage_uncertain: params.get('goal') === 'budget-uncertain',
    }
    handleGoal = request => {
      const current = useSessions.getState().views[view.id]!.goal ?? null
      if (request.action === 'get') return { goal: current, execution_stopped: true }
      const next = request.action === 'create' ? newGoal(request.objective!) : {
        ...current!, generation: current!.generation + 1, state_version: current!.state_version + 1,
        ...(request.action === 'pause' ? { status: 'paused' as const } : request.action === 'resume' ? { status: 'active' as const } : {}),
        ...(request.action === 'edit' ? { objective: request.objective! } : {}),
        ...(request.action === 'clear' ? { is_current: false } : {}),
      }
      document.documentElement.dataset.goalAction = request.action
      const messages = useSessions.getState().views[view.id]!.messages
      updateView({ goal: next, ...(request.action === 'create' ? { messages: [...messages, { id: 'u-goal-' + next.goal_id, role: 'user', at: Date.now(), parts: [{ type: 'text', text: request.objective! }] }] } : {}) })
      return { goal: next, execution_stopped: true }
    }
    const { connect } = await import('../src/services/acp')
    await connect()
  }
  useSessions.setState({
    // 侧栏再放两条空闲会话，能同时看到当前会话、普通行、多选和悬停几种状态
    ready: !params.has('device-offline'), connectError: params.has('device-offline') ? 'device_offline' : null,
    sessions: [
      { id: view.id, title: view.title, cwd: view.cwd, status: view.status, updatedAt: new Date().toISOString() },
      { id: 'preview-weekly', title: '整理本周周报', cwd: view.cwd, status: 'idle', updatedAt: new Date(Date.now() - 3_600_000).toISOString() },
      { id: 'preview-login', title: '修复登录页样式', cwd: view.cwd, status: 'idle', updatedAt: new Date(Date.now() - 7_200_000).toISOString() },
    ], views: { [view.id]: view },
    open: async () => {}, acknowledge: () => {}, reloadDesign: () => {},
    designCatalog: async () => ({ templates: [], designSystems: [], ohMyInspireMcpConnected: false }),
    setModel: async (_id, model, thinking) => updateView({ model, thinking }),
    setThinking: async (_id, thinking) => updateView({ thinking }),
    setMediaModels: async (_id, selection) => updateView({ ...(selection.image ? { mediaImageModelId: selection.image } : {}), ...(selection.video ? { mediaVideoModelId: selection.video } : {}) }),
    setMode: async (_id, mode) => updateView({ mode }),
    cancel: async () => updateView({ status: 'idle' }),
    queue: async request => {
      if (request.action === 'move') {
        const current = useSessions.getState().views[view.id]!
        const messages = [...current.queue!.messages]
        const index = messages.findIndex(message => message.id === request.id)
        if (index < 0) return
        const [message] = messages.splice(index, 1)
        const before = messages.findIndex(message => message.id === request.beforeId)
        messages.splice(before < 0 ? messages.length : before, 0, message!)
        updateView({ queue: { ...current.queue!, messages } })
      }
      if (request.action === 'remove') {
        const current = useSessions.getState().views[view.id]!
        updateView({ queue: { ...current.queue!, messages: current.queue!.messages.filter(message => message.id !== request.id) } })
      }
    },
    send: async (_id, text, files = []) => {
      const current = useSessions.getState().views[view.id]!
      if (params.has('goal')) document.documentElement.dataset.goalChat = text
      if (params.has('recall') || params.has('goal')) {
        updateView({ status: 'idle', messages: [...current.messages,
          { id: crypto.randomUUID(), role: 'user', at: Date.now(), parts: [{ type: 'text', text }, ...files.map(file => ({ type: 'file' as const, name: file.name, uri: file.uri, fileRef: file.fileRef }))] },
          { id: crypto.randomUUID(), role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: '已记录修改后的输入。再按 ↑，会取回刚刚发送的这一条。' }] },
        ] })
        return
      }
      updateView({ queue: { ...current.queue!, messages: [...current.queue!.messages, { id: crypto.randomUUID(), text, attachments: [] }] } })
    },
    create: async (_cwd, text, options, _attachments, onCreated) => {
      updateView({ model: options?.model ?? 'grok', thinking: options?.thinking ?? view.thinking, queue: { paused: false, messages: [] },
        messages: options?.goal ? [] : [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }], at: Date.now() }],
      })
      if (options?.goal) await useSessions.getState().goalAction(view.id, 'create', text)
      onCreated?.(view.id)
      return view.id
    },
  })
  if (pickerPreview) {
    const { connect } = await import('../src/services/acp')
    await connect()
    const samples = useSessions.getState().sessions
    const views = { ...useSessions.getState().views }
    for (const s of samples.filter(s => s.id !== view.id)) {
      const weekly = s.id === 'preview-weekly'
      views[s.id] = { ...view, id: s.id, title: s.title, status: s.status, queue: undefined,
        messages: [{ id: s.id + '-message', role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: weekly ? '周报素材已经整理好了。请确认这份周报的读者。' : '登录页样式已调整，按钮和输入框现在左对齐。' }] }],
        question: weekly ? { requestId: 'preview-audience', questions: [{ header: '周报读者', question: '这份周报写给谁看？', multiSelect: false, options: [] }],
          resolve: () => useSessions.setState(state => ({ views: { ...state.views, [s.id]: { ...state.views[s.id]!, question: null } } })) } : null }
    }
    const now = new Date().toISOString()
    const moreTitles = ['梳理订单审核流程和异常场景', '核对本月费用明细', '整理新用户访谈反馈', '优化登录失败后的提示文案', '准备团队季度复盘材料', '设计移动端搜索结果页', '核对导出的数据报表', '跟进上线前的验收清单', '完善权限申请与审批说明']
    const total = params.get('tabs') === '12' ? 12 : params.get('tabs') === '8' ? 8 : samples.length
    const extraTabs = moreTitles.slice(0, Math.max(0, total - samples.length)).map((title, i) => {
      const id = 'sample-task-' + i
      views[id] = { ...view, id, title, status: 'idle', messages: [], queue: undefined }
      return { id, title, cwd: view.cwd, status: 'idle' as const, updatedAt: now, projectId: 'web' }
    })
    useSessions.setState({ views, sessions: [
      ...samples.map(s => ({ ...s, projectId: s.id === 'preview-weekly' ? undefined : s.id === view.id ? 'game' : 'web' })),
      ...extraTabs,
      { id: 'preview-archived', projectId: 'web', cwd: view.cwd, title: '上一版登录草稿', status: 'idle', updatedAt: now, archivedAt: now },
    ], attention: { 'preview-login': { id: 'login-done', sessionId: 'preview-login', kind: 'success', scope: null } } })
    useProjects.setState({ loaded: true, projects: [
      { id: 'web', name: 'MonkeyAI-design-others', cwd: '/workspace/web', createdAt: now, expanded: false },
      { id: 'game', name: 'ohmyagent', cwd: '/workspace/game', createdAt: now, expanded: false },
    ] })
  } else {
    useProjects.setState({ loaded: true, projects: [] })
  }
  usePrefs.setState({ sidebarOpen: params.has('sidebar'), designChatWidth: 420 })
  const { AppShell } = await import('../src/app/shell/AppShell')
  const { HomePage } = await import('../src/pages/HomePage')
  const { SessionPage } = await import('../src/pages/SessionPage')
  const { SessionCreationPage } = await import('../src/pages/SessionCreationPage')
  const { beginSessionCreation, updateSessionCreation } = await import('../src/features/sessions/creation')
  const pageRoutes = [{ path: '/', element: createElement(AppShell), children: [
    { index: true, element: createElement(HomePage) },
    { path: 'projects/:projectId', element: createElement(HomePage) },
    { path: 'sessions/creating/:id', element: createElement(SessionCreationPage) },
    { path: 'sessions/:id', element: createElement(SessionPage) },
  ] }]
  routes = pageRoutes
  initialEntries = [scene === 'home' ? '/' : '/sessions/preview-session']
  if (scene === 'session-creation') {
    const text = view.messages[0]!.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    const token = beginSessionCreation({ text, attachments: [], returnTo: '/', mode: view.mode, modelName: models[0]!.display_name })
    initialEntries = [`/sessions/creating/${token}`]
    window.addEventListener('preview:finish-session-creation', () => updateSessionCreation(token, { sessionId: view.id }), { once: true })
  }
}
if (params.has('settings')) initialEntries = initialEntries.map(entry => entry + '?settings=' + encodeURIComponent(params.get('settings')!))
const router = createMemoryRouter(routes, { initialEntries })
const content = createElement(Fragment, null, createElement('div', { className: 'app-titlebar', 'aria-hidden': true }), createElement(TooltipProvider, null, createElement(RouterProvider, { router })))
const { ThemeProvider } = params.has('background') ? await import('../src/shared/theme/ThemeProvider') : { ThemeProvider: null }
const { Toaster } = params.has('background') ? await import('@monkeyai/ui/components/sonner') : { Toaster: null }
const root = createRoot(document.getElementById('root')!)
if (params.has('account-recovery')) {
  const { Providers } = await import('../src/app/providers')
  const setRecovery = (accountRecovery: 'retry' | 'sign_in' | '') =>
    useSettings.setState(state => ({ config: { ...state.config!, accountRecovery } }))
  window.addEventListener('preview:account-offline', () => setRecovery('retry'))
  window.addEventListener('preview:account-expired', () => setRecovery('sign_in'))
  useSettings.setState({ syncNow: async () => setRecovery('') })
  root.render(createElement(Providers, { children: content }))
} else {
  root.render(ThemeProvider && Toaster ? createElement(ThemeProvider, null, content, createElement(Toaster)) : content)
}
