/**
 * [INPUT]: 依赖真实首页、React 提交阶段与可控的项目、路由及会话创建边界。
 * [OUTPUT]: 验证项目身份和目录同步；统一专家入口选中设计后才展示设计参数，宿主能力关闭时不展示。
 * [POS]: 首页创建项目会话的行为回归，覆盖副作用执行前的提交窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { Project } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const first: Project = { id: 'first', name: 'First', cwd: '/workspace/first', createdAt: '' }
const second: Project = { id: 'second', name: 'Second', cwd: '/workspace/second', createdAt: '' }

async function fixture(t: any, initialProjectId?: string, features?: { design: boolean }) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let projectId = initialProjectId
  let projects = [first, second]
  let composer: any
  let onCommit: ((props: any) => void) | undefined
  let pickedFolder: string | null = null
  let locationState: unknown = null
  const texts: string[] = []
  const requests: { cwd: string; options: { projectId?: string; resourceChanges?: unknown[] } }[] = []
  const sessions = {
    ready: true,
    connectError: null,
    init: async () => {},
    create: async (cwd: string, _text: string, options: { projectId?: string }) => {
      requests.push({ cwd, options })
      return 'created'
    },
  }
  const settings = { config: {
    experts: [], expertIssues: {},
    models: { all: [{ id: 'model', ready: true }], default_model_id: 'model' },
    resourceSkills: [], resourceRules: [], mcp: [],
    resourcePreferences: { connector_bindings: {}, enabled: {}, tool_states: {}, builtin_tools: {} },
    server: { experts: [], skills: [], rules: [], connectors: [] },
  }, load: async () => {}, error: null }
  const empty = () => null
  const loader = createSourceLoader({
    'react-router': { useLocation: () => ({ search: '', state: locationState }), useNavigate: () => () => {}, useParams: () => ({ projectId }) },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    '@monkeyai/ui/components/button': { Button: empty },
    '@monkeyai/ui/components/sidebar': { SidebarTrigger: empty, useSidebar: () => ({ open: true, isMobile: false }) },
    '@monkeyai/protocol/models': { isChatModel: () => true },
    '@/shared/ui/BrandLogo': { BrandLogo: empty },
    '@/features/sessions/store': { useSessions: (select: any) => select(sessions) },
    '@/features/settings/store': { useSettings: (select: any) => select(settings) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: () => {} }) },
    '@/widgets/capabilities/ConversationCapabilities': { ConversationCapabilities: empty },
    '@/widgets/capabilities/capability-choices': { draftSkillCommands: () => [], replaceDraftChange: () => [], catalogSkills: (config: any) => config.resourceSkills ?? [] },
    '@/widgets/capabilities/ExpertChip': { ExpertChip: (props: any) => React.createElement('button', { 'data-expert-picker': true, onClick: () => props.onSelect('monkeyai-design') }) },
    '@/widgets/capabilities/usePrepareSkillCommand': { usePrepareSkillCommand: () => async () => {} },
    '@/features/settings/useLocalized': { useLocalizedConfig: () => settings.config },
    '@/entities/account/store': { useAuth: (select: any) => select({ account: { id: 'account' } }) },
    '@/entities/branding/useBranding': { useBranding: () => ({ productName: 'MonkeyAI' }) },
    '@/entities/workspace-search/search': { searchWorkspaceFiles: async () => [] },
    '@/services/host': { host: { kind: 'electron', features }, windowTarget: () => undefined },
    '@/features/projects/useFolderPicker': { useFolderPicker: () => ({ available: true, pick: async () => pickedFolder, dialog: null }) },
    '@/widgets/session-controls/SessionControls': { SessionControls: empty },
    '@/features/sessions/ConversationComposer': { ConversationComposer: React.forwardRef((props: any, ref) => {
      React.useImperativeHandle(ref, () => ({ setText: () => {}, setTextIfEmpty: () => {}, setTextIfEmptyOrMatching: (text: string) => texts.push(text), focus() {}, insertMessage() {}, editQueuedMessage: async () => {} }))
      React.useLayoutEffect(() => { composer = props; onCommit?.(props) })
      return null
    }) },
    '@/features/sessions/DesignResourcePicker': { DesignResourcePicker: empty, styleContextForPrimary: () => undefined },
    '@/features/sessions/initial-design-preferences': { withInitialDesignPreferences: (text: string) => text },
    '@/features/sessions/drafts': { newSessionDraftKey: () => 'draft' },
    '@/features/sessions/thinking': { thinkingForModel: () => null },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/features/projects/store': { useProjects: (select: any) => select({ projects, loaded: true, error: null }) },
    '@/features/projects/ProjectFolderSelect': { ProjectFolderSelect: empty },
    '@/features/sessions/DesignTaskPicker': { DesignCategoryPicker: () => React.createElement('button', { 'data-design-picker': true }), DesignExamples: empty, DesignSelectionChip: empty, useDesignCatalog: () => ({ loading: false }) },
  })
  const { HomePage } = loader.load(loader.source('pages/HomePage.tsx'))
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = () => React.act(async () => root.render(React.createElement(HomePage)))
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  return {
    render, requests, container, texts,
    settings: () => settings.config,
    builder: (token: string) => { locationState = { expertBuilder: token } },
    composer: () => composer,
    project: (id?: string) => { projectId = id },
    projects: (values: Project[]) => { projects = values },
    onCommit: (callback?: typeof onCommit) => { onCommit = callback },
    choose: (project: Project | null) => React.act(async () => composer.workspaceControl.props.onSelect(project)),
    pick: (path: string) => React.act(async () => { pickedFolder = path; composer.workspaceControl.props.onPickFolder(); await Promise.resolve() }),
    submit: () => React.act(async () => composer.onSubmit('Task', [])),
  }
}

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

for (const design of [undefined, true, false]) {
  test(`宿主设计能力 ${design} 决定首页是否显示入口`, async t => {
    const f = await fixture(t, undefined, design === undefined ? undefined : { design })
    await f.render()
    assert.ok(f.container.querySelector('[data-expert-picker]'), '所有任务共用同一个专家入口')
    assert.equal(f.container.querySelector('[data-design-picker]'), null, '首页不再并排提供两种建任务入口')
    if (design !== false) await React.act(async () => (f.container.querySelector('[data-expert-picker]') as HTMLButtonElement).click())
    assert.equal(Boolean(f.container.querySelector('[data-design-picker]')), design !== false, '选中设计专家后才出现设计类型')
  })
}

test('宿主关闭浏览器控制后设置目录不提供该入口，旧宿主仍保留', () => {
  for (const browserControl of [undefined, true, false]) {
    const loader = createSourceLoader({ '@hugeicons/core-free-icons': {} })
    const { settingsSections } = loader.load(loader.source('features/settings/sections.ts'))
    const features = browserControl === undefined ? undefined : { browserControl }
    assert.equal(settingsSections('win32', features).some((section: { id: string }) => section.id === 'browser'), browserControl !== false)
  }
})
