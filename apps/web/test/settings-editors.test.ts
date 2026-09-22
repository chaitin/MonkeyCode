import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import type { ModelListing } from '@monkeyai/protocol'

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
const importHost = { pickFiles: async (): Promise<{ name: string; uri: string }[]> => [], pickFolders: async (): Promise<string[]> => [] }
const dependencies: Record<string, unknown> = {
  '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
  '@hugeicons/react': await import('@hugeicons/react'),
  'react-i18next': { useTranslation: () => ({ t: (key: string, values?: { name?: string }) => (values?.name ? `${key}: ${values.name}` : key) }) },
  sonner: { toast: { success: (text: string) => messages.push(text), error: (text: string) => messages.push(text) } },
  '@/features/settings/store': { useSettings: (select: any) => settings(select) },
  '@/entities/account/store': {
    useAuth: (select: any) => select({ account: { user: { id: 'me' } } }),
    hostErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  },
  '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true }) },
  '@/services/host': { host: importHost },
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
const { ResourceDialog } = load(resolve(source, 'pages/settings/ResourceEditor.tsx'))
const { ModelsSection } = load(resolve(source, 'pages/settings/sections/ModelsSection.tsx'))
const { SkillsSection } = load(resolve(source, 'pages/settings/sections/SkillsSection.tsx'))
const { SkillImportDialog } = load(resolve(source, 'pages/settings/sections/SkillImportDialog.tsx'))
const { ExpertsSection } = load(resolve(source, 'pages/settings/sections/ExpertsSection.tsx'))
const { ServerExpertDialog } = load(resolve(source, 'pages/settings/sections/ServerExpertDialog.tsx'))
const { ToolsSection } = load(resolve(source, 'pages/settings/sections/ToolsSection.tsx'))
const { RulesSection } = load(resolve(source, 'pages/settings/sections/RulesSection.tsx'))
const { ConnectorDialog } = load(resolve(source, 'pages/settings/sections/ConnectorDialogs.tsx'))
const { LocalToolsSection } = load(resolve(source, 'pages/settings/sections/LocalToolsSection.tsx'))
const { ConversationCapabilities: CapabilityItems } = load(resolve(source, 'widgets/capabilities/ConversationCapabilities.tsx'))
const { ComposerMenu } = load(resolve(source, 'features/sessions/ComposerMenu.tsx'))
const ConversationCapabilities = (props: any) => React.createElement(ComposerMenu, {
  mode: props.mode ?? 'auto', modeDisabled: props.modeDisabled, filesDisabled: props.filesDisabled,
  onAddFiles: () => props.onAddFiles?.(), onModeChange: (mode: string) => props.onModeChange?.(mode),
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
    server: { ...config().server, connectors: [{ runtimeName: 'team', name: 'Team documents', authorization_status: 'authorized', tools: [{ name: 'write', description: 'Write a shared document' }] }] },
  }
  const state = { sessionId: 'session', instance: 1, updating: false, error: null, expert, preferencesRevision: 1,
    preferences: { connector_bindings: {}, enabled: { 'skill/notes': true, 'skill/review': false, 'mcp/workspace': false, 'mcp/team': true }, tool_states: { team: { write: false } }, builtin_tools: {} },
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

test('capability skills show only task skills and keep expert supplied skills separate', async t => {
  const { catalog, state } = capabilityFixture()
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
  assert.match(dialog.textContent!, /Review checklist/)
  assert.match(dialog.textContent!, /capabilities.skills.included/)
  assert.doesNotMatch(dialog.textContent!, /Report writer|Team documents|Bash|state_version/)
  const choices = dialog.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 1, 'required expert skill has no misleading toggle')
  await click(choices[0] as HTMLElement)
  assert.deepEqual(calls, [['session', 'skill/notes', false]])
  assert.equal(choices[0].getAttribute('aria-checked'), 'false', 'saved choices win over an older native snapshot')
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

test('capability tools group service operations and show permission restrictions', async t => {
  const { catalog, state } = capabilityFixture()
  const calls: unknown[] = []
  const view = await mount(t, ConversationCapabilities, { config: catalog, sessionResources: { session: state }, loadResources: async () => {},
    setSessionToolEnabled: async (sessionId: string, server: string, name: string, enabled: boolean) => {
      calls.push([sessionId, server, name, enabled])
      settings.setState({ sessionResources: { session: { ...state, preferences: { ...state.preferences, tool_states: { team: { write: enabled } } } } } })
    },
  }, { sessionId: 'session', onManage: () => {} })
  await openCapabilities(view, 'tools')
  const dialog = activeSubmenu()!
  assert.doesNotMatch(dialog.textContent!, /Meeting notes|Report writer|Review checklist/)
  assert.equal(dialog.querySelectorAll('[role="menuitemcheckbox"]').length, 0, 'details start collapsed')
  await click([...dialog.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(b => b.textContent?.includes('Team documents'))!)
  let choices = dialog.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 1)
  await click(choices[0] as HTMLElement)
  assert.deepEqual(calls, [['session', 'team', 'write', true]])
  assert.equal(choices[0].getAttribute('aria-checked'), 'true')
  await click([...dialog.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(b => b.textContent?.includes('capabilities.tools.builtin'))!)
  choices = dialog.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 3, 'internal skill loading is not exposed as a tool toggle')
  assert.match(dialog.textContent!, /capabilities.issues.restricted/)
  const bash = [...dialog.querySelectorAll('[role="menuitemcheckbox"]')].find(item => item.textContent?.includes('Bash'))!
  assert.equal(bash.getAttribute('aria-disabled'), 'true')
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

async function openCapabilities(view: ParentNode, section: string) {
  await click(button('composer.actions', view))
  await click(button('capabilities.' + section + '.label', document.querySelector('.composer-options-menu')!))
}

function activeSubmenu(): HTMLElement | null {
  return document.querySelector('.capability-submenu[data-open]')
}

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
  }, { sessionId: 'session', onManage: () => {}, onAddFiles: () => calls.push('files') })
  await click(button('composer.actions', view))
  const main = document.querySelector('.composer-options-menu')!
  assert.doesNotMatch(main.textContent!, /composer.permissions/)
  await click(button('composer.addAttachment', main))
  assert.deepEqual(calls, ['files'])
  await openCapabilities(view, 'rules')
  const menu = activeSubmenu()!
  assert.match(menu.textContent!, /Team language/)
  assert.match(menu.textContent!, /capabilities.rules.required/)
  assert.doesNotMatch(menu.textContent!, /capabilities.rules.whenApplied/)
  const choices = menu.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(choices.length, 2, 'only the rule the server requires loses its switch')
  assert.deepEqual([...choices].map(choice => [choice.textContent!.includes('Team tone'), choice.getAttribute('aria-checked')]),
    [[true, 'true'], [false, 'false']], 'a team rule the server leaves optional starts on and stays switchable')
  await click(choices[0] as HTMLElement)
  assert.deepEqual(calls, ['files', ['session', 'rule/server/optional', false]])
  const remaining = activeSubmenu()!.querySelectorAll('[role="menuitemcheckbox"]')
  assert.equal(remaining[0].getAttribute('aria-checked'), 'false')
  await click(remaining[1] as HTMLElement)
  assert.deepEqual(calls, ['files', ['session', 'rule/server/optional', false], ['session', 'rule/server/personal', true]])
  assert.equal(activeSubmenu()!.querySelectorAll('[role="menuitemcheckbox"]')[1].getAttribute('aria-checked'), 'true')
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
  assert.deepEqual([...view.querySelectorAll('[data-resource-category]')].map((node) => node.getAttribute('data-resource-category')), ['team', 'mine', 'shared'],
    'rules keep all three categories now that they can be shared')
  const row = (name: string) => button(name, view).closest('[role="listitem"]')!
  assert.match(row('Required rule').textContent!, /settings.rules.required/)
  assert.equal(row('Required rule').querySelector('[role="switch"]'), null, 'a required rule has no default to change')
  const toggle = row('Optional rule').querySelector<HTMLElement>('[role="switch"]')!
  assert.match(toggle.getAttribute('aria-label')!, /Optional rule/)
  assert.equal(toggle.getAttribute('aria-checked'), 'true', 'team rules are on by default')
  await click(toggle)
  assert.deepEqual(saved, [['rule/server/optional', false]], 'the switch saves the new-conversation default')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  const mine = row('My rule').querySelector<HTMLElement>('[role="switch"]')!
  assert.equal(mine.getAttribute('aria-checked'), 'false', 'personal rules stay off until the expert or the user asks for them')
  await click(mine)
  assert.deepEqual(saved, [['rule/server/optional', false], ['rule/server/mine', true]])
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
    getRecipients: async (...args: unknown[]) => { reads.push(args); return [] },
    searchUsers: async () => [],
    shareResource: async () => {},
  })
  assert.equal(view.querySelectorAll('[aria-label="settings.resources.actions: Received rule"]').length, 0, 'received rules have no owner actions')
  await click(button('settings.resources.actions: My rule'))
  await click([...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.resources.sharing.action') as HTMLElement)
  const dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.resources.sharing.title: My rule/)
  assert.match(dialog.textContent!, /settings.resources.sharing.ruleHint/, 'the dialog says the recipient decides, and that required is not set here')
  assert.deepEqual(reads, [['rule', 'mine']])
})

const tick = () => new Promise((resolve) => setImmediate(resolve))
async function mount(t: TestContext, Component: React.ComponentType<any>, state: Record<string, unknown> = {}, props: Record<string, unknown> = {}) {
  settings = create(() => ({ config: config(), loading: false, error: null, ...state }))
  messages.length = 0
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
  const result = [...parent.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].find((node) => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(result, `Missing button: ${label}`)
  return result as HTMLButtonElement
}
async function click(element: HTMLElement) {
  await React.act(async () => {
    element.click()
    await tick()
  })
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

test('skill import previews selected ZIPs before confirmation and keeps progress and results in the dialog', async (t) => {
  t.mock.method(importHost, 'pickFiles', async () => [{ name: 'first.zip', uri: 'file:///first.zip' }, { name: 'second.zip', uri: 'file:///second.zip' }])
  const sources = [
    { path: '/first.zip', name: 'first.zip', skillName: 'first', description: 'First instructions', fileCount: 2 },
    { path: '/second.zip', name: 'second.zip', skillName: 'second', description: 'Second instructions', fileCount: 1 },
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
  await click(button('settings.skills.import'))
  await click([...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.skills.fromZip') as HTMLElement)
  assert.deepEqual(discovered, [['file:///first.zip', 'file:///second.zip']])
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
    finish([first, { path: '/second.zip', name: 'second', error: 'HTTP 409: duplicate' }])
    await tick()
  })
  const results = dialog.querySelector('[aria-label="settings.skills.importResults"]')!
  assert.match(results.textContent!, /first.*settings.skills.importedLabel/)
  assert.match(results.textContent!, /second.*settings.skills.importConflict.*settings.skills.importFailedLabel/)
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
  const choose = async () => {
    await click(button('settings.skills.import'))
    await click([...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.skills.fromFolder') as HTMLElement)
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
    getRecipients: async (...args: unknown[]) => { reads.push(args); return [alice] },
    searchUsers: async () => [bob],
    shareResource: async (kind: string, id: string, ids: string[], remove = false) => { writes.push([kind, id, ids, remove]) },
    listCredentials: async () => [],
    createCredential: async (...args: unknown[]) => { credentials.push(args) },
  })
  await click(button('settings.resources.actions: My connector'))
  await click([...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.resources.sharing.action') as HTMLElement)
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
  assert.deepEqual(writes, [['connector', 'mine-connector', ['alice'], true], ['connector', 'mine-connector', ['bob'], false]])
  await click(button('settings.resources.sharing.close', dialog))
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
    getRecipients: async (...args: unknown[]) => { reads.push(args); return [{ id: 'recipient', name: 'Recipient', email: 'recipient@example.test' }] },
    shareResource: async (...args: unknown[]) => { writes.push(args) },
    getResource: async () => { throw new Error('Received expert details must use the visible catalog') },
  })
  assert.equal(document.querySelector('[aria-label="settings.resources.actions: Received expert"]'), null)
  assert.equal(document.querySelector('[aria-label="settings.resources.actions: Team expert"]'), null)
  await click(button('settings.resources.actions: My server expert'))
  await click([...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'settings.resources.sharing.action') as HTMLElement)
  assert.deepEqual(reads, [['expert', 'mine-expert']])
  let dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /settings.resources.sharing.expertHint/)
  await click(button('settings.resources.sharing.revoke', dialog))
  assert.deepEqual(writes, [['expert', 'mine-expert', ['recipient'], true]])
  await click(button('settings.resources.sharing.close', dialog))
  await click(button('Received expert'))
  dialog = document.querySelector('[role="dialog"]')!
  assert.match(dialog.textContent!, /Expert instructions/)
  assert.match(dialog.textContent!, /settings.experts.dependenciesUnavailable/)
})

test('creating a server expert saves selected dependencies by ID and uses the server creation endpoint', async (t) => {
  const data = config()
  data.server.rules = [{ id: 'rule-id', name: 'Rule', ownership_type: 'user', user: { id: 'me', name: 'Owner' } }]
  data.server.skills = [{ id: 'skill-id', name: 'Skill', ownership_type: 'system' }]
  data.server.connectors = [{ id: 'connector-id', name: 'Connection', authorization_mode: 'none', authorization_status: 'not_required' }]
  const saved: unknown[] = []
  await mount(t, ExpertsSection, { config: data, saveResource: async (...args: unknown[]) => { saved.push(args); return {} } })
  await click(button('settings.experts.addTitle'))
  await type('server-expert-name', 'Reviewer')
  await type('server-expert-prompt', 'Review the project')
  for (const id of ['expert-rule-rule-id', 'expert-skill-skill-id', 'expert-connector-connector-id']) {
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
  await type('server-expert-name', 'Renamed')
  await submit()
  assert.deepEqual(saved, [['expert', { name: 'Renamed' }, 'expert-id', '"7"']])
})

test('connector detail load errors are distinct from save conflicts and reload restores editable fields', async (t) => {
  let reads = 0
  const writes: unknown[][] = []
  const resource = { id: 'connection', name: 'My connection', url: 'https://mcp.example.test', description: 'Saved description', authorization_mode: 'none' }
  await mount(t, ConnectorDialog, {
    getResource: async () => {
      if (++reads === 1) throw { data: { details: 'resource_revision_unavailable' } }
      return { resource, etag: '"1"' }
    },
    saveResource: async (...args: unknown[]) => { writes.push(args) },
  }, { id: resource.id, onClose: () => {} })
  const error = document.querySelector('[role="alert"]')!
  assert.match(error.textContent!, /settings.resources.versionUnavailable/)
  assert.doesNotMatch(error.textContent!, /settings.resources.changed/)
  assert.equal(button('settings.common.save').disabled, true)
  await click(button('settings.resources.reload'))
  assert.equal(reads, 2)
  assert.equal((document.getElementById('connector-name') as HTMLInputElement).value, resource.name)
  assert.equal((document.getElementById('connector-url') as HTMLInputElement).value, resource.url)
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.equal(button('settings.common.save').disabled, false)
  await type('connector-name', 'Renamed')
  await submit()
  assert.deepEqual(writes, [['connector', { name: 'Renamed', description: resource.description, url: resource.url, authorization_mode: 'none', authorization_method: null }, resource.id, '"1"']])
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
  await click(button('Close'))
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
    advanced_config: { context_window_tokens: 320000, max_output_tokens: 16000, supports_vision: true },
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
  for (const category of ['team', 'shared'])
    assert.equal(view.querySelector(`[data-resource-category="${category}"]`)!.querySelectorAll('[data-slot="dropdown-menu-trigger"]').length, 0)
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
    [{ display_name: 'Updated name', model_id: detail.model_id, protocol: detail.protocol, base_url: detail.base_url, advanced_config: detail.advanced_config }, 'model-1'],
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
  await click(button('Reviewer', view))
  assert.equal((document.getElementById('e-id') as HTMLInputElement).disabled, true)
  await type('e-name', 'Code reviewer')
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
  await click(button('settings.models.addTitle', view))
  await type('model-name', 'Daily assistant')
  await type('model-upstream', 'upstream-model')
  await type('model-url', 'https://model.invalid/v1')
  await type('model-context', '200000')
  await type('model-output', '10000')
  assert.equal(button('settings.common.save').disabled, true)
  await submit()
  assert.deepEqual(writes, [])
  await type('model-key', 'test-only-credential')
  await submit()
  assert.deepEqual(writes, [
    [
      {
        display_name: 'Daily assistant',
        model_id: 'upstream-model',
        protocol: 'openai_chat_completions',
        base_url: 'https://model.invalid/v1',
        api_key: 'test-only-credential',
        advanced_config: { context_window_tokens: 200000, max_output_tokens: 10000, supports_vision: false },
      },
      undefined,
    ],
  ])
  assert.equal(document.querySelector('[role="dialog"]'), null)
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
  const view = await mount(t, LocalToolsSection, {
    config: data,
    saveMcp: async (value: unknown) => {
      writes.push(value)
    },
  })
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
    const opener = button('Same model', view.querySelector(`[data-resource-category="${category}"]`)!)
    await React.act(async () => opener.focus())
    await click(opener)
    const dialog = document.querySelector('[role="dialog"]')!
    assert.match(dialog.textContent!, new RegExp(`public-${i}`))
    assert.match(dialog.textContent!, /OpenAI Responses/)
    assert.ok(dialog.textContent!.includes((320000).toLocaleString()))
    assert.match(dialog.textContent!, /Author/)
    assert.equal(dialog.querySelectorAll('form, input, textarea, [role="combobox"], [role="switch"]').length, 0)
    await React.act(async () => {
      document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await tick()
    })
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.equal(document.activeElement, opener, 'Escape restores focus to the resource name for keyboard navigation')
  }
})

test('team and shared skill names load read-only instructions by resource ID', async (t) => {
  const data: any = config()
  data.server.skills = ['system', 'user'].map((ownership_type, i) => ({
    id: `skill-${i}`,
    ownership_type,
    user: { id: 'other', name: 'Owner' },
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
    await click(button('same-skill', view.querySelector(`[data-resource-category="${category}"]`)!))
    const dialog = document.querySelector('[role="dialog"]')!
    assert.ok(dialog.textContent!.includes(`Instructions for skill-${i}`))
    assert.match(dialog.textContent!, /Shared instructions/)
    assert.match(dialog.textContent!, /Development/)
    assert.equal(dialog.querySelectorAll('form, input, textarea').length, 0)
    await click(button('settings.common.close'))
  }
  assert.deepEqual(reads, ['skill-0', 'skill-1'])
})

test('unavailable skill instructions can be refreshed, and dismissed reads never reopen the dialog', async (t) => {
  const data: any = config()
  data.server.skills = [{ id: 'team-skill', ownership_type: 'system', name: 'Team skill', description: 'Instructions', ready: true, version: 'v1', tags: [] }]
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
      if (reads === 1) throw new Error('skill_content_unavailable')
      if (reads === 2) return { content: 'Recovered instructions' }
      return new Promise((resolve) => {
        finish = resolve
      })
    },
  })
  await click(button('Team skill', view))
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.skills.contentUnavailable/)
  await click(button('settings.resources.reload'))
  assert.equal(refreshes, 1)
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /Recovered instructions/)
  await click(button('settings.common.close'))
  await click(button('Team skill', view))
  assert.ok(document.querySelector('[role="status"]'))
  await click(button('settings.common.close'))
  await React.act(async () => {
    finish({ content: 'Late instructions' })
    await tick()
  })
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('draft skill commands use package names and omit disabled, internal, and ambiguous skills', () => {
  const { draftSkillCommands } = load(resolve(source, 'widgets/capabilities/capability-choices.ts'))
  const catalog = { ...config(), resourceSkills: [
    { id: 'skill/notes', name: 'Friendly notes title', commandName: 'notes', description: 'Write notes', invokable: true },
    { id: 'skill/hidden', name: 'hidden', commandName: 'hidden', description: '', invokable: false },
    { id: 'skill/duplicate-a', name: 'Duplicate A', commandName: 'duplicate', description: '', invokable: true },
    { id: 'skill/duplicate-b', name: 'Duplicate B', commandName: 'duplicate', description: '', invokable: true },
  ] }
  assert.deepEqual(draftSkillCommands(catalog, '', []), [{ name: 'notes', description: 'Write notes' }])
  assert.deepEqual(draftSkillCommands(catalog, '', [{ kind: 'resource', id: 'skill/notes', enabled: false }]), [])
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

test('local MCP editor prefills masked environment keys with blank values and sends them back blank', async (t) => {
  const data: any = config()
  data.mcp = [{ name: 'Filesystem', transport: 'stdio', command: 'npx', env: { ROOT: '/project', TOKEN: '' }, maskedKeys: { env: ['TOKEN', 'API_KEY'] } }]
  const writes: any[] = []
  const view = await mount(t, LocalToolsSection, { config: data, saveMcp: async (value: unknown) => { writes.push(value) } })
  await click(button('Filesystem', view))
  const env = document.getElementById('s-env') as HTMLTextAreaElement
  assert.equal(env.value, 'ROOT=/project\nTOKEN=\nAPI_KEY=', 'masked keys appear as blank lines after the visible values')
  assert.match(document.body.textContent!, /settings\.tools\.maskedHint/)
  await submit()
  // 空值行原样提交：运行时把空值当作“保留已保存的值”
  assert.deepEqual(writes.at(-1)[0].env, { ROOT: '/project', TOKEN: '', API_KEY: '' })
})

test('local MCP editor prefills masked request headers and omits the hint when nothing is masked', async (t) => {
  const data: any = config()
  data.mcp = [
    { name: 'Remote', transport: 'streamable-http', url: 'https://mcp.invalid', headers: {}, maskedKeys: { headers: ['Authorization'] } },
    { name: 'Plain', transport: 'streamable-http', url: 'https://plain.invalid' },
  ]
  const writes: any[] = []
  const view = await mount(t, LocalToolsSection, { config: data, saveMcp: async (value: unknown) => { writes.push(value) } })
  await click(button('Remote', view))
  const headers = document.getElementById('s-headers') as HTMLTextAreaElement
  assert.equal(headers.value, 'Authorization: ')
  assert.match(document.body.textContent!, /settings\.tools\.maskedHint/)
  await submit()
  assert.deepEqual(writes.at(-1)[0].headers, { Authorization: '' })
  await click(button('Plain', view))
  assert.equal((document.getElementById('s-headers') as HTMLTextAreaElement).value, '')
  assert.doesNotMatch(document.body.textContent!, /settings\.tools\.maskedHint/)
})
