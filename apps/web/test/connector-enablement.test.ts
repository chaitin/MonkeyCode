/**
 * [INPUT]: 依赖真实设置组件与默认偏好仓库、JSDOM、可控的 ACP 和宿主替身。
 * [OUTPUT]: 验证目录占位与按需读取的工具数、凭证摘要、引导、目录同步、取消和重试；已知凭证不触发全量同步，新增或变化的凭证在慢同步期间可见，同步后才能启用。工具搜索覆盖名称与说明，切换凭证隔离迟到目录，配置凭证不写全局开关。提交缺失凭证字段时聚焦首错并拦截写入和浏览器授权。
 * [POS]: 连接器的交互回归。通过真实菜单验证工具读取、凭证切换与重试，并检查工具开关的草稿和会话作用域；确认凭证后新草稿复用绑定，启用开关仍独立。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, Fragment, useState } from 'react'
import type { StoreApi, UseBoundStore } from 'zustand'
import type { AgentCredential } from '@monkeyai/protocol'
import type { ServerConnector } from '../src/features/settings/store.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const gateway = { url: 'https://example.invalid/mcp', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' } as const
const credential = (patch: Partial<AgentCredential> = {}): AgentCredential => ({
  id: 'credential', connector_id: 'docs', user: null, name: 'Work', revision: 1,
  authorization_status: 'authorized', connection_status: 'unknown', mcp_gateway: gateway, tools: [], ...patch,
})
const connector = (patch: Partial<ServerConnector> = {}): ServerConnector => ({
  id: 'docs', runtimeName: 'documents', name: 'Documents', ownership_type: 'system',
  authorization_mode: 'independent', authorization_method: 'http_header', capabilities: ['catalog', 'invoke'], credentials: [], ...patch,
})
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

test('catalog counts only usable credentials without aggregating different credential tool catalogs', async t => {
  await fixture(t, connector({ tools: [{ name: 'not_a_shared_catalog' }], credentials: [
    credential(), credential({ id: 'second' }),
    credential({ id: 'no-gateway', mcp_gateway: undefined }),
    credential({ id: 'revoked', authorization_status: 'revoked' }),
    credential({ id: 'pending', authorization_status: 'authorization_required' }),
  ] }))
  const row = document.querySelector('[data-resource-row]')!
  assert.match(row.textContent!, /settings.tools.catalog.availableCredentials count=2/)
  assert.equal(row.querySelector('.connector-resource-tools'), null)
  assert.doesNotMatch(row.textContent!, /settings.credentials.status.connected/)
})

test('catalog setup entry opens credentials without enabling the connector', async t => {
  const f = await fixture(t)
  await f.click(f.button('settings.tools.catalog.credentialsFor name=Documents'))
  assert.ok(f.button('settings.credentials.add'))
  assert.equal(document.querySelector('[role="dialog"]')?.textContent?.includes('settings.credentials.enableHint'), false)
  assert.deepEqual(f.writes, [])
})

test('catalog shows a tool count when the list includes tools and a details link when it omits them', async t => {
  const item = connector({ authorization_mode: 'none', tools: [{ name: 'search' }] })
  const f = await fixture(t, item)
  const toolsButton = () => f.button('settings.tools.catalog.toolsFor name=Documents')
  assert.equal(toolsButton().textContent, 'settings.tools.toolCount count=1')
  await act(async () => f.settings.setState(({ config }) => ({ config: { ...config, server: { connectors: [{ ...item, tools: undefined }] } } })))
  assert.equal(toolsButton().textContent, 'settings.tools.availableTools')
  await f.click(toolsButton())
  assert.equal(document.querySelector('.connector-tools-toolbar h3 span')?.textContent, '0')
  assert.deepEqual(f.writes, [])
})

test('an empty list placeholder opens live tools that can be searched without reloading', async t => {
  const f = await fixture(t, connector({ authorization_mode: 'centralized', tools: [] }))
  let loads = 0
  f.settings.setState({ getConnectorTools: async () => { loads++; return [
    { name: 'airport_weather', description: 'Read airport forecasts' },
    { name: 'browser_control', description: 'Click, type and capture browser screenshots' },
  ] } })
  const toolsButton = f.button('settings.tools.catalog.toolsFor name=Documents')
  assert.equal(toolsButton.textContent, 'settings.tools.availableTools')
  await f.click(toolsButton)
  assert.equal(document.querySelector('.connector-tools-toolbar h3 span')?.textContent, '2')
  const search = document.querySelector<HTMLInputElement>('[aria-label="settings.tools.catalog.search"]')!
  const names = () => [...document.querySelectorAll('.connector-tools-list .tool-name')].map(node => node.textContent)
  assert.deepEqual(names(), ['airport_weather', 'browser_control'])
  await f.input(search, 'AIRPORT forecasts')
  assert.deepEqual(names(), ['airport_weather'])
  await f.input(search, 'screenshots')
  assert.deepEqual(names(), ['browser_control'])
  await f.click(document.querySelector<HTMLElement>('.connector-tools-list summary')!)
  assert.ok(document.querySelector('.connector-tools-list details[open]'))
  assert.match(document.querySelector('.connector-tools-list .tool-catalog-body')!.textContent!, /Click, type and capture browser screenshots/)
  await f.input(search, 'missing')
  assert.deepEqual(names(), [])
  assert.match(document.querySelector('.connector-tools [role="status"]')!.textContent!, /settings.tools.catalog.noMatches/)
  await f.click(f.button('settings.resources.clearSearch'))
  assert.deepEqual(names(), ['airport_weather', 'browser_control'])
  assert.equal(loads, 1)
  assert.deepEqual(f.writes, [])
})

test('tool catalogs isolate credential changes and allow retrying a failed read', async t => {
  const f = await fixture(t, connector({ credentials: [credential(), credential({ id: 'personal', name: 'Personal' })] }))
  let finishWork!: (tools: { name: string }[]) => void
  let personalLoads = 0
  f.settings.setState({ getConnectorTools: async (_id: string, id: string) => {
    if (id === 'credential') return new Promise(resolve => { finishWork = resolve })
    if (++personalLoads === 1) throw new Error('catalog_failed')
    return [{ name: 'personal_search' }]
  } })
  await f.click(f.button('Documents'))
  const radios = [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
  await f.click(radios[0])
  assert.ok(document.querySelector('.connector-tools [role="status"]'))
  await f.click(radios[1])
  assert.match(document.querySelector('.connector-tools [role="alert"]')!.textContent!, /catalog_failed/)
  await f.click(f.button('settings.resources.reload'))
  await act(async () => { finishWork([{ name: 'work_private_tool' }]); await tick() })
  assert.deepEqual([...document.querySelectorAll('.connector-tools-list .tool-name')].map(node => node.textContent), ['personal_search'])
  assert.equal(personalLoads, 2)
  assert.deepEqual(f.writes, [])
})

async function fixture(t: TestContext, item = connector(), enabled?: boolean, scope?: 'draft' | 'session') {
  const dom = createMarkdownDom()
  const window = document.defaultView! as Window & typeof globalThis
  const globals = ['HTMLInputElement', 'HTMLButtonElement', 'Document', 'ShadowRoot', 'SVGElement', 'PointerEvent']
  const previous = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  window.PointerEvent ??= window.MouseEvent as typeof PointerEvent
  globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))
  const writes: [string, boolean][] = [], creations: unknown[][] = [], opened: string[] = [], messages: string[] = []
  const sessionWrites: unknown[][] = [], credentialWrites: unknown[][] = [], changes: any[] = []
  const location = { pathname: scope === 'session' ? '/sessions/session' : '/' }
  let account = { id: 'account', user: { id: 'me' } }
  const failures = new Map<string, Error>()
  let listCalls = 0, refreshCalls = 0, preferenceSaves = 0
  let settings: UseBoundStore<StoreApi<Record<string, any>>>
  const refresh = { run: async () => {} }
  async function requestConfig(method: string, params: any) {
    if (method === '_monkeyai/preferences/connector-credential/set') {
      if (failures.has('remember')) throw failures.get('remember')
      return { connectorId: params.connectorId, credentialId: params.credentialId, viewRevision: (settings.getState().config.viewRevision ?? 0) + 1 }
    }
    if (method === '_monkeyai/resources/preferences/change') {
      preferenceSaves++
      const { id, enabled } = params.change
      const config = settings.getState().config
      if (enabled !== config.resourcePreferences.enabled[id]) writes.push([id, enabled])
      if (failures.has('enable')) throw failures.get('enable')
      return { ...config, resourcePreferences: { ...config.resourcePreferences, enabled: { ...config.resourcePreferences.enabled, [id]: enabled } } }
    }
    assert.equal(method, '_monkeyai/config/sync')
    refreshCalls++
    await refresh.run()
    return { ...settings.getState().config, resourceSyncStatus: { connectors: { error: failures.get('refresh')?.message } } }
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    'react-router': { useLocation: () => location },
    sonner: { toast: { success: (text: string) => messages.push(text), error: (text: string) => messages.push(text) } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/features/settings/store': { useSettings: (select: any) => settings(select) },
    '@/services/acp': { connect: async () => ({ request: requestConfig }) },
    '@/entities/account/store': { useAuth: (select: any) => select({ account }) },
    '@/features/sessions/store': { useSessions: (select: any) => select({ ready: true }) },
    '@/services/host': { host: { openExternal: async (url: string) => { opened.push(url) } } },
  })
  settings = loader.load(loader.source('features/settings/store.ts')).useSettings
  settings.setState({
    config: {
      defaultResourceChanges: true,
      resourcePreferences: { enabled: enabled === undefined ? {} : { 'mcp/server/docs': enabled }, connector_bindings: {}, tool_states: {}, builtin_tools: {} },
      resourceSkills: [], resourceRules: [], expertSummaries: [],
      mcp: [], server: { connectors: [item] },
    },
    sessionResources: { session: { sessionId: 'session', preferences: { enabled: { 'mcp/server/docs': enabled ?? false }, connector_bindings: {}, tool_states: {}, builtin_tools: {} } } },
    loadResources: async () => {},
    setSessionResourceEnabled: async (...args: [string, string, boolean]) => {
      sessionWrites.push(args)
      if (failures.has('session')) throw failures.get('session')
      const state = settings.getState().sessionResources.session
      settings.setState({ sessionResources: { session: { ...state, error: null, preferences: { ...state.preferences, enabled: { ...state.preferences.enabled, [args[1]]: args[2] } } } } })
    },
    setSessionCredential: async (...args: [string, string, string]) => {
      credentialWrites.push(args)
      if (failures.has('session')) throw failures.get('session')
      const state = settings.getState().sessionResources.session
      settings.setState({ sessionResources: { session: { ...state, error: null, preferences: { ...state.preferences,
        enabled: { ...state.preferences.enabled, 'mcp/server/docs': true }, connector_bindings: { docs: args[2] } } } } })
    },
    loading: false,
    needsRestart: false,
    listCredentials: async () => {
      listCalls++
      if (failures.has('list')) throw failures.get('list')
      return settings.getState().config.server.connectors[0].credentials ?? []
    },
    getConnectorTools: async () => [],
    getCredential: async (_id: string, credentialId: string) => ({ credential: item.credentials?.find(value => value.id === credentialId), etag: 'revision' }),
    createCredential: async (...args: unknown[]) => {
      creations.push(args)
      if (failures.has('create')) throw failures.get('create')
      publishCredential()
      return { credential: credential(), etag: 'revision' }
    },
    authorizeConnector: async () => ({ id: 'authorization', authorization_url: 'https://example.invalid/oauth' }),
    getConnectorAuthorization: async () => {
      if (failures.has('oauth')) return { status: 'failed' }
      publishCredential()
      return { status: 'succeeded', credential_id: 'credential' }
    },
  })
  function publishCredential() {
    settings.setState(({ config }) => ({ config: { ...config, server: { ...config.server, connectors: [{ ...item, credentials: [credential()] }] } } }))
  }
  const { createRoot } = await import('react-dom/client')
  const { ToolsSection } = loader.load(loader.source('pages/settings/sections/ToolsSection.tsx'))
  const { ComposerMenu } = loader.load(loader.source('features/sessions/ComposerMenu.tsx'))
  const { ConversationCapabilities } = loader.load(loader.source('widgets/capabilities/ConversationCapabilities.tsx'))
  const { useDraftResourceChange } = loader.load(loader.source('widgets/capabilities/useDraftResourceChange.ts'))
  const { ConnectorSetupDialog } = loader.load(loader.source('pages/settings/sections/ConnectorSetupDialog.tsx'))
  const { useConnectorSetup } = loader.load(loader.source('features/settings/connector-setup.ts'))
  const { replaceDraftChange, draftPreferences } = loader.load(loader.source('widgets/capabilities/capability-choices.ts'))
  let currentChanges: any[] = []
  function Screen() {
    const [draft, setDraft] = useState<any[]>([])
    const changeDraft = useDraftResourceChange(JSON.stringify([account.id, location.pathname]), (change: any) => { changes.push(change); setDraft(previous => replaceDraftChange(previous, change)) })
    currentChanges = draft
    if (!scope) return createElement(ToolsSection)
    return createElement(Fragment, null,
      createElement(ComposerMenu, { children: (close: () => void) => createElement(ConversationCapabilities, {
        ...(scope === 'session' ? { sessionId: 'session' } : { draft: { changes: draft, onChange: changeDraft, onExpertChange() {} } }),
        onCloseMenu: close, onManage: (section: string) => messages.push('manage:' + section),
      }) }),
      createElement(ConnectorSetupDialog))
  }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    globals.forEach((name, index) => previous[index] ? Object.defineProperty(globalThis, name, previous[index]!) : Reflect.deleteProperty(globalThis, name))
    dom.close()
  })
  await act(async () => { root.render(createElement(Screen)); await tick() })
  function button(label: string, parent: ParentNode = document): HTMLButtonElement {
    const result = [...parent.querySelectorAll<HTMLButtonElement>('button, [role="menuitem"]')].find(node => node.getAttribute('aria-label') === label || node.textContent === label || (node.getAttribute('data-slot') === 'dropdown-menu-sub-trigger' && node.querySelector('span')?.textContent === label))
    assert.ok(result, `Missing button: ${label}`)
    return result
  }
  const toggle = () => scope ? document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="settings.liveResources.toggle name=Documents"]')!
    : container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="settings.liveResources.defaultToggle name=Documents"]')!
  const click = async (element: HTMLElement) => { await act(async () => { element.click(); await tick() }); await dom.settle() }
  const input = async (id: string | HTMLInputElement, value: string) => {
    const element = typeof id === 'string' ? document.getElementById(id) as HTMLInputElement : id
    assert.ok(element)
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
      element.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  const submit = async () => {
    const form = document.querySelector('form')!
    assert.ok(form)
    await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await tick() })
    await dom.settle()
  }
  const addHeaders = async () => {
    await click(button('settings.credentials.add'))
    await input('credential-name', 'Work')
    await input('credential-value-0', 'Bearer secret')
    await submit()
  }
  const openTools = async () => { await click(button('composer.actions')); await click(button('capabilities.tools.label')) }
  const currentEnabled = () => scope === 'session' ? settings.getState().sessionResources.session.preferences.enabled['mcp/server/docs']
    : draftPreferences(settings.getState().config, currentChanges).enabled['mcp/server/docs']
  const navigate = async (pathname: string) => { location.pathname = pathname; await act(async () => root.render(createElement(Screen))) }
  const switchAccount = async () => { account = { id: 'other', user: { id: 'other' } }; await act(async () => root.render(createElement(Screen))) }
  return { settings, writes, creations, opened, messages, failures, listCalls: () => listCalls, toggle, button, click, input, submit, addHeaders,
    newDraft: () => act(async () => root.render(createElement(Screen, { key: 'next-draft' }))),
    sessionWrites, credentialWrites, changes, openTools, currentEnabled, navigate, switchAccount, setup: useConnectorSetup, refresh, refreshCalls: () => refreshCalls, preferenceSaves: () => preferenceSaves,
    nextConversationEnabled: () => draftPreferences(settings.getState().config, []).enabled['mcp/server/docs'] }
}

test('credential validation focuses the name, add-header button and incomplete row before writing', async t => {
  const f = await fixture(t)
  await f.click(f.toggle())
  await f.click(f.button('settings.credentials.add'))
  await f.click(f.button('settings.common.save'))
  assert.equal(document.activeElement?.id, 'credential-name')
  await f.input('credential-name', 'Work')
  await f.click(document.querySelector<HTMLElement>('button[aria-label^="settings.credentials.removeHeader"]')!)
  await f.submit()
  assert.equal(document.activeElement?.id, 'credential-add-header')
  assert.match(document.getElementById('credential-add-header-error')!.textContent!, /headerRequired/)
  await f.click(f.button('settings.tools.addHeader'))
  await f.submit()
  assert.equal(document.activeElement?.id, 'credential-header-0')
  await f.input('credential-header-0', 'X-API-Key')
  await f.submit()
  assert.equal(document.activeElement?.id, 'credential-value-0')
  assert.match(document.getElementById('credential-value-0-error')!.textContent!, /headerValueRequired/)
  assert.deepEqual(f.creations, [])
  await f.input('credential-value-0', 'example')
  await f.submit()
  assert.deepEqual(f.creations, [['docs', { name: 'Work', http_headers: { 'X-API-Key': 'example' } }]])
})

test('missing credentials open guidance; saving headers keeps the connector off until enabled', async t => {
  const f = await fixture(t)
  await f.click(f.toggle())
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.match(document.body.textContent!, /settings.credentials.enableHint/)
  assert.equal(f.button('settings.credentials.enable').disabled, true)
  assert.deepEqual(f.writes, [])
  await f.addHeaders()
  assert.deepEqual(f.creations, [['docs', { name: 'Work', http_headers: { Authorization: 'Bearer secret' } }]])
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false', 'a newly available unique credential must not enable through the fallback default')
  assert.equal(f.button('settings.credentials.enable').disabled, false)
  await f.click(f.button('settings.credentials.enable'))
  assert.deepEqual(f.writes, [['mcp/server/docs', true]])
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

for (const [name, item] of [
  ['no authentication', connector({ authorization_mode: 'none', authorization_status: 'not_required', mcp_gateway: gateway })],
  ['centralized authentication', connector({ authorization_mode: 'centralized', authorization_status: 'authorized', mcp_gateway: gateway })],
  ['an available credential', connector({ credentials: [credential()] })],
] as const) {
  test(`${name} can be enabled directly without credential guidance`, async t => {
    const f = await fixture(t, item)
    assert.equal(f.toggle().getAttribute('aria-checked'), 'false', 'authorization alone must not enable the settings switch')
    assert.equal(f.nextConversationEnabled(), false)
    await f.click(f.toggle())
    assert.deepEqual(f.writes, [['mcp/server/docs', true]])
    assert.equal(f.listCalls(), 0)
    assert.equal(document.querySelector('[role="dialog"]'), null)
  })
}

for (const [name, value] of [
  ['revoked', credential({ authorization_status: 'revoked' })],
  ['authorization required', credential({ authorization_status: 'authorization_required' })],
  ['missing gateway', credential({ mcp_gateway: undefined })],
] as const) {
  test(`${name} credentials do not bypass guidance and cancelling leaves the connector disabled`, async t => {
    const f = await fixture(t, connector({ credentials: [value] }), false)
    await f.click(f.toggle())
    assert.equal(f.button('settings.credentials.enable').disabled, true)
    await f.click(f.button('settings.common.cancel'))
    assert.deepEqual(f.writes, [])
    assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
    assert.equal(document.querySelector('[role="dialog"]'), null)
  })
}

test('disabling a connector never requires credentials', async t => {
  const f = await fixture(t, connector(), true)
  await f.click(f.toggle())
  assert.deepEqual(f.writes, [['mcp/server/docs', false]])
  assert.equal(f.listCalls(), 0)
  assert.equal(document.querySelector('[role="dialog"]'), null)
})

test('cancelling after saving a credential keeps the connector disabled', async t => {
  const f = await fixture(t)
  await f.click(f.toggle())
  await f.addHeaders()
  await f.click(f.button('settings.common.cancel'))
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  assert.deepEqual(f.writes, [])
  await f.click(f.toggle())
  assert.deepEqual(f.writes.at(-1), ['mcp/server/docs', true])
  assert.equal(document.querySelector('[role="dialog"]'), null, 'the saved credential is reused on the next attempt')
})

test('credential save failures retain input without enabling and allow retry', async t => {
  const f = await fixture(t, connector(), false)
  f.failures.set('create', new Error('Credential save failed'))
  await f.click(f.toggle())
  await f.addHeaders()
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Credential save failed/)
  assert.equal((document.getElementById('credential-value-0') as HTMLInputElement).value, 'Bearer secret')
  assert.deepEqual(f.writes, [])
  f.failures.delete('create')
  await f.submit()
  await f.click(f.button('settings.credentials.enable'))
  assert.deepEqual(f.writes, [['mcp/server/docs', true]])
  assert.equal(f.preferenceSaves(), 1)
})

test('credential loading and enable failures keep guidance open for retry', async t => {
  const f = await fixture(t, connector(), false)
  f.failures.set('list', new Error('Credentials unavailable'))
  await f.click(f.toggle())
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Credentials unavailable/)
  assert.equal(f.button('settings.credentials.enable').disabled, true)
  f.failures.delete('list')
  await f.click(f.button('settings.resources.reload'))
  await f.addHeaders()
  f.failures.set('enable', new Error('Preference save failed'))
  await f.click(f.button('settings.credentials.enable'))
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Preference save failed/)
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  f.failures.delete('enable')
  await f.click(f.button('settings.credentials.enable'))
  assert.equal(f.creations.length, 1, 'retrying enable must not create another credential')
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
})

test('OAuth guidance opens the host authorization flow and waits for successful authorization', async t => {
  const f = await fixture(t, connector({ authorization_method: 'oauth' }), false)
  await f.click(f.toggle())
  await f.click(f.button('settings.credentials.add'))
  assert.equal(document.getElementById('credential-value-0'), null)
  await f.click(f.button('settings.tools.authorize'))
  assert.equal(document.activeElement?.id, 'credential-name')
  assert.deepEqual(f.opened, [])
  await f.input('credential-name', 'Work')
  await f.click(f.button('settings.tools.authorize'))
  assert.deepEqual(f.opened, ['https://example.invalid/oauth'])
  assert.deepEqual(f.writes, [])
  assert.match(document.body.textContent!, /settings.tools.awaitingAuthorization/)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); await tick() })
  assert.equal(f.button('settings.credentials.enable').disabled, false)
  await f.click(f.button('settings.credentials.enable'))
  assert.deepEqual(f.writes, [['mcp/server/docs', true]])
})

test('failed OAuth authorization leaves the connector off and offers reauthorization', async t => {
  const f = await fixture(t, connector({ authorization_method: 'oauth', credentials: [credential({ authorization_status: 'authorization_required' })] }), false)
  f.failures.set('oauth', new Error('Authorization failed'))
  await f.click(f.toggle())
  await f.click(f.button('settings.credentials.reauthorize'))
  await f.click(f.button('settings.tools.authorize'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); await tick() })
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /settings.tools.authorizationFailed/)
  assert.equal(f.button('settings.tools.authorize').disabled, false)
  assert.deepEqual(f.writes, [])
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
})

for (const scope of ['draft', 'session'] as const) {
  for (const entry of ['list', 'detail'] as const) {
    test(`composer ${scope} ${entry} switch configures credentials before enabling only that conversation`, async t => {
      const f = await fixture(t, connector(), undefined, scope)
      const defaults = structuredClone(f.settings.getState().config.resourcePreferences)
      assert.equal(f.nextConversationEnabled(), false)
      await f.openTools()
      if (entry === 'detail') await f.click(document.querySelector<HTMLElement>('[data-connector-id="server/docs"]')!)
      await f.click(f.toggle())
      assert.equal(document.querySelector('.composer-options-menu'), null, 'the menu closes without unmounting the credential dialog')
      assert.match(document.querySelector('[role="dialog"]')!.textContent!, /settings.credentials.enableSelectionHint/)
      assert.equal(f.currentEnabled(), false)
      assert.equal(f.button('settings.credentials.enable').disabled, true)
      await f.addHeaders()
      assert.equal(f.currentEnabled(), false, 'configuration must not implicitly enable a draft through new defaults')
      await f.click(f.button('settings.credentials.enable'))
      assert.equal(f.currentEnabled(), true)
      if (scope === 'draft') assert.deepEqual(f.changes.at(-1), { kind: 'connector_credential', connectorId: 'docs', credentialId: 'credential' })
      else assert.deepEqual(f.credentialWrites, [['session', 'docs', 'credential']])
      assert.deepEqual(f.writes, [], 'configuring a conversation never writes the global switch')
      assert.deepEqual(f.settings.getState().config.resourcePreferences, scope === 'draft'
        ? { ...defaults, connector_bindings: { ...defaults.connector_bindings, docs: 'credential' } }
        : defaults)
      assert.equal(f.nextConversationEnabled(), false)
      await f.openTools()
      assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
    })
  }

  test(`composer ${scope} cancellation preserves the disabled choice after credentials are saved`, async t => {
    const f = await fixture(t, connector(), undefined, scope)
    assert.equal(f.nextConversationEnabled(), false)
    await f.openTools()
    await f.click(f.toggle())
    await f.addHeaders()
    await f.click(f.button('settings.common.cancel'))
    assert.equal(f.currentEnabled(), false)
    assert.deepEqual(f.credentialWrites, [])
    assert.deepEqual(f.writes, [])
    assert.equal(f.nextConversationEnabled(), false, 'cancellation must not enable the connector in settings or future conversations')
    assert.equal(f.setup.getState().request, null)
    await f.openTools()
    assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  })

  test(`composer ${scope} can enable a configured connector directly and disable it without credential setup`, async t => {
    const f = await fixture(t, connector({ credentials: [credential()] }), false, scope)
    await f.openTools()
    assert.equal(f.button('capabilities.tools.label').getAttribute('aria-label'), 'capabilities.tools.label')
    await f.click(f.toggle())
    assert.equal(f.currentEnabled(), true)
    assert.equal(f.button('capabilities.tools.label').getAttribute('aria-label'), 'capabilities.tools.label · 1')
    assert.equal(document.querySelector('[role="dialog"]'), null)
    await f.click(f.toggle())
    assert.equal(f.currentEnabled(), false)
    assert.equal(f.button('capabilities.tools.label').getAttribute('aria-label'), 'capabilities.tools.label')
    assert.equal(f.listCalls(), 0)
    assert.deepEqual(f.writes, [])
  })
}

for (const scope of ['draft', 'session'] as const) {
  test(`composer ${scope} lists several credentials in the connector details and enables on choice`, async t => {
    const f = await fixture(t, connector({ credentials: [credential(), credential({ id: 'personal', name: 'Personal' })] }), false, scope)
    await f.openTools()
    await f.click(f.toggle())
    // 有凭证可选只是没定：不弹设置页，进详情把凭证列出来选
    assert.equal(document.querySelector('[role="dialog"]'), null)
    const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    assert.deepEqual(options.map(option => option.querySelector('.capability-name')?.textContent), ['Work', 'Personal'])
    assert.equal(f.currentEnabled(), false, 'an unresolved credential must not enable the conversation')
    assert.deepEqual(f.sessionWrites, []); assert.deepEqual(f.credentialWrites, [])
    await f.click(options[1])
    if (scope === 'session') assert.deepEqual(f.credentialWrites, [['session', 'docs', 'personal']])
    else assert.deepEqual(f.changes, [{ kind: 'connector_credential', connectorId: 'docs', credentialId: 'personal' }])
    assert.equal(f.currentEnabled(), true)
    assert.deepEqual(f.writes, [], 'choosing a credential for one conversation never rewrites the defaults')
    assert.equal(document.querySelector('[role="menuitemradio"]'), null, 'the picker gives way to the tool list once a credential is chosen')
  })
}

test('composer loads enabled connector tools, searches unopened catalogs and preserves draft switches', async t => {
  const item = connector({ authorization_mode: 'centralized', authorization_status: 'authorized', tools: [] })
  const other = { ...item, id: 'other', runtimeName: 'other', name: 'Other' }
  const f = await fixture(t, item, true, 'draft')
  const config = f.settings.getState().config
  const calls: string[] = []
  let finish!: (tools: { name: string }[]) => void
  await act(async () => f.settings.setState({ config: { ...config, server: { ...config.server, connectors: [item, other] } },
    getConnectorTools: async (id: string) => {
      calls.push(id)
      if (id === item.id) return new Promise(resolve => { finish = resolve })
      return [{ name: 'airport_lookup' }]
    },
  }))
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-connector-id="server/${id}"]`)!
  await f.openTools()
  assert.deepEqual(calls, ['docs'])
  assert.match(row('docs').textContent!, /session.loading/)
  assert.match(row('other').textContent!, /settings.tools.availableTools/)
  await f.click(row('docs'))
  assert.ok(document.querySelector('[data-composer-connector-detail] [role="status"]'))
  await act(async () => finish([{ name: 'search' }, { name: 'weather' }]))
  const tool = document.querySelector<HTMLElement>('[role="menuitemcheckbox"][title="search"]')!
  assert.equal(tool.getAttribute('aria-checked'), 'true')
  await f.click(tool)
  assert.equal(tool.getAttribute('aria-checked'), 'false')
  assert.deepEqual(f.changes, [{ kind: 'mcp_tool', server: 'server/docs', name: 'search', enabled: false }])
  await f.click(f.button('capabilities.tools.back'))
  assert.match(row('docs').textContent!, /capabilities.tools.toolCount count=2/)
  await f.input(document.querySelector<HTMLInputElement>('.capability-panel input')!, 'airport')
  assert.equal(row('docs'), null)
  await f.click(row('other'))
  assert.ok(document.querySelector('[role="menuitemcheckbox"][title="airport_lookup"]'))
  assert.deepEqual(calls, ['docs', 'other'])
  assert.deepEqual(f.writes, [])
})

test('composer isolates live catalogs by credential, retries failed reads and respects an empty resolved session', async t => {
  const item = connector({ credentials: [credential(), credential({ id: 'personal', name: 'Personal' })] })
  const f = await fixture(t, item, true, 'session')
  const calls: (string | undefined)[] = []
  let finish!: (tools: { name: string }[]) => void
  const bind = async (id: string) => act(async () => f.settings.setState(({ sessionResources }) => {
    const session = sessionResources.session
    return { sessionResources: { session: { ...session, preferences: { ...session.preferences, connector_bindings: { docs: id } } } } }
  }))
  f.settings.setState({ getConnectorTools: async (_id: string, credentialId?: string) => {
    calls.push(credentialId)
    if (credentialId === 'credential') return new Promise(resolve => { finish = resolve })
    if (calls.length === 2) throw new Error('catalog unavailable')
    return [{ name: 'personal_search' }]
  } })
  await bind('credential')
  await f.openTools()
  await f.click(document.querySelector<HTMLElement>('[data-connector-id="server/docs"]')!)
  await bind('personal')
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /catalog unavailable/)
  await f.click(f.button('session.retry'))
  await act(async () => finish([{ name: 'work_private' }]))
  const detail = document.querySelector('[data-composer-connector-detail]')!
  assert.match(detail.textContent!, /personal_search/)
  assert.doesNotMatch(detail.textContent!, /work_private/)
  await act(async () => f.settings.setState(({ sessionResources }) => ({
    sessionResources: { session: { ...sessionResources.session, connectors: [{ ...item, credential_id: 'personal', tools: [] }] } },
  })))
  assert.match(detail.textContent!, /capabilities.tools.noAvailableTools/)
  assert.doesNotMatch(detail.textContent!, /personal_search/)
  assert.deepEqual(calls, ['credential', 'personal', 'personal'])
})

test('composer does not silently replace an invalid saved binding with another available credential', async t => {
  const f = await fixture(t, connector({ credentials: [credential()] }), false, 'session')
  const state = f.settings.getState().sessionResources.session
  await act(async () => f.settings.setState({ sessionResources: { session: { ...state, preferences: { ...state.preferences, connector_bindings: { docs: 'revoked' } } } } }))
  await f.openTools()
  await f.click(f.toggle())
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.deepEqual(f.sessionWrites, [])
  assert.deepEqual(f.credentialWrites, [])
  const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  assert.deepEqual(options.map(option => option.getAttribute('aria-checked')), ['false'], 'the remaining credential is offered, never preselected')
  await f.click(options[0])
  assert.deepEqual(f.credentialWrites, [['session', 'docs', 'credential']])
})

test('a late credential confirmation cannot enable the draft after leaving the setup page', async t => {
  const f = await fixture(t, connector(), undefined, 'draft')
  let finish!: () => void
  const original = f.settings.getState().rememberConnectorCredential
  await act(async () => f.settings.setState({ rememberConnectorCredential: async (...args: unknown[]) => {
    await new Promise<void>(resolve => { finish = resolve }); await original(...args)
  } }))
  await f.openTools()
  await f.click(f.toggle())
  await f.addHeaders()
  await f.click(f.button('settings.credentials.enable'))
  await f.navigate('/projects/next')
  await act(async () => { finish(); await tick() })
  assert.equal(f.settings.getState().config.resourcePreferences.connector_bindings.docs, 'credential')
  assert.equal(f.currentEnabled(), false)
  assert.deepEqual(f.changes, [])
})

test('a remembered credential is reused only after the user enables the next conversation', async t => {
  const f = await fixture(t, connector({ credentials: [credential(), credential({ id: 'personal', name: 'Personal' })] }), undefined, 'draft')
  assert.equal(f.nextConversationEnabled(), false)
  await f.openTools()
  await f.click(f.toggle())
  await f.click([...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')][1])
  assert.equal(f.settings.getState().config.resourcePreferences.connector_bindings.docs, 'personal')
  await f.newDraft()
  assert.equal(f.nextConversationEnabled(), false, 'remembering a credential must not change the default switch')
  await f.openTools()
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false')
  await f.click(f.toggle())
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  assert.equal(f.nextConversationEnabled(), false, 'enabling this draft leaves the next conversation off')
  await f.click(document.querySelector<HTMLElement>('[data-connector-id="server/docs"]')!)
  assert.equal(document.querySelector('[role="menuitemradio"]'), null, 'nothing to pick: the remembered credential is in effect')
  assert.equal(document.querySelector('[role="combobox"]')?.textContent, 'Personal')
})

test('an already enabled unauthorized connection offers a direct repair action instead of only retry', async t => {
  const f = await fixture(t, connector(), true, 'session')
  const state = f.settings.getState().sessionResources.session
  await act(async () => f.settings.setState({ sessionResources: { session: { ...state, error: 'Documents: authorization required' } } }))
  await f.openTools()
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Documents: authorization required/)
  await f.click(f.button('capabilities.tools.configureConnection name=Documents'))
  assert.deepEqual(f.sessionWrites, [['session', 'mcp/server/docs', false]])
  assert.ok(document.querySelector('[role="dialog"]'))
  await f.addHeaders()
  await f.click(f.button('settings.credentials.enable'))
  assert.deepEqual(f.credentialWrites, [['session', 'docs', 'credential']])
  assert.equal(f.settings.getState().sessionResources.session.error, null)
  assert.deepEqual(f.writes, [])
})

test('required connections can configure credentials without attempting to disable an expert dependency', async t => {
  const f = await fixture(t, connector(), true, 'session')
  const state = f.settings.getState().sessionResources.session
  await act(async () => f.settings.setState({ sessionResources: { session: { ...state, expert: { skills: [], connectors: [{ connector_id: 'docs', required: true }] } } } }))
  await f.openTools()
  assert.equal(f.toggle().getAttribute('aria-disabled'), 'true')
  await f.click(f.button('capabilities.tools.configureConnection name=Documents'))
  assert.deepEqual(f.sessionWrites, [])
  await f.addHeaders()
  await f.click(f.button('settings.credentials.enable'))
  assert.deepEqual(f.credentialWrites, [['session', 'docs', 'credential']])
})

test('connector details provide a configuration action even before the connection is enabled', async t => {
  const f = await fixture(t, connector(), false, 'session')
  await f.openTools()
  await f.click(document.querySelector<HTMLElement>('[data-connector-id="server/docs"]')!)
  await f.click(f.button('capabilities.tools.configureCredential'))
  assert.ok(document.querySelector('[role="dialog"]'))
  assert.equal(document.querySelector('.composer-options-menu'), null)
  assert.deepEqual(f.sessionWrites, [])
  assert.deepEqual(f.writes, [])
})

test('composer OAuth configuration and session save retries do not change default switches', async t => {
  const f = await fixture(t, connector({ authorization_method: 'oauth' }), false, 'session')
  await f.openTools()
  await f.click(f.toggle())
  await f.click(f.button('settings.credentials.add'))
  await f.input('credential-name', 'Work')
  await f.click(f.button('settings.tools.authorize'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); await tick() })
  assert.equal(f.currentEnabled(), false)
  f.failures.set('session', new Error('Session save failed'))
  await f.click(f.button('settings.credentials.enable'))
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Session save failed/)
  assert.equal(f.currentEnabled(), false)
  f.failures.delete('session')
  await f.click(f.button('settings.credentials.enable'))
  assert.equal(f.currentEnabled(), true)
  assert.deepEqual(f.opened, ['https://example.invalid/oauth'])
  assert.deepEqual(f.writes, [])
})

for (const transition of ['navigate', 'switchAccount'] as const) {
  test(`credential guidance closes on ${transition} without enabling the previous conversation`, async t => {
    const f = await fixture(t, connector(), false, 'session')
    await f.openTools()
    await f.click(f.toggle())
    if (transition === 'navigate') await f.navigate('/sessions/other')
    else await f.switchAccount()
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.equal(f.setup.getState().request, null)
    assert.deepEqual(f.credentialWrites, [])
  })
}

test('credential setup does not depend on saving global defaults', async t => {
  const f = await fixture(t, connector(), undefined, 'draft')
  f.failures.set('enable', new Error('Default preference save failed'))
  await f.openTools()
  await f.click(f.toggle())
  assert.ok(document.querySelector('[role="dialog"]'))
  assert.ok(f.setup.getState().request)
  assert.equal(f.currentEnabled(), false)
  assert.equal(f.nextConversationEnabled(), false)
  await f.addHeaders()
  await f.click(f.button('settings.credentials.enable'))
  assert.equal(f.currentEnabled(), true)
  assert.equal(f.preferenceSaves(), 0)
  assert.deepEqual(f.writes, [])
  assert.equal(f.nextConversationEnabled(), false)
})

test('explicit default switches survive credential catalog refreshes', async t => {
  const f = await fixture(t, connector({ credentials: [credential()] }), true)
  assert.equal(f.nextConversationEnabled(), true)
  await act(async () => f.settings.setState(({ config }) => ({ config: { ...config, server: { ...config.server, connectors: [connector()] } } })))
  assert.equal(f.nextConversationEnabled(), true, 'losing authorization does not rewrite an explicit enable choice')
  assert.equal(f.toggle().getAttribute('aria-checked'), 'true')
  await act(async () => f.settings.getState().setResourceEnabled('mcp/server/docs', false))
  await act(async () => f.settings.setState(({ config }) => ({ config: { ...config, server: { ...config.server, connectors: [connector({ credentials: [credential()] })] } } })))
  assert.deepEqual(f.writes, [['mcp/server/docs', false]])
  assert.equal(f.preferenceSaves(), 1, 'only the explicit switch change writes preferences')
  assert.equal(f.nextConversationEnabled(), false)
  assert.equal(f.toggle().getAttribute('aria-checked'), 'false', 'restoring authorization must not turn the switch back on')
})

test('known credentials appear without starting a full configuration refresh', async t => {
  const f = await fixture(t, connector({ credentials: [credential(), credential({ id: 'personal' })] }))
  f.refresh.run = () => new Promise<void>(() => {})
  await f.click(f.button('settings.tools.catalog.credentialsFor name=Documents'))
  assert.equal(document.querySelectorAll('[role="radio"]').length, 2)
  assert.equal(f.refreshCalls(), 0)
})

for (const existing of [false, true]) test(`${existing ? 'changed' : 'new'} credentials appear while catalog synchronization is pending`, async t => {
  const f = await fixture(t, connector({ credentials: existing ? [credential()] : [] }), false, 'session')
  const latest = credential({ revision: 2, config_revision: 2 })
  f.settings.setState({ listCredentials: async () => [latest] })
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  f.refresh.run = async () => {
    await pending
    const config = f.settings.getState().config
    f.settings.setState({ config: { ...config, server: { ...config.server, connectors: [connector({ credentials: [latest] })] } } })
  }
  await act(async () => { f.setup.getState().show({ connectorId: 'docs', onEnable: async () => {} }); await tick() })
  assert.match(document.querySelector('[role="radio"]')!.textContent!, /Work/)
  assert.equal(f.button('settings.credentials.enable').disabled, true, '旧版本的网关信息不能放行新凭证')
  assert.equal(f.refreshCalls(), 1)
  await act(async () => { finish(); await tick() })
  assert.equal(f.button('settings.credentials.enable').disabled, false)
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.equal(f.refreshCalls(), 1, '目录更新后不重复同步')
})

test('newly listed credentials refresh the older connector catalog before enabling', async t => {
  const f = await fixture(t, connector(), false, 'session')
  let unavailable = true
  await act(async () => f.settings.setState({ listCredentials: async () => {
    if (unavailable) throw new Error('Credential lookup failed')
    return [credential()]
  } }))
  f.refresh.run = async () => {
    const config = f.settings.getState().config
    f.settings.setState({ config: { ...config, server: { ...config.server, connectors: [connector({ credentials: [credential()] })] } } })
  }
  await f.openTools()
  await f.click(f.toggle())
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Credential lookup failed/)
  unavailable = false
  await f.click(f.button('settings.resources.reload'))
  assert.ok(document.querySelector('[role="radio"][aria-checked="true"]'))
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.equal(f.button('settings.credentials.enable').disabled, false)
  assert.ok(f.refreshCalls() > 0 && f.refreshCalls() <= 2, 'catalog updates settle without a refresh loop')
  await f.click(f.button('settings.credentials.enable'))
  assert.deepEqual(f.credentialWrites, [['session', 'docs', 'credential']])
  assert.deepEqual(f.writes, [])
})

test('connector catalog synchronization failures remain visible and retryable', async t => {
  const f = await fixture(t, connector(), false, 'session')
  f.settings.setState({ listCredentials: async () => [credential()] })
  f.failures.set('refresh', new Error('Connector catalog unavailable'))
  await f.openTools()
  await f.click(f.toggle())
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Connector catalog unavailable/)
  assert.equal(f.button('settings.credentials.enable').disabled, true)
  f.failures.delete('refresh')
  f.refresh.run = async () => {
    const config = f.settings.getState().config
    f.settings.setState({ config: { ...config, server: { ...config.server, connectors: [connector({ credentials: [credential()] })] } } })
  }
  await f.click(f.button('settings.resources.reload'))
  assert.equal(document.querySelector('[role="alert"]'), null)
  await f.click(f.button('settings.credentials.enable'))
  assert.equal(f.currentEnabled(), true)
})

test('unrelated model synchronization errors do not block connector credential setup', async t => {
  const f = await fixture(t, connector(), false, 'session')
  f.settings.setState({ listCredentials: async () => [credential()] })
  f.refresh.run = async () => {
    const config = f.settings.getState().config
    f.settings.setState({ config: { ...config, server: { ...config.server, connectors: [connector({ credentials: [credential()] })] }, models: { status: { error: 'Models unavailable' } } } })
  }
  await f.openTools()
  await f.click(f.toggle())
  assert.equal(document.querySelector('[role="alert"]'), null)
  assert.equal(f.button('settings.credentials.enable').disabled, false)
  await f.click(f.button('settings.credentials.enable'))
  assert.equal(f.currentEnabled(), true)
  assert.deepEqual(f.writes, [])
})
