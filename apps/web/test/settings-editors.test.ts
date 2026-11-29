/**
 * [INPUT]: 依赖真实设置与 composer 组件、JSDOM，以及设置仓库和宿主替身。
 * [OUTPUT]: 验证专家编辑器的标签切换、检索回车不误提交与草稿保留，以及只读详情的角色与非空资源页签、规则正文、必需标记和迟到请求隔离，以及资源创建向导、编辑、共享、凭证及导入，含专家 ZIP 共享预览页签、头像能力、连接器映射引导与草稿保留、一次性提交与部分失败；模型切换保留自定义型号、批量选择与编辑草稿、测试结果及弹窗，覆盖连接器表单首错聚焦和请求头逐行提示、媒体接入、接入切换的迟到回包、原生提交及 Markdown 排版开关；内置头像资源按图片地址加载，专家选择项只展示名称与一行简介。 确认导入进度来自运行时。 首份连接器凭证失败可单独补交。删除覆盖目录版本、冲突重读与旧版目录。
 * [POS]: 设置界面的集成交互回归；覆盖资源目录与表单、连接器 TLS 开关的测试和保存、菜单排序与资源操作的作用域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import type { ModelListing, UserConnectorInput } from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
dom.window.PointerEvent ??= dom.window.MouseEvent
const previous = new Map<string, PropertyDescriptor | undefined>()
for (const name of [
  'window',
  'document',
  'navigator',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLInputElement',
  'PointerEvent',
  'NodeFilter',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
]) {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  const value = dom.window[name]
  Object.defineProperty(globalThis, name, { configurable: true, value: typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(dom.window) : value })
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
const { createRoot } = await import('react-dom/client')
after(() => {
  dom.window.close()
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT')
})

// Use real React, Base UI dialogs/menus, and form controls; mock only settings data and host services.
const ts = require('typescript')
const source = fileURLToPath(new URL('../src/', import.meta.url))
const modules = new Map<string, any>()
let settings: UseBoundStore<StoreApi<any>>
const messages: string[] = []
const managedSections: string[] = []
const authState = { account: { id: 'account', user: { id: 'me' } } }
const navigations: unknown[][] = []
let skillLocation = { pathname: '/', search: '', state: null as Record<string, unknown> | null }
const prefWrites: unknown[] = []
const importHost = {
  pickFiles: async (): Promise<{ name: string; uri: string }[]> => [],
  pickFolders: async (): Promise<string[]> => [],
  setPrefs: async (patch: unknown) => { prefWrites.push(patch) },
  getPrefs: async () => ({}),
  onPrefsChanged: () => () => {},
}
const dependencies: Record<string, unknown> = {
  '@/services/knowledge-bases': { knowledgeClient: () => ({ list: async () => ({ knowledge_bases: [], total_count: 0 }) }) },
  '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
  '@hugeicons/react': await import('@hugeicons/react'),
  'react-router': { useNavigate: () => (to: unknown, options?: unknown) => { navigations.push([to, options]) }, useLocation: () => skillLocation },
  'react-i18next': { useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}: ${values.name}` : key), i18n: { language: 'zh-CN' } }) },
  sonner: { toast: { success: (text: string) => messages.push(text), error: (text: string) => messages.push(text) } },
  '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: (section: string) => managedSections.push(section) }) },
  '@/features/settings/store': { useSettings: (select: any) => settings(select) },
  '@/entities/account/store': {
    useAuth: Object.assign((select: any) => select(authState), { getState: () => authState }),
    hostErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  },
  '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true }) },
  '@/services/host': { host: importHost, windowTarget: () => undefined },
  // Rendering of Markdown is covered separately; these tests check resource access and dialog state.
  '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('div', null, text) },
}
function load(file: string): any {
  if (modules.has(file)) return modules.get(file)
  const module = { exports: {} }
  modules.set(file, module.exports)
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const localRequire = createRequire(file)
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
      if (name in dependencies) return dependencies[name]
      // 样式表在测试里没有意义，和共享的源码加载器一样跳过
      if (name.endsWith('.css')) return {}
      if (name.endsWith('.webp')) return '/' + name.split('/').at(-1)
      if (name.startsWith('@monkeyai/ui/')) return load(localRequire.resolve(name))
      if (name.startsWith('.') || name.startsWith('@/')) {
        const base = name.startsWith('@/') ? resolve(source, name.slice(2)) : resolve(dirname(file), name)
        const path = [base, base + '.tsx', base + '.ts'].find((path) => existsSync(path))
        assert.ok(path, name)
        return load(path)
      }
      return localRequire(name)
    },
    module.exports,
    module,
  )
  return module.exports
}
const { ResourceDialog, ResourceDeleteDialog } = load(resolve(source, 'pages/settings/ResourceEditor.tsx'))
const { ResourceSharingDialog } = load(resolve(source, 'pages/settings/sections/ResourceSharingDialog.tsx'))
const { ModelsSection } = load(resolve(source, 'pages/settings/sections/ModelsSection.tsx'))
const { SkillsSection } = load(resolve(source, 'pages/settings/sections/SkillsSection.tsx'))

test('从项目设置开始技能对话时保留项目和所选目录', async t => {
  const previous = skillLocation
  t.after(() => { skillLocation = previous })
  skillLocation = { pathname: '/projects/project-a', search: '?settings=skills', state: { cwd: '/work/a', settingsOverlay: true } }
  const view = await mount(t, SkillsSection, { config: config() })
  await click(button('开始对话', view))
  assert.deepEqual(navigations, [[{ pathname: '/projects/project-a', search: 'compose=skill', hash: undefined }, { replace: true, state: { cwd: '/work/a', skillScope: undefined } }]])
})
const { SkillImportDialog } = load(resolve(source, 'pages/settings/sections/SkillImportDialog.tsx'))
const { ExpertImportDialog } = load(resolve(source, 'pages/settings/sections/ExpertImportDialog.tsx'))
const { ExpertsSection } = load(resolve(source, 'pages/settings/sections/ExpertsSection.tsx'))
const { ServerExpertDialog } = load(resolve(source, 'pages/settings/sections/ServerExpertDialog.tsx'))
const { ToolsSection } = load(resolve(source, 'pages/settings/sections/ToolsSection.tsx'))
const { RulesSection } = load(resolve(source, 'pages/settings/sections/RulesSection.tsx'))
const { ConnectorDialog, looksLikeSecret } = load(resolve(source, 'pages/settings/sections/ConnectorDialogs.tsx'))
const { ConversationCapabilities: CapabilityItems } = load(resolve(source, 'widgets/capabilities/ConversationCapabilities.tsx'))
const { ComposerMenu } = load(resolve(source, 'features/sessions/ComposerMenu.tsx'))
const ConversationCapabilities = (props: any) => React.createElement(ComposerMenu, {
  children: (close: () => void) => React.createElement(CapabilityItems, { ...props, onCloseMenu: close }),
})

// 各用例往这些数组里塞不同形状的夹具，故意不约束类型
const config = (): any => ({
  resourcePreferences: { connector_bindings: {}, enabled: {}, tool_states: {}, builtin_tools: {} },
  resourceSkills: [],
  resourceRules: [],
  rulesReady: true,
  expertIssues: {},
  expertSummaries: [],
  skills: [],
  models: { all: [], status: { keyPrefix: 'test' }, thinking: {} },
  experts: [],
  mcp: [],
  server: { experts: [], skills: [], rules: [], connectors: [] },
})

function capabilityFixture() {
  const skill = { id: 'skill/notes', name: 'Meeting notes', description: 'Turn meetings into notes', version: '1', enabled: true }
  const expert = { id: 'reviewer', name: 'Code reviewer', description: 'Review code changes', skills: [{ id: 'skill/review', name: 'Review checklist', description: 'Checks before shipping' }] }
  const writer = { id: 'writer', name: 'Report writer', description: 'Write reports', skills: [] }
  const catalog = { ...config(), expertSummaries: [expert, writer], resourceSkills: [skill, { ...skill, id: 'skill/review', name: 'Review checklist' }],
    mcp: [{ name: 'workspace', transport: 'stdio', command: 'fixture' }],
    server: { ...config().server, connectors: [{ id: 'team', runtimeName: 'team', name: 'Team documents', authorization_status: 'authorized', tools: [{ name: 'write', description: 'Write a shared document' }] }] },
  }
  const state = { sessionId: 'session', instance: 1, updating: false, error: null, expert, preferencesRevision: 1,
    preferences: { connector_bindings: {}, enabled: { 'skill/notes': true, 'skill/review': false, 'mcp/workspace': false, 'mcp/server/team': true }, tool_states: { 'server/team': { write: false } }, builtin_tools: {} },
    snapshot: { revision: 1, state_version: 1, items: [
      { id: 'skill/notes', name: 'Meeting notes', kind: 'skill', source: 'client', enabled: true, available: true, status: 'ready' },
      { id: 'expert-skill/review', name: 'Review checklist', kind: 'skill', source: 'active_expert', enabled: true, available: true, status: 'ready' },
      { id: 'writer', name: 'Report writer', kind: 'expert', source: 'client', enabled: true, available: true, status: 'ready' },
      { id: 'mcp-server/team', name: 'team', kind: 'mcp_server', enabled: true, available: true, status: 'ready' },
      { id: 'mcp-tool/team/write', name: 'write', kind: 'tool', parent_id: 'mcp-server/team', enabled: false, available: false, status: 'disabled', reason: 'tool_disabled' },
      { id: 'builtin-tool/Bash', name: 'Bash', kind: 'tool', enabled: true, available: false, status: 'failed', reason: 'session_policy' },
      { id: 'builtin-tool/Read', name: 'Read', kind: 'tool', enabled: true, available: true, status: 'ready' },
      { id: 'builtin-tool/Skill', name: 'Skill', kind: 'tool', enabled: true, available: true, status: 'ready' },
    ] },
  }
  return { catalog, state }
}

test('capability skills offer only additional skills and omit expert metadata and native supplied skills', async t => {
  const { catalog, state } = capabilityFixture()
  catalog.resourceSkills.push({ id: 'skill/native-extra', name: 'Native expert skill', description: '', version: '1', enabled: true })
  state.snapshot.items.push({ id: 'skill/native-extra', name: 'Native expert skill', kind: 'skill', source: 'active_expert', version: '1', enabled: true, available: true, status: 'ready' } as any)
  const calls: unknown[] = []
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: { session: state }, loadResources: async () => {},
    setSessionResourceEnabled: async (sessionId: string, id: string, enabled: boolean) => {
      calls.push([sessionId, id, enabled])
      settings.setState({ sessionResources: { session: { ...state, preferences: { ...state.preferences, enabled: { ...state.preferences.enabled, [id]: enabled } } } } })
    },
  }, { sessionId: 'session', expertId: 'reviewer', onManage: () => {} })
  assert.equal(view.querySelectorAll('button').length, 1, 'infrequent configuration has one entry point')
  await openCapabilities(view, 'skills')
  const dialog = activeSubmenu()!
  assert.equal(button('capabilities.skills.label').getAttribute('aria-label'), 'capabilities.skills.label · 1', 'count follows selectable skills, excluding expert-supplied skills')
  assert.equal(button('capabilities.tools.label').getAttribute('aria-label'), 'capabilities.tools.label · 1', 'count follows connections rather than their tools or built-in tools')
  assert.match(dialog.textContent!, /Meeting notes/)
  assert.doesNotMatch(dialog.textContent!, /Review checklist|Native expert skill|capabilities.skills.included|Report writer|Team documents|Bash|state_version/)
  const choices = dialog.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 1, 'expert supplied skills are managed by the expert, not this picker')
  await click(choices[0] as HTMLElement)
  assert.deepEqual(calls, [['session', 'skill/notes', false]])
  assert.equal(choices[0].getAttribute('aria-checked'), 'false', 'saved choices win over an older native snapshot')
  assert.equal(button('capabilities.skills.label').getAttribute('aria-label'), 'capabilities.skills.label', 'zero selection removes the count')
  assert.equal(activeSubmenu(), dialog)
  assert.notEqual(dialog.getAttribute('aria-modal'), 'true')
  assert.equal(document.querySelector('[data-slot="dialog-overlay"]'), null, 'configuration does not dim or block the conversation')
  await click(button('capabilities.tools.label', document.querySelector('.composer-options-menu')!))
  await click(button('capabilities.skills.label', document.querySelector('.composer-options-menu')!))
  assert.equal(activeSubmenu()!.querySelector('[role="menuitemcheckbox"]')!.getAttribute('aria-checked'), 'false', 'switching categories retains saved choices')
  await React.act(async () => {
    document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
  })
  assert.equal(activeSubmenu(), null, 'Escape closes the current level')
  assert.ok(document.querySelector('.composer-options-menu'), 'the parent menu remains available')
  await React.act(async () => {
    document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
  })
  assert.equal(document.querySelector('.composer-options-menu'), null)
})

test('selecting a remote skill in a new composer prepares it without saving defaults', async t => {
  const catalog = config()
  catalog.server.skills = [{ id: 'remote', resourceId: 'skill/server/remote', name: 'Remote skill', description: 'On demand', ownership_type: 'system', version: 'v1', ready: false, tags: [] }]
  const prepared: string[] = []
  const Draft = () => {
    const [changes, setChanges] = React.useState<any[]>([])
    return React.createElement(ConversationCapabilities, { draft: { changes, onChange: (change: any) => setChanges([change]), onExpertChange: () => {} }, onManage: () => {} })
  }
  const view = await mount(t, Draft, {
    config: catalog, prepareSkill: async (id: string) => { prepared.push(id) },
    setResourceEnabled: () => assert.fail('Composer choices must not change new-conversation defaults'),
  })
  await openCapabilities(view, 'skills')
  const choice = activeSubmenu()!.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!
  await click(choice)
  assert.deepEqual(prepared, ['remote'])
  assert.equal(choice.getAttribute('aria-checked'), 'true')
  await click(choice)
  assert.deepEqual(prepared, ['remote'], 'deselecting does not start another download')
  assert.equal(choice.getAttribute('aria-checked'), 'false')
  assert.deepEqual(settings.getState().config.resourcePreferences.enabled, {})
})

test('an uncached composer skill keeps its menu item, focus and scroll stable while preparation is pending', async t => {
  const catalog = config()
  catalog.server.skills = Array.from({ length: 8 }, (_, i) => ({ id: 'skill' + i, resourceId: 'skill/server/skill' + i, name: 'Skill ' + i, description: 'On demand', ownership_type: 'system', version: 'v1', ready: false, tags: [] }))
  let finish!: () => void, preparations = 0
  const pending = new Promise<void>(resolve => { finish = resolve })
  const Draft = () => {
    const [changes, setChanges] = React.useState<any[]>([])
    return React.createElement(ConversationCapabilities, { draft: { changes, onChange: (change: any) => setChanges([change]), onExpertChange: () => {} }, onManage: () => {} })
  }
  const view = await mount(t, Draft, { config: catalog, prepareSkill: async () => { preparations++; await pending } })
  await openCapabilities(view, 'skills')
  const menu = activeSubmenu()!, scroller = menu.querySelector<HTMLElement>('[data-composer-skills-scroll]')!
  const item = [...scroller.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].at(-1)!
  await React.act(async () => item.focus())
  scroller.scrollTop = 100
  await click(item)
  assert.ok([...scroller.querySelectorAll('[role="menuitemcheckbox"]')].at(-1) === item, 'selection keeps the item in its original position without remounting')
  assert.equal(item.getAttribute('aria-checked'), 'true')
  assert.equal(item.getAttribute('aria-busy'), 'true')
  assert.notEqual(item.getAttribute('aria-disabled'), 'true', 'preparation must not remove the pointer/focus target')
  assert.equal(document.activeElement, item)
  assert.equal(scroller.scrollTop, 100)
  const children = menu.children.length
  await click(item)
  assert.equal(preparations, 1, 'repeated presses are ignored while preparing')
  assert.equal(item.getAttribute('aria-checked'), 'true')
  await React.act(async () => {
    const downloaded = catalog.server.skills[7]
    settings.setState({ config: { ...catalog, resourceSkills: [{ ...downloaded, id: downloaded.resourceId, commandName: 'skill7', invokable: true, enabled: true }] } })
    await tick()
  })
  assert.ok([...scroller.querySelectorAll('[role="menuitemcheckbox"]')].at(-1) === item, 'preparation keeps the item in its original position without remounting')
  assert.equal(document.activeElement, item)
  assert.equal(scroller.scrollTop, 100)
  assert.equal(menu.children.length, children)
  await React.act(async () => { finish(); await tick() })
  assert.equal(item.getAttribute('aria-busy'), null)
  assert.notEqual(item.getAttribute('aria-disabled'), 'true')
  assert.equal(document.activeElement, item)
  assert.equal(scroller.scrollTop, 100)
  assert.equal(menu.children.length, children)
  assert.equal(activeSubmenu(), menu)
})

test('existing skill preparation does not add transient status rows but still reports failures', async t => {
  const { catalog, state } = capabilityFixture()
  state.preferences.enabled['skill/notes'] = false
  let current: any = state
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: { session: state }, loadResources: async () => {},
    setSessionResourceEnabled: async (_sessionId: string, id: string, enabled: boolean) => {
      current = { ...state, updating: true, preferences: { ...state.preferences, enabled: { ...state.preferences.enabled, [id]: enabled } }, snapshot: { ...state.snapshot, items: state.snapshot.items.map(item => item.id === id ? { ...item, enabled, available: false, status: 'preparing' } : item) } }
      settings.setState({ sessionResources: { session: current } })
    },
  }, { sessionId: 'session', onManage: () => {} })
  await openCapabilities(view, 'skills')
  const menu = activeSubmenu()!, item = menu.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!
  await click(item)
  assert.equal(item.getAttribute('aria-checked'), 'true')
  assert.equal(menu.querySelector('.capability-save-state'), null)
  assert.equal(item.querySelector('.capability-issue'), null)
  const children = menu.children.length
  await React.act(async () => {
    current = { ...current, updating: false, snapshot: { ...current.snapshot, items: current.snapshot.items.map((item: any) => item.id === 'skill/notes' ? { ...item, available: true, status: 'ready' } : item) } }
    settings.setState({ sessionResources: { session: current } }); await tick()
  })
  assert.equal(menu.querySelector('[role="menuitemcheckbox"]'), item)
  assert.equal(menu.children.length, children)
  assert.equal(item.querySelector('.capability-issue'), null)
  await React.act(async () => { settings.setState({ sessionResources: { session: { ...current, error: 'Skill preparation failed' } } }); await tick() })
  assert.match(menu.querySelector('[role="alert"]')!.textContent!, /Skill preparation failed/)
})

test('composer skills append on scroll and preserve choices while searching the full catalog', async t => {
  const catalog = config()
  catalog.server.skills = Array.from({ length: 95 }, (_, i) => ({ id: 'skill' + i, resourceId: 'skill/server/skill' + i, name: 'Skill ' + i, description: 'On demand', ownership_type: 'system', version: 'v1', ready: false, tags: [] }))
  const prepared: string[] = []
  const Draft = () => {
    const [changes, setChanges] = React.useState<any[]>([])
    return React.createElement(ConversationCapabilities, { draft: { changes, onChange: (change: any) => setChanges(previous => [...previous.filter(item => item.id !== change.id), change]), onExpertChange: () => {} }, onManage: () => {} })
  }
  const view = await mount(t, Draft, { config: catalog, prepareSkill: async (id: string) => { prepared.push(id) } })
  await openCapabilities(view, 'skills')
  const menu = activeSubmenu()!
  const scroller = menu.querySelector<HTMLElement>('[data-composer-skills-scroll]')!
  const choices = () => [...menu.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
  assert.equal(choices().length, 30)
  assert.doesNotMatch(menu.textContent!, /capabilities.selected|settings.skills.showMore/)
  await click(choices()[0])
  assert.deepEqual(prepared, ['skill0'])
  Object.defineProperties(scroller, { clientHeight: { configurable: true, value: 280 }, scrollHeight: { configurable: true, value: 1000 } })
  scroller.scrollTop = 720
  await React.act(async () => { scroller.dispatchEvent(new dom.window.Event('scroll')); scroller.dispatchEvent(new dom.window.Event('scroll')); await tick() })
  assert.equal(choices().length, 60)
  assert.equal(choices()[0].getAttribute('aria-checked'), 'true')
  assert.deepEqual(prepared, ['skill0'], 'browsing another batch must not start downloads')
  const search = menu.querySelector<HTMLInputElement>('input[aria-label="capabilities.skills.search"]')!
  const query = async (value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, value)
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await tick()
  })
  await query('Skill 94')
  assert.equal(button('capabilities.skills.label').getAttribute('aria-label'), 'capabilities.skills.label · 1', 'search does not change the overall selection count')
  assert.equal(scroller.scrollTop, 0)
  assert.equal(choices().length, 1)
  assert.match(choices()[0].textContent!, /Skill 94/)
  await click(choices()[0])
  assert.deepEqual(prepared, ['skill0', 'skill94'])
  assert.equal(button('capabilities.skills.label').getAttribute('aria-label'), 'capabilities.skills.label · 2')
  await query('')
  assert.equal(choices().length, 30)
  assert.equal(button('capabilities.skills.label').getAttribute('aria-label'), 'capabilities.skills.label · 2', 'selection count includes items outside the rendered batch')
  assert.equal(choices()[0].getAttribute('aria-checked'), 'true')
  assert.match(choices()[0].textContent!, /Skill 0/)
  assert.match(choices()[1].textContent!, /Skill 1/)
  assert.equal(choices()[1].getAttribute('aria-checked'), 'false', 'searching does not move a later selected skill above the original menu order')
  assert.doesNotMatch(menu.textContent!, /capabilities.skills.selected/)
  for (const expected of [60, 90, 95, 95]) {
    scroller.scrollTop = 720
    await React.act(async () => { scroller.dispatchEvent(new dom.window.Event('scroll')); await tick() })
    assert.equal(choices().length, expected)
  }
  assert.match(choices().at(-1)!.textContent!, /Skill 94/)
  assert.equal(choices().at(-1)!.getAttribute('aria-checked'), 'true', 'the later selection survives clearing the search and appending every batch')
  await click(choices().at(-1)!)
  assert.match(choices().at(-1)!.textContent!, /Skill 94/)
  assert.equal(choices().at(-1)!.getAttribute('aria-checked'), 'false', 'deselecting keeps the skill in its original position')
  assert.deepEqual(prepared, ['skill0', 'skill94'])
  assert.doesNotMatch(menu.textContent!, /capabilities.selected|settings.skills.showMore/)
  assert.deepEqual(catalog.resourcePreferences.enabled, {})
})

test('capability tools group service operations and show permission restrictions', async t => {
  const { catalog, state } = capabilityFixture()
  const calls: unknown[] = []
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: { session: state }, loadResources: async () => {},
    setSessionToolEnabled: async (sessionId: string, server: string, name: string, enabled: boolean) => {
      calls.push([sessionId, server, name, enabled])
      settings.setState({ sessionResources: { session: { ...state, preferences: { ...state.preferences, tool_states: { 'server/team': { write: enabled } } } } } })
    },
  }, { sessionId: 'session', onManage: () => {} })
  await openCapabilities(view, 'tools')
  const dialog = activeSubmenu()!
  assert.doesNotMatch(dialog.textContent!, /Meeting notes|Report writer|Review checklist/)
  assert.equal(dialog.querySelectorAll('[role="menuitemcheckbox"]').length, 0, 'details start collapsed')
  await click([...dialog.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(b => b.textContent?.includes('Team documents'))!)
  await settlePickerView()
  let choices = dialog.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 1)
  assert.equal(choices[0].getAttribute('aria-disabled'), null, choices[0].outerHTML)
  assert.equal(choices[0].isConnected, true)
  await click(choices[0] as HTMLElement)
  assert.deepEqual(calls, [['session', 'server/team', 'write', true]], choices[0].outerHTML)
  assert.equal(choices[0].getAttribute('aria-checked'), 'true')
  await click(button('capabilities.tools.back', dialog))
  await settlePickerView()
  await click([...dialog.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(b => b.textContent?.includes('capabilities.tools.builtin'))!)
  await settlePickerView()
  choices = dialog.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 2, 'builtin tools are separate from connector operations and internal skill loading stays hidden')
  assert.match(dialog.textContent!, /capabilities.issues.restricted/)
  const bash = [...dialog.querySelectorAll('[role="menuitemcheckbox"]')].find(item => item.textContent?.includes('Bash'))!
  assert.equal(bash.getAttribute('aria-disabled'), 'true')
})

test('connector credentials use a dropdown in a separate detail view and tool choices follow the selected credential', async t => {
  const catalog = config()
  const credential = (id: string, name: string, tool: string) => ({ id, name, authorization_status: 'authorized', mcp_gateway: { url: 'https://gateway.invalid' }, tools: [{ name: tool, description: tool + ' documents' }] })
  catalog.server.connectors = [{ id: 'docs', runtimeName: 'docs', name: 'Documents', ownership_type: 'system', authorization_mode: 'independent', credentials: [credential('work', 'Work account', 'work_search'), credential('personal', 'Personal account', 'personal_search')] }]
  catalog.resourcePreferences.connector_bindings = { docs: 'work' }
  catalog.resourcePreferences.enabled = { 'mcp/server/docs': true }
  const changes: any[] = []
  const Draft = () => {
    const [value, setValue] = React.useState<any[]>([])
    return React.createElement(ConversationCapabilities, { draft: { changes: value, onChange: (change: any) => { changes.push(change); setValue([change]) }, onExpertChange: () => {} }, onManage: () => {} })
  }
  const view = await mount(t, Draft, { config: catalog })
  await openCapabilities(view, 'tools')
  const menu = activeSubmenu()!
  assert.equal(menu.querySelector('[role="combobox"]'), null)
  assert.equal(menu.querySelector('[role="menuitemcheckbox"]'), null, 'connector list does not mix in tool operations')
  assert.doesNotMatch(menu.textContent!, /Work account|Personal account|work_search|personal_search/)
  await click(menu.querySelector<HTMLElement>('[data-connector-id="server/docs"]')!)
  await settlePickerView()
  assert.equal(document.activeElement, button('capabilities.tools.back', menu))
  const select = menu.querySelector<HTMLElement>('[role="combobox"]')!
  assert.ok(select)
  await React.act(async () => { button('capabilities.tools.back', menu).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await tick() })
  assert.equal(document.activeElement, select)
  assert.match(menu.textContent!, /Work account/)
  assert.match(menu.textContent!, /work_search/)
  assert.doesNotMatch(menu.textContent!, /personal_search/)
  await click(select)
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent!.includes('Personal account'))!
  assert.ok(option)
  await React.act(async () => { option.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); option.click(); await tick() })
  assert.deepEqual(changes, [{ kind: 'connector_credential', connectorId: 'docs', credentialId: 'personal' }])
  assert.equal(activeSubmenu(), menu, 'choosing a credential keeps the connector detail open')
  assert.match(menu.textContent!, /personal_search/)
  assert.doesNotMatch(menu.textContent!, /work_search/)
  await click(button('capabilities.tools.back', menu))
  await settlePickerView()
  assert.equal(document.activeElement, menu.querySelector('[data-connector-id="server/docs"]'))
  assert.equal(menu.querySelector('[role="combobox"]'), null)
  assert.equal(menu.querySelector('[role="menuitemcheckbox"]'), null)
})

test('a connector with one credential skips selection, while an unauthorized connector shows one setup prompt', async t => {
  const catalog = config()
  const base = { ownership_type: 'system', authorization_mode: 'independent' }
  catalog.server.connectors = [
    { ...base, id: 'ready', runtimeName: 'ready', name: 'Images', credentials: [{ id: 'only', name: 'Original credential', authorization_status: 'authorized', mcp_gateway: { url: 'https://gateway.invalid' }, tools: [{ name: 'generate' }] }] },
    { ...base, id: 'missing', runtimeName: 'missing', name: 'GitHub', credentials: [] },
  ]
  const managed: string[] = []
  const view = await mount(t, ConversationCapabilities, { config: catalog }, { draft: { changes: [], onChange: () => {}, onExpertChange: () => {} }, onManage: (section: string) => managed.push(section) })
  await openCapabilities(view, 'tools')
  const menu = activeSubmenu()!
  assert.doesNotMatch(menu.textContent!, /Original credential|capabilities.tools.beforeStart/)
  await click(menu.querySelector<HTMLElement>('[data-connector-id="server/ready"]')!)
  await settlePickerView()
  assert.equal(menu.querySelector('[role="combobox"]'), null, 'one valid credential is already chosen automatically')
  assert.match(menu.textContent!, /generate/)
  await click(button('capabilities.tools.back', menu))
  await settlePickerView()
  await click(menu.querySelector<HTMLElement>('[data-connector-id="server/missing"]')!)
  await settlePickerView()
  assert.equal(menu.querySelector('[role="combobox"]'), null)
  assert.equal(menu.querySelector('[role="menuitemcheckbox"]'), null)
  assert.equal(menu.textContent!.split('capabilities.tools.needsAuthorization').length - 1, 1)
  assert.doesNotMatch(menu.textContent!, /settings.credentials.select|settings.credentials.configureFirst|capabilities.tools.discover|capabilities.tools.noAvailableTools/)
  await click(button('capabilities.tools.openSettings', menu))
  assert.deepEqual(managed, ['tools'])
  assert.equal(activeSubmenu(), null)
})

test('capability expert choice is single select and only changes the new conversation draft', async t => {
  const { catalog } = capabilityFixture()
  const selected: string[] = []
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: {} }, {
    expertId: '', draft: { changes: [], onChange: () => { throw new Error('expert is not a resource switch') }, onExpertChange: (id: string) => selected.push(id) }, onManage: () => {},
  })
  await openCapabilities(view, 'experts')
  const dialog = activeSubmenu()!
  assert.equal(dialog.querySelectorAll('[role="menuitemcheckbox"], [role="switch"]').length, 0)
  const radios = dialog.querySelectorAll('[role="menuitemradio"]')
  assert.equal(radios.length, 3)
  await click(radios[2] as HTMLElement)
  assert.deepEqual(selected, ['writer'])
})

test('the composer expert picker shows localized names and server avatars, and searches every language', async t => {
  const { catalog } = capabilityFixture()
  catalog.expertSummaries[0] = { ...catalog.expertSummaries[0], name_i18n: { 'zh-CN': '代码审查' }, avatar_path: '/api/v1/experts/reviewer/avatar?v=2' }
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: {}, getResourceImage: async () => ({ dataUrl: 'data:image/png;base64,BBBB' }) }, {
    expertId: '', draft: { changes: [], onChange: () => {}, onExpertChange: () => {} }, onManage: () => {},
  })
  await openCapabilities(view, 'experts')
  await React.act(async () => { await tick() })
  const menu = activeSubmenu()!
  const option = [...menu.querySelectorAll('[role="menuitemradio"]')].find(item => item.textContent?.includes('代码审查'))
  assert.ok(option, 'the translated name replaces the base name')
  assert.equal(option.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,BBBB')
  assert.equal(option.querySelectorAll('.capability-description').length, 1, '专家选择项只显示一行简介')
  assert.doesNotMatch(option.textContent!, /Review checklist|capabilities\.experts\.includes/, '自带技能不堆叠进选择项')
  const plain = [...menu.querySelectorAll('[role="menuitemradio"]')].find(item => item.textContent?.includes('Report writer'))!
  assert.equal(plain.querySelector('img'), null, '无图专家使用共用默认头像')
  assert.ok(plain.querySelector('.expert-avatar-fallback'))
  const search = menu.querySelector<HTMLInputElement>('input')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'Code reviewer')
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await tick()
  })
  assert.deepEqual([...menu.querySelectorAll('[role="menuitemradio"]')].map(item => item.textContent?.includes('代码审查')), [true], 'the base name still finds the localized expert')
})

test('a draft without expert choice (design tasks) omits the expert entry but keeps the other sections', async t => {
  const { catalog } = capabilityFixture()
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: {} }, {
    expertId: '', draft: { changes: [], onChange: () => {} }, onManage: () => {},
  })
  await click(button('composer.actions', view))
  const menu = document.querySelector('.composer-options-menu')!
  assert.doesNotMatch(menu.textContent!, /capabilities.experts.label/)
  for (const section of ['rules', 'skills', 'tools']) assert.ok(button('capabilities.' + section + '.label', menu))
})

test('composer pins the general expert before selected experts and keeps selected connectors first without ownership groups', async t => {
  const catalog = config()
  catalog.expertSummaries = [
    { id: 'team', name: 'Alpha expert', description: 'Team expert', skills: [], scope: 'team' },
    { id: 'mine', name: 'Zulu expert', description: 'My expert', skills: [], scope: 'mine' },
    { id: 'shared', name: 'Middle expert', description: 'Shared expert', skills: [], scope: 'shared', user: { id: 'other', name: 'Owner' } },
  ]
  catalog.server.connectors = ['team', 'mine', 'shared'].map((id, i) => ({ id, runtimeName: id, name: ['Alpha connection', 'Zulu connection', 'Middle connection'][i], scope: id, authorization_mode: 'none', authorization_status: 'not_required', tools: [] }))
  catalog.resourcePreferences.enabled = { 'mcp/server/mine': true }
  const view = await mount(t, ConversationCapabilities, { config: catalog, getConnectorTools: async (id: string) => {
    assert.equal(id, 'mine')
    return [{ name: 'lookup' }]
  } }, { expertId: 'mine', draft: { changes: [], onChange: () => {}, onExpertChange: () => {} }, onManage: () => {} })
  await openCapabilities(view, 'experts')
  let menu = activeSubmenu()!
  const experts = [...menu.querySelectorAll('[role="menuitemradio"]')]
  assert.deepEqual(experts.map(item => item.querySelector('.capability-name')?.textContent), ['home.generalExpert', 'Zulu expert', 'Alpha expert', 'Middle expert'])
  assert.equal(experts[0]!.getAttribute('aria-checked'), 'false')
  assert.equal(experts[1]!.getAttribute('aria-checked'), 'true')
  assert.doesNotMatch(menu.textContent!, /settings.resources.categories/)
  await click(button('capabilities.tools.label', document.querySelector('.composer-options-menu')!))
  menu = activeSubmenu()!
  assert.match(menu.querySelector('.capability-connection')!.textContent!, /Zulu connection/)
  assert.match(menu.querySelector('.capability-connection')!.textContent!, /capabilities.tools.toolCount/)
  assert.equal(menu.querySelectorAll('.capability-connection').length, 3)
  assert.doesNotMatch(menu.textContent!, /settings.resources.categories|capabilities.tools.connectionCount/)
})

test('existing conversation menus omit expert selection while keeping rules, skills and tools', async t => {
  const { catalog, state } = capabilityFixture()
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: { session: state }, loadResources: async () => {} }, {
    sessionId: 'session', expertId: 'reviewer', onManage: () => {},
  })
  await click(button('composer.actions', view))
  const menu = document.querySelector('.composer-options-menu')!
  assert.ok(menu)
  assert.doesNotMatch(menu.textContent!, /capabilities.experts.label|capabilities.experts.newConversation/)
  for (const section of ['rules', 'skills', 'tools']) assert.ok(button('capabilities.' + section + '.label', menu))
})

/**
 * 等菜单把挂在动画帧上的事做完：Base UI 在打开后的下一帧才落焦点、清掉 data-starting-style，
 * 选择器也在下一帧里恢复焦点。jsdom 的帧是 16ms 的定时器，落在哪一步之间全看运气；
 * 不等这一帧就点下一项，焦点会在半路落到已经卸掉的项上，整个菜单随之关闭
 */
async function settlePickerView() {
  await React.act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); await tick() })
}

async function openCapabilities(view: ParentNode, section: string) {
  await click(button('composer.actions', view))
  await click(button('capabilities.' + section + '.label', document.querySelector('.composer-options-menu')!))
  await settlePickerView()
}

function activeSubmenu(): HTMLElement | null {
  return document.querySelector('.capability-submenu[data-open]')
}

test('composer actions preserve attachment and file reference entries', async t => {
  const calls: string[] = []
  const view = await mount(t, ComposerMenu, {}, {
    onAddFiles: () => calls.push('attachment'),
    onMention: (close: () => void) => { calls.push('mention'); close() },
  })

  await click(button('composer.actions', view))
  let menu = document.querySelector('.composer-options-menu')!
  assert.match(menu.textContent!, /composer.addAttachment/)
  assert.match(menu.textContent!, /composer.mention.menuItem/)
  await click(button('composer.addAttachment', menu))
  assert.deepEqual(calls, ['attachment'])

  await click(button('composer.actions', view))
  menu = document.querySelector('.composer-options-menu')!
  await click(button('composer.mention.menuItem', menu))
  assert.deepEqual(calls, ['attachment', 'mention'])
})

test('more actions toggles markdown display without closing the menu', async t => {
  const { usePrefs } = load(resolve(source, 'shared/prefs/store.ts'))
  await React.act(async () => { usePrefs.setState({ renderUserMarkdown: true }) })
  prefWrites.length = 0
  t.after(() => { usePrefs.setState({ renderUserMarkdown: true }) })
  const view = await mount(t, ComposerMenu, {}, { onAddFiles() {}, onMention() {} })
  await click(button('composer.actions', view))
  const item = button('composer.markdown', document.querySelector('.composer-options-menu')!)
  assert.equal(item.getAttribute('aria-checked'), 'true')
  assert.equal(item.getAttribute('title'), 'composer.markdownHint')
  await click(item)
  assert.equal(document.querySelector('.composer-options-menu'), item.parentElement, 'the switch stays in the open menu')
  assert.equal(item.getAttribute('aria-checked'), 'false')
  assert.equal(usePrefs.getState().renderUserMarkdown, false)
  assert.deepEqual(prefWrites, [{ renderUserMarkdown: false }])
})

test('rules menu replaces permissions, keeps required rules automatic and saves the rest per conversation', async t => {
  const { catalog, state } = capabilityFixture()
  catalog.resourceRules = [
    { id: 'rule/server/team', referenceId: 'team', name: 'Team language', content: 'Reply in Chinese.', source: 'team', required: true },
    { id: 'rule/server/optional', referenceId: 'optional', name: 'Team tone', content: 'Stay formal.', source: 'team' },
    { id: 'rule/server/personal', referenceId: 'personal', name: 'My writing style', content: 'Keep answers concise.', source: 'personal' },
  ]
  const calls: unknown[] = []
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: { session: state }, loadResources: async () => {},
    setSessionResourceEnabled: async (id: string, rule: string, enabled: boolean) => {
      calls.push([id, rule, enabled])
      settings.setState({ sessionResources: { session: { ...state, preferences: { ...state.preferences, enabled: { ...state.preferences.enabled, [rule]: enabled } } } } })
    },
  }, { sessionId: 'session', onManage: () => {} })
  await click(button('composer.actions', view))
  const main = document.querySelector('.composer-options-menu')!
  assert.doesNotMatch(main.textContent!, /composer.permissions|composer.addAttachment/)
  await click(button('composer.actions', view))
  await openCapabilities(view, 'rules')
  const menu = activeSubmenu()!
  assert.equal(button('capabilities.rules.label').getAttribute('aria-label'), 'capabilities.rules.label · 1', 'required rules are included')
  assert.match(menu.textContent!, /Team language/)
  assert.match(menu.textContent!, /capabilities.rules.required/)
  assert.doesNotMatch(menu.textContent!, /capabilities.rules.whenApplied|capabilities.rules.team|capabilities.rules.personal/)
  const choices = menu.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 2, 'only the rule the server requires loses its switch')
  assert.deepEqual([...choices].map(choice => [choice.textContent!.includes('Team tone'), choice.getAttribute('aria-checked')]),
    [[false, 'false'], [true, 'false']], 'optional team and personal rules start off and stay switchable')
  await click([...choices].find(item => item.textContent!.includes('Team tone'))! as HTMLElement)
  assert.deepEqual(calls, [['session', 'rule/server/optional', true]])
  assert.equal(button('capabilities.rules.label').getAttribute('aria-label'), 'capabilities.rules.label · 2')
  const remaining = activeSubmenu()!.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal([...remaining].find(item => item.textContent!.includes('Team tone'))!.getAttribute('aria-checked'), 'true')
  await click([...remaining].find(item => item.textContent!.includes('My writing style'))! as HTMLElement)
  assert.deepEqual(calls, [['session', 'rule/server/optional', true], ['session', 'rule/server/personal', true]])
  assert.equal(activeSubmenu()!.querySelectorAll('[role="menuitemcheckbox"]')[0].getAttribute('aria-checked'), 'true', 'the selected personal rule is first without an ownership group')
})

test('team rules carry a new-conversation default switch unless the server requires them', async (t) => {
  const data: any = config()
  data.server.rules = [
    { id: 'must', name: 'Required rule', content: 'Always applies', ownership_type: 'system', required: true },
    { id: 'optional', name: 'Optional rule', content: 'Usually applies', ownership_type: 'system', required: false },
    { id: 'mine', name: 'My rule', content: 'Mine', ownership_type: 'user', user: { id: 'me', name: 'Me' }, required: false },
  ]
  const saved: unknown[] = []
  const view = await mount(t, RulesSection, {
    config: data,
    setResourceEnabled: async (id: string, enabled: boolean) => {
      saved.push([id, enabled])
      const current = settings.getState().config
      settings.setState({ config: { ...current, resourcePreferences: { ...current.resourcePreferences, enabled: { ...current.resourcePreferences.enabled, [id]: enabled } } } })
    },
  })
  assert.deepEqual([...view.querySelectorAll('[role="tab"]')].map(node => node.getAttribute('aria-label')), ['team', 'mine', 'shared'].map(category => 'settings.resources.categories.' + category))
  const row = (name: string) => button(name, view).closest('[data-resource-row]')!
  assert.match(row('Required rule').textContent!, /settings.rules.required/)
  assert.equal(row('Required rule').querySelector('[role="switch"]'), null, 'a required rule has no default to change')
  const toggle = row('Optional rule').querySelector<HTMLElement>('[role="switch"]')!
  assert.match(toggle.getAttribute('aria-label')!, /Optional rule/)
  assert.equal(toggle.getAttribute('aria-checked'), 'false', 'team rules are off by default')
  await click(toggle)
  assert.deepEqual(saved, [['rule/server/optional', true]], 'the switch saves the new-conversation default')
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  await click(button('settings.resources.categories.mine', view))
  const mine = row('My rule').querySelector<HTMLElement>('[role="switch"]')!
  assert.equal(mine.getAttribute('aria-checked'), 'false', 'personal rules stay off until the expert or the user asks for them')
  await click(mine)
  assert.deepEqual(saved, [['rule/server/optional', true], ['rule/server/mine', true]])
  assert.equal(mine.getAttribute('aria-checked'), 'true')
})

test('my rules can be shared while received rules stay read-only', async (t) => {
  const data: any = config()
  data.server.rules = [
    { id: 'mine', name: 'My rule', content: 'Mine', ownership_type: 'user', user: { id: 'me', name: 'Me' } },
    { id: 'received', name: 'Received rule', content: 'Theirs', ownership_type: 'user', user: { id: 'other', name: 'Colleague' } },
  ]
  const reads: unknown[] = []
  const view = await mount(t, RulesSection, {
    config: data,
    getRecipients: async (...args: unknown[]) => { reads.push(args); return { users: [], groups: [] } },
    searchUsers: async () => [],
    shareResource: async () => {},
  })
  await click(button('settings.resources.categories.shared', view))
  assert.ok(button('Received rule', view))
  assert.equal(view.querySelectorAll('[aria-label="settings.resources.actions: Received rule"]').length, 0, 'received rules have no owner actions')
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.resources.sharing.title: My rule'))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.resources.sharing.title: My rule/)
  assert.match(dialog.textContent!, /settings.resources.sharing.ruleHint/, 'the dialog says the recipient decides, and that required is not set here')
  assert.deepEqual(reads, [['rule', 'mine']])
})

const tick = () => new Promise((resolve) => setImmediate(resolve))
async function mount(t: TestContext, Component: React.ComponentType<any>, state: Record<string, unknown> = {}, props: Record<string, unknown> = {}) {
  settings = create(() => ({ config: config(), skillPackages: {}, loading: false, error: null, getSkillTags: async () => ({ tags: [] }), ...state }))
  messages.length = 0
  navigations.length = 0
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await React.act(async () => {
    root.render(React.createElement(Component, props))
    await tick()
  })
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
  })
  return container
}
function button(label: string, parent: ParentNode = document): HTMLButtonElement {
  const result = [...parent.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].find((node) => node.textContent === label || node.getAttribute('aria-label') === label || (node.getAttribute('data-slot') === 'dropdown-menu-sub-trigger' && node.querySelector('span')?.textContent === label))
  assert.ok(result, `Missing button: ${label}`)
  return result as HTMLButtonElement
}
async function click(element: HTMLElement) {
  await React.act(async () => {
    element.click()
    await tick()
  })
}
async function defaultFilter(view: ParentNode, textKey = 'settings.resources') {
  const selector = `[role="switch"][aria-label="${textKey}.onlyDefaults"]`
  if (!document.querySelector(selector)) await click(button('settings.resources.filters', view))
  const control = document.querySelector<HTMLElement>(selector)
  assert.ok(control)
  return control
}
async function type(id: string, value: string) {
  const input = document.getElementById(id) as HTMLInputElement
  assert.ok(input, id)
  const prototype = input.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}
async function submit(times = 1) {
  const form = document.querySelector('form')!
  assert.ok(form)
  await React.act(async () => {
    for (let i = 0; i < times; i++) form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
    await tick()
  })
}

const expertPreview = () => ({ sha256: 'preview-sha', name: 'Imported expert', description: 'Expert instructions', prompt: 'Write clear docs', avatar: 'data:image/png;base64,iVBORw0KGgo=', skills: [{ name: 'Writing skill', description: 'Skill instructions', fileCount: 3 }], rules: [], connectors: [], ignoredFields: ['slug', 'tags', 'avatar'] })

/** 新建向导里选「导入专家 ZIP 包」：先开向导再点选项 */
async function chooseImport(view: HTMLElement) {
  await click(button('settings.experts.create', view))
  await click(document.querySelector<HTMLElement>('[data-resource-create="import"]')!)
}

test('专家新建入口在三个分类都可见，向导仅提供导入和手动创建', async t => {
  const data = config()
  data.experts = [{ id: 'old', name: 'Existing local', description: 'Local description', prompt: 'Local instructions', source: 'user', origin: 'local', scope: 'mine', skill_ids: [], rule_ids: [], connectors: [], builtin_tools: {}, default_model: '' }]
  const view = await mount(t, ExpertsSection, { config: data })
  // 切换分类不隐藏新建入口；它创建的个人专家总是出现在「我创建的」
  for (const category of ['mine', 'team', 'shared']) {
    await click(button('settings.resources.categories.' + category, view))
    assert.ok(button('settings.experts.create', view), category)
  }
  await click(button('settings.resources.categories.mine', view))
  assert.equal([...view.querySelectorAll('button')].some(node => node.textContent === 'settings.experts.import'), false, '导入不再是独立按钮')
  assert.doesNotMatch(view.textContent!, /settings.experts.addLocal/)

  await click(button('settings.experts.create', view))
  let dialog = document.querySelector('[role="dialog"]')!
  for (const key of ['importTitle', 'manualTitle']) assert.match(dialog.textContent!, new RegExp('settings\\.experts\\.' + key), key)
  assert.equal(dialog.querySelector('[data-resource-create="ai"]'), null)
  assert.deepEqual(navigations, [])
  await click(document.querySelector<HTMLElement>('[role="dialog"] [data-resource-create="manual"]')!)
  dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.experts.addTitle/)
  assert.ok(dialog.querySelector('#server-expert-name'), 'manual creation opens the expert form')
  await click(button('settings.common.cancel', dialog))

  // 已有的本机专家仍然打开本机编辑
  await click(button('Existing local', view))
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /settings.experts.editLocal/)
})

test('专家选择取消静默，多选和错误扩展名报错，名称优先于 URI 查询参数', async t => {
  let files: { name: string; uri: string }[] = []
  const selected: string[] = []
  t.mock.method(importHost, 'pickFiles', async (...args: unknown[]) => { assert.equal(args.length, 0); return files })
  const view = await mount(t, ExpertsSection, { discoverExpert: async (path: string) => { selected.push(path); return expertPreview() } })
  await click(button('settings.resources.categories.mine', view))
  const choose = async () => { await click(button('settings.experts.create', view)); await click(document.querySelector<HTMLElement>('[data-resource-create="import"]')!) }
  await choose()
  assert.deepEqual(messages, [])
  assert.equal(document.querySelector('[role="dialog"]'), null)
  files = [{ name: 'a.zip', uri: '/a.zip' }, { name: 'b.zip', uri: '/b.zip' }]
  await choose()
  files = [{ name: 'bad.txt', uri: 'file:///wrong.zip?file=good.zip' }]
  await choose()
  assert.deepEqual(messages, ['settings.experts.importOneZip', 'settings.experts.importOneZip'])
  assert.deepEqual(selected, [])
  files = [{ name: 'Expert.ZIP', uri: 'content://archive?file=Expert.zip' }]
  await choose()
  assert.deepEqual(selected, ['content://archive?file=Expert.zip'])
  await click(button('settings.common.cancel', document.querySelector('[role="dialog"]')!))
  files = [{ name: '', uri: 'file:///expert%2Ezip?download=1#file' }]
  await choose()
  assert.equal(selected.at(-1), files[0].uri)
})

test('专家选择器等待期间只打开一次', async t => {
  let finish!: (files: { name: string; uri: string }[]) => void, picks = 0
  t.mock.method(importHost, 'pickFiles', () => { picks++; return new Promise(resolve => { finish = resolve }) })
  const view = await mount(t, ExpertsSection)
  await click(button('settings.resources.categories.mine', view))
  const chooseImport = () => React.act(async () => {
    button('settings.experts.create', view).click()
    await tick()
    document.querySelector<HTMLElement>('[data-resource-create="import"]')!.click()
    await tick()
  })
  await chooseImport()
  await chooseImport()
  assert.equal(picks, 1)
  await React.act(async () => { finish([]); await tick() })
  await chooseImport()
  assert.equal(picks, 2, '取消后可以再次选择')
})

test('专家解析期间可关闭，解析本身不写入', async t => {
  let resolvePreview!: (value: unknown) => void, imports = 0, closed = 0
  await mount(t, ExpertImportDialog, {
    discoverExpert: () => new Promise(resolve => { resolvePreview = resolve }),
    importExpert: async () => { imports++ },
  }, { path: '/expert.zip', onClose: () => { closed++ } })
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal(button('settings.experts.confirmImport', dialog).disabled, true)
  await click(button('settings.common.cancel', dialog))
  assert.equal(closed, 1)
  await React.act(async () => { resolvePreview(expertPreview()); await tick() })
  assert.equal(imports, 0)
})

test('专家只读预览确认后仅提交一次，等待禁止关闭，不伪造进度，成功显示个人资源', async t => {
  let finish!: (value: unknown) => void, closed = 0
  const writes: unknown[][] = []
  await mount(t, ExpertImportDialog, {
    discoverExpert: async () => expertPreview(),
    importExpert: (...args: unknown[]) => { writes.push(args); return new Promise(resolve => { finish = resolve }) },
  }, { path: '/expert.zip', onClose: () => { closed++ } })
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal(dialog.querySelector('[data-slot="dialog-title"]')!.textContent, 'Imported expert', '专家名就是弹窗标题，与专家信息弹窗一致')
  assert.match(dialog.querySelector('[data-slot="dialog-description"]')!.textContent!, /Expert instructions/, '描述放在标题下')
  assert.match(dialog.textContent!, /Writing skill.*Skill instructions/s)
  // 导入和查看复用阅读页签；预览保持只读，不缩放正文。
  const prompt = dialog.querySelector<HTMLElement>('[data-expert-prompt]')!
  assert.match(prompt.textContent!, /Write clear docs/)
  const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')]
  assert.deepEqual(tabs.map(tab => tab.textContent), ['settings.experts.systemPrompt', 'settings.sections.skills1'])
  assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true')
  await click(tabs[1]!)
  assert.equal(dialog.querySelector('[data-import-skills]')!.closest('[role="tabpanel"]')!.hasAttribute('hidden'), false)
  assert.equal(dialog.querySelector<HTMLImageElement>('img')!.getAttribute('src'), 'data:image/png;base64,iVBORw0KGgo=')
  assert.doesNotMatch(dialog.textContent!, /settings.experts.promptTruncated/, '未被截断时不给提示')
  assert.match(dialog.textContent!, /settings.skills.importFileCount/)
  assert.doesNotMatch(dialog.textContent!, /settings.experts.importNoRules/, '没有规则时不显示规则块')
  assert.equal(dialog.querySelectorAll('[data-import-skills] > li').length, 1)
  assert.doesNotMatch(dialog.textContent!, /settings.experts.importIgnoredHint/, '不再单独提示哪些发布字段不会保留')
  assert.equal(dialog.querySelector('input, textarea'), null)
  assert.equal(writes.length, 0)
  const confirm = button('settings.experts.confirmImport', dialog)
  await React.act(async () => { confirm.click(); confirm.click(); await tick() })
  assert.deepEqual(writes.map(args => args.slice(0, 4)), [['/expert.zip', 'preview-sha', {}, true]])
  assert.equal(dialog.querySelector('progress'), null)
  const report = writes[0]![4] as (value: import('@monkeyai/protocol').ExpertImportProgress) => void
  await React.act(async () => report({ completed: 1, total: 3, stage: 'skill', name: 'bid-fill' }))
  assert.match(dialog.textContent!, /settings.experts.importStage.skill: bid-fill/)
  assert.equal(dialog.querySelector('progress')?.value, 1)
  assert.equal(dialog.querySelector('progress')?.max, 3)
  assert.equal(button('settings.common.cancel', dialog).disabled, true)
  await click(button('settings.common.close', dialog))
  assert.equal(closed, 0)
  await React.act(async () => { finish({ expert: { resource: { name: 'Imported expert' } }, skills: [], rules: [] }); await tick() })
  assert.match(dialog.textContent!, /settings.experts.importCreated: Imported expert/)
  assert.doesNotMatch(dialog.textContent!, /settings.skills.importFileCount/, '完成后直接展示结果，不让长技能预览把结果挤到滚动区域底部')
  assert.equal([...dialog.querySelectorAll('button')].some(node => node.textContent === 'settings.experts.confirmImport'), false)
  await click(button('settings.common.close', dialog))
  assert.equal(closed, 1)
})

test('专家连接器需要逐个明确映射真实 ID，禁止重复并展示规则', async t => {
  const data = config()
  data.server.connectors = [{ id: 'uuid-one', name: 'First connector', slug: 'docs' }, { id: 'uuid-two', name: 'Second connector', slug: 'search' }]
  const writes: unknown[][] = []
  await mount(t, ExpertImportDialog, {
    config: data,
    discoverExpert: async () => ({ ...expertPreview(), connectors: ['docs', 'search'], rules: [{ slug: 'style', name: 'Style rule' }], promptTruncated: true }),
    importExpert: async (...args: unknown[]) => { writes.push(args); return { skills: [], rules: [], error: 'stop' } },
  }, { path: '/expert.zip', onClose: () => {} })
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.experts.promptTruncated/, '预览截断仍明确保留提示')
  const review = button('settings.experts.reviewImportConnections', dialog)
  assert.equal(dialog.querySelector('[role="tab"][aria-selected="true"]')!.textContent, 'settings.experts.systemPrompt')
  await click(review)
  assert.equal(dialog.querySelector('[role="tab"][aria-selected="true"]')!.textContent, 'settings.sections.tools2')
  assert.equal(writes.length, 0, '主按钮先引导完成映射，不猜测 ID 或发起导入')
  assert.match(dialog.querySelector('label[for="expert-import-connector-0"]')!.textContent!, /docs.*settings.experts.importBindTo/, '依赖标识和绑定动作共同标记右侧选择器')
  assert.match(dialog.textContent!, /Style rule/)
  assert.equal(dialog.querySelectorAll('[data-import-rules] li').length, 1)
  const optionsFor = (index: number) => {
    const trigger = dialog.querySelectorAll<HTMLElement>('[role="combobox"]')[index]!
    const popup = document.getElementById(trigger.getAttribute('aria-controls')!)
    assert.ok(popup, '只查询当前选择器控制的弹层，排除退出动画中的旧选项')
    return [...popup.querySelectorAll<HTMLElement>('[role="option"]')]
  }
  const choose = async (index: number, name: string) => {
    await click(dialog.querySelectorAll<HTMLElement>('[role="combobox"]')[index]!)
    const option = optionsFor(index).find(node => node.textContent!.includes(name))!
    await React.act(async () => { option.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); option.click(); await tick() })
  }
  await choose(0, 'First connector')
  assert.equal(button('settings.experts.reviewImportConnections', dialog).disabled, false)
  const firstMapping = dialog.querySelectorAll<HTMLElement>('[role="combobox"]')[0]!
  const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')]
  await click(tabs[0]!)
  assert.equal(firstMapping.closest('[role="tabpanel"]')!.hasAttribute('hidden'), true)
  await click(button('settings.experts.reviewImportConnections', dialog))
  assert.equal(dialog.querySelectorAll('[role="combobox"]')[0], firstMapping, '切换保留映射控件和草稿')
  assert.match(firstMapping.textContent!, /First connector/)
  await click(dialog.querySelectorAll<HTMLElement>('[role="combobox"]')[1]!)
  const duplicate = optionsFor(1).find(node => node.textContent!.includes('First connector'))!
  assert.equal(duplicate.getAttribute('aria-disabled'), 'true')
  const second = optionsFor(1).find(node => node.textContent!.includes('Second connector'))!
  await React.act(async () => { second.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); second.click(); await tick() })
  const confirm = button('settings.experts.confirmImport', dialog)
  assert.equal(confirm.disabled, false)
  await click(confirm)
  assert.deepEqual(writes.map(args => args.slice(0, 4)), [['/expert.zip', 'preview-sha', { docs: 'uuid-one', search: 'uuid-two' }, true]])
})

test('专家部分失败保留已创建列表、错误和未知结果警告，不提供重试', async t => {
  let writes = 0
  await mount(t, ExpertImportDialog, {
    discoverExpert: async () => expertPreview(),
    importExpert: async () => { writes++; return { skills: [{ name: 'Created skill', id: 'skill-id' }], rules: [{ name: 'Created rule', id: 'rule-id' }], error: 'HTTP 500', failedResource: 'expert', outcomeUnknown: true } },
  }, { path: '/expert.zip', onClose: () => {} })
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.experts.confirmImport', dialog))
  const results = dialog.querySelector('[aria-label="settings.experts.importResults"]')!
  assert.match(results.textContent!, /settings.experts.importHttpError.*settings.experts.importUnknown.*Created skill.*Created rule/s)
  assert.doesNotMatch(results.textContent!, /settings.experts.importCreated:/)
  assert.equal(dialog.querySelectorAll('button').length, 2, '只剩关闭按钮，不提供重新导入')
  assert.equal(writes, 1)
})

test('旧预览即使没显示图片也要求 ZIP 头像能力，发送前拒绝不提示结果未知', async t => {
  const writes: unknown[][] = []
  await mount(t, ExpertImportDialog, {
    discoverExpert: async () => ({ ...expertPreview(), avatar: undefined, ignoredFields: ['slug', 'avatar'] }),
    importExpert: async (...args: unknown[]) => { writes.push(args); throw new Error('expert_avatar_runtime_unsupported') },
  }, { path: '/expert.zip', onClose: () => {} })
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.experts.confirmImport', dialog))
  assert.deepEqual(writes.map(args => args.slice(0, 4)), [['/expert.zip', 'preview-sha', {}, true]])
  assert.match(dialog.textContent!, /settings.experts.avatar.runtimeUnsupported/)
  assert.doesNotMatch(dialog.textContent!, /settings.experts.importUnknown/)
})

test('不含头像的 ZIP 不要求头像导入能力', async t => {
  const writes: unknown[][] = []
  await mount(t, ExpertImportDialog, {
    discoverExpert: async () => ({ ...expertPreview(), avatar: undefined, ignoredFields: ['slug'] }),
    importExpert: async (...args: unknown[]) => { writes.push(args); return { skills: [], rules: [] } },
  }, { path: '/expert.zip', onClose: () => {} })
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.experts.confirmImport', dialog))
  assert.deepEqual(writes.map(args => args.slice(0, 4)), [['/expert.zip', 'preview-sha', {}, false]])
})

test('专家传输错误视为结果未知且可关闭', async t => {
  let closed = 0
  await mount(t, ExpertImportDialog, {
    discoverExpert: async () => expertPreview(),
    importExpert: async () => { throw new Error('connection lost') },
  }, { path: '/expert.zip', onClose: () => { closed++ } })
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.experts.confirmImport', dialog))
  assert.match(dialog.textContent!, /settings.experts.importStopped.*settings.experts.importUnknown/s)
  await click(button('settings.common.close', dialog))
  assert.equal(closed, 1)
})

test('专家解析失败不导入且可关闭', async t => {
  let closed = 0
  await mount(t, ExpertImportDialog, { discoverExpert: async () => { throw new Error('invalid archive') } }, { path: '/expert.zip', onClose: () => { closed++ } })
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /invalid archive/)
  assert.equal(button('settings.experts.confirmImport', dialog).disabled, true)
  await click(button('settings.common.close', dialog))
  assert.equal(closed, 1)
})

test('专家解析取消后迟到的响应不重新打开弹窗', async t => {
  let finish!: (value: unknown) => void, writes = 0
  t.mock.method(importHost, 'pickFiles', async () => [{ name: 'expert.zip', uri: '/expert.zip' }])
  const view = await mount(t, ExpertsSection, {
    discoverExpert: () => new Promise(resolve => { finish = resolve }),
    importExpert: async () => { writes++ },
  })
  await click(button('settings.resources.categories.mine', view))
  await chooseImport(view)
  await click(button('settings.common.cancel', document.querySelector('[role="dialog"]')!))
  assert.equal(document.querySelector('[role="dialog"]'), null)
  await React.act(async () => { finish(expertPreview()); await tick() })
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(writes, 0)
})

test('专家选择或预览期间切换账号，旧路径不能被新账号确认', async t => {
  let finishPick!: (value: { name: string; uri: string }[]) => void
  const paths: string[] = []
  t.mock.method(importHost, 'pickFiles', () => new Promise(resolve => { finishPick = resolve }))
  const view = await mount(t, ExpertsSection, { discoverExpert: async (path: string) => { paths.push(path); return expertPreview() } })
  t.after(() => { authState.account.user.id = 'me' })
  await click(button('settings.resources.categories.mine', view))
  await chooseImport(view)
  const switchAccount = async (id: string) => React.act(async () => {
    authState.account.user.id = id
    settings.setState({ config: { ...settings.getState().config } })
    await tick()
  })
  await switchAccount('other')
  await React.act(async () => { finishPick([{ name: 'expert.zip', uri: '/old-account.zip' }]); await tick() })
  assert.deepEqual(paths, [])
  assert.equal(document.querySelector('[role="dialog"]'), null)
  await click(button('settings.resources.categories.mine', view))
  await chooseImport(view)
  await React.act(async () => { finishPick([{ name: 'expert.zip', uri: '/new-account.zip' }]); await tick() })
  assert.ok(document.querySelector('[role="dialog"]'))
  await switchAccount('me')
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('skill creation wizard opens manual editing and previews ZIP imports before confirmation', async (t) => {
  t.mock.method(importHost, 'pickFiles', async () => [{ name: 'first.zip', uri: 'file:///first.zip' }, { name: 'second.zip', uri: 'file:///second.zip' }, { name: 'third.zip', uri: 'file:///third.zip' }])
  const sources = [
    { path: '/first.zip', name: 'first.zip', skillName: 'first', description: 'First instructions', fileCount: 2 },
    { path: '/second.zip', name: 'second.zip', skillName: 'second', description: 'Second instructions', fileCount: 1 },
    { path: '/third.zip', name: 'third.zip', skillName: 'third', description: 'Third instructions', fileCount: 800 },
  ]
  let parsed!: (items: unknown[]) => void, finish!: (results: unknown[]) => void, updateProgress!: (value: unknown) => void
  const discovered: string[][] = [], received: unknown[][] = []
  const container = await mount(t, SkillsSection, {
    discoverSkills: (paths: string[]) => {
      discovered.push(paths)
      return new Promise((resolve) => { parsed = resolve })
    },
    importSkills: (items: unknown[], progress: (value: unknown) => void) => {
      received.push(items)
      updateProgress = progress
      progress({ completed: 0, total: 2, current: 'first', currentPath: '/first.zip', results: [] })
      return new Promise((resolve) => { finish = resolve })
    },
  })
  for (const category of ['team', 'mine', 'shared']) {
    await click(button('settings.skills.categories.' + category, container))
    assert.equal([...container.querySelectorAll('.resource-header-actions button')].filter(node => node.textContent === 'settings.skills.create').length, 1)
    assert.equal([...container.querySelectorAll('button')].some(node => node.textContent === 'settings.skills.import'), false)
  }
  await click(button('settings.skills.create', container))
  assert.equal(document.querySelectorAll('[data-resource-create]').length, 3)
  await click(document.querySelector<HTMLElement>('[data-resource-create="manual"]')!)
  assert.ok(document.getElementById('skill-name'), '手动创建打开原有技能表单')
  assert.equal(document.querySelector('[data-resource-create]'), null, '选定方式后关闭向导')
  await click(button('settings.common.cancel', document.querySelector('[role="dialog"]')!))
  assert.equal(discovered.length, 0, '手动创建不触发导入预览')
  await click(button('settings.skills.create'))
  await click(document.querySelector<HTMLElement>('[data-resource-create="zip"]')!)
  assert.deepEqual(discovered, [['file:///first.zip', 'file:///second.zip', 'file:///third.zip']])
  const dialog = document.querySelector('[role="dialog"]')!
  assert.ok(dialog)
  assert.match(dialog.textContent!, /settings.skills.parsingImport/)
  assert.equal(received.length, 0)
  assert.equal(button('settings.skills.confirmImportAction', dialog).disabled, true)
  await React.act(async () => { parsed(sources); await tick() })
  assert.match(dialog.textContent!, /First instructions/)
  assert.equal(received.length, 0, 'parsing must not upload files')
  const confirm = button('settings.skills.confirmImport', dialog)
  await React.act(async () => { confirm.click(); confirm.click(); await tick() })
  assert.deepEqual(received, [sources])
  assert.ok(dialog.querySelector('[role="progressbar"]'))
  assert.equal(container.querySelector('[role="progressbar"]'), null)
  assert.equal(button('settings.common.cancel', dialog).disabled, true)
  await click(button('settings.common.close', dialog))
  assert.ok(document.querySelector('[role="dialog"]'), 'an active import cannot be dismissed')
  const first = { path: '/first.zip', name: 'first', error: null }
  await React.act(async () => {
    updateProgress({ completed: 1, total: 2, current: 'second', currentPath: '/second.zip', results: [first] })
    await tick()
  })
  assert.equal(dialog.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'), '1')
  await React.act(async () => {
    finish([first, { path: '/second.zip', name: 'second', error: 'HTTP 409: duplicate' }, { path: '/third.zip', name: 'third', error: 'skill_package_rejected' }])
    await tick()
  })
  const results = dialog.querySelector('[aria-label="settings.skills.importResults"]')!
  assert.match(results.textContent!, /first.*settings.skills.importedLabel/)
  assert.match(results.textContent!, /second.*settings.skills.importConflict.*settings.skills.importFailedLabel/)
  // 服务端拒绝包只带原因码：弹窗翻成固定提示，不透传服务端正文
  assert.match(results.textContent!, /third.*settings.skills.importRejected.*settings.skills.importFailedLabel/)
  assert.equal(container.querySelector('[aria-label="settings.skills.importResults"]'), null)
  await click(button('settings.skills.importDone', dialog))
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('folder selection only parses sources and cancelling the preview uploads nothing', async (t) => {
  let selected = ['/collection', '/standalone'], uploads = 0
  t.mock.method(importHost, 'pickFolders', async () => selected)
  const received: string[][] = []
  await mount(t, SkillsSection, {
    discoverSkills: async (paths: string[]) => { received.push(paths); return [{ path: '/collection/skill', name: 'skill', skillName: 'skill' }] },
    importSkills: async () => { uploads++; return [] },
  })
  await click(button('settings.skills.categories.mine'))
  const choose = async () => {
    await click(button('settings.skills.create'))
    await click(document.querySelector<HTMLElement>('[data-resource-create="folder"]')!)
  }
  await choose()
  assert.deepEqual(received, [['/collection', '/standalone']])
  await click(button('settings.common.cancel', document.querySelector('[role="dialog"]')!))
  assert.equal(uploads, 0)
  assert.equal(document.querySelector('[role="dialog"]'), null)
  selected = []
  await choose()
  assert.equal(received.length, 1)
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('import preview excludes invalid and existing personal skills, and only confirmed checkboxes are imported', async (t) => {
  const data = config()
  data.server.skills = [
    { id: 'mine', name: 'domain-modeling', ownership_type: 'user', user: { id: 'me', name: 'Owner' } },
    { id: 'team', name: 'team-name', ownership_type: 'system' },
  ]
  const sources = [
    { path: '/existing', name: 'existing', skillName: 'DOMAIN-MODELING' },
    { path: '/invalid', name: 'invalid', error: 'skill_import_invalid_manifest' },
    { path: '/team', name: 'team', skillName: 'team-name' },
    { path: '/other', name: 'other', skillName: 'other' },
  ]
  const received: unknown[][] = []
  await mount(t, SkillImportDialog, {
    config: data,
    discoverSkills: async () => sources,
    importSkills: async (items: any[]) => { received.push(items); return items.map((item) => ({ ...item, error: null })) },
  }, { paths: ['/collection'], onClose: () => {} })
  const dialog = document.querySelector('[role="dialog"]')!
  const checkbox = (name: string) => {
    const element = [...dialog.querySelectorAll('[role="checkbox"]')].find((node) => node.getAttribute('aria-label') === 'settings.skills.selectImport: ' + name)
    assert.ok(element, 'Missing checkbox: ' + name)
    return element as HTMLElement
  }
  assert.equal(checkbox('DOMAIN-MODELING').getAttribute('aria-disabled'), 'true')
  assert.equal(checkbox('invalid').getAttribute('aria-disabled'), 'true')
  assert.equal(checkbox('team-name').getAttribute('aria-checked'), 'true')
  assert.match(dialog.textContent!, /settings.skills.importExistsHint/)
  assert.match(dialog.textContent!, /settings.skills.invalidImportManifest/)
  await click(checkbox('other'))
  assert.equal(received.length, 0)
  await click(button('settings.skills.confirmImport', dialog))
  assert.deepEqual(received, [[sources[2]]])
})

test('same-name packages require selecting only one before confirming import', async (t) => {
  const sources = [{ path: '/one.zip', name: 'one.zip', skillName: 'same' }, { path: '/two.zip', name: 'two.zip', skillName: 'same' }]
  const received: unknown[][] = []
  await mount(t, SkillImportDialog, {
    discoverSkills: async () => sources,
    importSkills: async (items: any[]) => { received.push(items); return items.map((item) => ({ ...item, error: null })) },
  }, { paths: ['/one.zip', '/two.zip'], onClose: () => {} })
  const dialog = document.querySelector('[role="dialog"]')!
  const checkboxes = [...dialog.querySelectorAll('[role="checkbox"][aria-label="settings.skills.selectImport: same"]')] as HTMLElement[]
  assert.equal(checkboxes[0].getAttribute('aria-checked'), 'true')
  assert.equal(checkboxes[1].getAttribute('aria-checked'), 'false')
  await click(checkboxes[1])
  assert.equal(button('settings.skills.confirmImport', dialog).disabled, true)
  assert.match(dialog.querySelector('[role="alert"]')!.textContent!, /settings.skills.duplicateImportNames/)
  await click(checkboxes[0])
  await click(button('settings.skills.confirmImport', dialog))
  assert.deepEqual(received, [[sources[1]]])
})

test('connector sharing supports adding and revoking users while received connectors only expose their own authentication', async (t) => {
  const data = config()
  data.server.connectors = [
    { id: 'mine-connector', name: 'My connector', ownership_type: 'user', user: { id: 'me', name: 'Owner' } },
    { id: 'received-connector', name: 'Received connector', ownership_type: 'user', user: { id: 'other', name: 'Owner' } },
  ].map((item) => ({ ...item, runtimeName: item.id, authorization_mode: 'independent', authorization_method: 'http_header', capabilities: ['catalog', 'invoke'], credentials: [] }))
  const alice = { id: 'alice', name: 'Alice', email: 'alice@example.test' }
  const bob = { id: 'bob', name: 'Bob', email: 'bob@example.test' }
  const reads: unknown[] = [], writes: unknown[] = [], credentials: unknown[] = []
  await mount(t, ToolsSection, {
    config: data,
    getRecipients: async (...args: unknown[]) => { reads.push(args); return { users: [alice], groups: [] } },
    searchUsers: async () => [bob],
    shareResource: async (kind: string, id: string, ids: string[], remove = false) => { writes.push([kind, id, ids, remove]) },
    listCredentials: async () => [],
    refreshConnectors: async () => {},
    createCredential: async (...args: unknown[]) => { credentials.push(args) },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.resources.sharing.title: My connector'))
  assert.deepEqual(reads, [['connector', 'mine-connector']])
  let dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.resources.sharing.connectorHint/)
  assert.match(dialog.textContent!, /alice@example.test/)
  await click(button('settings.resources.sharing.revoke', dialog))
  await type('resource-share-search', 'Bob')
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); await tick() })
  const bobCheckbox = dialog.querySelector('[role="checkbox"][aria-label="Bob (bob@example.test)"]') as HTMLElement
  assert.ok(bobCheckbox)
  await click(bobCheckbox)
  await click(button('settings.resources.sharing.shareSelected', dialog))
  assert.deepEqual(writes, [['connector', 'mine-connector', { user_ids: ['alice'] }, true], ['connector', 'mine-connector', { user_ids: ['bob'] }, false]])
  await click(button('settings.resources.sharing.close', dialog))
  await click(button('settings.resources.categories.shared'))
  assert.equal(document.querySelector('[aria-label="settings.resources.sharing.title: Received connector"]'), null, 'received connectors cannot be shared again')
  await click(button('settings.resources.actions: Received connector'))
  const menu = document.querySelector('[role="menu"]')!
  assert.ok(menu)
  assert.doesNotMatch(menu.textContent!, /settings.resources.sharing.action|settings.common.edit|settings.common.remove/)
  await click([...menu.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.credentials.manage') as HTMLElement)
  dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.credentials.add', dialog))
  await type('credential-name', 'Work')
  assert.equal((document.getElementById('credential-value-0') as HTMLInputElement).value, '')
  await type('credential-value-0', 'recipient-credential')
  await submit()
  assert.deepEqual(credentials, [['received-connector', { name: 'Work', http_headers: { Authorization: 'recipient-credential' } }]])
})

test('server experts expose sharing only to their owner and explain unavailable dependencies to recipients', async (t) => {
  const data = config()
  data.server.experts = [
    { id: 'mine-expert', name: 'My server expert', ownership_type: 'user', user: { id: 'me', name: 'Owner' }, available: true, issues: [] },
    { id: 'received-expert', name: 'Received expert', ownership_type: 'user', user: { id: 'other', name: 'Owner' }, available: false, issues: [{ code: 'skill_disabled', blocking: true }] },
    { id: 'team-expert', name: 'Team expert', ownership_type: 'system', available: true, issues: [] },
  ].map((item) => ({ ...item, description: 'Expert description', prompt: 'Expert instructions', skills: [], default_model_id: '' }))
  const reads: unknown[] = [], writes: unknown[] = []
  await mount(t, ExpertsSection, {
    config: data,
    getRecipients: async (...args: unknown[]) => { reads.push(args); return { users: [{ id: 'recipient', name: 'Recipient', email: 'recipient@example.test' }], groups: [] } },
    shareResource: async (...args: unknown[]) => { writes.push(args) },
    getResource: async () => { throw new Error('Read-only expert details must not use the owner-only endpoint') },
    getExpertDetails: async (id: string) => ({ expert_id: id, prompt: 'Expert instructions', version: 'v1', available: false, rules: [], skills: [], connectors: [], issues: [{ code: 'skill_disabled', blocking: true }] }),
  })
  assert.equal(document.querySelector('[aria-label="settings.resources.actions: Received expert"]'), null)
  assert.equal(document.querySelector('[aria-label="settings.resources.actions: Team expert"]'), null)
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.resources.sharing.title: My server expert'))
  assert.deepEqual(reads, [['expert', 'mine-expert']])
  let dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.resources.sharing.expertHint/)
  await click(button('settings.resources.sharing.revoke', dialog))
  assert.deepEqual(writes, [['expert', 'mine-expert', { user_ids: ['recipient'] }, true]])
  await click(button('settings.resources.sharing.close', dialog))
  await click(button('settings.resources.categories.shared'))
  assert.equal(document.querySelector('[aria-label="settings.resources.actions: Received expert"]'), null)
  await click(button('Received expert'))
  dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /Expert instructions/)
  assert.match(dialog.textContent!, /settings.experts.detailIssues.skill_disabled/)
})

test('expert details fetch the public manifest on open and show instructions and dependencies without preparing skills', async t => {
  const data = config()
  data.server.experts = [{ id: 'team-expert', name: 'Reviewer', description: 'Review projects', ownership_type: 'system', user: { id: 'author', name: 'Author' }, version: 'v1', available: true, prompt: '', skills: [], issues: [], default_model_id: '' }]
  let finish!: (value: unknown) => void
  const reads: string[] = []
  const view = await mount(t, ExpertsSection, {
    config: data,
    getExpertDetails: (id: string) => { reads.push(id); return new Promise(resolve => { finish = resolve }) },
    getResource: () => assert.fail('Preview must not read owner-only editing data'),
    prepareSkill: () => assert.fail('Preview must not download packages'),
    setResourceEnabled: () => assert.fail('Preview must not change defaults'),
  })
  assert.deepEqual(reads, [], 'browsing the catalog does not load every expert manifest')
  await click(button('Reviewer', view))
  let dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.common.loading/)
  assert.doesNotMatch(dialog.textContent!, /settings.experts.followDefault|settings.experts.noLinkedSkills/)
  await React.act(async () => {
    finish({ expert_id: 'team-expert', name: 'Reviewer', prompt: '# Read the project before making changes', version: 'v1', available: true,
      rules: [{ id: 'rule', name: 'Review policy', content: 'Explain every finding.', required: true }],
      skills: [{ id: 'skill', name: 'Code review', description: 'Check correctness and maintainability' }],
      connectors: [{ id: 'connection', name: 'Repository service', required: true, tool_allowlist: ['read_files'], tool_denylist: ['delete_files'] }], issues: [] })
    await tick()
  })
  assert.deepEqual(reads, ['team-expert'])
  assert.match(dialog.textContent!, /Read the project before making changes/)
  assert.match(dialog.textContent!, /Code review.*Check correctness and maintainability/)
  assert.match(dialog.textContent!, /Repository service/)
  assert.doesNotMatch(dialog.textContent!, /read_files|delete_files/, 'connector cells only carry the icon and name')
  assert.doesNotMatch(dialog.textContent!, /settings.experts.defaultModel|settings.experts.followDefault/, 'an omitted model field is not falsely presented as the default model')
  // 规则正文来自可见清单，不额外读取所有者的编辑接口
  assert.match(dialog.textContent!, /Review policy/)
  assert.match(dialog.textContent!, /Explain every finding/)
  await click(button('settings.common.close', dialog))
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('expert info shows localized content and preserves resource panels when switching tabs', async (t) => {
  const data = config()
  data.server.experts = [{ id: 'team-expert', name: 'Designer', description: 'Design work', description_i18n: { 'zh-CN': '设计工作' }, ownership_type: 'system', version: 'v1', available: true, prompt: '', skills: [], issues: [], default_model_id: '' }]
  await mount(t, ExpertsSection, {
    config: data,
    getExpertDetails: async () => ({ expert_id: 'team-expert', prompt: '# Long instructions', version: 'v1', default_model_id: null, available: true, issues: [],
      rules: [],
      skills: [{ id: 's1', name: 'Alpha skill', description: 'First line\nSecond line\nThird line' }, { id: 's2', name: 'Beta skill', description: '' }],
      connectors: [{ id: 'c1', name: 'Docs', required: true, tool_allowlist: [], tool_denylist: [] }, { id: 'c2', name: 'Chat', required: false, tool_allowlist: [], tool_denylist: [] }] }),
  })
  await click(button('Designer'))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /设计工作/, 'the description follows the interface language')
  assert.doesNotMatch(dialog.textContent!, /settings.experts.defaultModel|settings.experts.followDefault/, 'a null model adds no redundant metadata')
  const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')]
  assert.deepEqual(tabs.map(tab => tab.textContent), ['settings.experts.systemPrompt', 'settings.sections.skills2', 'settings.sections.tools2'], 'instructions come first and empty resource categories are omitted')
  const skills = dialog.querySelector<HTMLElement>('[data-expert-skills]')!
  assert.equal(skills.querySelectorAll(':scope > li').length, 2)
  assert.match(skills.querySelector('li')!.textContent!, /Alpha skill.*First line/)
  assert.match(skills.textContent!, /Third line/, 'resource descriptions remain readable in full')
  const prompt = dialog.querySelector<HTMLElement>('[data-expert-prompt]')!
  const promptPanel = prompt.closest<HTMLElement>('[role="tabpanel"]')!
  promptPanel.scrollTop = 90
  await click(tabs[1]!)
  const skillsPanel = skills.closest<HTMLElement>('[role="tabpanel"]')!
  skillsPanel.scrollTop = 40
  await click(tabs[2]!)
  assert.equal(skills.closest('[role="tabpanel"]')!.hasAttribute('hidden'), true)
  const connectors = dialog.querySelector<HTMLElement>('[data-expert-connectors]')!
  assert.equal(connectors.closest('[role="tabpanel"]')!.hasAttribute('hidden'), false)
  assert.equal(connectors.querySelectorAll(':scope > li').length, 2)
  assert.match(connectors.querySelector('li')!.textContent!, /Docs.*settings.experts.requiredConnection/)
  assert.doesNotMatch(connectors.querySelectorAll('li')[1]!.textContent!, /settings.experts.requiredConnection/)
  await click(tabs[1]!)
  assert.equal(dialog.querySelector('[data-expert-skills]'), skills, 'switching retains the list and its scroll position')
  assert.equal(skillsPanel.scrollTop, 40)
  await click(tabs[0]!)
  assert.equal(promptPanel.scrollTop, 90)
  assert.equal(dialog.querySelector('[data-expert-prompt]'), prompt, 'reading the role is independent of resource selection')
  assert.equal(prompt.textContent, '# Long instructions')
  assert.equal(dialog.querySelector('[role="checkbox"]'), null, 'preview does not expose editing controls')
})

test('a rules-only expert starts with instructions and exposes its rule content with an unavailable model', async t => {
  const data = config()
  data.server.experts = [{ id: 'rules-only', name: 'Reviewer', description: '', ownership_type: 'system', version: 'v1', available: true, prompt: '', skills: [], issues: [] }]
  await mount(t, ExpertsSection, {
    config: data,
    getExpertDetails: async () => ({ expert_id: 'rules-only', prompt: 'Review carefully', version: 'v1', available: true, default_model_id: 'missing-model',
      rules: [{ id: 'rule', name: 'Review policy', content: 'Review the diff and record the evidence.', required: true }], skills: [], connectors: [], issues: [] }),
  })
  await click(button('Reviewer'))
  const dialog = document.querySelector('[role="dialog"]')!
  const tabs = [...dialog.querySelectorAll<HTMLElement>('[role="tab"]')]
  assert.deepEqual(tabs.map(tab => tab.textContent), ['settings.experts.systemPrompt', 'settings.sections.rules1'])
  assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true')
  await click(tabs[1]!)
  assert.match(dialog.querySelector('[data-expert-rules]')!.textContent!, /Review policy.*settings.rules.required/)
  assert.match(dialog.textContent!, /settings.experts.defaultModel.*settings.experts.unavailableDependency/)
  assert.match(dialog.querySelector('[role=tabpanel]:not([hidden])')!.textContent!, /Review the diff and record the evidence/)
})

test('expert previews explain when the running local service does not have the new method', async t => {
  const data = config()
  data.server.experts = [{ id: 'expert', name: 'Reviewer', description: '', ownership_type: 'system', version: 'v1', available: true, prompt: '', skills: [], issues: [] }]
  const view = await mount(t, ExpertsSection, { config: data, getExpertDetails: async () => { throw { code: -32601, message: 'Method not found' } } })
  await click(button('Reviewer', view))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.querySelector('[role="alert"]')!.textContent!, /settings.experts.detailsRuntimeOutdated/)
  assert.doesNotMatch(dialog.textContent!, /settings.experts.detailsUnavailable|settings.resources.reload/)
  await click(button('settings.common.close', dialog))
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('expert detail errors can be retried and dismissed responses cannot replace a later preview', async t => {
  const data = config()
  data.server.experts = ['First', 'Second'].map(name => ({ id: name, name, description: '', ownership_type: 'system', version: 'v1', available: true, prompt: '', skills: [], issues: [] }))
  const result = (id: string) => ({ expert_id: id, prompt: id + ' instructions', version: 'v1', available: true, rules: [], skills: [], connectors: [], issues: [] })
  let reads = 0, finish!: (value: unknown) => void
  const view = await mount(t, ExpertsSection, { config: data, getExpertDetails: (id: string) => {
    if (++reads === 1) return Promise.reject(new Error('GET https://server.invalid/api/v1/experts/First/manifest: HTTP 503'))
    if (reads === 2) return new Promise(resolve => { finish = resolve })
    return Promise.resolve(result(id))
  } })
  await click(button('First', view))
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.experts.detailsUnavailable/)
  assert.doesNotMatch(document.querySelector('[role="dialog"]')!.textContent!, /server.invalid|HTTP 503/)
  await click(button('settings.resources.reload'))
  assert.equal(reads, 2)
  await click(button('settings.common.close'))
  await click(button('Second', view))
  await React.act(async () => { finish(result('First')); await tick() })
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /Second instructions/)
  assert.doesNotMatch(dialog.textContent!, /First instructions/)
  assert.equal(dialog.querySelector('[role="tablist"]'), null, 'an expert without resources leaves the reading area on its own')
  assert.doesNotMatch(dialog.textContent!, /settings.experts.noLinkedRules|settings.experts.noLinkedSkills|settings.experts.noLinkedTools/)
})

test('creating a server expert saves selected dependencies by ID and uses the server creation endpoint', async (t) => {
  const data = config()
  data.server.rules = [{ id: 'rule-id', name: 'Rule', ownership_type: 'user', user: { id: 'me', name: 'Owner' } }]
  data.server.skills = [{ id: 'skill-id', name: 'Skill', ownership_type: 'system' }]
  data.server.connectors = [{ id: 'connector-id', name: 'Connection', authorization_mode: 'none', authorization_status: 'not_required' }]
  const saved: unknown[] = []
  await mount(t, ExpertsSection, { config: data, saveResource: async (...args: unknown[]) => { saved.push(args); return {} } })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.experts.create'))
  await click(document.querySelector<HTMLElement>('[data-resource-create="manual"]')!)
  assert.equal(document.getElementById('server-expert-model'), null, 'creating an expert leaves model selection to the task')
  await type('server-expert-name', 'Reviewer')
  await type('server-expert-prompt', 'Review the project')
  for (const [tab, id] of [['rules', 'expert-rule-rule-id'], ['skills', 'expert-skill-skill-id'], ['tools', 'expert-connector-connector-id']]) {
    await click(button('settings.sections.' + tab))
    const search = document.querySelector('[role="tabpanel"]:not([hidden]) input[type="search"]')!
    for (const isComposing of [false, true]) {
      const enter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing })
      await React.act(async () => { search.dispatchEvent(enter); await tick() })
      assert.equal(enter.defaultPrevented, !isComposing, '搜索回车不提交表单，也不拦截输入法确认')
    }
    assert.deepEqual(saved, [], '搜索不能提前保存专家')
    const checkbox = document.getElementById(id)
    assert.ok(checkbox, id)
    await click(checkbox)
  }
  await submit()
  assert.deepEqual(saved, [['expert', {
    name: 'Reviewer', description: '', prompt: 'Review the project', default_model_id: null,
    rule_ids: ['rule-id'], skill_ids: ['skill-id'], connectors: [{ connector_id: 'connector-id', required: true }],
  }, undefined, undefined]])
})

test('expert dependency lists filter by ID, display name and any language of name or description', async (t) => {
  const data = config()
  const base = { ownership_type: 'system', required: false, version: null, updated_at: '' }
  data.server.rules = [
    { ...base, id: 'rule-release', name: 'Release', description: 'Describe releases', content: '', name_i18n: { 'en-US': 'Release notes rule' }, description_i18n: { 'en-US': 'Mentions the changelog' } },
    { ...base, id: 'rule-style', name: 'Style', description: 'Writing style', content: '' },
  ]
  data.server.skills = [
    { ...base, id: 'skill-deploy', resourceId: 'skill/deploy', name: 'Deployment', description: 'Ship it', ready: true, tags: [], command_name: 'deploy' },
    { ...base, id: 'skill-review', resourceId: 'skill/review', name: 'Review', description: 'Check work', ready: true, tags: [], command_name: 'review' },
  ]
  data.server.connectors = [
    { id: 'connector-docs', name: 'Docs', description: 'Read documents', authorization_mode: 'none', capabilities: [] },
    { id: 'connector-chat', name: 'Chat', description: 'Team chat', authorization_mode: 'none', capabilities: [] },
  ]
  await mount(t, ServerExpertDialog, { config: data }, { id: null, onClose: () => {} })
  const panel = () => document.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  const search = () => panel().querySelector<HTMLInputElement>('[role="search"] input')!
  const visible = (prefix: string) => [...panel().querySelectorAll<HTMLInputElement>(`input[id^="${prefix}"]`)].map(node => node.id)
  const switchTo = async (label: string) => {
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(node => node.textContent!.startsWith('settings.sections.' + label))!
    await click(tab)
  }
  await switchTo('rules')
  const rules = search().id
  await type(rules, 'changelog')
  assert.deepEqual(visible('expert-rule-'), ['expert-rule-rule-release'], 'description_i18n matches')
  assert.equal(panel().querySelector('[data-list-find-count]')!.textContent, '1/2')
  await type(rules, 'Release notes')
  assert.deepEqual(visible('expert-rule-'), ['expert-rule-rule-release'], 'name_i18n matches')
  await type(rules, 'rule-style')
  assert.deepEqual(visible('expert-rule-'), ['expert-rule-rule-style'], 'stable ID matches')
  await type(rules, 'zzz')
  assert.deepEqual(visible('expert-rule-'), [], 'a miss hides every row')
  assert.match(panel().textContent!, /settings.experts.findNoMatches/)
  await type(rules, 'rule-style')
  await click(document.getElementById('expert-rule-rule-style') as HTMLElement)
  assert.deepEqual(visible('expert-rule-'), ['expert-rule-rule-style'], 'selecting preserves the filter')
  assert.equal(document.querySelector('[role="tab"][aria-selected="true"]')!.textContent, 'settings.sections.rules1', 'selected count remains on the tab')

  await switchTo('skills')
  assert.equal(document.getElementById(rules)!.closest('[role="tabpanel"]')!.hasAttribute('hidden'), true, 'inactive search and controls are hidden')
  await type(search().id, 'deploy')
  assert.deepEqual(visible('expert-skill-'), ['expert-skill-skill-deploy'], 'command name matches')
  await switchTo('rules')
  assert.equal(search().value, 'rule-style', 'switching keeps the query')
  assert.equal(panel().querySelectorAll('[role="checkbox"][aria-checked="true"]').length, 1, 'switching keeps the selection')
  await type(search().id, '')
  assert.deepEqual(visible('expert-rule-'), ['expert-rule-rule-release', 'expert-rule-rule-style'], 'clearing restores every row')
  assert.equal(panel().querySelector('[data-list-find-count]'), null)
  await switchTo('skills')
  assert.equal(search().value, 'deploy', 'each tab keeps its own query')
  await switchTo('tools')
  await type(search().id, 'team chat')
  assert.deepEqual(visible('expert-connector-'), ['expert-connector-connector-chat'], 'connector description matches')
  await click(document.getElementById('expert-connector-connector-chat') as HTMLElement)
  const details = panel().querySelector('details')!
  details.open = true
  const toolNames = details.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!
  toolNames.id = 'test-expert-tools'
  await type(toolNames.id, 'read, ')
  await switchTo('skills')
  await switchTo('tools')
  assert.equal(toolNames.value, 'read, ', 'switching preserves unfinished tool-name input')
  assert.equal(details.open, true, 'switching keeps advanced options expanded')

})

test('a translated skill or connector name keeps its original identifier in the dependency lists', async (t) => {
  const data = config()
  const base = { ownership_type: 'system', required: false, version: null, updated_at: '' }
  data.server.skills = [
    { ...base, id: 'skill-design', resourceId: 'skill/design', name: 'design-generation', command_name: 'design-generation', name_i18n: { 'zh-CN': '界面设计整理与交接' }, description: '', ready: true, tags: [] },
    // 没有 name_i18n 就不补括号，避免出现「plain-skill (plain-skill)」
    { ...base, id: 'skill-plain', resourceId: 'skill/plain', name: 'plain-skill', command_name: 'plain-skill', description: '', ready: true, tags: [] },
  ]
  data.server.connectors = [
    { id: 'c-docs', name: 'Docs', slug: 'docs', name_i18n: { 'zh-CN': '文档' }, description: '', authorization_mode: 'none', capabilities: [] },
    // 有翻译但没有 slug：只显示名称
    { id: 'c-chat', name: 'Chat', name_i18n: { 'zh-CN': '聊天' }, description: '', authorization_mode: 'none', capabilities: [] },
  ]
  await mount(t, ServerExpertDialog, { config: data }, { id: null, onClose: () => {} })
  const text = document.querySelector('[role="dialog"]')!.textContent!
  assert.equal(document.querySelector('[role="checkbox"][aria-label^="界面设计整理与交接"]')!.getAttribute('aria-label'), '界面设计整理与交接 (design-generation) · settings.resources.categories.team')
  assert.match(text, /design-generation · settings\.resources\.categories\.team/)
  assert.doesNotMatch(text, /plain-skill \(plain-skill\)/)
  assert.match(text, /文档 \(docs\)/)
  assert.match(text, /聊天/)
  assert.doesNotMatch(text, /聊天 \(/)
})

test('editing a server expert preserves unchanged unavailable dependencies and connector filters', async (t) => {
  const resource = {
    id: 'expert-id', name: 'Original', description: 'Description', prompt: 'Instructions', default_model_id: 'unavailable-model',
    rule_ids: ['unavailable-rule'], skill_ids: ['unavailable-skill'],
    connectors: [{ connector_id: 'unavailable-connector', required: false, tool_allowlist: ['read'], tool_denylist: ['delete'] }],
  }
  const saved: unknown[] = []
  await mount(t, ServerExpertDialog, {
    getResource: async (kind: string, id: string) => { assert.equal(kind, 'expert'); assert.equal(id, 'expert-id'); return { resource, etag: '"7"' } },
    saveResource: async (...args: unknown[]) => { saved.push(args); return {} },
  }, { id: 'expert-id', onClose: () => {} })
  assert.equal(document.querySelectorAll('[role="checkbox"][aria-checked="true"]').length, 3)
  assert.ok(document.getElementById('server-expert-model'), 'editing keeps the existing model preference available')
  await type('server-expert-name', 'Renamed')
  await submit()
  assert.deepEqual(saved, [['expert', { name: 'Renamed' }, 'expert-id', '"7"']])
})

test('connector detail load errors are distinct from save conflicts and reload restores editable fields', async (t) => {
  let reads = 0
  const writes: unknown[][] = []
  const resource = { id: 'connection', name: 'My connection', url: 'https://mcp.example.test', description: 'Saved description', authorization_mode: 'none', skip_tls_verify: true }
  await mount(t, ConnectorDialog, {
    getResource: async () => {
      if (++reads === 1) throw { data: { details: 'resource_revision_unavailable' } }
      return { resource, etag: '"1"' }
    },
    saveResource: async (...args: unknown[]) => {
      writes.push(args)
      return { resource: { ...resource, skip_tls_verify: writes.length === 1 }, etag: '"' + (writes.length + 1) + '"' }
    },
  }, { id: resource.id, onClose: () => {} })
  const error = document.querySelector('[role="alert"]')!
  assert.match(error.textContent!, /settings.resources.versionUnavailable/)
  assert.doesNotMatch(error.textContent!, /settings.resources.changed/)
  assert.equal(button('settings.common.save').disabled, true)
  await click(button('settings.resources.reload'))
  assert.equal(reads, 2)
  assert.equal((document.getElementById('connector-name') as HTMLInputElement).value, resource.name)
  assert.equal((document.getElementById('connector-url') as HTMLInputElement).value, resource.url)
  const tls = document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]')!
  assert.equal(tls.getAttribute('aria-checked'), 'true')
  await click(tls)
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.equal(button('settings.common.save').disabled, false)
  await type('connector-name', 'Renamed')
  await submit()
  const input = { name: 'Renamed', description: resource.description, url: resource.url, skip_tls_verify: false, authorization_mode: 'none', authorization_method: null }
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.tools.tlsSettingUnconfirmed/)
  await submit()
  assert.deepEqual(writes.map(args => args.slice(0, 4)), [['connector', input, resource.id, '"1"'], ['connector', input, resource.id, '"2"']])
  assert.equal(document.querySelector('[role="alert"]'), null)
})

async function chooseConnectorOption(id: string, label: string) {
  await click(document.getElementById(id)!)
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === label)
  assert.ok(option, label)
  await React.act(async () => { option.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); option.click(); await tick() })
}

test('connector submission focuses the first active field across OAuth and header authentication', async t => {
  const writes: UserConnectorInput[] = []
  await mount(t, ConnectorDialog, {
    saveResource: async (_kind: string, input: UserConnectorInput) => { writes.push(input); return { resource: { id: 'new-id' }, etag: '"1"' } },
  }, { id: null, onClose: () => {} })
  const save = button('settings.common.save')
  assert.equal(save.disabled, false)
  assert.equal(document.getElementById('connector-name-error'), null)
  await click(save)
  assert.equal(document.activeElement?.id, 'connector-name')
  await type('connector-name', 'Calendar')
  await type('connector-url', 'https:///host')
  await click(save)
  assert.equal(document.activeElement?.id, 'connector-url')
  await type('connector-url', 'https://calendar.invalid/mcp')
  await chooseConnectorOption('connector-auth', 'OAuth')
  await click(save)
  assert.equal(document.activeElement?.id, 'connector-authorize')
  await type('connector-authorize', 'https://calendar.invalid/oauth/authorize')
  await submit()
  assert.equal(document.activeElement?.id, 'connector-token')
  await type('connector-token', 'https://calendar.invalid/oauth/token')
  await submit()
  assert.equal(document.activeElement?.id, 'connector-client')
  assert.equal(writes.length, 0)
  await chooseConnectorOption('connector-auth', 'settings.tools.headerAuth')
  await type('connector-header-0', 'Content-Type')
  await click(save)
  assert.equal(document.activeElement?.id, 'connector-header-0')
  assert.match(document.getElementById('connector-header-0-error')!.textContent!, /headerKeyReserved/)
  await click(button('settings.credentials.removeHeader'))
  await submit()
  assert.equal(writes.length, 1, 'an inline credential is optional after all rows are removed')
  assert.equal(writes[0].authorization_method, 'http_header')
  assert.equal(writes[0].oauth_config, undefined)
})

test('a new header-auth connector takes its first credential inline and a retry only fills in what failed', async (t) => {
  const writes: unknown[][] = [], credentials: unknown[][] = []
  let refreshes = 0
  let failCredential = true
  await mount(t, ConnectorDialog, {
    refreshConnectors: async () => { refreshes++ },
    saveResource: async (...args: unknown[]) => {
      writes.push(args)
      return { resource: { id: 'new-id', ...(writes.length > 1 && { skip_tls_verify: true }) }, etag: '"' + writes.length + '"' }
    },
    createCredential: async (...args: unknown[]) => {
      credentials.push(args)
      if (failCredential) { failCredential = false; throw new Error('credential failed') }
      return {}
    },
  }, { id: null, onClose: () => {} })
  assert.equal(document.getElementById('connector-header-0'), null, 'no credential rows before choosing header auth')
  await type('connector-name', 'Docs')
  await type('connector-url', 'https://mcp.example.test')
  const tls = document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]')!
  assert.equal(tls.getAttribute('aria-checked'), 'false')
  await click(tls)
  await chooseConnectorOption('connector-auth', 'settings.tools.headerAuth')
  assert.equal((document.getElementById('connector-header-0') as HTMLInputElement).value, 'Authorization')
  assert.equal(document.querySelector('[data-testid="credentials-managed-hint"]'), null)
  await click(button('settings.common.save'))
  assert.equal(document.activeElement?.id, 'connector-value-0')
  assert.equal(document.activeElement?.getAttribute('aria-describedby'), 'connector-value-0-error')
  assert.match(document.getElementById('connector-value-0-error')!.textContent!, /headerValueRequired/)
  assert.deepEqual(writes, [])
  assert.deepEqual(credentials, [])
  await type('connector-value-0', 'Bearer abc')
  const secret = document.getElementById('connector-value-0') as HTMLInputElement
  assert.equal(secret.type, 'password')
  await click(button('settings.common.showSecret'))
  assert.equal(secret.type, 'text', 'the eye reveals what was typed')
  assert.equal(secret.value, 'Bearer abc')
  await click(button('settings.common.hideSecret'))
  assert.equal(secret.type, 'password')
  assert.equal(button('settings.common.save').disabled, false)
  await submit()
  assert.deepEqual(writes, [['connector', { name: 'Docs', description: '', url: 'https://mcp.example.test', skip_tls_verify: true, authorization_mode: 'independent', authorization_method: 'http_header' }, undefined, undefined, 'afterCredential']])
  assert.deepEqual(credentials, [])
  assert.equal(refreshes, 1)
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.tools.tlsSettingUnconfirmed/)
  await submit()
  assert.deepEqual(writes[1], ['connector', writes[0][1], 'new-id', '"1"', 'afterCredential'])
  assert.deepEqual(credentials, [['new-id', { name: 'settings.credentials.defaultName', http_headers: { Authorization: 'Bearer abc' } }, 'background']])
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /credential failed/)
  await submit()
  assert.equal(writes.length, 2, 'retrying the credential does not resend the confirmed definition')
  assert.equal(credentials.length, 2)
  assert.equal(refreshes, 1)
  assert.equal(document.querySelector('[role="alert"]'), null)
})

test('the connector description follows the name and shows guidance only when it contains a secret', async (t) => {
  assert.equal(looksLikeSecret('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9'), true)
  assert.equal(looksLikeSecret('api_key=sk-abcdefghijklmnop'), true)
  assert.equal(looksLikeSecret('Bearer abcdefghijkl'), true)
  assert.equal(looksLikeSecret('支持 token 兑换与查询的内部服务'), false)
  assert.equal(looksLikeSecret('Search the company wiki'), false)
  const writes: unknown[][] = []
  await mount(t, ConnectorDialog, { saveResource: async (...args: unknown[]) => { writes.push(args); return { resource: { id: 'x' }, etag: '"1"' } } }, { id: null, onClose: () => {} })
  await type('connector-name', 'Docs')
  await type('connector-url', 'https://mcp.example.test')
  assert.equal(button('settings.common.save').disabled, false)
  const description = document.getElementById('connector-description') as HTMLTextAreaElement
  const fields = Array.from(document.querySelectorAll('[role="dialog"] label[for]'), label => label.getAttribute('for'))
  assert.deepEqual(fields.slice(0, 5), ['connector-name', 'connector-description', 'connector-url', 'connector-skip-tls', 'connector-auth'])
  assert.equal(description.placeholder, '')
  assert.equal(description.closest('[data-slot="field"]')?.querySelector('[data-slot="field-description"]'), null)
  assert.equal(description.hasAttribute('aria-describedby'), false)
  await type('connector-description', 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9')
  assert.equal(button('settings.common.save').disabled, false)
  const error = document.querySelector('[role="alert"]')!
  assert.match(error.textContent!, /settings.tools.descriptionSecret/)
  assert.equal(description.nextElementSibling, error)
  assert.equal(description.getAttribute('aria-describedby'), error.id)
  await submit()
  assert.equal(document.activeElement, description)
  assert.equal(writes.length, 0)
  await type('connector-description', 'Search the company wiki')
  assert.equal(description.hasAttribute('aria-describedby'), false)
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.equal(button('settings.common.save').disabled, false)
})

test('editing a header-auth connector keeps credentials out of the definition form', async (t) => {
  const resource = { id: 'c', name: 'Docs', url: 'https://mcp.example.test', description: '', authorization_mode: 'independent', authorization_method: 'http_header' }
  await mount(t, ConnectorDialog, { getResource: async () => ({ resource, etag: '"1"' }), saveResource: async () => ({ resource, etag: '"2"' }) }, { id: 'c', onClose: () => {} })
  assert.equal(document.getElementById('connector-header-0'), null)
  assert.ok(document.querySelector('[data-testid="credentials-managed-hint"]'))
})

test('resource editor blocks repeated submission and dismissal while saving, retaining drafts after failure', async (t) => {
  let calls = 0,
    closes = 0,
    reject!: (error: unknown) => void
  const save = () => {
    calls++
    return calls === 1
      ? new Promise((_, fail) => {
          reject = fail
        })
      : Promise.resolve()
  }
  await mount(
    t,
    ResourceDialog,
    {},
    { title: 'Edit', onSave: save, onClose: () => closes++, children: React.createElement('input', { id: 'draft', defaultValue: 'Keep this draft' }) },
  )
  await submit(2)
  assert.equal(calls, 1)
  assert.equal(document.querySelector('fieldset')!.disabled, true)
  assert.equal(button('settings.common.cancel').disabled, true)
  await click(button('settings.common.close'))
  await React.act(async () => document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(closes, 0)
  await React.act(async () => {
    reject({ data: { details: 'HTTP 412: revision changed' } })
    await tick()
  })
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.resources.changed/)
  assert.equal((document.getElementById('draft') as HTMLInputElement).value, 'Keep this draft')
  assert.equal(document.querySelector('fieldset')!.disabled, false)
  assert.deepEqual(messages, [])
  await submit()
  assert.equal(calls, 2)
  assert.equal(closes, 1)
  assert.deepEqual(messages, ['settings.resources.saved'])
})

test('删除使用列表版本，冲突后由用户重读详情并再次确认', async (t) => {
  const calls: string[] = []
  let closed = false
  await mount(t, ResourceDeleteDialog, {
    getResource: async () => { calls.push('GET'); return { resource: { name: '新名称' }, etag: '"8"' } },
    deleteResource: async (_kind: string, _id: string, etag: string) => {
      calls.push(etag)
      if (etag === '"7"') throw new Error('HTTP 412')
    },
  }, { kind: 'rule', item: { id: 'rule1', name: '原名称', revision: 7 }, onClose: () => { closed = true } })
  assert.deepEqual(calls, [])
  await submit()
  assert.deepEqual(calls, ['"7"'])
  assert.equal(closed, false)
  await click(button('settings.resources.reload'))
  assert.deepEqual(calls, ['"7"', 'GET'])
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /新名称/)
  await submit()
  assert.deepEqual(calls, ['"7"', 'GET', '"8"'])
  assert.equal(closed, true)
})

test('删除账号技能须确认具体技能，提交使用账号资源 ID 与所见版本', async t => {
  const calls: unknown[][] = []
  await mount(t, ResourceDeleteDialog, {
    deleteResource: async (...args: unknown[]) => { calls.push(args) },
  }, { kind: 'skill', item: { id: 'skill-7', name: 'review_notes', revision: 4 }, onClose() {} })
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings\.skills\.deleteTitle: review_notes/)
  assert.match(dialog.textContent!, /settings\.skills\.deleteDesc/)
  assert.deepEqual(calls, [])
  await click(button('settings.skills.delete', dialog))
  assert.deepEqual(calls, [['skill', 'skill-7', '"4"']])
  assert.deepEqual(messages, ['settings.skills.deleted'])
})

test('旧目录缺少版本时删除读取一次详情', async (t) => {
  const calls: string[] = []
  await mount(t, ResourceDeleteDialog, {
    getResource: async () => { calls.push('GET'); return { resource: { name: '旧规则' }, etag: '"3"' } },
    deleteResource: async (_kind: string, _id: string, etag: string) => { calls.push(etag) },
  }, { kind: 'rule', item: { id: 'rule1', name: '旧规则' }, onClose: () => {} })
  await submit()
  assert.deepEqual(calls, ['GET', '"3"'])
})

test('resource editor handles synchronous save failures without getting stuck', async (t) => {
  let closes = 0
  await mount(
    t,
    ResourceDialog,
    {},
    {
      title: 'Edit',
      onSave: () => {
        throw new Error('Invalid input')
      },
      onClose: () => closes++,
    },
  )
  await submit()
  assert.equal(closes, 0)
  assert.equal(document.querySelector('[role="alert"]')!.textContent, 'Invalid input')
  assert.equal(button('settings.common.save').disabled, false)
  await click(button('settings.common.cancel'))
  assert.equal(closes, 1)
})

test('duplicate model names remain editable by ID, with loading guarded and blank API keys preserved', async (t) => {
  const data: any = config()
  data.models.all = (['system', 'mine', 'shared'] as const).map((source, index) => ({
    id: `model-${index}`,
    model: `model-${index}`,
    source,
    ownership_type: source === 'system' ? 'system' : 'user',
    user: { id: source === 'mine' ? 'me' : 'other', name: 'Owner' },
    display_name: 'Same name',
    protocol: 'openai_responses',
    context_window_tokens: 320000,
    max_output_tokens: 16000,
    supports_vision: true,
    credit_multiplier: 1,
    ready: true,
  } satisfies ModelListing))
  const detail = {
    id: 'model-1',
    display_name: 'Same name',
    model_id: 'upstream-model',
    protocol: 'openai_responses',
    base_url: 'https://model.invalid/v1',
    api_key_configured: true,
    advanced_config: { context_window_tokens: 320000, max_output_tokens: 16000, supports_vision: true, supports_reasoning: true, reasoning: { supported_efforts: ['low', 'high'], default_effort: 'high' } },
  }
  const reads: string[] = [],
    writes: unknown[][] = []
  let finish!: (value: unknown) => void
  const view = await mount(t, ModelsSection, {
    config: data,
    getModel: (id: string) => {
      reads.push(id)
      return new Promise((resolve) => {
        finish = resolve
      })
    },
    saveModel: async (...args: unknown[]) => {
      writes.push(args)
    },
  })
  for (const category of ['team', 'shared']) {
    await click(button('settings.resources.categories.' + category, view))
    assert.equal(view.querySelector(`[data-resource-category="${category}"]`)!.querySelectorAll('[data-slot="dropdown-menu-trigger"]').length, 0)
  }
  await click(button('settings.resources.categories.mine', view))
  const mine = view.querySelector('[data-resource-category="mine"]')!
  await click(button('Same name', mine))
  assert.deepEqual(reads, ['model-1'])
  assert.equal(button('settings.common.save').disabled, true)
  await submit()
  assert.deepEqual(writes, [])
  await React.act(async () => {
    finish(detail)
    await tick()
  })
  await type('model-name', 'Updated name')
  await submit()
  assert.deepEqual(writes, [
    [{ display_name: 'Updated name', model_id: detail.model_id, protocol: detail.protocol, base_url: detail.base_url, advanced_config: { context_window_tokens: 320000, max_output_tokens: 16000, supports_vision: true } }, 'model-1'],
  ])
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('local expert edits preserve skill and tool bindings and report local persistence', async (t) => {
  const data: any = config()
  const expert = {
    id: 'reviewer',
    name: 'Reviewer',
    description: 'Review code',
    prompt: 'Check changes',
    default_model: '',
    skill_ids: ['skill/local/review'],
    rule_ids: [],
    builtin_tools: { whitelist: ['Read'] },
    connectors: [{ connector_id: 'repo', required: false, tool_allowlist: ['search'] }],
    source: 'user', origin: 'local', scope: 'mine',
  }
  data.experts = [expert]
  const writes: unknown[] = []
  const view = await mount(t, ExpertsSection, {
    config: data,
    saveExperts: async (value: unknown) => {
      writes.push(value)
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('Reviewer', view))
  assert.equal((document.getElementById('e-id') as HTMLInputElement).disabled, true)
  await type('e-name', '  ')
  await submit()
  assert.equal(document.activeElement?.id, 'e-name')
  await type('e-name', 'Code reviewer')
  await type('e-prompt', '')
  await submit()
  assert.equal(document.activeElement?.id, 'e-prompt')
  assert.deepEqual(writes, [])
  await type('e-prompt', 'Check all changes')
  await type('e-whitelist', 'Read, Glob')
  await submit()
  const { source: _source, origin: _origin, scope: _scope, ...expected } = expert
  assert.deepEqual(writes, [[{ ...expected, name: 'Code reviewer', prompt: 'Check all changes', builtin_tools: { whitelist: ['Read', 'Glob'] } }]])
  assert.deepEqual(messages, ['settings.common.savedNextSession'])
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('new models require credentials and submit the configured upstream model separately from the display name', async (t) => {
  const writes: unknown[][] = []
  const view = await mount(t, ModelsSection, {
    saveModel: async (...args: unknown[]) => {
      writes.push(args)
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  const save = button('settings.common.save')
  assert.equal(save.disabled, false)
  assert.equal(document.getElementById('model-url-error'), null)
  await click(save)
  assert.equal(document.activeElement?.id, 'model-url')
  assert.equal(document.getElementById('model-url')?.getAttribute('aria-describedby'), 'model-url-error')
  assert.equal(document.getElementById('model-url-error')?.textContent, 'settings.models.urlRequired')
  for (const url of ['ftp://example.com', 'https:///api.example.com/v1', 'https://example.com/%xx']) {
    await type('model-url', url)
    assert.equal(document.getElementById('model-url-error')?.textContent, 'settings.models.invalidUrl')
    await click(save)
    assert.equal(document.activeElement?.id, 'model-url')
  }
  await type('model-name', 'Daily assistant')
  await type('model-upstream', 'upstream-model')
  await type('model-url', 'HTTPS://MODEL.invalid:443/v1')
  assert.equal((document.getElementById('model-context') as HTMLInputElement).value, '200000')
  assert.equal((document.getElementById('model-output') as HTMLInputElement).value, '32000')
  assert.equal(document.getElementById('model-url-error'), null)
  await submit()
  assert.equal(document.activeElement?.id, 'model-key')
  assert.deepEqual(writes, [])
  await type('model-key', 'test-only-credential')
  assert.equal(document.getElementById('model-key-error'), null)
  await chooseModelOption('model-kind', 'settings.models.media.video')
  await chooseModelOption('model-kind', 'settings.models.media.text')
  assert.equal((document.getElementById('model-upstream') as HTMLInputElement).value, 'upstream-model', 'unsaved chat model must not be replaced by the video preset')
  assert.deepEqual(writes, [], 'switching types must not save the draft')
  await submit()
  assert.deepEqual(writes, [
    [
      {
        display_name: 'Daily assistant',
        model_id: 'upstream-model',
        protocol: 'openai_chat_completions',
        base_url: 'https://model.invalid/v1',
        api_key: 'test-only-credential',
        advanced_config: { context_window_tokens: 200000, max_output_tokens: 32000, supports_reasoning: true, reasoning: { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' }, supports_vision: false },
      },
      undefined,
    ],
  ])
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

async function chooseModelOption(id: string, label: string) {
  await click(document.getElementById(id) as HTMLElement)
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === label)
  assert.ok(option, label)
  await React.act(async () => { option.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); option.click(); await tick() })
}

test('switching model types preserves the dialog shell, backdrop, picker and per-type drafts', async t => {
  const writes: any[] = []
  const view = await mount(t, ModelsSection, { saveModel: async (input: any) => {
    writes.push(input)
    if (input.kind === 'image') throw new Error('image_save_failed')
  } })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  const selectors = ['[data-slot="dialog-portal"]', '[data-slot="dialog-overlay"]', '[data-slot="dialog-content"]', '[role="dialog"] form', '#model-kind']
  const shell = selectors.map(selector => {
    const node = document.querySelector(selector)
    assert.ok(node, selector)
    return node
  })
  const removed: Node[] = []
  const observer = new dom.window.MutationObserver((records: MutationRecord[]) => {
    for (const record of records) for (const node of record.removedNodes) if (shell.some(target => node === target || node.contains(target))) removed.push(node)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  t.after(() => observer.disconnect())
  const switchTo = async (kind: string) => {
    await chooseModelOption('model-kind', 'settings.models.media.' + kind)
    selectors.forEach((selector, index) => assert.equal(document.querySelector(selector), shell[index], `${selector} must not remount when switching to ${kind}`))
    assert.equal(document.querySelectorAll('[data-slot="dialog-overlay"]').length, 1)
    assert.equal(removed.length, 0, 'type changes must never detach the modal shell, even temporarily')
  }
  const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value
  await type('model-name', 'Chat draft')
  await type('model-upstream', 'chat-model')
  await type('model-url', 'https://chat.invalid/v1')
  await type('model-key', 'chat-key')
  await type('model-context', '8192')
  await type('model-output', '1024')

  await switchTo('image')
  assertMediaConnectionFields()
  assert.equal(value('model-key'), '', 'credentials must not be copied into another model type')
  await chooseModelOption('media-preset', 'Grok Image')
  assert.equal(document.getElementById('media-preset')!.textContent, 'Grok Image')
  await type('model-name', 'Image draft')
  await type('model-upstream', 'custom-image-model')
  await type('model-url', 'https://image.invalid/v1')
  await type('model-key', 'image-key')

  await switchTo('video')
  assertMediaConnectionFields()
  assert.equal(value('model-key'), '')
  await switchTo('text')
  assert.equal(value('model-upstream'), 'chat-model')
  await switchTo('image')
  assert.equal(value('model-upstream'), 'custom-image-model')
  await switchTo('video')
  await chooseModelOption('media-preset', 'MiniMax H3')
  await type('model-name', 'Video draft')
  await type('model-url', 'https://video.invalid/v1')
  await type('model-key', 'video-key')

  await switchTo('image')
  assert.equal(value('model-name'), 'Image draft')
  assert.equal(value('model-url'), 'https://image.invalid/v1')
  assert.equal(value('model-key'), 'image-key')
  assert.equal(value('model-upstream'), 'custom-image-model')
  assert.equal(document.getElementById('media-preset')!.textContent, 'Grok Image')
  await switchTo('text')
  assert.equal(value('model-name'), 'Chat draft')
  assert.equal(value('model-upstream'), 'chat-model')
  assert.equal(value('model-url'), 'https://chat.invalid/v1')
  assert.equal(value('model-key'), 'chat-key')
  assert.equal(value('model-context'), '8192')
  assert.equal(value('model-output'), '1024')
  await switchTo('video')
  assert.equal(value('model-name'), 'Video draft')
  assert.equal(value('model-url'), 'https://video.invalid/v1')
  assert.equal(value('model-key'), 'video-key')
  assert.equal(document.getElementById('media-preset')!.textContent, 'MiniMax H3')

  await switchTo('image')
  await React.act(async () => { (shell[3] as HTMLFormElement).requestSubmit(); await tick() })
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /image_save_failed/)
  await switchTo('video')
  assert.equal(document.querySelector('[role="dialog"] [role="alert"]'), null, 'errors from another type must clear without remounting the dialog')
  observer.disconnect()
  await React.act(async () => { (shell[3] as HTMLFormElement).requestSubmit(); await tick() })
  assert.deepEqual(writes.map(input => input.kind), ['image', 'video'])
  assert.equal(writes[1].display_name, 'Video draft')
  assert.equal(writes[1].api_key, 'video-key')
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

function assertMediaConnectionFields() {
  const dialog = document.querySelector('[role="dialog"]')!
  for (const id of ['model-name', 'model-upstream', 'model-url', 'model-key']) assert.ok(document.getElementById(id), id)
  assert.deepEqual([...dialog.querySelectorAll('[role="combobox"]')].map(item => item.id), ['model-kind', 'media-preset'])
  assert.equal(dialog.querySelector('[role="checkbox"], [role="switch"], input[type="number"], [data-slot="collapsible"]'), null, 'connection setup must not expose generation parameters or capability controls')
  assert.doesNotMatch(dialog.textContent!, /settings.models.media.advanced|settings.models.media.mode\.|settings.models.media.defaultQuality|settings.models.media.defaultRatio/)
  assert.doesNotMatch(dialog.textContent!, /settings.models.media.credentialsHint|settings.models.media.parametersHint|settings.models.media.costHint/, 'media setup must not render the removed footer explanations')
}

test('personal media creation supports five provider families without chat discovery or paid testing', async t => {
  for (const fixture of [
    { kind: 'image', label: 'GPT Image · Images API', provider: 'openai_images', model: 'gpt-image-2.5-sunburst' },
    { kind: 'image', label: 'GPT Image · Responses API', provider: 'openai_responses_image', model: 'gpt-5' },
    { kind: 'image', label: 'Grok Image', provider: 'xai', model: 'grok-imagine-image-2.0' },
    { kind: 'image', label: 'Agnes Image 2.5 Flash', provider: 'agnes', model: 'agnes-image-2.5-flash' },
    { kind: 'video', label: 'Grok Imagine Video 1.5', provider: 'xai', model: 'grok-imagine-video-1.5' },
    { kind: 'video', label: 'MiniMax H3', provider: 'minimax', model: 'MiniMax-H3' },
    { kind: 'video', label: 'Agnes Video 2.5', provider: 'agnes', model: 'agnes-video-2.5' },
    { kind: 'video', label: 'Agnes Video 2.5 Flash', provider: 'agnes', model: 'agnes-video-2.5-flash' },
    { kind: 'video', label: 'Seedance 2.0', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' },
    { kind: 'video', label: 'Seedance 2.5', provider: 'volcengine', model: 'doubao-seedance-2-5-260628' },
  ]) await t.test(fixture.label, async t => {
    const writes: any[][] = []
    const view = await mount(t, ModelsSection, { saveModel: async (...args: any[]) => { writes.push(args); return { id: 'model', approval_id: 'review-1' } }, discoverModels: () => assert.fail('media is not chat discovery'), testModel: () => assert.fail('no paid test on save') })
    await click(button('settings.resources.categories.mine'))
    await click(button('settings.models.addTitle', view))
    await chooseModelOption('model-kind', 'settings.models.media.' + fixture.kind)
    await chooseModelOption('media-preset', fixture.label)
    assert.equal(document.getElementById('model-context'), null)
    assert.equal(document.getElementById('model-protocol'), null)
    assert.doesNotMatch(document.querySelector('[role="dialog"]')!.textContent!, /settings.models.fetchModels|settings.models.testModel/)
    assertMediaConnectionFields()
    await type('model-name', fixture.label)
    await type('model-url', 'https://upstream.invalid/v1')
    assert.equal(button('settings.common.save').disabled, false)
    await submit()
    assert.equal(document.activeElement?.id, 'model-key')
    assert.equal(writes.length, 0)
    await type('model-key', ' private-credential ')
    assert.equal(button('settings.common.save').disabled, false)
    await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
    assert.equal(writes.length, 1)
    const input = writes[0]![0]
    assert.equal(input.kind, fixture.kind)
    assert.equal(messages.at(-1), 'settings.models.reviewPending (review-1)')
    assert.equal(input.protocol, fixture.kind + '_generation')
    assert.equal(input.provider, fixture.provider)
    assert.equal(input.model_id, fixture.model)
    assert.equal(input.api_key, 'private-credential')
    assert.equal(input.advanced_config, undefined)
    const preset = load(resolve(source, 'features/settings/media-models.ts')).MEDIA_MODEL_PRESETS.find((item: { label: string }) => item.label === fixture.label)
    if (fixture.kind === 'image') assert.deepEqual(input.image_config, preset.image, 'image capabilities and defaults must be filled automatically')
    if (fixture.kind === 'video') assert.deepEqual(input.video_config, { modes: preset.video.modes, defaults: preset.video.defaults }, 'all supported modes and their defaults must be filled automatically')
  })
})

test('personal image connection edits preserve saved capabilities and defaults', async t => {
  const data = config()
  const model = { id: 'image-own', model: 'gpt-image-2.5-sunburst@image-own', display_name: 'Saved image', source: 'mine', kind: 'image', protocol: 'image_generation', ownership_type: 'user', user: { id: 'me', name: 'Me' }, credit_multiplier: 1, ready: true, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false }
  data.models.all = [model]
  const saved = { id: model.id, kind: 'image', provider: 'openai_images', protocol: 'image_generation', display_name: model.display_name, model_id: 'gpt-image-2.5-sunburst', base_url: 'https://upstream.invalid/v1', api_key_configured: true, image_config: { qualities: ['1K', '4K'], aspect_ratios: ['16:9', '9:16'], default_quality: '4K', default_aspect_ratio: '9:16' } }
  const writes: any[][] = []
  const view = await mount(t, ModelsSection, { config: data, getModel: async () => saved, saveModel: async (...args: any[]) => { writes.push(args) } })
  await click(button('settings.resources.categories.mine'))
  await click(button(model.display_name, view))
  assertMediaConnectionFields()
  await type('model-name', 'Renamed image')
  await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0]![0].image_config, saved.image_config, 'connection edits must preserve custom capabilities and defaults')
  assert.equal(writes[0]![0].api_key, undefined)

  await click(button(model.display_name, view))
  assertMediaConnectionFields()
  await type('model-url', 'https://replacement.invalid/v1')
  await type('model-key', 'new-image-key')
  await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
  assert.equal(writes.length, 2)
  assert.equal(writes[1]![0].base_url, 'https://replacement.invalid/v1')
  assert.equal(writes[1]![0].api_key, 'new-image-key')
  assert.deepEqual(writes[1]![0].image_config, saved.image_config)
  assert.equal(writes[1]![1], model.id)

  await click(button(model.display_name, view))
  await chooseModelOption('media-preset', 'Grok Image')
  await type('model-key', 'grok-image-key')
  await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
  const preset = load(resolve(source, 'features/settings/media-models.ts')).MEDIA_MODEL_PRESETS.find((item: { id: string }) => item.id === 'grok-image')
  assert.equal(writes.length, 3)
  assert.equal(writes[2]![0].provider, 'xai')
  assert.equal(writes[2]![0].model_id, preset.modelId)
  assert.deepEqual(writes[2]![0].image_config, preset.image, 'explicitly switching providers must use the target preset')
})

test('personal video connection edits preserve saved modes, defaults, explicit audio false and limits', async t => {
  const data = config()
  const model = { id: 'seedance-own', model: 'doubao-seedance-2-5-260628@seedance-own', display_name: 'Saved Seedance', source: 'mine', kind: 'video', protocol: 'video_generation', ownership_type: 'user', user: { id: 'me', name: 'Me' }, credit_multiplier: 1, ready: true, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false }
  data.models.all = [model]
  const saved = { id: model.id, kind: 'video', provider: 'volcengine', protocol: 'video_generation', display_name: model.display_name, model_id: 'doubao-seedance-2-5-260628', base_url: 'https://upstream.invalid/v1', api_key_configured: true, video_config: {
    modes: ['text_to_video', 'image_to_video'],
    defaults: { text_to_video: { resolution: '1080p', aspect_ratio: '9:16', duration_seconds: 30, generate_audio: false }, image_to_video: { resolution: '480p', aspect_ratio: 'adaptive', duration_seconds: 14, generate_audio: false } },
    limits: { text_to_video: { duration_seconds: { min: 5, max: 30, step: 2 } }, image_to_video: { duration_seconds: { min: 6, max: 14, step: 2 } } },
  } }
  const writes: any[][] = []
  const view = await mount(t, ModelsSection, { config: data, getModel: async () => saved, saveModel: async (...args: any[]) => { writes.push(args) } })
  await click(button('settings.resources.categories.mine'))
  await click(button(model.display_name, view))
  assertMediaConnectionFields()
  await type('model-name', 'Renamed Seedance')
  await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0]![0].video_config, saved.video_config, 'connection edits must preserve all saved values and limits')
  assert.equal(writes[0]![0].api_key, undefined)

  await click(button(model.display_name, view))
  assertMediaConnectionFields()
  await type('model-url', 'https://replacement.invalid/v1')
  await type('model-key', 'new-video-key')
  await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
  assert.equal(writes.length, 2)
  assert.equal(writes[1]![0].api_key, 'new-video-key')
  assert.deepEqual(writes[1]![0].video_config, saved.video_config)
  assert.equal(writes[1]![1], model.id)

  await click(button(model.display_name, view))
  await chooseModelOption('media-preset', 'MiniMax H3')
  await type('model-key', 'minimax-key')
  await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
  const { MEDIA_MODEL_PRESETS, userVideoConfig } = load(resolve(source, 'features/settings/media-models.ts'))
  const preset = MEDIA_MODEL_PRESETS.find((item: { id: string }) => item.id === 'minimax-video')
  assert.equal(writes.length, 3)
  assert.equal(writes[2]![0].provider, 'minimax')
  assert.deepEqual(writes[2]![0].video_config, userVideoConfig(preset.video), 'switching providers must not leak the previous limits or audio defaults')
})

test('incompatible saved media capabilities block saving without silently resetting values', async t => {
  const { MEDIA_MODEL_PRESETS } = load(resolve(source, 'features/settings/media-models.ts'))
  for (const fixture of [
    { name: 'empty image qualities', preset: 'gpt-images', change: (saved: any) => { saved.image_config.qualities = [] } },
    { name: 'unavailable image default', preset: 'grok-image', change: (saved: any) => { saved.image_config.default_aspect_ratio = 'invalid' } },
    { name: 'empty video modes', preset: 'minimax-video', change: (saved: any) => { saved.video_config.modes = [] } },
    { name: 'invalid zero-based duration step', preset: 'minimax-video', change: (saved: any) => {
      saved.video_config.defaults.text_to_video.duration_seconds = 7
      saved.video_config.limits = { text_to_video: { duration_seconds: { min: 5, max: 10, step: 2 } } }
    } },
    { name: 'unsupported frame aspect ratio', preset: 'seedance-2.5', change: (saved: any) => { saved.video_config.defaults.image_to_video.aspect_ratio = '16:9' } },
  ]) await t.test(fixture.name, async t => {
    const preset = MEDIA_MODEL_PRESETS.find((item: { id: string }) => item.id === fixture.preset)
    const data = config()
    const model = { id: 'invalid-own', model: `${preset.modelId}@invalid-own`, display_name: 'Existing media', source: 'mine', kind: preset.kind, protocol: `${preset.kind}_generation`, ownership_type: 'user', user: { id: 'me', name: 'Me' }, credit_multiplier: 1, ready: true, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false }
    data.models.all = [model]
    const saved: any = { id: model.id, kind: preset.kind, provider: preset.provider, protocol: model.protocol, display_name: model.display_name, model_id: preset.modelId, base_url: 'https://upstream.invalid/v1', api_key_configured: true, ...(preset.image ? { image_config: structuredClone(preset.image) } : { video_config: { modes: [...preset.video.modes], defaults: structuredClone(preset.video.defaults) } }) }
    fixture.change(saved)
    const original = structuredClone(saved)
    let writes = 0
    const view = await mount(t, ModelsSection, { config: data, getModel: async () => saved, saveModel: async () => { writes++ } })
    await click(button('settings.resources.categories.mine'))
    await click(button(model.display_name, view))
    assertMediaConnectionFields()
    assert.equal(button('settings.common.save').disabled, true)
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.models.media.invalidCapabilities/)
    await type('model-name', 'Renamed')
    await React.act(async () => { (document.getElementById('model-name') as HTMLInputElement).form!.requestSubmit(); await tick() })
    assert.equal(writes, 0)
    assert.deepEqual(saved, original, 'incompatible settings must not be silently replaced by presets')
  })
})

test('editing personal video preserves valid stepped defaults, credentials and recipient permissions', async t => {
  const data = config()
  const model = { id: 'video-own', model: 'MiniMax-H3@video-own', display_name: 'My video', source: 'mine', kind: 'video', protocol: 'video_generation', ownership_type: 'user', user: { id: 'me', name: 'Me' }, credit_multiplier: 1, ready: true, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false }
  data.models.all = [model]
  const saved = { id: model.id, kind: 'video', provider: 'minimax', protocol: 'video_generation', display_name: model.display_name, model_id: 'MiniMax-H3', base_url: 'https://upstream.invalid', api_key_configured: true, video_config: { modes: ['text_to_video'], defaults: { text_to_video: { resolution: '768P', aspect_ratio: '16:9', duration_seconds: 8 } }, limits: { text_to_video: { duration_seconds: { min: 5, max: 10, step: 2 } } } } }
  const writes: any[][] = []
  const recipientsReads: unknown[][] = []
  const view = await mount(t, ModelsSection, { config: data, getModel: async () => saved, saveModel: async (...args: any[]) => { writes.push(args) }, getRecipients: async (...args: unknown[]) => { recipientsReads.push(args); return { users: [], groups: [] } } })
  await click(button('settings.resources.categories.mine'))
  for (const value of [6, 8, 10]) {
    saved.video_config.defaults.text_to_video.duration_seconds = value
    await click(button('My video', view))
    assertMediaConnectionFields()
    assert.equal((document.getElementById('model-key') as HTMLInputElement).value, '')
    assert.equal(button('settings.common.save').disabled, false)
    await type('model-name', 'Updated video')
    const form = (document.getElementById('model-name') as HTMLInputElement).form!
    assert.equal(form.checkValidity(), true)
    await React.act(async () => { form.requestSubmit(); await tick() })
    const input = writes.at(-1)!
    assert.equal(input[0].video_config.defaults.text_to_video.duration_seconds, value)
    assert.equal(input[1], model.id)
    assert.equal(input[0].api_key, undefined)
    assert.deepEqual(input[0].video_config.limits, saved.video_config.limits)
  }
  assert.equal(writes.length, 3, 'all valid stepped defaults must survive native submission')
  await click(button('settings.resources.sharing.title: My video', view))
  assert.deepEqual(recipientsReads, [['model', model.id]])
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /settings.resources.sharing.modelHint/)
  await click(button('settings.resources.sharing.close'))
  await React.act(async () => settings.setState({ config: { ...data, models: { ...data.models, all: [{ ...model, source: 'shared', user: { id: 'owner', name: 'Owner' } }] } }, getModel: () => assert.fail('recipient cannot request owner configuration') }))
  await click(button('settings.resources.categories.shared'))
  await click(button('My video', view))
  assert.equal(document.getElementById('media-preset'), null, 'recipient opens public details')
})

test('adding models can list the provider, prefill capabilities and create several at once, keeping failures for retry', async (t) => {
  const discovered: unknown[] = [], created: any[][] = []
  const view = await mount(t, ModelsSection, {
    discoverModels: async (input: unknown) => {
      discovered.push(input)
      if (discovered.length === 2) throw new Error('provider temporarily unavailable')
      return [
        { id: 'gpt-4o', context_window_tokens: 128000, max_output_tokens: 16384, supports_vision: true },
        { id: 'mystery-1', display_name: 'Mystery' },
        { id: 'small-context', context_window_tokens: 4096 },
        { id: 'inconsistent-limits', context_window_tokens: 8192, max_output_tokens: 16000 },
        { id: 'text-embedding-3-small' },
      ]
    },
    createModels: async (inputs: any[]) => {
      created.push(inputs)
      return inputs.map((input, index) => (created.length === 1 && input.model_id === 'mystery-1' ? { index, error: 'POST https://server.invalid/api/v1/models: HTTP 400' } : { index, id: 'created-' + index, reasoning_saved: true }))
    },
    saveModel: async () => {
      throw new Error('batch additions must not use the single-model save')
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  const fetch = button('settings.models.fetchModels')
  assert.equal(fetch.disabled, true)
  await type('model-url', 'https://model.invalid/v1')
  assert.equal(fetch.disabled, true, 'listing needs the key as well')
  await type('model-key', ' test-only-credential ')
  assert.equal(fetch.disabled, false)
  await click(fetch)
  assert.deepEqual(discovered, [{ protocol: 'openai_chat_completions', base_url: 'https://model.invalid/v1', api_key: 'test-only-credential' }])
  const dialog = document.querySelector('[role="dialog"]')!
  const checkbox = (name: string) => dialog.querySelector<HTMLElement>(`[role="checkbox"][aria-label="settings.models.selectModel: ${name}"]`)
  assert.ok(checkbox('gpt-4o'))
  assert.equal(checkbox('text-embedding-3-small'), null, 'non-chat models are folded by default')
  await click(button('settings.models.showNonChat', dialog))
  assert.ok(checkbox('text-embedding-3-small'))
  assert.ok(document.getElementById('model-upstream'), 'manual entry stays until something is picked')
  await click(checkbox('gpt-4o')!)
  await click(checkbox('mystery-1')!)
  const advanced = document.querySelector<HTMLElement>('[data-model-row="gpt-4o"] [data-slot="collapsible"]')!
  const advancedTrigger = advanced.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  assert.equal(advancedTrigger.getAttribute('aria-expanded'), 'false')
  await click(advancedTrigger)
  assert.equal((document.getElementById('model-row-reasoning-gpt-4o') as HTMLInputElement).checked, true)
  assert.ok(advanced.contains(document.getElementById('model-row-default-effort-gpt-4o')))
  await click(document.getElementById('model-row-effort-high-gpt-4o')!)
  const reasoningSwitch = document.getElementById('model-row-reasoning-gpt-4o')!
  await click(reasoningSwitch)
  await click(reasoningSwitch)
  await click(fetch)
  assert.match(dialog.textContent!, /provider temporarily unavailable/)
  assert.equal(document.getElementById('model-row-reasoning-gpt-4o'), reasoningSwitch)
  await click(fetch)
  assert.equal(dialog.querySelector('[data-discovery-error]'), null)
  assert.equal((document.getElementById('model-row-effort-high-gpt-4o') as HTMLInputElement).checked, false)
  assert.equal(document.getElementById('model-row-default-effort-mystery-1')?.textContent, 'session.thinkingShort.medium')
  await click(checkbox('small-context')!)
  assert.equal((document.getElementById('model-row-output-small-context') as HTMLInputElement).value, '1024')
  await click(checkbox('inconsistent-limits')!)
  assert.equal((document.getElementById('model-row-output-inconsistent-limits') as HTMLInputElement).value, '2048')
  await click(checkbox('inconsistent-limits')!)
  await click(checkbox('small-context')!)
  assert.equal(document.getElementById('model-upstream'), null, 'picked models replace the single-model fields')
  assert.equal((document.getElementById('model-row-context-gpt-4o') as HTMLInputElement).value, '128000')
  assert.equal((document.getElementById('model-row-name-mystery-1') as HTMLInputElement).value, 'Mystery')
  assert.equal((document.getElementById('model-row-context-mystery-1') as HTMLInputElement).value, '200000', 'unknown capabilities fall back to defaults')
  assert.equal((document.getElementById('model-row-output-mystery-1') as HTMLInputElement).value, '32000', 'unknown capabilities fall back to defaults')
  assert.doesNotMatch(dialog.textContent!, /capabilitiesUnknown|capabilitiesGuessHint/, 'prefilled capabilities are not flagged')
  const other = document.querySelector<HTMLElement>('[data-model-row="mystery-1"] [data-slot="collapsible"]')!
  const otherTrigger = other.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  assert.equal(otherTrigger.getAttribute('aria-expanded'), 'false')
  await click(otherTrigger)
  await type('model-row-context-mystery-1', '31999')
  await click(otherTrigger)
  assert.equal(document.getElementById('model-row-output-mystery-1-error')?.textContent, 'settings.models.outputExceedsContext')
  await submit()
  assert.equal(created.length, 0)
  assert.equal(otherTrigger.getAttribute('aria-expanded'), 'true')
  assert.equal(document.activeElement?.id, 'model-row-output-mystery-1')
  await type('model-row-context-mystery-1', '64000')
  assert.equal(document.getElementById('model-row-output-mystery-1-error'), null)
  await submit()
  const connection = { protocol: 'openai_chat_completions', base_url: 'https://model.invalid/v1', api_key: 'test-only-credential' }
  assert.deepEqual(created, [[
    { display_name: 'gpt-4o', model_id: 'gpt-4o', ...connection, advanced_config: { context_window_tokens: 128000, max_output_tokens: 16384, supports_reasoning: true, supports_vision: true, reasoning: { supported_efforts: ['low', 'medium', 'xhigh'], default_effort: 'medium' } } },
    { display_name: 'Mystery', model_id: 'mystery-1', ...connection, advanced_config: { context_window_tokens: 64000, max_output_tokens: 32000, supports_reasoning: true, reasoning: { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' }, supports_vision: false } },
  ]])
  assert.ok(document.querySelector('[role="dialog"]'), 'a failed entry keeps the dialog open')
  assert.equal(document.getElementById('model-row-name-gpt-4o'), null, 'created models leave the list')
  assert.match(dialog.textContent!, /HTTP 400/)
  assert.deepEqual(messages, ['settings.models.addedMany'])
  await submit()
  assert.deepEqual(created[1].map((input: any) => input.model_id), ['mystery-1'])
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.deepEqual(messages, ['settings.models.addedMany', 'settings.models.addedMany'])
})

test('changing connection details isolates pending discoveries, selected models and probe results', async t => {
  let resolveOldListing!: (models: { id: string }[]) => void
  let rejectOldProbe!: (error: Error) => void
  const writes: any[][] = []
  const view = await mount(t, ModelsSection, {
    discoverModels: ({ base_url }: { base_url: string }) => base_url === 'https://a.invalid'
      ? new Promise(resolve => { resolveOldListing = resolve })
      : Promise.resolve([{ id: 'b-model' }]),
    testModel: ({ base_url }: { base_url: string }) => base_url === 'https://a.invalid'
      ? new Promise((_resolve, reject) => { rejectOldProbe = reject })
      : Promise.resolve({ ok: true, model: 'new-probe' }),
    createModels: async (inputs: any[]) => { writes.push(inputs); return [{ index: 0, id: 'new' }] },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  const checkbox = (id: string) => document.querySelector<HTMLElement>(`[role="checkbox"][aria-label="settings.models.selectModel: ${id}"]`)
  await type('model-key', 'first-key')
  await type('model-upstream', 'chat')
  await type('model-url', 'https:///a.invalid')
  assert.equal(button('settings.models.fetchModels').disabled, true)
  assert.equal(button('settings.models.testModel').disabled, true)
  await type('model-url', 'https://a.invalid')
  await click(button('settings.models.testModel'))
  await click(button('settings.models.fetchModels'))
  await type('model-url', 'HTTPS://B.invalid:443')
  await click(button('settings.models.fetchModels'))
  await click(button('settings.models.testModel'))
  await React.act(async () => {
    resolveOldListing([{ id: 'a-model' }])
    rejectOldProbe(new Error('obsolete probe error'))
    await tick()
  })
  assert.equal(checkbox('a-model'), null)
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /settings.models.testPassed/)
  assert.doesNotMatch(document.querySelector('[role="dialog"]')!.textContent!, /obsolete probe error/)
  await click(checkbox('b-model')!)
  await type('model-key', 'second-key')
  assert.equal(checkbox('b-model'), null)
  assert.ok(document.getElementById('model-upstream'))
  await click(button('settings.models.fetchModels'))
  await click(checkbox('b-model')!)
  await submit()
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].map(({ model_id, base_url, api_key }) => [model_id, base_url, api_key]), [['b-model', 'https://b.invalid', 'second-key']])
})

test('switching model types preserves discovered selections and unsaved model row drafts', async t => {
  const created: any[][] = []
  let discoveries = 0
  const view = await mount(t, ModelsSection, {
    discoverModels: async () => { discoveries++; return [{ id: 'custom-chat-model', supports_vision: true }] },
    createModels: async (inputs: any[]) => { created.push(inputs); return [{ index: 0, id: 'created-chat' }] },
    saveModel: async () => assert.fail('type switching must not save or replace the batch draft'),
    testModel: async () => ({ ok: true, model: 'custom-chat-model' }),
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  await type('model-url', 'https://chat.invalid/v1')
  await type('model-key', 'chat-test-key')
  await click(button('settings.models.fetchModels'))
  await click(document.querySelector<HTMLElement>('[role="checkbox"][aria-label="settings.models.selectModel: custom-chat-model"]')!)
  await type('model-row-name-custom-chat-model', 'Unsaved chat draft')
  await type('model-row-context-custom-chat-model', '64000')
  await type('model-row-output-custom-chat-model', '8192')
  await click(button('settings.models.testSelected: custom-chat-model'))
  for (const kind of ['video', 'image', 'text']) await chooseModelOption('model-kind', 'settings.models.media.' + kind)
  const row = document.querySelector('[data-model-row="custom-chat-model"]')
  assert.ok(row, 'switching types must preserve the selected upstream model')
  assert.equal((document.getElementById('model-row-name-custom-chat-model') as HTMLInputElement).value, 'Unsaved chat draft')
  assert.equal((document.getElementById('model-row-context-custom-chat-model') as HTMLInputElement).value, '64000')
  assert.equal((document.getElementById('model-row-output-custom-chat-model') as HTMLInputElement).value, '8192')
  assert.match(row.textContent!, /settings.models.testPassed/)
  assert.equal(discoveries, 1, 'returning to a draft must not refetch the provider')
  assert.deepEqual(created, [], 'switching types must not save the draft')
  await submit()
  assert.deepEqual(created, [[{
    display_name: 'Unsaved chat draft', model_id: 'custom-chat-model', protocol: 'openai_chat_completions',
    base_url: 'https://chat.invalid/v1', api_key: 'chat-test-key',
    advanced_config: { context_window_tokens: 64000, max_output_tokens: 8192, supports_reasoning: true, reasoning: { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' }, supports_vision: true },
  }]])
})

test('a provider that cannot be listed explains why and still allows manual entry', async (t) => {
  const writes: unknown[][] = []
  const view = await mount(t, ModelsSection, {
    discoverModels: async () => {
      throw Object.assign(new Error('Internal error'), { code: -32603, data: { reason: 'upstream_models_unsupported', details: 'GET https://model.invalid/v1/models: HTTP 404' } })
    },
    saveModel: async (...args: unknown[]) => {
      writes.push(args)
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  await type('model-url', 'https://model.invalid/v1')
  await type('model-key', 'test-only-credential')
  await click(button('settings.models.fetchModels'))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal(dialog.querySelector('[data-discovery-error]')!.textContent, 'settings.models.upstreamErrors.upstream_models_unsupported')
  await type('model-name', 'Manual')
  await type('model-upstream', 'manual-model')
  await type('model-context', '64000')
  await type('model-output', '64001')
  assert.equal(document.getElementById('model-output-error')?.textContent, 'settings.models.outputExceedsContext')
  assert.equal(button('settings.common.save').disabled, false)
  await submit()
  assert.equal(document.activeElement?.id, 'model-output')
  assert.deepEqual(writes, [])
  await type('model-output', '64000')
  await submit()
  assert.equal(document.activeElement?.id, 'model-output')
  assert.deepEqual(writes, [])
  await type('model-output', '63999')
  assert.equal(document.getElementById('model-output-error'), null)
  await submit()
  assert.deepEqual(writes, [[
    { display_name: 'Manual', model_id: 'manual-model', protocol: 'openai_chat_completions', base_url: 'https://model.invalid/v1', api_key: 'test-only-credential', advanced_config: { context_window_tokens: 64000, max_output_tokens: 63999, supports_reasoning: true, reasoning: { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' }, supports_vision: false } },
    undefined,
  ]])
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('a model can be test-called before saving, per row when adding several, showing the provider reason on failure', async (t) => {
  const requests: any[] = []
  let answer: any = { ok: true, model: 'echoed-model' }
  const view = await mount(t, ModelsSection, {
    discoverModels: async () => [{ id: 'gpt-4o', context_window_tokens: 128000, max_output_tokens: 16384, supports_vision: true }, { id: 'mystery-1' }],
    testModel: async (input: unknown) => {
      requests.push(input)
      return answer
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.models.addTitle', view))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal(button('settings.models.testModel', dialog).disabled, true, 'testing needs the connection details first')
  await type('model-url', 'https://model.invalid/v1')
  await type('model-key', 'test-only-credential')
  assert.equal(button('settings.models.testModel', dialog).disabled, true, 'testing still needs a model ID')
  await type('model-upstream', ' manual-model ')
  await click(button('settings.models.testModel', dialog))
  assert.deepEqual(requests, [{ protocol: 'openai_chat_completions', base_url: 'https://model.invalid/v1', api_key: 'test-only-credential', model_id: 'manual-model' }])
  assert.match(dialog.textContent!, /settings.models.testPassed/)
  // 改了密钥，之前的结果不再说明任何事
  await type('model-key', 'another-credential')
  assert.doesNotMatch(dialog.textContent!, /settings.models.testPassed/)
  answer = { ok: false, reason: 'upstream_model_not_found', message: 'model manual-model does not exist' }
  await click(button('settings.models.testModel', dialog))
  assert.match(dialog.textContent!, /settings.models.upstreamErrors.upstream_model_not_found/)
  assert.match(dialog.textContent!, /model manual-model does not exist/)
  // 列出型号后每行单独试调用
  await click(button('settings.models.fetchModels', dialog))
  await click(dialog.querySelector<HTMLElement>('[role="checkbox"][aria-label="settings.models.selectModel: mystery-1"]')!)
  answer = { ok: true, model: 'mystery-1' }
  await click(button('settings.models.testSelected: mystery-1', dialog))
  assert.deepEqual(requests.at(-1), { protocol: 'openai_chat_completions', base_url: 'https://model.invalid/v1', api_key: 'another-credential', model_id: 'mystery-1' })
  assert.match(dialog.querySelector('[data-model-row="mystery-1"]')!.textContent!, /settings.models.testPassed/)
  assert.equal(requests.length, 3, 'testing one row does not call the others')
  await click(button('settings.common.cancel', dialog))
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('model rows describe what is actually called instead of an opaque identifier', async (t) => {
  const data: any = config()
  const base = { ownership_type: 'user', user: { id: 'me', name: 'Owner' }, source: 'mine', ready: true, context_window_tokens: 200000, max_output_tokens: 32000, protocol: 'anthropic' } as const
  data.models.all = [
    { ...base, id: 'aaaaaaaa-1111-4000-8000-000000000001', model: 'deepseek-v4-flash@aaaaaaaa-1111-4000-8000-000000000001', display_name: 'Same name', supports_vision: true, credit_multiplier: 1 },
    { ...base, id: 'bbbbbbbb-2222-4000-8000-000000000002', model: 'kimi-k2', display_name: 'Same name', supports_vision: false, credit_multiplier: 1.5, shared_users: [{ id: 'x', name: 'X' }] },
    { ...base, id: 'cccccccc-3333-4000-8000-000000000003', model: 'cccccccc-3333-4000-8000-000000000003', display_name: 'Legacy', supports_vision: false, credit_multiplier: 1 },
  ]
  const view = await mount(t, ModelsSection, { config: data })
  await click(button('settings.resources.categories.mine'))
  const rows = [...view.querySelectorAll('[data-resource-row]')].map((row) => row.textContent ?? '')
  const row = (marker: string) => {
    const found = rows.find((text) => text.includes(marker))
    assert.ok(found, 'missing row: ' + marker)
    return found
  }
  assert.match(row('deepseek-v4-flash'), /deepseek-v4-flash.*settings.models.catalog.context.*settings.models.supportsImages/)
  // 自己配置的模型走自己的密钥，不按积分计费，列表不显示倍率
  assert.match(row('kimi-k2'), /kimi-k2.*settings.models.catalog.context.*settings.resources.sharing.shared/)
  assert.doesNotMatch(row('kimi-k2'), /creditMultiplier/)
  // 目录只给了资源 ID 的老格式，没有型号可展示，也绝不把 UUID 当型号显示
  assert.match(row('Legacy'), /settings.models.catalog.context/)
  for (const row of rows) assert.doesNotMatch(row, /[0-9a-f]{8}-|aaaaaaaa|bbbbbbbb|cccccccc/, 'no resource identifier fragments in the list')
})

test('an existing model is tested by ID without retyping its key, and edited connection details require one', async (t) => {
  const data: any = config()
  data.models.all = [{
    id: 'personal-model', model: 'personal-model', source: 'mine', display_name: 'My model', protocol: 'anthropic',
    ownership_type: 'user', user: { id: 'me', name: 'Owner' }, context_window_tokens: 200000,
    max_output_tokens: 32000, supports_vision: false, credit_multiplier: 1, ready: true,
  } satisfies ModelListing]
  const requests: unknown[] = []
  const view = await mount(t, ModelsSection, {
    config: data,
    getModel: async () => ({
      id: 'personal-model', display_name: 'My model', model_id: 'claude-sonnet-4', protocol: 'anthropic',
      base_url: 'https://saved.invalid/v1', api_key_configured: true,
      advanced_config: { context_window_tokens: 200000, max_output_tokens: 32000, supports_vision: false },
    }),
    testModel: async (input: unknown) => {
      requests.push(input)
      return { ok: true }
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('My model', view))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal((document.getElementById('model-key') as HTMLInputElement).value, '', 'the saved key is never sent back to the client')
  const test = button('settings.models.testModel', dialog)
  assert.equal(test.disabled, false, 'an unchanged saved model can be tested without its key')
  await click(test)
  assert.deepEqual(requests, [{ id: 'personal-model' }], 'the saved model is tested through the gateway by ID')
  assert.match(dialog.textContent!, /settings.models.testPassed/)
  // 改了接口地址又没填密钥，就没法测这份新配置，按 id 测会测到旧的
  await type('model-url', 'https://edited.invalid/v1')
  assert.equal(button('settings.models.testModel', dialog).disabled, true)
  assert.match(dialog.textContent!, /settings.models.testNeedsKey/)
  await type('model-key', 'new-credential')
  await click(button('settings.models.testModel', dialog))
  assert.deepEqual(requests.at(-1), { protocol: 'anthropic', base_url: 'https://edited.invalid/v1', api_key: 'new-credential', model_id: 'claude-sonnet-4' })
})

test('the model action menu confirms deletion and keeps failed deletions available to retry', async (t) => {
  const data: any = config()
  data.models.all = [{
    id: 'personal-model', model: 'personal-model', source: 'mine', display_name: 'My model', protocol: 'anthropic',
    ownership_type: 'user', user: { id: 'me', name: 'Owner' }, context_window_tokens: 200000,
    max_output_tokens: 16000, supports_vision: false, credit_multiplier: 1, ready: true,
  } satisfies ModelListing]
  const removed: string[] = []
  const view = await mount(t, ModelsSection, {
    config: data,
    deleteModel: async (id: string) => {
      removed.push(id)
      if (removed.length === 1) throw new Error('Please retry')
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.resources.actions: My model', view))
  const menu = document.querySelector('[role="menu"]')!
  assert.ok(menu)
  const remove = [...menu.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.common.remove') as HTMLElement
  assert.ok(remove)
  await click(remove)
  assert.deepEqual(removed, [])
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /My model/)
  await click(button('settings.common.remove'))
  assert.deepEqual(removed, ['personal-model'])
  assert.equal(document.querySelector('[role="alert"]')!.textContent, 'Please retry')
  await click(button('settings.common.remove'))
  assert.deepEqual(removed, ['personal-model', 'personal-model'])
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('local MCP edits retain transport configuration and preserve other servers', async (t) => {
  const data: any = config()
  data.mcp = [
    { name: 'Filesystem', transport: 'stdio', command: 'npx', args: ['-y', 'filesystem'], env: { ROOT: '/project' } },
    { name: 'Remote', transport: 'streamable-http', url: 'https://mcp.invalid' },
  ]
  const writes: unknown[] = []
  const view = await mount(t, ToolsSection, {
    config: data,
    saveMcp: async (value: unknown) => {
      writes.push(value)
    },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('Filesystem', view))
  await type('s-name', 'Project files')
  assert.equal(document.getElementById('s-name')!.getAttribute('aria-invalid'), 'true')
  await submit()
  assert.deepEqual(writes, [])
  await type('s-name', 'project-files')
  await submit()
  assert.deepEqual(writes, [[{ ...data.mcp[0], name: 'project-files' }, data.mcp[1]]])
  assert.deepEqual(messages, ['settings.liveResources.saved'])
})

for (const insecure of [true, false, undefined]) test(`local MCP editing and testing preserve explicit TLS setting ${insecure}`, async t => {
  const data = config()
  data.mcp = [{ name: 'Private', transport: 'streamable-http', url: 'https://mcp.invalid', ...(insecure === undefined ? {} : { tls_insecure_skip_verify: insecure }) }]
  const probes: any[] = [], writes: any[] = []
  const view = await mount(t, ToolsSection, {
    config: data,
    testMcp: async (server: unknown) => { probes.push(server); return { ok: true, tools: [], durationMs: 1 } },
    saveMcp: async (servers: unknown) => { writes.push(servers) },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('Private', view))
  assert.equal(document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]')!.getAttribute('aria-checked'), String(insecure ?? false))
  await type('s-name', 'Renamed')
  await click(button('settings.tools.test', document.querySelector('[role="dialog"]')!))
  await submit()
  const expected = { ...data.mcp[0], name: 'Renamed', headers: undefined }
  assert.deepEqual(probes, [expected])
  assert.deepEqual(writes, [[expected]])
})

test('a new local HTTP connector uses the selected TLS setting for testing and saving', async t => {
  const probes: unknown[] = [], writes: unknown[] = []
  await mount(t, ToolsSection, {
    config: config(),
    testMcp: async (server: unknown) => { probes.push(server); return { ok: true, tools: [], durationMs: 1 } },
    saveMcp: async (servers: unknown) => { writes.push(servers) },
  })
  await click(button('settings.tools.addTitle'))
  await click(button('settings.tools.addLocal'))
  assert.equal(document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]'), null)
  await type('s-name', 'Private')
  await chooseConnectorOption('s-transport', 'settings.tools.http')
  await type('s-url', 'https://mcp.invalid')
  const tls = document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]')!
  assert.equal(tls.getAttribute('aria-checked'), 'false')
  await click(tls)
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.tools.test', dialog))
  const expected = { name: 'Private', transport: 'streamable-http', url: 'https://mcp.invalid', headers: undefined }
  assert.deepEqual(probes, [{ ...expected, tls_insecure_skip_verify: true }])
  await click(tls)
  assert.equal(dialog.querySelector('[role="status"]'), null)
  await click(button('settings.tools.test', dialog))
  await submit()
  assert.deepEqual(probes[1], { ...expected, tls_insecure_skip_verify: false })
  assert.deepEqual(writes, [[probes[1]]])
})

test('personal media uses media editors while unknown kinds remain read-only', async (t) => {
  const data: any = config()
  const base = { source: 'mine', ownership_type: 'user', user: { id: 'me', name: 'Me' }, supports_vision: false, credit_multiplier: 1, ready: true }
  data.models.all = [
    { ...base, id: 'chat', model: 'chat', display_name: 'Chat model', protocol: 'anthropic', context_window_tokens: 200000, max_output_tokens: 8192, supports_vision: true },
    // 生图模型：上下文和最大输出都是 0，协议不是对话协议
    { ...base, id: 'poster', model: 'poster', display_name: 'Poster model', protocol: 'image_generation', kind: 'image', context_window_tokens: 0, max_output_tokens: 0 },
    // 视频模型和将来新增的类型同样列出来：认识的类型有专门文案，没见过的用通用文案
    { ...base, id: 'clip', model: 'clip', display_name: 'Clip model', protocol: 'video_generation', kind: 'video', context_window_tokens: 0, max_output_tokens: 0 },
    { ...base, id: 'voice', model: 'voice', display_name: 'Voice model', protocol: 'speech_synthesis', kind: 'speech', context_window_tokens: 0, max_output_tokens: 0 },
    // 文本模型但接口类型桌面端不认识：标出协议，同样不能选
    { ...base, id: 'future', model: 'future', display_name: 'Future model', protocol: 'some_new_chat_protocol', kind: 'text', context_window_tokens: 200000, max_output_tokens: 8192 },
    // 服务端给的类型和协议是任意字符串：撞上原型链上的键也只能当普通文案
    { ...base, id: 'odd', model: 'odd', display_name: 'Odd model', protocol: 'toString', kind: 'constructor', context_window_tokens: 0, max_output_tokens: 0 },
  ]
  const view = await mount(t, ModelsSection, { config: data, getModel: async () => ({ id: 'poster', kind: 'image', provider: 'xai', protocol: 'image_generation', model_id: 'grok-imagine-image-2.0', display_name: 'Poster model', base_url: 'https://upstream.invalid/v1', api_key_configured: true, image_config: { qualities: ['1K', '2K'], aspect_ratios: ['1:1'], default_quality: '2K', default_aspect_ratio: '1:1' } }) })
  await click(button('settings.resources.categories.mine', view))
  const row = (name: string) => button(name, view).closest('[data-resource-row]')!
  assert.match(view.textContent!, /Poster model/, '生图模型留在模型列表里')
  assert.match(row('Poster model').textContent!, /settings.models.kinds.image/)
  assert.match(row('Clip model').textContent!, /settings.models.kinds.video/, '视频模型按类型标注')
  assert.match(row('Voice model').textContent!, /settings.models.kinds.other/, '没见过的类型用通用文案，照常列出')
  assert.match(row('Future model').textContent!, /settings.models.kinds.unsupportedProtocol/, '不认识的对话协议标出协议')
  assert.match(row('Odd model').textContent!, /settings.models.kinds.other/, '原型链上的键名不会被当成已知类型')
  for (const name of ['Poster model', 'Clip model', 'Voice model', 'Future model', 'Odd model']) assert.doesNotMatch(row(name).textContent!, /settings.models.contextSummary/, '对话之外的模型不显示上下文窗口')
  assert.ok(row('Chat model').querySelector('.model-resource-context'))
  assert.ok(row('Chat model').querySelector('.model-resource-vision'))
  assert.doesNotMatch(row('Chat model').textContent!, /Anthropic/, '接入协议留在详情中，不混入能力摘要')
  await click(button('settings.resources.actions: Poster model', view))
  const items = [...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)
  assert.ok(items.includes('settings.common.edit'), '个人生图模型可通过独立媒体表单编辑')
  assert.ok(items.includes('settings.common.remove'), '仍可删除')
  assert.ok(!items.includes('settings.resources.sharing.action'), '共享不再藏在 ⋯ 里')
  assert.ok(button('settings.resources.sharing.title: Poster model', view), '共享是这一行上常显的按钮')
  await React.act(async () => { document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tick() })
  await click(button('Poster model', view))
  assert.ok(document.getElementById('media-preset'), '图片使用媒体配置表单')
  assert.equal(document.getElementById('model-context'), null, '不要求媒体填写 Token 能力')
  await React.act(async () => { document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tick() })
  await click(button('Voice model', view))
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /settings.models.usages.other/, '没见过的类型说明暂不支持')
})

test('team and shared model names open public details without requesting owner-only data', async (t) => {
  const data: any = config()
  data.models.all = (['system', 'shared'] as const).map((source, i) => ({
    id: `public-${i}`,
    model: `public-${i}`,
    source,
    ownership_type: source === 'system' ? 'system' : 'user',
    display_name: 'Same model',
    protocol: 'openai_responses',
    context_window_tokens: 320000,
    max_output_tokens: 16000,
    supports_vision: true,
    reasoning: i === 0 ? { supported_efforts: ['high'], default_effort: 'high' } : { supported_efforts: [], default_effort: 'none' },
    user: { id: 'author', name: 'Author' },
    credit_multiplier: 1,
    ready: true,
  } satisfies ModelListing))
  const view = await mount(t, ModelsSection, {
    config: data,
    getModel: () => {
      assert.fail('Read-only details must not use the model editing endpoint')
    },
  })
  for (const [i, category] of ['team', 'shared'].entries()) {
    await click(button('settings.resources.categories.' + category, view))
    const opener = button('Same model', view.querySelector(`[data-resource-category="${category}"]`)!)
    await React.act(async () => opener.focus())
    await click(opener)
    const dialog = document.querySelector('[role="dialog"]')!
    assert.match(dialog.textContent!, new RegExp(`public-${i}`))
    assert.match(dialog.textContent!, /OpenAI Responses/)
    assert.ok(dialog.textContent!.includes((320000).toLocaleString()))
    assert.match(dialog.textContent!, /Author/)
    const levels = [...dialog.querySelectorAll('dt')].find(label => label.textContent === 'settings.models.supportedEfforts')
    assert.equal(levels?.nextElementSibling?.textContent, i === 0 ? 'session.thinkingShort.high' : 'settings.common.none')
    assert.equal(dialog.querySelectorAll('form, input, textarea, [role="combobox"], [role="switch"]').length, 0)
    await React.act(async () => {
      document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await tick()
    })
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.equal(document.activeElement, opener, 'Escape restores focus to the resource name for keyboard navigation')
  }
})

for (const [kind, Component] of [['models', ModelsSection], ['tools', ToolsSection], ['rules', RulesSection], ['experts', ExpertsSection]] as const) {
  test(`${kind} use category tabs, search the complete catalog and append rows without stale loads`, async t => {
    const observers: BottomObserver[] = []
    class BottomObserver {
      target?: Element
      disconnected = false
      callback: IntersectionObserverCallback
      options?: IntersectionObserverInit
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) { this.callback = callback; this.options = options; observers.push(this) }
      observe(target: Element) { this.target = target }
      disconnect() { this.disconnected = true }
      intersect() { this.callback([{ target: this.target!, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
    }
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver')
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: BottomObserver })
    t.after(() => { if (previous) Object.defineProperty(globalThis, 'IntersectionObserver', previous); else Reflect.deleteProperty(globalThis, 'IntersectionObserver') })
    const data = config()
    const common = Array.from({ length: 97 }, (_, i) => ({
      id: 'item-' + i, name: 'Item ' + i, ownership_type: i < 95 ? 'system' : 'user',
      user: { id: i === 95 ? 'me' : 'other', name: 'Owner' },
    }))
    if (kind === 'models') data.models.all = common.map((item, i) => ({ ...item, display_name: item.name, model: item.id, source: i < 95 ? 'system' : i === 95 ? 'mine' : 'shared', protocol: 'anthropic', context_window_tokens: 200000 }))
    if (kind === 'rules') data.server.rules = common.map(item => ({ ...item, content: 'Review the project', required: false }))
    if (kind === 'experts') data.server.experts = common.map(item => ({ ...item, description: 'Review the project', prompt: 'Review instructions', skills: [], issues: [], available: true }))
    if (kind === 'tools') data.server.connectors = common.map((item, i) => ({ ...item, description: i === 0 ? undefined : 'Connect projects ' + i, runtimeName: item.id, authorization_mode: 'none', authorization_status: 'not_required', tools: [] }))
    const Wrapper = () => React.createElement('div', { 'data-settings-scroll': true }, React.createElement(Component))
    const view = await mount(t, Wrapper, { config: data })
    assert.equal(view.querySelectorAll('.resource-header h2').length, 1)
    assert.equal(view.querySelector('.resource-header h2')?.textContent, `settings.sections.${kind}`)
    assert.ok(button('settings.resources.refresh', view.querySelector('.resource-header-actions')!))
    assert.ok(view.querySelector('.resource-toolbar [role="tablist"]'))
    assert.ok(view.querySelector(`.resource-toolbar input[aria-label="settings.${kind}.search"]`))
    assert.doesNotMatch(view.textContent!, new RegExp(`settings\\.${kind}\\.hint`), 'usage text stays in the tooltip')
    const rows = () => [...view.querySelectorAll('[data-resource-row]')]
    const observer = () => [...observers].reverse().find(value => value.target?.hasAttribute('data-resource-list-bottom') && !value.disconnected)!
    assert.equal(view.querySelectorAll('ul.resource-list').length, 1)
    assert.equal(rows().length, 30)
    const initialRows = rows()
    const initialSwitch = initialRows[0].querySelector('[role="switch"]')
    const initialObserver = observer()
    assert.equal(view.querySelector('[data-resource-layout]')!.getAttribute('data-resource-layout'), 'grid')
    for (const layout of ['list', 'grid']) {
      await click(button('settings.resources.' + layout, view))
      assert.equal(view.querySelector('[data-resource-layout]')!.getAttribute('data-resource-layout'), layout)
      assert.equal(button('settings.resources.' + layout, view).getAttribute('aria-pressed'), 'true')
      assert.ok(rows().every((row, index) => row === initialRows[index]), 'layout switching preserves mounted rows and their order')
      assert.equal(rows()[0].querySelector('[role="switch"]'), initialSwitch)
      assert.equal(observer(), initialObserver, 'layout switching does not restart catalog pagination')
    }
    assert.ok(button('Item 0', rows()[0]))
    assert.equal(button('settings.resources.categories.team', view).getAttribute('aria-selected'), 'true')
    assert.equal(observer().options?.root, view.querySelector('[data-settings-scroll]'))
    const first = observer()
    await React.act(async () => { first.intersect(); first.intersect(); await tick() })
    assert.equal(rows().length, 60)
    const stale = observer()
    const input = view.querySelector<HTMLInputElement>(`input[aria-label="settings.${kind}.search"]`)!
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Item 94')
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await tick()
    })
    assert.equal(rows().length, 1)
    assert.ok(button('Item 94', rows()[0]), 'search includes rows beyond the loaded batch')
    if (kind === 'tools') {
      assert.match(rows()[0].textContent!, /Connect projects 94/)
      await React.act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'projects 93')
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await tick()
      })
      assert.equal(rows().length, 1)
      assert.ok(button('Item 93', rows()[0]), 'connector descriptions participate in search')
    }
    await click(button('settings.resources.clearFilters', view))
    await React.act(async () => { stale.intersect(); await tick() })
    assert.equal(rows().length, 30)
    for (const [category, name] of [['mine', 'Item 95'], ['shared', 'Item 96']]) {
      await click(button('settings.resources.categories.' + category, view))
      assert.equal(rows().length, 1)
      assert.ok(button(name, rows()[0]))
      if (kind === 'tools') assert.match(rows()[0].textContent!, /Connect projects/)
      assert.equal(view.querySelector('[data-resource-list-bottom]'), null)
    }
    if (kind === 'models' || kind === 'experts') assert.equal(view.querySelector('[role="switch"]'), null, 'models and experts do not gain an unrelated default switch')
    await click(button('settings.resources.categories.team', view))
    assert.equal(rows().length, 30)
  })
}

test('rule default filtering includes required and explicitly enabled rules', async t => {
  const data = config()
  data.server.rules = [
    { id: 'required', name: 'Required', content: '', ownership_type: 'system', required: true },
    { id: 'team', name: 'Team', content: '', ownership_type: 'system', required: false },
    { id: 'on', name: 'On', content: '', ownership_type: 'system', required: false },
    { id: 'off', name: 'Off', content: '', ownership_type: 'system', required: false },
    { id: 'mine', name: 'Mine', content: '', ownership_type: 'user', user: { id: 'me' }, required: false },
  ]
  data.resourcePreferences.enabled = { 'rule/server/required': false, 'rule/server/on': true, 'rule/server/off': false }
  const view = await mount(t, RulesSection, { config: data, setResourceEnabled: () => assert.fail('Filtering must not save defaults') })
  await click(await defaultFilter(view))
  assert.equal(view.querySelectorAll('[data-resource-row]').length, 2)
  assert.equal(button('Required', view).closest('[data-resource-row]')!.querySelector('[role="switch"]'), null)
  assert.ok(button('On', view))
  assert.doesNotMatch(view.textContent!, /Team/, 'an optional team rule is excluded until explicitly enabled')
  await click(button('settings.resources.categories.mine', view))
  assert.equal(view.querySelectorAll('[data-resource-row]').length, 0)
  assert.equal((await defaultFilter(view)).getAttribute('aria-checked'), 'true')
})

test('tool default filtering uses explicit connector choices and local preferences', async t => {
  const data = config()
  const connection = { ownership_type: 'user', user: { id: 'me' }, authorization_mode: 'independent' }
  const credential = { id: 'credential', authorization_status: 'authorized', mcp_gateway: { url: 'https://gateway.invalid' } }
  data.server.connectors = [
    { ...connection, id: 'ready', runtimeName: 'ready', name: 'Ready connection', credentials: [credential] },
    { ...connection, id: 'missing', runtimeName: 'missing', name: 'Unconfigured connection', credentials: [] },
    { ...connection, id: 'multiple', runtimeName: 'multiple', name: 'Choose credential', credentials: [credential, { ...credential, id: 'another' }] },
  ]
  data.mcp = [{ name: 'Local on', transport: 'stdio', command: 'local' }, { name: 'Local off', transport: 'stdio', command: 'local', enabled: false }]
  const view = await mount(t, ToolsSection, { config: data, setResourceEnabled: () => assert.fail('Filtering must not save defaults') })
  await click(button('settings.resources.categories.mine', view))
  assert.equal(view.querySelectorAll('ul.resource-list').length, 1)
  assert.equal(view.querySelectorAll('[data-resource-row]').length, 5)
  await click(await defaultFilter(view))
  assert.equal(view.querySelectorAll('[data-resource-row]').length, 1)
  assert.ok(button('Local on', view))
  assert.doesNotMatch(view.textContent!, /Ready connection/, 'a usable credential does not put a connector into the defaults filter')
  await React.act(async () => settings.setState({ config: { ...data, resourcePreferences: { ...data.resourcePreferences, enabled: { 'mcp/server/multiple': true, 'mcp/server/ready': false } } } }))
  assert.equal(view.querySelectorAll('[data-resource-row]').length, 2)
  assert.ok(button('Choose credential', view), 'the defaults filter follows an explicit enable choice')
  assert.ok(button('Local on', view))
})

test('the team tag picker uses API labels and automatically appends on scroll without more requests', async t => {
  const data = config()
  const tags = Array.from({ length: 95 }, (_, i) => ({ id: 'tag' + i, name: 'API tag ' + i }))
  data.server.skills = [{ id: 'team', resourceId: 'skill/server/team', name: 'Team skill', description: 'Tagged', ownership_type: 'system', version: 'v1', tags: [...tags.map(tag => ({ ...tag, name: 'Catalog label ' + tag.id })), { id: 'local-only', name: 'Not in tag API' }] }]
  let reads = 0
  const view = await mount(t, SkillsSection, { config: data, getSkillTags: async () => { reads++; return { version: 'v1', tags: [...tags, { id: 'personal-only', name: 'Personal tag' }] } } })
  assert.equal(reads, 0)
  const trigger = button('settings.resources.filters', view)
  await click(trigger)
  const popup = document.querySelector('[data-slot="popover-content"]')!
  const scroller = popup.querySelector<HTMLElement>('[data-tag-filter-scroll]')!
  assert.match(scroller.className, /scrollbar-gutter:stable/, 'a classic scrollbar keeps its gutter so counts do not slide under it')
  assert.match(scroller.className, /(^|\s)-me-3(\s|$)/, 'the list scrollbar uses the popover end padding')
  assert.match(scroller.className, /(^|\s)pe-3(\s|$)/, 'an overlay scrollbar stays off the tag counts')
  assert.equal(reads, 1)
  assert.equal(popup.querySelectorAll('[role="checkbox"]').length, 30)
  assert.match(popup.textContent!, /API tag 0/)
  assert.doesNotMatch(popup.textContent!, /Catalog label|Not in tag API|Personal tag|settings.skills.moreTags/)
  Object.defineProperties(scroller, { clientHeight: { configurable: true, value: 256 }, scrollHeight: { configurable: true, value: 1000 } })
  scroller.scrollTop = 744
  await React.act(async () => {
    scroller.dispatchEvent(new dom.window.Event('scroll'))
    scroller.dispatchEvent(new dom.window.Event('scroll'))
    await tick()
  })
  assert.equal(popup.querySelectorAll('[role="checkbox"]').length, 60, 'one append per rendered boundary')
  assert.equal(reads, 1)
  await React.act(async () => { settings.setState({ config: { ...data, server: { ...data.server, skills: [...data.server.skills] } } }); await tick() })
  assert.equal(reads, 1, 'unrelated catalog snapshots must not restart tag loading')
  const search = popup.querySelector<HTMLInputElement>('input[aria-label="settings.skills.searchTags"]')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'API tag 94')
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await tick()
  })
  assert.equal(scroller.scrollTop, 0)
  assert.equal(popup.querySelectorAll('[role="checkbox"]').length, 1, 'search covers tags beyond the displayed batch')
  await click(popup.querySelector<HTMLElement>('[role="checkbox"]')!)
  assert.ok(button('settings.skills.clearTags', popup))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
  await click(trigger)
  await click(button('settings.skills.categories.mine', view))
  assert.doesNotMatch(view.textContent!, /settings.skills.filterTags/)
  assert.equal(reads, 1)
})

test('tag errors can be retried and a dismissed request cannot replace a newer tag response', async t => {
  const data = config()
  data.server.skills = [{ id: 'team', resourceId: 'skill/server/team', name: 'Team skill', description: '', ownership_type: 'system', version: 'v1', tags: [{ id: 'tag', name: 'Metadata label' }] }]
  let reads = 0, finish!: (value: unknown) => void
  const view = await mount(t, SkillsSection, { config: data, getSkillTags: async () => {
    if (++reads === 1) throw new Error('GET https://server.invalid/api/v1/skills/tags: HTTP 500')
    if (reads === 2) return new Promise(resolve => { finish = resolve })
    return { version: 'v3', tags: [{ id: 'tag', name: 'Current tag' }] }
  } })
  const trigger = button('settings.resources.filters', view)
  await click(trigger)
  const failure = document.querySelector('[role="alert"]')!
  assert.match(failure.textContent!, /settings.skills.tagsUnavailable/)
  assert.doesNotMatch(failure.textContent!, /HTTP|server.invalid/)
  await click(button('settings.skills.retry', failure))
  assert.equal(reads, 2)
  await click(trigger)
  await click(trigger)
  assert.equal(reads, 3)
  await React.act(async () => { finish({ version: 'v2', tags: [{ id: 'tag', name: 'Stale tag' }] }); await tick() })
  const popup = document.querySelector('[data-slot="popover-content"]')!
  assert.match(popup.textContent!, /Current tag/)
  assert.doesNotMatch(popup.textContent!, /Stale tag|Metadata label/)
})

test('a 5000-skill library uses category tabs, appends on scroll, and ignores stale intersections after filtering', async t => {
  const observers: BottomObserver[] = []
  class BottomObserver {
    target?: Element
    disconnected = false
    callback: IntersectionObserverCallback
    options?: IntersectionObserverInit
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) { this.callback = callback; this.options = options; observers.push(this) }
    observe(target: Element) { this.target = target }
    disconnect() { this.disconnected = true }
    intersect() { this.callback([{ target: this.target!, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver')
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: BottomObserver })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'IntersectionObserver', previous); else Reflect.deleteProperty(globalThis, 'IntersectionObserver') })
  const data = config()
  const teamSkills = Array.from({ length: 5000 }, (_, i) => ({ id: 'skill-' + i, resourceId: 'skill/server/skill-' + i, name: 'skill' + (i + 1), description: 'Review code', ownership_type: 'system', version: 'v1', ready: false, tags: [{ id: 'code', name: 'Code' }] }))
  data.server.skills = [...teamSkills, { ...teamSkills[0], id: 'mine', resourceId: 'skill/server/mine', name: 'My skill', ownership_type: 'user', user: { id: 'me' } }, { ...teamSkills[0], id: 'shared', resourceId: 'skill/server/shared', name: 'Shared skill', ownership_type: 'user', user: { id: 'other' } }]
  const Wrapper = () => React.createElement('div', { 'data-settings-scroll': true }, React.createElement(SkillsSection))
  const view = await mount(t, Wrapper, { config: data })
  const scroller = view.querySelector<HTMLElement>('[data-settings-scroll]')!
  const observer = () => [...observers].reverse().find(value => value.target?.hasAttribute('data-skill-list-bottom') && !value.disconnected)!
  assert.equal(view.querySelectorAll('[role="tab"]').length, 3)
  assert.equal(button('settings.skills.categories.team', view).getAttribute('aria-selected'), 'true')
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 30)
  assert.ok(button('settings.resources.filters', view))
  assert.equal(view.querySelector('input[aria-label="settings.skills.search"]')!.getAttribute('placeholder'), 'settings.skills.searchWithTags')
  assert.equal(observer().options?.root, scroller)
  const first = observer()
  await React.act(async () => { first.intersect(); first.intersect(); await tick() })
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 60, 'one batch per observed boundary')
  assert.ok(button('/skill1', view), 'previous rows stay mounted')
  assert.ok(button('/skill60', view))
  const afterLoad = observer()
  await React.act(async () => settings.setState({ skillPackages: { 'skill/server/31': { resourceId: 'skill/server/31', packageVersion: 'v1', stateVersion: 1, status: 'ready' } } }))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 60)
  assert.equal(observer(), afterLoad, 'package progress does not re-arm the boundary')
  const input = view.querySelector<HTMLInputElement>('input[aria-label="settings.skills.search"]')!
  scroller.scrollTop = 100
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'skill5000')
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await tick()
  })
  assert.equal(scroller.scrollTop, 0)
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
  assert.ok(button('/skill5000', view))
  assert.equal(view.querySelector('[data-skill-list-bottom]'), null)
  await click(button('settings.skills.clearFilters', view))
  await React.act(async () => { afterLoad.intersect(); await tick() })
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 30, 'old callbacks cannot load a new query')
  await click(button('Code', view))
  assert.ok(button('settings.skills.clearFilters', view))
  await click(button('settings.skills.categories.mine', view))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
  assert.ok(button('/My skill', view))
  assert.ok(button('settings.skills.create', view))
  assert.equal(view.querySelector('input[aria-label="settings.skills.search"]')!.getAttribute('placeholder'), 'settings.skills.search')
  assert.doesNotMatch(view.textContent!, /settings.skills.filterTags|settings.skills.clearFilters|Code/)
  await click(button('settings.skills.categories.shared', view))
  assert.ok(button('/Shared skill', view))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
  assert.doesNotMatch(view.textContent!, /settings.skills.filterTags|settings.skills.clearFilters|Code/)
  await click(button('settings.skills.categories.team', view))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 30)
  assert.ok(button('settings.resources.filters', view))
  await React.act(async () => { settings.setState({ config: { ...data, server: { ...data.server, skills: teamSkills.slice(0, 45) } } }); await tick() })
  const last = observer()
  await React.act(async () => { last.intersect(); await tick() })
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 45)
  assert.equal(view.querySelector('[data-skill-list-bottom]'), null)
  await React.act(async () => { last.intersect(); await tick() })
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 45)
})

test('empty skill categories omit filters and table headings but keep creation available', async t => {
  const view = await mount(t, SkillsSection, { config: { ...config(), resourceSyncStatus: { skills: { state: 'ok', error: null } } } })
  for (const category of ['team', 'mine', 'shared']) {
    await click(button('settings.skills.categories.' + category, view))
    assert.match(view.querySelector('[role="status"]')!.textContent!, new RegExp('settings.skills.empty.' + category))
    assert.equal(view.querySelector('table'), null)
    assert.equal(view.querySelector('.resource-toolbar input'), null)
    assert.equal(view.querySelector('.resource-filter-trigger'), null)
    assert.ok(button('settings.resources.grid', view))
    assert.equal(button('settings.skills.create', view).disabled, false)
  }
})

test('skill catalog loading and failure do not pretend that the catalog contains zero skills', async t => {
  const data = config()
  const view = await mount(t, SkillsSection, { config: { ...data, resourceSyncStatus: { skills: { state: 'idle', error: null } } } })
  for (const state of ['idle', 'syncing']) {
    await React.act(async () => settings.setState({ config: { ...data, resourceSyncStatus: { skills: { state, error: null } } } }))
    assert.match(view.querySelector('[role="status"]')!.textContent!, /settings.common.loading/)
    assert.ok([...view.querySelectorAll('.resource-category-count')].every(node => !node.textContent!.trim()))
    assert.equal(view.querySelector('table'), null)
  }
  await React.act(async () => settings.setState({ config: { ...data, resourceSyncStatus: { skills: { state: 'error', error: 'network' } } } }))
  assert.match(view.querySelector('[role="status"]')!.textContent!, /settings.skills.catalogLoadFailed/)
  assert.ok(button('settings.resources.reload', view))
  assert.doesNotMatch(view.textContent!, /settings.skills.empty|settings.skills.noMatches|Previously loaded/)
  await React.act(async () => settings.setState({ config: { ...data, resourceSyncStatus: { skills: { state: 'ok', error: null } } } }))
  assert.match(view.textContent!, /settings.skills.empty.team/)
  assert.ok([...view.querySelectorAll('.resource-category-count')].every(node => node.textContent === '0'))
})

test('cached skills survive refresh failures and filtered empty results can be cleared', async t => {
  const data = config()
  data.server.skills = [{ id: 'cached', resourceId: 'skill/server/cached', name: 'Cached', description: '', ownership_type: 'system', version: 'v1', tags: [] }]
  const view = await mount(t, SkillsSection, { config: { ...data, resourceSyncStatus: { skills: { state: 'syncing', error: null } } } })
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
  await React.act(async () => settings.setState({ config: { ...data, resourceSyncStatus: { skills: { state: 'error', error: 'network' } } } }))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
  assert.match(view.querySelector('[role="alert"]')!.textContent!, /settings.skills.catalogUnavailable/)
  await click(await defaultFilter(view, 'settings.skills'))
  assert.equal(view.querySelector('table'), null)
  assert.match(view.querySelector('[role="status"]')!.textContent!, /settings.skills.noDefaults/)
  assert.ok(view.querySelector('.resource-toolbar-controls'))
  await click(button('settings.skills.clearFilters', view))
  assert.equal(view.querySelectorAll('[data-skill-row]').length, 1)
})

test('settings skill defaults are visible at the top of each category and can be turned off', async t => {
  const data = config()
  const team = Array.from({ length: 45 }, (_, i) => ({ id: 'skill' + i, resourceId: 'skill/server/skill' + i, name: 'Skill ' + i, description: 'Instructions', ownership_type: 'system', version: 'v1', tags: [] }))
  data.server.skills = [...team,
    { ...team[0], id: 'mine', resourceId: 'skill/server/mine', name: 'My skill', ownership_type: 'user', user: { id: 'me' } },
    { ...team[0], id: 'shared', resourceId: 'skill/server/shared', name: 'Shared skill', ownership_type: 'user', user: { id: 'other' } },
  ]
  data.resourcePreferences.enabled = { 'skill/server/skill44': true, 'skill/server/mine': true, 'skill/server/shared': true }
  const saved: unknown[] = []
  const view = await mount(t, SkillsSection, { config: data, setResourceEnabled: async (id: string, enabled: boolean) => {
    saved.push([id, enabled])
    const config = settings.getState().config
    settings.setState({ config: { ...config, resourcePreferences: { ...config.resourcePreferences, enabled: { ...config.resourcePreferences.enabled, [id]: enabled } } } })
  } })
  let first = view.querySelector('[data-skill-row]')!
  assert.ok(button('/Skill 44', first), 'a default beyond the initial batch is shown first')
  assert.ok(view.querySelector('[role="switch"][aria-label^="settings.liveResources.defaultToggle"]'))
  assert.equal(first.querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'true')
  assert.equal(view.querySelectorAll('[data-skill-row]')[1].querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'false')
  await click(first.querySelector<HTMLElement>('[role="switch"]')!)
  assert.deepEqual(saved, [['skill/server/skill44', false]])
  first = view.querySelector('[data-skill-row]')!
  assert.ok(button('/Skill 44', first), '关闭默认值后保留本次打开时的位置')
  assert.equal(first.querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'false')
  for (const category of ['mine', 'shared']) {
    await click(button('settings.skills.categories.' + category, view))
    const card = view.querySelector('[data-skill-row]')!
    assert.ok(view.querySelector('[role="switch"][aria-label^="settings.liveResources.defaultToggle"]'))
    assert.equal(card.querySelector('[role="switch"]')!.getAttribute('aria-checked'), 'true')
  }
})

test('the only-default filter persists across categories and updates when defaults are changed', async t => {
  const data = config()
  const skill = { description: 'Instructions', version: 'v1', tags: [] }
  data.server.skills = [
    { ...skill, id: 'team-default', resourceId: 'skill/server/team-default', name: 'Team default', ownership_type: 'system' },
    { ...skill, id: 'team-other', resourceId: 'skill/server/team-other', name: 'Team other', ownership_type: 'system' },
    { ...skill, id: 'mine', resourceId: 'skill/server/mine', name: 'My skill', ownership_type: 'user', user: { id: 'me' } },
    { ...skill, id: 'shared', resourceId: 'skill/server/shared', name: 'Shared skill', ownership_type: 'user', user: { id: 'other' } },
  ]
  data.resourcePreferences.enabled = { 'skill/server/team-default': true, 'skill/server/mine': true, 'rule/keep': true }
  const saved: unknown[] = []
  const view = await mount(t, SkillsSection, { config: data, setResourceEnabled: async (id: string, enabled: boolean) => {
    saved.push([id, enabled])
    const config = settings.getState().config
    settings.setState({ config: { ...config, resourcePreferences: { ...config.resourcePreferences, enabled: { ...config.resourcePreferences.enabled, [id]: enabled } } } })
  } })
  const rows = () => [...view.querySelectorAll('[data-skill-row]')]
  const filter = () => defaultFilter(view, 'settings.skills')
  assert.equal(rows().length, 2)
  await click(await filter())
  assert.equal(rows().length, 1)
  assert.ok(button('/Team default', rows()[0]))
  assert.deepEqual(saved, [], 'filtering must not change preferences or prepare any skill')
  await click(button('settings.skills.categories.mine', view))
  assert.equal((await filter()).getAttribute('aria-checked'), 'true')
  assert.equal(rows().length, 1)
  await click(rows()[0].querySelector<HTMLElement>('[role="switch"]')!)
  assert.equal(rows().length, 0)
  assert.match(view.textContent!, /settings.skills.noDefaults/)
  assert.deepEqual(saved, [['skill/server/mine', false]])
  await click(button('settings.skills.categories.shared', view))
  assert.equal((await filter()).getAttribute('aria-checked'), 'true')
  assert.equal(rows().length, 0)
  await click(button('settings.skills.clearFilters', view))
  assert.equal((await filter()).getAttribute('aria-checked'), 'false')
  assert.equal(rows().length, 1)
  assert.ok(button('/Shared skill', rows()[0]))
  assert.equal(settings.getState().config.resourcePreferences.enabled['rule/keep'], true)
})

test('skill rows hide package lifecycle and expose only actionable current failures', async t => {
  const data = config()
  const statuses = ['absent', 'queued', 'downloading', 'verifying', 'ready', 'failed', 'failed', 'failed']
  data.server.skills = statuses.map((status, index) => ({
    id: String(index), resourceId: 'skill/server/' + index, name: 'Skill ' + index,
    description: 'Instructions', ownership_type: 'system', version: 'v2', ready: status === 'ready', tags: [],
  }))
  data.resourcePreferences.enabled = Object.fromEntries(data.server.skills.map((skill: { resourceId: string }, index: number) => [skill.resourceId, index !== 6]))
  const skillPackages = Object.fromEntries(statuses.map((status, index) => ['skill/server/' + index, {
    resourceId: 'skill/server/' + index, packageVersion: index === 7 ? 'v1' : 'v2', stateVersion: 1, status,
  }]))
  const retried: string[] = []
  const saved: [string, boolean][] = []
  const view = await mount(t, SkillsSection, {
    config: data, skillPackages, retrySkill: async (id: string) => { retried.push(id) },
    setResourceEnabled: async (id: string, enabled: boolean) => {
      saved.push([id, enabled])
      const current = settings.getState().config
      settings.setState({ config: { ...current, resourcePreferences: { ...current.resourcePreferences, enabled: { ...current.resourcePreferences.enabled, [id]: enabled } } } })
    },
  })
  assert.equal(view.querySelectorAll('[data-skill-row]').length, statuses.length)
  assert.doesNotMatch(view.textContent!, /settings.skills.packageStates|settings.skills.filterStatus|settings.skills.filters/)
  for (let index = 0; index < statuses.length; index++) {
    const card = button('/Skill ' + index, view).closest('[data-skill-row]')!
    if (index === 5) {
      assert.match(card.textContent!, /settings.skills.unavailable/)
      await click(button('settings.skills.retry', card))
    } else assert.doesNotMatch(card.textContent!, /settings.skills.unavailable|settings.skills.retry/)
  }
  assert.deepEqual(retried, ['5'])
  const toggle = view.querySelector<HTMLElement>('[role="switch"][aria-label="settings.liveResources.defaultToggle: Skill 0"]')!
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  await click(toggle)
  assert.deepEqual(saved, [['skill/server/0', false]], 'the switch saves the new-conversation default')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(view.querySelectorAll('[data-skill-row]').length, statuses.length, 'default choices must not filter the library')
})

test('team and shared skill names load read-only instructions by resource ID', async (t) => {
  const data: any = config()
  data.server.skills = ['system', 'user'].map((ownership_type, i) => ({
    id: `skill-${i}`,
    ownership_type,
    user: { id: 'other', name: 'Owner' },
    resourceId: 'skill/server/skill-' + i,
    name: 'same-skill',
    description: 'Shared instructions',
    ready: true,
    version: 'v1',
    tags: [{ id: 'tag', name: 'Development' }],
  }))
  const reads: string[] = []
  const view = await mount(t, SkillsSection, {
    config: data,
    getSkillContent: async (id: string) => {
      reads.push(id)
      return { content: `Instructions for ${id}` }
    },
    getResource: () => assert.fail('Do not request owner-only resource details'),
    getSkillManifest: () => assert.fail('Do not request owner-only skill manifests'),
  })
  for (const [i, category] of ['team', 'shared'].entries()) {
    await click(button('settings.skills.categories.' + category, view))
    await click(button('/same-skill', view))
    const dialog = document.querySelector('[role="dialog"]')!
    assert.ok(dialog.textContent!.includes(`Instructions for skill-${i}`))
    assert.match(dialog.textContent!, /Shared instructions/)
    if (category === 'team') assert.match(dialog.textContent!, /Development/)
    else assert.doesNotMatch(dialog.textContent!, /Development/)
    assert.equal(dialog.querySelectorAll('form, input, textarea').length, 0)
    await click(button('settings.common.close'))
  }
  assert.deepEqual(reads, ['skill-0', 'skill-1'])
})

test('unavailable skill instructions can be refreshed, and dismissed reads never reopen the dialog', async (t) => {
  const data: any = config()
  data.server.skills = [{ id: 'team-skill', resourceId: 'skill/server/team-skill', ownership_type: 'system', name: 'Team skill', description: 'Instructions', ready: true, version: 'v1', tags: [] }]
  let reads = 0,
    refreshes = 0,
    finish!: (value: unknown) => void
  const view = await mount(t, SkillsSection, {
    config: data,
    syncNow: async () => {
      refreshes++
    },
    getSkillContent: async () => {
      reads++
      if (reads === 1) throw new Error('GET https://server.invalid/api/v1/skills/team-skill/content: HTTP 404')
      if (reads === 2) return { content: 'Recovered instructions' }
      return new Promise((resolve) => {
        finish = resolve
      })
    },
  })
  await click(button('/Team skill', view))
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.skills.contentUnavailable/)
  assert.doesNotMatch(document.querySelector('[role="alert"]')!.textContent!, /https?:|HTTP|\/api\//)
  await click(button('settings.resources.reload'))
  assert.equal(refreshes, 0, 'preview retry must not refresh the whole catalog')
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /Recovered instructions/)
  await click(button('settings.common.close'))
  await click(button('/Team skill', view))
  assert.ok(document.querySelector('[role="status"]'))
  await click(button('settings.common.close'))
  await React.act(async () => {
    finish({ content: 'Late instructions' })
    await tick()
  })
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('draft skill commands use package names, offer skills not enabled yet, and omit internal and ambiguous skills', () => {
  const { draftSkillCommands } = load(resolve(source, 'widgets/capabilities/capability-choices.ts'))
  const catalog = { ...config(), resourceSkills: [
    { id: 'skill/notes', name: 'Friendly notes title', commandName: 'notes', description: 'Write notes', invokable: true },
    { id: 'skill/hidden', name: 'hidden', commandName: 'hidden', description: '', invokable: false },
    { id: 'skill/duplicate-a', name: 'Duplicate A', commandName: 'duplicate', description: '', invokable: true },
    { id: 'skill/duplicate-b', name: 'Duplicate B', commandName: 'duplicate', description: '', invokable: true },
  ] }
  const notes = { name: 'notes', description: 'Write notes', title: 'Friendly notes title' }
  assert.deepEqual(draftSkillCommands(catalog, '', []), [{ ...notes, enableId: 'skill/notes' }], 'catalog presence is offered for enabling, not treated as enabled')
  catalog.resourcePreferences.enabled = Object.fromEntries(catalog.resourceSkills.map((s: { id: string }) => [s.id, true]))
  assert.deepEqual(draftSkillCommands(catalog, '', []), [notes], 'the display name rides along as the title')
  assert.deepEqual(draftSkillCommands(catalog, '', [{ kind: 'resource', id: 'skill/notes', enabled: false }]), [{ ...notes, enableId: 'skill/notes' }])
})

test('skills menu offers a use path without static draft saving text', async t => {
  const { catalog } = capabilityFixture()
  let used = 0
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: {} }, {
    draft: { changes: [], onChange: () => {}, onExpertChange: () => {} }, onManage: () => {}, onUseSkill: () => { used++ },
  })
  await openCapabilities(view, 'skills')
  const menu = activeSubmenu()!
  assert.doesNotMatch(menu.textContent!, /capabilities.draftSave|capabilities.sessionSave/)
  await click([...menu.querySelectorAll('[role="menuitem"]')].find(item => item.textContent?.startsWith('capabilities.skills.use'))! as HTMLElement)
  assert.equal(used, 1)
})

test('team experts show localized text and avatars, search every language, and filter by tags', async t => {
  const data = config()
  const expert = (id: string, extra: Record<string, unknown>) => ({ id, prompt: '', available: true, issues: [], skills: [], ownership_type: 'system', ...extra })
  data.server.experts = [
    expert('e1', { name: 'Reviewer', description: 'Reviews code', name_i18n: { 'zh-CN': '审查专家' }, description_i18n: { zh: '审查代码改动' },
      tags: [{ id: 'tag-code', name: 'Code' }], avatar_path: '/api/v1/experts/e1/avatar?v=1' }),
    expert('e2', { name: 'Writer', description: 'Writes reports', tags: [] }),
  ]
  const images: string[] = [], tagLoads: string[] = []
  const view = await mount(t, ExpertsSection, { config: data,
    getResourceImage: async (kind: string, id: string) => { images.push(kind + ':' + id); return { dataUrl: 'data:image/png;base64,AAAA', path: '/api/v1/experts/e1/avatar?v=1' } },
    getExpertTags: async () => { tagLoads.push('experts'); return { version: '1', tags: [{ id: 'tag-code', name: 'Code' }] } },
  })
  await React.act(async () => { await tick() })
  const rows = () => [...view.querySelectorAll('[data-resource-row]')].map(row => row.querySelector('button')?.textContent)
  assert.deepEqual(rows(), ['审查专家', 'Writer'], 'the UI language picks the translation; untranslated experts keep their name')
  assert.match(view.textContent!, /审查代码改动/)
  assert.deepEqual(images, ['expert:e1'], 'only experts with an avatar path ask the runtime for an image')
  assert.equal(view.querySelector('[data-resource-row] img')?.getAttribute('src'), 'data:image/png;base64,AAAA')
  const search = view.querySelector<HTMLInputElement>('input[aria-label="settings.experts.search"]')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'reviewer')
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await tick()
  })
  assert.deepEqual(rows(), ['审查专家'], 'the base name still matches after localizing')
  await click(button('settings.resources.clearFilters', view))
  await click(button('Code', view))
  assert.deepEqual(rows(), ['审查专家'], 'a row tag filters to that tag')
  await click(button('settings.resources.filters', view))
  await React.act(async () => { await tick() })
  assert.deepEqual(tagLoads, ['experts'], 'the tag catalog loads when the filter opens')
  const popup = document.querySelector('[data-slot="popover-content"]')!
  assert.match(popup.textContent!, /settings\.resources\.untagged1/)
  assert.match(popup.textContent!, /Code1/)
  await click([...popup.querySelectorAll<HTMLElement>('[role="checkbox"]')][0])
  assert.deepEqual(rows(), ['审查专家', 'Writer'], 'untagged experts can be added to the selection')
  await click(button('settings.resources.categories.mine', view))
  assert.doesNotMatch(view.textContent!, /settings\.resources\.filterTags/, 'tags filter team resources only, like skills')
})

test('skills show the localized name followed by /command in settings and the composer menu', async t => {
  const data = config()
  data.server.skills = [{ id: 't', resourceId: 'skill/server/t', name: 'test', description: 'aaa', name_i18n: { 'zh-CN': '测试skill中文', 'en-US': 'Test skill name in English' },
    description_i18n: { 'zh-CN': '这是中文的描述' }, required: false, version: '1', updated_at: '', ready: true, tags: [], ownership_type: 'system', command_name: 'test' }]
  data.resourceSkills = [{ id: 'skill/server/t', name: 'test', description: 'aaa', version: '1', enabled: true, commandName: 'test', invokable: true,
    name_i18n: { 'zh-CN': '测试skill中文' }, description_i18n: { 'zh-CN': '这是中文的描述' } }]
  const settingsView = await mount(t, SkillsSection, { config: data })
  const row = settingsView.querySelector('[data-skill-row]')!
  assert.match(row.textContent!, /测试skill中文 \/test/, 'the name leads and the command follows as a tag')
  assert.doesNotMatch(row.textContent!, /\/test 测试skill中文/)
  assert.ok(row.querySelector('button[title="测试skill中文 (/test)"]'), 'the tooltip spells out both')
  assert.match(row.textContent!, /这是中文的描述/)
  const view = await mount(t, ConversationCapabilities, { config: data, sessionResources: {} }, {
    expertId: '', draft: { changes: [], onChange: () => {}, onExpertChange: () => {} }, onManage: () => {},
  })
  await openCapabilities(view, 'skills')
  assert.match(activeSubmenu()!.textContent!, /测试skill中文 \/test/)
})

test('connector icons fall back to the connector icon when the image cannot be read', async t => {
  const data = config()
  data.server.connectors = [{ id: 'c1', runtimeName: 'docs', name: 'Docs', name_i18n: { 'zh-CN': '文档' }, description: '', ownership_type: 'system', authorization_mode: 'none', authorization_status: 'not_required',
    capabilities: ['catalog', 'invoke'], tools: [], icon_path: '/api/v1/connectors/c1/icon?v=1', tags: [{ id: 'tag-docs', name: 'Docs tag' }] }]
  const view = await mount(t, ToolsSection, { config: data, getResourceImage: async () => { throw new Error('resource_image_unavailable') }, getConnectorTags: async () => ({ version: '1', tags: [] }) })
  await React.act(async () => { await tick() })
  const row = view.querySelector('[data-resource-row]')!
  assert.match(row.textContent!, /文档/)
  assert.match(row.textContent!, /Docs tag/)
  const media = row.querySelector('.connector-resource-icon')!
  assert.equal(media.querySelector('img'), null, 'a failed image keeps the placeholder icon')
  assert.equal(media.childElementCount, 1, 'the placeholder stays visible')
})

test('local MCP editor prefills masked environment keys with blank values and sends them back blank', async (t) => {
  const data: any = config()
  data.mcp = [{ name: 'Filesystem', transport: 'stdio', command: 'npx', env: { ROOT: '/project', TOKEN: '' }, maskedKeys: { env: ['TOKEN', 'API_KEY'] } }]
  const writes: any[] = []
  const view = await mount(t, ToolsSection, { config: data, saveMcp: async (value: unknown) => { writes.push(value) } })
  await click(button('settings.resources.categories.mine'))
  await click(button('Filesystem', view))
  const env = document.getElementById('s-env') as HTMLTextAreaElement
  assert.equal(env.value, 'ROOT=/project\nTOKEN=\nAPI_KEY=', 'masked keys appear as blank lines after the visible values')
  assert.match(document.body.textContent!, /settings\.tools\.maskedHint/)
  await type('s-name', 'Renamed')
  await submit()
  assert.equal(writes.length, 0, 'the runtime cannot restore blank environment values under a new name')
  assert.equal(document.activeElement?.id, 's-name')
  assert.equal(document.getElementById('s-name-error')!.textContent, 'settings.tools.renameMaskedValues')
  assert.equal(button('settings.tools.test').disabled, true)
  await type('s-name', 'Filesystem')
  await submit()
  // 空值行原样提交：运行时把空值当作“保留已保存的值”
  assert.deepEqual(writes.at(-1)[0].env, { ROOT: '/project', TOKEN: '', API_KEY: '' })
  await click(button('Filesystem', view))
  await type('s-name', 'Renamed')
  await type('s-env', 'ROOT=/project\nTOKEN=replacement')
  assert.equal(button('settings.tools.test').disabled, false)
  await submit()
  assert.equal(writes.at(-1)[0].name, 'Renamed')
  assert.deepEqual(writes.at(-1)[0].env, { ROOT: '/project', TOKEN: 'replacement' })
})

test('local MCP editor edits request headers as rows: masked keys stay blank to keep their value, new rows need a value', async (t) => {
  const data: any = config()
  data.mcp = [
    { name: 'Remote', transport: 'streamable-http', url: 'https://mcp.invalid', headers: { 'X-Team': '' }, maskedKeys: { headers: ['Authorization'] } },
    { name: 'Plain', transport: 'streamable-http', url: 'https://plain.invalid' },
  ]
  const writes: any[] = []
  const view = await mount(t, ToolsSection, { config: data, saveMcp: async (value: unknown) => { writes.push(value) } })
  await click(button('settings.resources.categories.mine'))
  await click(button('Remote', view))
  const field = (id: string) => document.getElementById(id) as HTMLInputElement
  // 保存成空值的键和磁盘上有值的键各成一行，值都空着；只有后者提示"留空保留"
  assert.equal(field('s-header-0').value, 'X-Team')
  assert.equal(field('s-value-0').placeholder, 'settings.credentials.valuePlaceholder')
  assert.equal(field('s-header-1').value, 'Authorization')
  assert.equal(field('s-value-1').placeholder, 'settings.tools.maskedValuePlaceholder')
  assert.match(document.body.textContent!, /settings\.tools\.maskedHint/)
  const dialog = document.querySelector('[role="dialog"]')!
  const save = () => dialog.querySelector('button[type="submit"]') as HTMLButtonElement
  await click(save())
  assert.equal(document.activeElement?.id, 's-value-0')
  assert.equal(writes.length, 0)
  const authValue = field('s-value-1')
  await click(button('settings.common.showSecret', dialog))
  await click(button('settings.credentials.removeHeader', dialog))
  assert.equal(field('s-header-0').value, 'Authorization')
  assert.equal(field('s-value-0').type, 'password', 'removing a revealed row must not reveal the next secret')
  assert.equal(field('s-value-0'), authValue)
  await type('s-name', 'Renamed')
  await click(save())
  assert.equal(writes.length, 0)
  assert.equal(document.activeElement?.id, 's-name')
  await type('s-value-0', 'replacement')
  assert.equal(document.getElementById('s-name-error'), null, 'providing the value allows the rename')
  await type('s-name', 'Remote')
  await type('s-value-0', '')
  assert.equal(save().disabled, false)
  await click(button('settings.tools.addHeader', dialog))
  await type('s-header-1', 'X-New')
  await click(save())
  assert.equal(document.activeElement?.id, 's-value-1')
  assert.match(document.getElementById('s-value-1-error')!.textContent!, /headerValueRequired/)
  await type('s-header-1', 'authorization')
  await click(save())
  assert.equal(document.activeElement?.id, 's-header-1')
  assert.match(document.getElementById('s-header-1-error')!.textContent!, /headerKeyDuplicate/)
  await type('s-header-1', 'X-New')
  await type('s-value-1', ' fresh ')
  assert.equal(save().disabled, false)
  await submit()
  // 遮蔽的键空值原样提交（运行时保留已保存的值），新键带去掉首尾空白的值
  assert.deepEqual(writes.at(-1)[0].headers, { Authorization: '', 'X-New': 'fresh' })
  await click(button('Plain', view))
  assert.equal(document.getElementById('s-header-0'), null)
  assert.match(document.body.textContent!, /settings\.credentials\.emptyHeaders/)
  assert.doesNotMatch(document.body.textContent!, /settings\.tools\.maskedHint/)
  assert.equal((document.querySelector('[role="dialog"] button[type="submit"]') as HTMLButtonElement).disabled, false, 'no headers is fine')
})

test('local MCP editor tests the current values before saving and shows tools or the failure inline', async (t) => {
  const calls: unknown[] = [], writes: unknown[] = []
  const results = [
    { ok: true, server: { name: 'fake-mcp', version: '1.2.3' }, tools: [{ name: 'read_file', description: 'Read a file' }, { name: 'write_file' }], durationMs: 12 },
    { ok: false, code: 'command_not_found', error: 'spawn npx ENOENT', tools: [], stderr: 'no such file', durationMs: 3 },
  ]
  await mount(t, ToolsSection, { config: config(), testMcp: async (server: unknown) => { calls.push(server); return results[calls.length - 1] }, saveMcp: async (value: unknown) => { writes.push(value) } })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.tools.addTitle'))
  await click(button('settings.tools.addLocal'))
  const dialog = document.querySelector('[role="dialog"]')!
  assert.equal(button('settings.tools.test', dialog).disabled, true, 'nothing to test until the form is valid')
  await type('s-name', 'Files')
  await type('s-cmd', 'npx')
  await type('s-args', '-y @modelcontextprotocol/server-filesystem /tmp')
  await click(button('settings.tools.test', dialog))
  // 测的是将要保存的那个对象，没有 UI 才有的字段
  assert.deepEqual(calls, [{ name: 'Files', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], env: undefined }])
  const status = dialog.querySelector('[role="status"]')!
  assert.match(status.textContent!, /settings\.tools\.tested/)
  assert.match(dialog.textContent!, /read_file/)
  assert.match(dialog.textContent!, /write_file/)
  assert.match(dialog.textContent!, /settings\.tools\.testServer: fake-mcp/)
  assert.deepEqual(writes, [], 'testing never saves')
  // 改了表单就不能再拿旧结果当现在的
  await type('s-args', '-y other')
  assert.equal(dialog.querySelector('[role="status"]'), null)
  await click(button('settings.tools.test', dialog))
  const alert = dialog.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /settings\.tools\.testFailed: settings\.tools\.testErrors\.command_not_found/)
  assert.match(alert.textContent!, /spawn npx ENOENT/)
  assert.match(alert.textContent!, /settings\.tools\.stderr/)
  assert.match(alert.textContent!, /no such file/)
})

test('saved local MCP servers and unauthenticated connectors can be tested from the row menu', async (t) => {
  const data: any = config()
  data.mcp = [{ name: 'Filesystem', transport: 'stdio', command: 'npx', env: { TOKEN: '' }, maskedKeys: { env: ['TOKEN'] } }]
  data.server.connectors = [
    { id: 'open', runtimeName: 'open', name: 'Open connector', ownership_type: 'user', user: { id: 'me', name: 'Owner' }, authorization_mode: 'none', authorization_status: 'not_required', capabilities: ['catalog', 'invoke'], tools: [] },
    { id: 'keyed', runtimeName: 'keyed', name: 'Keyed connector', ownership_type: 'user', user: { id: 'me', name: 'Owner' }, authorization_mode: 'independent', authorization_method: 'http_header', capabilities: ['catalog', 'invoke'], credentials: [] },
  ]
  const local: unknown[] = [], remote: unknown[] = []
  const view = await mount(t, ToolsSection, {
    config: data,
    testMcp: async (server: unknown) => { local.push(server); return { ok: false, code: 'timeout', error: 'no response within 30000ms', tools: [], durationMs: 30000 } },
    testConnector: async (id: string) => { remote.push(id); return { connection_status: 'connected', tool_count: 4 } },
  })
  await click(button('settings.resources.categories.mine'))
  await click(button('settings.resources.actions: Filesystem', view))
  await click(button('settings.tools.test'))
  // 行菜单测的是遮蔽视图：空值由运行时用磁盘上的值补齐
  assert.deepEqual(local, [data.mcp[0]])
  assert.match(messages.at(-1)!, /settings\.tools\.testFailed: settings\.tools\.testErrors\.timeout/)
  assert.match(messages.at(-1)!, /no response within 30000ms/)
  await click(button('settings.resources.actions: Open connector', view))
  await click(button('settings.tools.test'))
  assert.deepEqual(remote, ['open'])
  assert.equal(messages.at(-1), 'settings.tools.tested')
  // 需要凭证的连接器按凭证测，行菜单里只有"凭证与工具"
  await click(button('settings.resources.actions: Keyed connector', view))
  const menu = document.querySelector('[role="menu"]')!
  assert.doesNotMatch(menu.textContent!, /settings\.tools\.test\b/)
  assert.match(menu.textContent!, /settings\.credentials\.manage/)
})


test('sharing combines user and group selections and revokes only the selected grant', async (t) => {
  const user = { id: 'same-id', name: 'Alice' }
  const group = { id: 'same-id', name: 'Engineering', parent_id: 'root' }
  const writes: unknown[] = []
  await mount(t, ResourceSharingDialog, {
    getRecipients: async () => ({ users: [], groups: [] }),
    searchUsers: async () => [user],
    searchGroups: async () => [group],
    shareResource: async (...args: [string, string, { user_ids?: string[]; group_ids?: string[] }, boolean?]) => {
      writes.push(args)
      const [resource_type, resource_id, targets] = args
      return { results: (['user', 'group'] as const).flatMap(subject_type => (targets[`${subject_type}_ids`] ?? [])
        .map(subject_id => ({ resource_type, resource_id, subject_type, subject_id, status: 'effective' }))) }
    },
  }, { resource: { kind: 'model', id: 'model-id', name: 'My model' }, onClose() {} })
  const dialog = document.querySelector('[role="dialog"]')!
  const search = async (text: string) => {
    await type('resource-share-search', text)
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); await tick() })
  }
  await search('Alice')
  await click(dialog.querySelector('[role="checkbox"][aria-label="Alice (same-id)"]') as HTMLElement)
  await click(button('settings.resources.sharing.groups', dialog))
  assert.match(dialog.textContent!, /settings.resources.sharing.groupHint/)
  await search('Engineering')
  const checkbox = dialog.querySelector('[role="checkbox"][aria-label="Engineering (same-id)"]') as HTMLElement
  assert.equal(checkbox.getAttribute('aria-checked'), 'false', 'user and group IDs are separate subjects')
  await click(checkbox)
  await click(button('settings.resources.sharing.shareSelected', dialog))
  assert.deepEqual(writes, [['model', 'model-id', { user_ids: ['same-id'], group_ids: ['same-id'] }]])
  let recipients = dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!
  assert.equal(recipients.querySelectorAll('li').length, 2)
  await click(button('settings.resources.sharing.revokeUser: Engineering (same-id)', recipients))
  assert.deepEqual(writes[1], ['model', 'model-id', { group_ids: ['same-id'] }, true])
  recipients = dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!
  assert.match(recipients.textContent!, /Alice/)
  assert.doesNotMatch(recipients.textContent!, /Engineering/)
})

test('group search ignores responses from a previous tab and sharing failures retain selections', async (t) => {
  let resolveUsers!: (users: unknown[]) => void
  let rejectShare!: (error: Error) => void
  const group = { id: 'group', name: 'Engineering', parent_id: 'root' }
  let attempts = 0
  await mount(t, ResourceSharingDialog, {
    getRecipients: async () => ({ users: [], groups: [] }),
    searchUsers: () => new Promise(resolve => { resolveUsers = resolve }),
    searchGroups: async () => [group],
    shareResource: () => { attempts++; return new Promise((_, reject) => { rejectShare = reject }) },
  }, { resource: { kind: 'skill', id: 'skill-id', name: 'Skill' }, onClose() {} })
  const dialog = document.querySelector('[role="dialog"]')!
  await type('resource-share-search', 'old')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  await click(button('settings.resources.sharing.groups', dialog))
  await type('resource-share-search', 'Engineering')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); resolveUsers([{ id: 'stale', name: 'Stale user' }]); await tick() })
  assert.doesNotMatch(dialog.textContent!, /Stale user/)
  await click(dialog.querySelector('[role="checkbox"][aria-label="Engineering (group)"]') as HTMLElement)
  await click(button('settings.resources.sharing.shareSelected', dialog))
  assert.equal(attempts, 1)
  assert.equal(button('settings.resources.sharing.groups', dialog).getAttribute('aria-disabled'), 'true')
  await React.act(async () => { rejectShare(new Error('group no longer exists')); await tick() })
  assert.match(dialog.querySelector('[role="alert"]')!.textContent!, /group no longer exists/)
  assert.equal(button('settings.resources.sharing.shareSelected', dialog).disabled, false)
  assert.equal(dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]'), null, 'failed mutation did not create a grant')
})

test('group tab shows the group tree without a keyword, loads once per dialog and returns to the tree when the keyword is cleared', async (t) => {
  const ROOT = '00000000-0000-0000-0000-000000000000'
  const root = { id: ROOT, name: 'Monkey AI' }
  const design = { id: 'group-a', name: 'Design', parent_id: ROOT }
  const engineering = { id: 'group-b', name: 'Engineering', parent_id: ROOT }
  const frontend = { id: 'group-c', name: 'Frontend', parent_id: 'group-b' }
  const orphan = { id: 'group-d', name: 'Orphan', parent_id: 'missing-parent' }
  const teams = Array.from({ length: 96 }, (_, i) => {
    const name = 'Team ' + String(i + 1).padStart(2, '0')
    return { id: name, name, parent_id: ROOT }
  })
  const calls: unknown[][] = []
  const writes: unknown[] = []
  await mount(t, ResourceSharingDialog, {
    getRecipients: async () => ({ users: [], groups: [design] }),
    searchUsers: async () => [],
    searchGroups: async (...args: unknown[]) => { calls.push(args); return args[0] === '' ? [frontend, root, orphan, design, ...teams, engineering] : [engineering] },
    shareResource: async (...args: [string, string, { group_ids: string[] }]) => {
      writes.push(args)
      const [resource_type, resource_id, targets] = args
      return { results: targets.group_ids.map(subject_id => ({ resource_type, resource_id, subject_type: 'group', subject_id, status: 'effective' })) }
    },
  }, { resource: { kind: 'rule', id: 'rule-id', name: 'Rule' }, onClose() {} })
  const dialog = document.querySelector('[role="dialog"]')!
  const treeOf = () => dialog.querySelector('[aria-label="settings.resources.sharing.groupTree"]')
  assert.equal(calls.length, 0, 'the user tab does not load groups')
  assert.equal(treeOf(), null)
  await click(button('settings.resources.sharing.groups', dialog))
  assert.deepEqual(calls, [['']], 'the group tab requests the full list')
  const tree = treeOf()!
  assert.ok(tree, 'the tree renders without typing')
  const labels = [...tree.querySelectorAll('[role="checkbox"]')].map((node) => node.getAttribute('aria-label'))
  assert.deepEqual(labels, [`Monkey AI (${ROOT})`, 'Design (group-a)', 'Engineering (group-b)', 'Frontend (group-c)', ...teams.map(team => team.name), 'Orphan (group-d)'], 'all 101 groups appear in tree order, including a parent returned last')
  assert.doesNotMatch(dialog.textContent!, /settings\.resources\.sharing\.groupListLimit/)
  const topLevel = [...tree.children].map((item) => item.querySelector('[role="checkbox"]')!.getAttribute('aria-label'))
  assert.deepEqual(topLevel, [`Monkey AI (${ROOT})`, 'Orphan (group-d)'], 'only the root and groups whose parent is missing are top-level items')
  const rootItem = tree.children[0]
  assert.ok(rootItem.querySelector(':scope > ul [aria-label="Design (group-a)"]'), 'children of the root are nested under it')
  const engineeringItem = rootItem.querySelector(':scope > ul > li:nth-child(2)')!
  assert.ok(engineeringItem.querySelector(':scope > ul [aria-label="Frontend (group-c)"]'), 'grandchildren nest under their parent')
  assert.match(rootItem.firstElementChild!.textContent!, /settings.resources.sharing.rootGroup/, 'the root is labelled')
  assert.match(tree.textContent!, /settings.resources.sharing.alreadyShared/, 'the already shared group is marked')
  assert.doesNotMatch(tree.textContent!, /settings.resources.sharing.inheritedShare/, 'nothing is covered by a parent yet')
  await click(tree.querySelector('[aria-label="Frontend (group-c)"]') as HTMLElement)
  assert.equal(treeOf()!.querySelector('[aria-label="Frontend (group-c)"]')!.getAttribute('aria-checked'), 'true', 'a child whose parent was returned 101st can be selected')
  await click(treeOf()!.querySelector('[aria-label="Frontend (group-c)"]') as HTMLElement)
  await click(tree.querySelector('[role="checkbox"][aria-label="Design (group-a)"]') as HTMLElement)
  assert.equal(button('settings.resources.sharing.action', dialog).disabled, true, 'an already shared group cannot be selected again')
  await click(tree.querySelector('[role="checkbox"][aria-label="Engineering (group-b)"]') as HTMLElement)
  await click(button('settings.resources.sharing.shareSelected', dialog))
  assert.deepEqual(writes, [['rule', 'rule-id', { group_ids: ['group-b'] }]])
  const frontendRow = treeOf()!.querySelector('[role="checkbox"][aria-label="Frontend (group-c)"]')!.closest('label')!
  assert.match(frontendRow.textContent!, /settings.resources.sharing.inheritedShare/, 'a child of a shared group is marked as covered')
  assert.equal(frontendRow.querySelector('[role="checkbox"]')!.getAttribute('aria-checked'), 'false', 'but it can still be selected on its own')
  await click(treeOf()!.querySelector(`[role="checkbox"][aria-label="Monkey AI (${ROOT})"]`) as HTMLElement)
  await click(button('settings.resources.sharing.shareSelected', dialog))
  assert.deepEqual(writes[1], ['rule', 'rule-id', { group_ids: [ROOT] }], 'the root group is shared by its ID; the server turns it into an all-users grant')
  const orphanRow = treeOf()!.querySelector('[role="checkbox"][aria-label="Orphan (group-d)"]')!.closest('label')!
  assert.match(treeOf()!.querySelector(`[role="checkbox"][aria-label="Monkey AI (${ROOT})"]`)!.closest('label')!.textContent!, /settings.resources.sharing.alreadyShared/)
  assert.doesNotMatch(orphanRow.textContent!, /settings.resources.sharing.inheritedShare/, 'a group whose parent is unknown is not marked as covered by the root')
  const recipients = dialog.querySelector('[aria-label="settings.resources.sharing.recipients"]')!
  assert.match([...recipients.querySelectorAll('li')].find((item) => item.textContent!.includes('Monkey AI'))!.textContent!, /settings.resources.sharing.rootGroup/, 'the recipients list labels the root group')
  await click(button('settings.resources.sharing.users', dialog))
  assert.equal(treeOf(), null, 'the user tab hides the tree')
  await click(button('settings.resources.sharing.groups', dialog))
  assert.equal(calls.length, 1, 'switching tabs reuses the loaded groups')
  await type('resource-share-search', 'Eng')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); await tick() })
  assert.deepEqual(calls.at(-1), ['Eng', 20], 'a keyword searches on the server with a limit')
  assert.equal(treeOf(), null)
  assert.ok(dialog.querySelector('[aria-label="settings.resources.sharing.searchResults"]'), 'search results are flat')
  await type('resource-share-search', '')
  assert.ok(treeOf(), 'clearing the keyword shows the tree again')
  assert.equal(calls.length, 2, 'the groups are not reloaded after a search')
})

test('a workspace with only the root group can share with all members', async (t) => {
  const root = { id: '00000000-0000-0000-0000-000000000000', name: 'Workspace' }
  const writes: unknown[] = []
  await mount(t, ResourceSharingDialog, {
    getRecipients: async () => ({ users: [], groups: [] }),
    searchGroups: async () => [root],
    shareResource: async (...args: unknown[]) => { writes.push(args) },
  }, { resource: { kind: 'model', id: 'model-id', name: 'Model' }, onClose() {} })
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.resources.sharing.groups', dialog))
  const checkbox = dialog.querySelector<HTMLElement>(`[role="checkbox"][aria-label="Workspace (${root.id})"]`)
  assert.ok(checkbox)
  await click(checkbox)
  await click(button('settings.resources.sharing.shareSelected', dialog))
  assert.deepEqual(writes, [['model', 'model-id', { group_ids: [root.id] }]])
})

test('group list failures offer a retry and servers that require a keyword fall back to search without an error', async (t) => {
  let listing: 'fail' | 'unsupported' = 'fail'
  await mount(t, ResourceSharingDialog, {
    getRecipients: async () => ({ users: [], groups: [] }),
    searchUsers: async () => [],
    searchGroups: async (q: string) => {
      if (q !== '') return [{ id: 'group', name: 'Engineering', parent_id: 'root' }]
      if (listing === 'fail') throw new Error('groups offline')
      throw { code: -32600, message: 'Invalid request', data: { reason: 'group_list_unsupported' } }
    },
    shareResource: async () => {},
  }, { resource: { kind: 'skill', id: 'skill-id', name: 'Skill' }, onClose() {} })
  const dialog = document.querySelector('[role="dialog"]')!
  await click(button('settings.resources.sharing.groups', dialog))
  const alert = dialog.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /settings.resources.sharing.groupListFailed/)
  assert.match(alert.textContent!, /groups offline/)
  listing = 'unsupported'
  await click(button('settings.resources.sharing.retry', alert))
  assert.equal(dialog.querySelector('[role="alert"]'), null, 'an unsupported listing is a hint, not an error')
  assert.match(dialog.textContent!, /settings.resources.sharing.groupListUnsupported/)
  assert.equal(dialog.querySelector('[aria-label="settings.resources.sharing.groupTree"]'), null)
  await type('resource-share-search', 'Eng')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); await tick() })
  assert.ok(dialog.querySelector('[role="checkbox"][aria-label="Engineering (group)"]'), 'keyword search still works')
  assert.doesNotMatch(dialog.textContent!, /settings.resources.sharing.groupListUnsupported/, 'the hint only shows with an empty keyword')
})
