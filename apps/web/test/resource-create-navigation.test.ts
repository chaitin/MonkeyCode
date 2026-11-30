/**
 * [INPUT]: 依赖真实资源目录、创建菜单、筛选浮层、表单及 React DOM，替换设置仓库与宿主。
 * [OUTPUT]: 验证创建时的字段定位、规则与手动技能的正文校验、已有技能包的编辑兼容，以及创建、导入、取消和编辑后的目录状态。待审草稿显示单号；模型回执缺失时保留原目录。
 * [POS]: 资源创建后的导航回归，覆盖五类资源、媒体模型、本地 MCP 与部分导入成功。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'

const dom = createMarkdownDom()
window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
const { createRoot } = await import('react-dom/client')
after(() => dom.close())
// 各类资源用不同形状的目录夹具，保存时更新真实分区订阅的仓库。
const reviewNotices: string[] = []
let settings: UseBoundStore<StoreApi<any>>
const auth = create(() => ({ account: { user: { id: 'me' }, server: { url: 'https://server.test' } } }))
const { load, source } = createSourceLoader({
  'react-i18next': fakeTranslation(),
  'react-router': {
    useNavigate: () => () => {},
    useLocation: () => ({ pathname: '/', search: '', hash: '', state: null, key: 'default' }),
  },
  '@hugeicons/react': { HugeiconsIcon: () => null },
  '@hugeicons/core-free-icons': {},
  sonner: { toast: { message(text: string) { reviewNotices.push(text) }, success(text: string) { reviewNotices.push(text) }, error() {} } },
  '@/entities/account/store': { useAuth: auth },
  '@/features/settings/store': { useSettings: (select: any) => settings(select) },
  '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true }) },
  '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
  '@/services/host': { host: { pickFiles: async () => [{ name: 'resource.zip', uri: '/resource.zip' }], pickFolders: async () => ['/skills'] }, windowTarget: () => undefined },
  '@/shared/markdown/Markdown': { Markdown: ({ text }: { text: string }) => React.createElement('div', null, text) },
})
const sections = Object.fromEntries(['Models', 'Experts', 'Rules', 'Skills', 'Tools'].map(name => [name, load(source(`pages/settings/sections/${name}Section.tsx`))[name + 'Section']]))
const { ResourceDialog } = load(source('pages/settings/ResourceEditor.tsx'))
const tick = () => new Promise(resolve => setImmediate(resolve))
const resource = (id: string, input: any) => ({
  id, resourceId: 'skill/server/' + id, source: 'mine', ownership_type: 'user', user: { id: 'me', name: 'Me' },
  name: 'created-resource', description: '', content: '', prompt: '', version: '1', revision: 1, required: false,
  available: true, issues: [], skills: [], tags: [], runtimeName: id, authorization_status: 'not_required',
  model: input.model_id, context_window_tokens: 200000, ...input,
})

function save(kind: string, input: any, id = kind + '-new') {
  const item = resource(id, input), config = settings.getState().config
  if (kind === 'model') settings.setState({ config: { ...config, models: { ...config.models, all: [...config.models.all.filter((item: any) => item.id !== id), item] } } })
  else {
    const key = kind + 's'
    settings.setState({ config: { ...config, server: { ...config.server, [key]: [...config.server[key].filter((item: any) => item.id !== id), item] } } })
  }
  return { resource: item, etag: 'v1' }
}

async function mount(t: TestContext, component: React.ComponentType<any>, state: Record<string, unknown> = {}, props: Record<string, unknown> = {}) {
  settings = create(() => ({
    loading: false, error: null, skillPackages: {},
    config: {
      resourcePreferences: { connector_bindings: {}, enabled: {}, tool_states: {}, builtin_tools: {} },
      resourceSkills: [], resourceRules: [], rulesReady: true, expertIssues: {}, expertSummaries: [], skills: [],
      models: { all: [], status: { keyPrefix: 'test' }, thinking: {} }, experts: [], mcp: [],
      server: { experts: [], skills: [], rules: [], connectors: [] },
    },
    saveResource: async (kind: string, input: any, id?: string) => save(kind, input, id),
    saveModel: async (input: any, id?: string) => ({ id: save('model', input, id).resource.id }),
    createSkill: async (input: any) => save('skill', input),
    getSkillTags: async () => ({ version: 'v1', tags: [] }),
    saveMcp: async (mcp: any[]) => settings.setState((state: any) => ({ config: { ...state.config, mcp } })),
    getResource: async (kind: string, id: string) => ({ resource: settings.getState().config.server[kind + 's'].find((item: any) => item.id === id), etag: 'v1' }),
    ...state,
  }))
  const view = document.createElement('div')
  view.setAttribute('data-settings-scroll', '')
  document.body.append(view)
  const root = createRoot(view)
  await React.act(async () => { root.render(React.createElement(component, props)); await tick() })
  t.after(async () => { await React.act(async () => root.unmount()); view.remove() })
  return { view, root }
}

function button(label: string, parent: ParentNode = document): HTMLElement {
  const found = [...parent.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  assert.ok(found, `missing button: ${label}`)
  return found
}
async function click(node: HTMLElement) {
  await React.act(async () => { node.click(); await tick() })
}
async function seedCatalog(section: string) {
  const kinds: Record<string, string> = { Models: 'model', Experts: 'expert', Rules: 'rule', Skills: 'skill', Tools: 'connector' }
  const kind = kinds[section]
  assert.ok(kind)
  await React.act(async () => {
    for (const category of ['team', 'shared']) save(kind, {
      name: 'existing-' + category, display_name: 'existing-' + category,
      source: category, ownership_type: category === 'team' ? 'system' : 'user', user: { id: 'other', name: 'Other' },
      kind: 'chat', protocol: 'openai_responses', model_id: 'existing', max_output_tokens: 8192,
    }, kind + '-' + category)
  })
}
async function defaultFilter(view: HTMLElement, textKey: string, checked?: boolean) {
  const trigger = button('settings.resources.filters', view)
  await click(trigger)
  const control = document.querySelector<HTMLElement>(`[role="switch"][aria-label="${textKey}.onlyDefaults"]`)
  assert.ok(control)
  if (checked !== undefined && control.getAttribute('aria-checked') !== String(checked)) await click(control)
  const value = control.getAttribute('aria-checked')
  await click(trigger)
  return value
}
async function fill(target: string | HTMLInputElement, value: string) {
  const input = typeof target === 'string' ? document.getElementById(target) as HTMLInputElement : target
  assert.ok(input, String(target))
  const prototype = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function submit() {
  const form = document.querySelector('form')!
  assert.ok(form)
  await React.act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick() })
}
function selected(view: HTMLElement, category: string) {
  assert.match(view.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('aria-label') ?? '', new RegExp('categories\\.' + category + '$'))
}
async function choose(kind: string) {
  const option = document.querySelector<HTMLElement>(`[data-resource-create="${kind}"]`)
  assert.ok(option)
  await click(option)
}
async function modelKind(kind: string) {
  await click(document.getElementById('model-kind')!)
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent === 'settings.models.media.' + kind)
  assert.ok(option)
  await React.act(async () => { option.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 })); option.click(); await tick() })
}

test('专家创建向导按本机与远程能力显示对应的阿语说明和入口', async t => {
  const i18n = await initTestI18n('ar')
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { ExpertCreateWizard } = loader.load(loader.source('pages/settings/sections/ExpertCreateWizard.tsx'))
  const props = { allowImport: false, onPick() {}, onClose() {} }
  const { root } = await mount(t, ExpertCreateWizard, {}, props)
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
  assert.ok(dialog().textContent!.includes(i18n.t('settings.experts.importLocalOnly')))
  assert.ok(dialog().querySelector('[data-resource-create="manual"]'))
  assert.equal(dialog().querySelector('[data-resource-create="import"]'), null)
  await React.act(async () => root.render(React.createElement(ExpertCreateWizard, { ...props, allowImport: true })))
  assert.ok(dialog().textContent!.includes(i18n.t('settings.experts.createWizardHint')))
  assert.ok(dialog().querySelector('[data-resource-create="import"]'))
})

const cases = [
  { name: 'chat model', section: 'Models', add: 'settings.models.addTitle', fields: { 'model-name': 'created-resource', 'model-upstream': 'chat-model', 'model-url': 'https://model.test/v1', 'model-key': 'test-key', 'model-context': '128000', 'model-output': '8192' } },
  ...['image', 'video'].map(kind => ({ name: kind + ' model', section: 'Models', add: 'settings.models.addTitle', kind, fields: { 'model-name': 'created-resource', 'model-url': 'https://model.test/v1', 'model-key': 'test-key' } })),
  { name: 'expert', section: 'Experts', add: 'settings.experts.create', wizard: true, fields: { 'server-expert-name': 'created-resource', 'server-expert-prompt': 'Review code' } },
  { name: 'rule', section: 'Rules', add: 'settings.rules.create', fields: { 'rule-name': 'created-resource', 'rule-content': 'Review code' } },
  { name: 'skill', section: 'Skills', add: 'settings.skills.create', wizard: true, fields: { 'skill-name': 'created-resource', 'skill-description': 'Review code', 'skill-content': 'Check the diff.' } },
  { name: 'connector', section: 'Tools', add: 'settings.tools.addTitle', fields: { 'connector-name': 'created-resource', 'connector-url': 'https://connector.test/mcp' } },
  { name: 'local MCP', section: 'Tools', add: 'settings.tools.addLocal', fields: { 's-name': 'created-resource', 's-cmd': 'mcp-test' } },
] satisfies { name: string; section: string; add: string; kind?: string; wizard?: boolean; fields: Record<string, string> }[]

for (const item of cases) test(`creating a ${item.name} reveals the personal directory and clears filters`, async t => {
  const { view } = await mount(t, sections[item.section])
  await seedCatalog(item.section)
  selected(view, 'team')
  await fill(view.querySelector<HTMLInputElement>('[data-search-field] input')!, 'unrelated search')
  const filterKey = item.section === 'Skills' ? 'settings.skills' : 'settings.resources'
  const hasDefaults = ['Rules', 'Skills', 'Tools'].includes(item.section)
  if (hasDefaults) assert.equal(await defaultFilter(view, filterKey, true), 'true')
  view.scrollTop = 100
  if (item.section === 'Tools') {
    await click(button('settings.tools.addTitle', view))
    await click(button(item.add, document.querySelector('[role="menu"]')!))
  } else await click(button(item.add, view))
  if ('wizard' in item && item.wizard) await choose('manual')
  if ('kind' in item) await modelKind(item.kind!)
  if (['expert', 'rule', 'skill'].includes(item.name)) {
    const id = Object.keys(item.fields)[0]
    assert.equal(document.getElementById(id + '-error'), null)
    await click(button('settings.common.save', document.querySelector('[role="dialog"]')!))
    assert.equal(document.activeElement?.id, id)
    if (item.name === 'skill') {
      await fill('skill-name', '中文')
      await submit()
      assert.equal(document.activeElement?.id, 'skill-name')
      assert.match(document.getElementById('skill-name-error')!.textContent!, /settings.skills.nameHint/)
    }
  }
  for (const [id, value] of Object.entries(item.fields)) {
    if (id === 'server-expert-prompt' || id === 'skill-description' || id === 'rule-content') {
      await submit()
      assert.equal(document.activeElement?.id, id)
      assert.equal(document.activeElement?.getAttribute('aria-describedby'), id + '-error')
    }
    await fill(id, value)
  }
  selected(view, 'team')
  await submit()
  assert.ok(!document.querySelector('[role="dialog"]'), 'successful save closes the form')
  selected(view, 'mine')
  assert.equal(view.querySelector<HTMLInputElement>('[data-search-field] input')!.value, '')
  if (hasDefaults) assert.equal(await defaultFilter(view, filterKey), 'false')
  assert.match(view.querySelector('ul.resource-list')?.textContent ?? '', /created-resource/)
  assert.equal(view.scrollTop, 0)
})

for (const section of ['Rules', 'Skills']) test(`${section}: cancellation and failed saves retain the tab, filters and draft`, async t => {
  const item = cases.find(item => item.section === section)!
  let finish!: () => void
  const { view } = await mount(t, sections[section], {
    saveResource: async () => { throw new Error('save failed') },
    createSkill: () => new Promise<void>((_resolve, reject) => { finish = () => reject(new Error('save failed')) }),
  })
  await seedCatalog(section)
  await click(button('settings.' + (section === 'Skills' ? 'skills' : 'resources') + '.categories.shared', view))
  await fill(view.querySelector<HTMLInputElement>('[data-search-field] input')!, 'keep search')
  const filterKey = section === 'Skills' ? 'settings.skills' : 'settings.resources'
  assert.equal(await defaultFilter(view, filterKey, true), 'true')
  const open = async () => { await click(button(item.add, view)); if ('wizard' in item) await choose('manual') }
  await open()
  await click(button('settings.common.cancel', document.querySelector('[role="dialog"]')!))
  selected(view, 'shared')
  assert.equal(await defaultFilter(view, filterKey), 'true')
  await open()
  for (const [id, value] of Object.entries(item.fields)) await fill(id, value)
  await submit()
  selected(view, 'shared')
  if (finish) await React.act(async () => { finish(); await tick() })
  selected(view, 'shared')
  assert.equal(view.querySelector<HTMLInputElement>('[data-search-field] input')!.value, 'keep search')
  assert.ok(button(filterKey + '.onlyDefaults', view.querySelector('.resource-active-filters')!))
  assert.equal((document.getElementById(section === 'Rules' ? 'rule-name' : 'skill-name') as HTMLInputElement).value, 'created-resource')
  assert.match(document.querySelector('[role="dialog"]')!.textContent!, /save failed/)
})

test('editing a rule rejects blank content and preserves Markdown, search and default filter on save', async t => {
  const write = t.mock.fn(async (kind: string, input: unknown, id: string, _etag: string) => save(kind, input, id))
  const { view } = await mount(t, sections.Rules, { saveResource: write })
  await React.act(async () => {
    save('rule', { name: 'existing-rule', content: '', required: true })
  })
  await click(button('settings.resources.categories.mine', view))
  await fill(view.querySelector<HTMLInputElement>('[data-search-field] input')!, 'existing-rule')
  assert.equal(await defaultFilter(view, 'settings.resources', true), 'true')
  await click(button('existing-rule', view))
  const body = document.querySelector<HTMLTextAreaElement>('#rule-content')!
  const saveButton = button('settings.common.save', document.querySelector('[role="dialog"]')!)
  assert.equal(body.required, true)
  assert.equal(document.getElementById('rule-content-error'), null)
  for (const blank of ['', ' \n\t', '\u0085']) {
    await fill('rule-content', blank)
    await click(saveButton)
    assert.equal(document.activeElement, body)
    assert.equal(body.getAttribute('aria-describedby'), 'rule-content-error')
    assert.ok(document.getElementById('rule-content-error')?.textContent)
    assert.equal(write.mock.callCount(), 0)
  }
  const markdown = '    keep indentation\n\n- second line\n'
  await fill('rule-content', markdown)
  assert.equal(document.getElementById('rule-content-error'), null)
  await submit()
  assert.equal(write.mock.callCount(), 1)
  assert.deepEqual(write.mock.calls[0].arguments, ['rule', { name: 'existing-rule', content: markdown }, 'rule-new', 'v1'])
  selected(view, 'mine')
  assert.equal(view.querySelector<HTMLInputElement>('[data-search-field] input')!.value, 'existing-rule')
  assert.equal(await defaultFilter(view, 'settings.resources'), 'true')
})

test('manual skill creation focuses blank instructions and submits the supplied Markdown once', async t => {
  const create = t.mock.fn(async (input: unknown) => save('skill', input))
  const { view } = await mount(t, sections.Skills, { createSkill: create })
  await click(button('settings.skills.create', view))
  await choose('manual')
  await fill('skill-name', '111')
  await fill('skill-description', '222')
  const body = document.querySelector<HTMLTextAreaElement>('#skill-content')!
  const saveButton = button('settings.common.save', document.querySelector('[role="dialog"]')!)
  assert.equal(body.required, true)
  assert.equal(body.getAttribute('aria-invalid'), null)
  for (const blank of ['', ' \n\t', '\u0085\ufeff']) {
    await fill('skill-content', blank)
    await click(saveButton)
    assert.equal(document.activeElement, body)
    assert.equal(body.getAttribute('aria-describedby'), 'skill-content-error')
    assert.ok(document.getElementById('skill-content-error')?.textContent)
    assert.equal(create.mock.callCount(), 0)
  }
  const content = '    keep indentation\n\n- do the work\n'
  await fill('skill-content', content)
  assert.equal(document.getElementById('skill-content-error'), null)
  await click(saveButton)
  assert.deepEqual(create.mock.calls.map(call => call.arguments), [[{ name: '111', description: '222', content }]])
})

test('editing an existing skill with empty instructions can still save its description', async t => {
  const manifest = { name: 'legacy', description: 'Before', content: '', revision: 1 }
  const write = t.mock.fn(async (kind: string, input: unknown, id: string, _etag: string) => save(kind, input, id))
  const { view } = await mount(t, sections.Skills, { saveResource: write, getSkillManifest: async () => manifest })
  await React.act(async () => { save('skill', manifest) })
  await click(button('settings.skills.categories.mine', view))
  await click(button('settings.resources.actions name=legacy', view))
  await click(button('settings.common.edit'))
  assert.equal(document.querySelector<HTMLTextAreaElement>('#skill-content')!.required, false)
  await fill('skill-description', 'After')
  await submit()
  assert.deepEqual(write.mock.calls.map(call => call.arguments), [['skill', { name: 'legacy', description: 'After', content: '' }, 'skill-new', 'v1']])
})

for (const successes of [0, 1, 2]) test(`skill import with ${successes} successful items switches only when something was created`, async t => {
  const sources = ['first', 'second'].map(name => ({ path: '/' + name, name, skillName: name, description: 'Instructions', fileCount: 1 }))
  const { view } = await mount(t, sections.Skills, {
    discoverSkills: async () => sources,
    importSkills: async () => sources.map((item, index) => {
      if (index < successes) save('skill', { name: item.name }, item.name)
      return { path: item.path, name: item.name, error: index < successes ? null : 'import failed' }
    }),
  })
  await click(button('settings.skills.create', view))
  await choose('zip')
  selected(view, 'team')
  await click(button('settings.skills.confirmImport count=2', document.querySelector('[role="dialog"]')!))
  selected(view, successes ? 'mine' : 'team')
  assert.ok(document.querySelector('[role="dialog"]'), 'keep the result visible, including failures')
  if (successes) assert.match(view.querySelector('ul.resource-list')!.textContent!, /first/)
  if (successes < 2) assert.match(document.querySelector('[role="dialog"]')!.textContent!, /import failed/)
})

for (const success of [false, true]) test(`expert import switches only after the expert itself is created: ${success}`, async t => {
  const { view } = await mount(t, sections.Experts, {
    discoverExpert: async () => ({ sha256: 'digest', name: 'imported-expert', description: '', skills: [], rules: [], connectors: [], ignoredFields: [] }),
    importExpert: async () => ({
      skills: [{ id: 'dependency', name: 'Imported dependency' }], rules: [],
      ...(success ? { expert: save('expert', { name: 'imported-expert' }) } : { error: 'expert failed' }),
    }),
  })
  await click(button('settings.experts.create', view))
  await choose('import')
  selected(view, 'team')
  await click(button('settings.experts.confirmImport', document.querySelector('[role="dialog"]')!))
  selected(view, success ? 'mine' : 'team')
  assert.ok(document.querySelector('[role="dialog"]'))
  if (success) assert.match(view.querySelector('ul.resource-list')!.textContent!, /imported-expert/)
})

for (const successes of [0, 1, 2]) test(`model batch with ${successes} successful items reveals created models and retains failures`, async t => {
  const { view } = await mount(t, sections.Models, {
    discoverModels: async () => [{ id: 'first' }, { id: 'second' }],
    createModels: async (inputs: any[]) => inputs.map((input, index) => index < successes
      ? { index, id: save('model', input, input.model_id).resource.id }
      : { index, error: 'model failed' }),
  })
  await click(button('settings.models.addTitle', view))
  await fill('model-url', 'https://model.test/v1')
  await fill('model-key', 'test-key')
  await click(button('settings.models.fetchModels'))
  for (const name of ['first', 'second']) await click(document.querySelector<HTMLElement>(`[role="checkbox"][aria-label="settings.models.selectModel name=${name}"]`)!)
  await submit()
  selected(view, successes ? 'mine' : 'team')
  if (successes) assert.match(view.querySelector('ul.resource-list')!.textContent!, /first/)
  if (successes < 2) assert.match(document.querySelector('[role="dialog"]')!.textContent!, /model failed/)
  else assert.ok(!document.querySelector('[role="dialog"]'))
})

test('a late save does not navigate after the form was unmounted', async t => {
  let finish!: () => void
  const { root } = await mount(t, ResourceDialog, {}, {
    title: 'Create', onSave: () => new Promise<void>(resolve => { finish = resolve }),
    onSaved: () => assert.fail('a closed page must not navigate'), onClose: () => assert.fail('already unmounted'),
  })
  await submit()
  await React.act(async () => root.render(null))
  await React.act(async () => { finish(); await tick() })
})

test('a pending rule closes its editor with the approval ID and keeps the current directory', async t => {
  const { view } = await mount(t, sections.Rules, {
    saveResource: async () => ({ resource_id: 'rule-draft', approval_id: 'review-42' }),
  })
  await click(button('settings.rules.create', view))
  await fill('rule-name', 'Review this rule')
  await fill('rule-content', 'Draft instructions')
  await submit()
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(reviewNotices.at(-1), 'settings.models.reviewPending · review-42')
  selected(view, 'team')
})

test('a model save with no receipt reports an unconfirmed result and keeps the current directory', async t => {
  const { view } = await mount(t, sections.Models, { saveModel: async () => undefined })
  const item = cases[0]
  await click(button(item.add, view))
  for (const [id, value] of Object.entries(item.fields)) await fill(id, value)
  await submit()
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.equal(reviewNotices.at(-1), 'settings.resources.sharing.outcome.unconfirmed')
  selected(view, 'team')
})
