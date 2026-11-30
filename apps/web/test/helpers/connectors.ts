/**
 * [INPUT]: 依赖真实连接器目录、会话菜单、设置仓库和隔离 DOM。调用方可传入桌面离线词表的 i18next 实例。
 * [OUTPUT]: 提供连接器与凭据样本、表单操作及账号和会话写入记录。
 * [POS]: 连接器启用与多语言测试共用同一入口。授权页和服务请求由本地替身承接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, Fragment, useState } from 'react'
import type { StoreApi, UseBoundStore } from 'zustand'
import type { AgentCredential } from '@monkeyai/protocol'
import type { ServerConnector } from '../../src/features/settings/store.ts'
import { createMarkdownDom } from './markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './load-source.ts'

import type { i18n as I18n } from 'i18next'

export const gateway = { url: 'https://example.invalid/mcp', transport: 'streamable_http', authentication: 'api_key', required_scope: 'mcp:invoke' } as const
export const credential = (patch: Partial<AgentCredential> = {}): AgentCredential => ({
  id: 'credential', connector_id: 'docs', user: null, name: 'Work', revision: 1,
  authorization_status: 'authorized', connection_status: 'unknown', mcp_gateway: gateway, tools: [], ...patch,
})
export const connector = (patch: Partial<ServerConnector> = {}): ServerConnector => ({
  id: 'docs', runtimeName: 'documents', name: 'Documents', ownership_type: 'system',
  authorization_mode: 'independent', authorization_method: 'http_header', capabilities: ['catalog', 'invoke'], credentials: [], ...patch,
})
export const tick = () => new Promise<void>(resolve => setImmediate(resolve))

export async function fixture(t: TestContext, item = connector(), enabled?: boolean, scope?: 'draft' | 'session', locale?: I18n) {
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
  const fallback = fakeTranslation()
  const label = (key: string, values: Record<string, unknown> = {}) => locale ? locale.t(key, values) : fallback.useTranslation().t(key, values)
  const loader = createSourceLoader({
    ...(locale ? {} : { 'react-i18next': fallback }),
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
  const toggle = () => {
    const text = label(scope ? 'settings.liveResources.toggle' : 'settings.liveResources.defaultToggle', { name: 'Documents' })
    return (scope ? document : container).querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${text}"]`)!
  }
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
    await click(button(label('settings.credentials.add')))
    await input('credential-name', 'Work')
    await input('credential-value-0', 'Bearer secret')
    await submit()
  }
  const openTools = async () => { await click(button(label('composer.actions'))); await click(button(label('capabilities.tools.label'))) }
  const currentEnabled = () => scope === 'session' ? settings.getState().sessionResources.session.preferences.enabled['mcp/server/docs']
    : draftPreferences(settings.getState().config, currentChanges).enabled['mcp/server/docs']
  const navigate = async (pathname: string) => { location.pathname = pathname; await act(async () => root.render(createElement(Screen))) }
  const switchAccount = async () => { account = { id: 'other', user: { id: 'other' } }; await act(async () => root.render(createElement(Screen))) }
  return { settings, writes, creations, opened, messages, failures, listCalls: () => listCalls, toggle, button, click, input, submit, addHeaders,
    newDraft: () => act(async () => root.render(createElement(Screen, { key: 'next-draft' }))),
    sessionWrites, credentialWrites, changes, openTools, currentEnabled, navigate, switchAccount, setup: useConnectorSetup, refresh, refreshCalls: () => refreshCalls, preferenceSaves: () => preferenceSaves,
    nextConversationEnabled: () => draftPreferences(settings.getState().config, []).enabled['mcp/server/docs'] }
}
