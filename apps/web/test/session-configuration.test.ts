/**
 * [INPUT]: 依赖配置提交器、状态投影与可控连接。
 * [OUTPUT]: 验证版本捕获、专家切换失败不重放、画布独立保留，以及专家/媒体旧回执、通知和历史隔离。
 * [POS]: 多端修改会话配置的客户端回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, SessionResourceState } from '@monkeyai/protocol'
import { MONKEYAI_METHODS } from '@monkeyai/protocol/methods'
import { createSourceLoader } from './helpers/load-source.ts'
import { applyPage, applyState, applyUpdate, defaultIds, emptyView } from '../src/features/sessions/transcript.ts'

const loader = createSourceLoader({})
const { createSessionConfigurator } = loader.load(loader.source('features/sessions/configuration.ts')) as typeof import('../src/features/sessions/configuration')
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes }); return { promise, resolve } }

test('expert changes preserve canvas identity and reject stale identity projections', () => {
  let view = { ...emptyView('session', '/work'), expertId: 'monkeyai-design', configurationRevision: 5 }
  view = applyState(view, { sessionId: 'session', eventSeq: 10, finish: false, state: { configurationRevision: 5, capabilities: { design: { canvasId: 'shared-canvas', localDesignPath: '.monkeyai/design/shared-canvas' } } } }) as typeof view
  const canvas = view.design
  view = applyState(view, { sessionId: 'session', eventSeq: 12, finish: false, state: { expertId: '', pendingExpertSwitch: null, configurationRevision: 6 } }) as typeof view
  assert.equal(view.expertId, '')
  assert.equal(view.design, canvas)
  view = applyState(view, { sessionId: 'session', eventSeq: 11, finish: false, state: { expertId: 'monkeyai-design', configurationRevision: 5 } }) as typeof view
  assert.equal(view.expertId, '')
  const page: SessionHistoryPage = { session: { id: 'session', cwd: '/work', createdAt: '', updatedAt: '', mode: 'auto', status: 'idle', expertId: 'monkeyai-design', configurationRevision: 5 }, messages: [], toolCalls: {}, eventSeq: 10, olderCursor: null, newerCursor: null }
  view = applyPage(view, page, 'refresh', []) as typeof view
  assert.equal(view.expertId, '')
  assert.equal(view.design, canvas)
})

test('a lost expert-change receipt refreshes durable state without repeating the request', async () => {
  let view = { ...emptyView('session', '/work'), expertId: '', configurationRevision: 2 }, calls = 0, refreshed = 0
  const configure = createSessionConfigurator({ connect: async () => ({ request: async (_method: string, params: any) => { calls++; assert.equal(params._meta.expectedRevision, 2); throw new Error('Receipt lost') } }), epoch: () => 1, current: () => true, view: () => view, patch: (_id, change) => { view = change(view) as typeof view }, refresh: async () => { refreshed++; view = { ...view, expertId: 'monkeyai-design', configurationRevision: 3 } } })
  await assert.rejects(configure('session', '_monkeyai/session/expert/set', { sessionId: 'session', expertId: 'monkeyai-design' }), /Receipt lost/)
  assert.equal(view.expertId, 'monkeyai-design')
  assert.equal(view.configuring, false)
  assert.equal(calls, 1)
  assert.equal(refreshed, 1)
})

test('a lost mode-change receipt refreshes the actual mode without replaying the change', async () => {
  let view = { ...emptyView('session', '/work'), mode: 'auto' }, calls = 0, refreshed = 0
  const configure = createSessionConfigurator({ connect: async () => ({ request: async () => { calls++; throw new Error('Receipt lost') } }), epoch: () => 1, current: () => true, view: () => view, patch: (_id, change) => { view = change(view) }, refresh: async () => { refreshed++; view = { ...view, mode: 'bypassPermissions' } } })
  await assert.rejects(configure('session', 'session/set_mode', { sessionId: 'session', modeId: 'bypassPermissions' }), /Receipt lost/)
  assert.equal(view.mode, 'bypassPermissions')
  assert.equal(view.configuring, false)
  assert.equal(calls, 1)
  assert.equal(refreshed, 1)
})

test('switching accounts during mode recovery discards the old failure', async () => {
  let active = true, writes = 0
  const started = gate<void>(), refreshed = gate<void>()
  const configure = createSessionConfigurator({ connect: async () => ({ request: async () => { throw new Error('Receipt lost') } }), epoch: () => 1, current: () => active, view: () => emptyView('session', '/work'), patch: () => { writes++ }, refresh: async () => { started.resolve(); await refreshed.promise } })
  const pending = configure('session', 'session/set_mode', { sessionId: 'session', modeId: 'bypassPermissions' })
  await started.promise
  active = false
  refreshed.resolve()
  assert.equal(await pending, undefined, '旧账号恢复结束后不再向新页面抛错')
  assert.equal(writes, 1, '新账号视图不接受旧请求的清理')
})

test('configuration method contracts reject unsafe revisions while preserving legacy local requests', () => {
  const cases = [
    [MONKEYAI_METHODS.sessionExpertSet, { sessionId: 'session', expertId: '' }],
    [MONKEYAI_METHODS.sessionModelSet, { sessionId: 'session', model: 'model' }],
    [MONKEYAI_METHODS.sessionMediaModelsSet, { sessionId: 'session', image: null }],
    [MONKEYAI_METHODS.sessionThinkingSet, { sessionId: 'session', thinking: null }],
    [MONKEYAI_METHODS.sessionResourcesSet, { sessionId: 'session', change: {} }],
  ] as const
  for (const [method, params] of cases) {
    assert.doesNotThrow(() => method.params(params))
    assert.doesNotThrow(() => method.params({ ...params, _meta: { expectedRevision: 0 } }))
    for (const expectedRevision of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
      assert.throws(() => method.params({ ...params, _meta: { expectedRevision } }), /invalid_expectedRevision/)
    }
  }
})

test('configuration captures the observed version before waiting for a connection', async () => {
  let view = { ...emptyView('session', '/work'), configurationRevision: 2 }, calls = 0, refreshed = 0
  const ready = gate<Pick<ClientContext, 'request'>>()
  const configure = createSessionConfigurator({ connect: () => ready.promise, epoch: () => 1, current: () => true, view: () => view, patch: (_id, change) => { view = change(view) as typeof view }, refresh: async () => { refreshed++ } })
  const pending = configure('session', 'session/set_mode', { sessionId: 'session', modeId: 'plan' })
  view.configurationRevision = 3
  ready.resolve({ request: async (_method: string, params: unknown) => {
    calls++
    assert.equal((params as { _meta: { expectedRevision: number } })._meta.expectedRevision, 2)
    throw Object.assign(new Error('Invalid params'), { data: { reason: 'configuration_conflict' } })
  } })
  await assert.rejects(pending, /Invalid params/)
  assert.equal(calls, 1)
  assert.equal(refreshed, 1)
  assert.equal(view.configuring, false)
})

test('a late configuration receipt and mode notification cannot overwrite a newer view', async () => {
  let view = { ...emptyView('session', '/work'), mode: 'auto', configurationRevision: 2 }
  const response = gate<unknown>()
  const configure = createSessionConfigurator({ connect: async () => ({ request: (() => response.promise) as ClientContext['request'] }), epoch: () => 1, current: () => true, view: () => view, patch: (_id, change) => { view = change(view) as typeof view }, refresh: async () => {} })
  const pending = configure('session', 'session/set_mode', { sessionId: 'session', modeId: 'plan' })
  view = { ...view, configurationRevision: 4, mode: 'bypassPermissions' }
  response.resolve({ _meta: { configurationRevision: 3 } })
  assert.equal(await pending, undefined)
  view = applyState(view, { sessionId: 'session', eventSeq: 10, finish: false, state: { mode: 'plan', configurationRevision: 3 } }) as typeof view
  view = applyUpdate(view, { sessionId: 'session', update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }, _meta: { configurationRevision: 3 } }, defaultIds) as typeof view
  assert.equal(view.mode, 'bypassPermissions')
  assert.equal(view.configurationRevision, 4)
})

test('an older history response preserves the current model and configuration version', () => {
  const view = { ...emptyView('session', '/work'), mode: 'plan', model: 'new-model', configurationRevision: 4 }
  const page: SessionHistoryPage = { session: { id: 'session', cwd: '/work', createdAt: '', updatedAt: '', mode: 'auto', status: 'idle', model: 'old-model', configurationRevision: 3 }, messages: [], toolCalls: {}, eventSeq: 10, olderCursor: null, newerCursor: null }
  const next = applyPage(view, page, 'refresh', [])
  assert.equal(next.configurationRevision, 4)
  assert.equal(next.model, 'new-model')
  assert.equal(next.mode, 'plan')
})

test('a failed request from a previous account neither refreshes nor changes the new view', async () => {
  let active = true, writes = 0, refreshed = 0
  const response = gate<void>()
  const request: ClientContext['request'] = async () => { await response.promise; throw new Error('configuration_conflict') }
  const configure = createSessionConfigurator({ connect: async () => ({ request }), epoch: () => 1, current: () => active, view: () => emptyView('session', '/work'), patch: () => { writes++ }, refresh: async () => { refreshed++ } })
  const pending = configure('session', 'session/set_mode', { sessionId: 'session', modeId: 'plan' })
  await Promise.resolve()
  active = false
  response.resolve()
  assert.equal(await pending, undefined)
  assert.equal(writes, 1)
  assert.equal(refreshed, 0)
})

test('expert resource snapshots compare the execution revision before their local state counter', () => {
  const source = createSourceLoader({ '@/services/acp': { connect: async () => ({ request: async () => {} }) }, '@/services/host': { windowTarget: () => null } })
  const { useSettings } = source.load(source.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  const base: SessionResourceState = { sessionId: 'task', instance: 1, snapshot: { revision: 10, state_version: 100, items: [] }, updating: false, error: null, preferences: { enabled: {}, tool_states: {}, connector_bindings: {}, builtin_tools: {} }, preferencesRevision: 1, configurationRevision: 3 }
  useSettings.getState().receiveResources(base)
  useSettings.getState().receiveResources({ ...base, snapshot: { revision: 11, state_version: 1, items: [] } })
  assert.equal(useSettings.getState().sessionResources.task.snapshot!.revision, 11)
  useSettings.getState().receiveResources({ ...base, snapshot: { revision: 10, state_version: 200, items: [] } })
  assert.equal(useSettings.getState().sessionResources.task.snapshot!.revision, 11)
})

test('a resource conflict refreshes its observed version without replaying the selection', async () => {
  const original: SessionResourceState = { sessionId: 'session', instance: 1, snapshot: null, updating: false, error: null, preferences: { enabled: {}, tool_states: {}, connector_bindings: {}, builtin_tools: {} }, preferencesRevision: 1, configurationRevision: 2 }
  const latest = { ...original, configurationRevision: 3, preferences: { ...original.preferences, enabled: { 'rule/new': true } } }
  const calls: string[] = []
  const request = async (method: string, params: { _meta?: { expectedRevision: number } }) => {
    calls.push(method)
    if (method === '_monkeyai/session/resources/set') {
      assert.equal(params._meta?.expectedRevision, 2)
      throw Object.assign(new Error('Invalid params'), { data: { reason: 'configuration_conflict' } })
    }
    return latest
  }
  const source = createSourceLoader({ '@/services/acp': { connect: async () => ({ request }) }, '@/services/host': { windowTarget: () => null } })
  const { useSettings } = source.load(source.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  useSettings.getState().receiveResources(original)
  await assert.rejects(useSettings.getState().setSessionResourceEnabled('session', 'rule/old', true), /Invalid params/)
  assert.deepEqual(calls, ['_monkeyai/session/resources/set', '_monkeyai/session/resources'])
  assert.equal(useSettings.getState().sessionResources.session.configurationRevision, 3)
  useSettings.getState().receiveResources(original)
  assert.deepEqual(useSettings.getState().sessionResources.session.preferences.enabled, { 'rule/new': true })
})


test('media models follow confirmed versions across receipts, notifications and history', async () => {
  let view = { ...emptyView('session', '/work'), configurationRevision: 2, mediaImageModelId: 'current-image', mediaVideoModelId: 'current-video' }
  const response = gate<unknown>()
  const configure = createSessionConfigurator({ connect: async () => ({ request: (async (method: string, params: any) => {
    assert.equal(method, '_monkeyai/session/media-models/set')
    assert.equal(params._meta.expectedRevision, 2)
    return response.promise
  }) as ClientContext['request'] }), epoch: () => 1, current: () => true, view: () => view, patch: (_id, change) => { view = change(view) as typeof view }, refresh: async () => {} })
  const pending = configure('session', '_monkeyai/session/media-models/set', { sessionId: 'session', image: 'requested' })
  await Promise.resolve()
  view = applyState(view, { sessionId: 'session', eventSeq: 12, finish: false, state: { configurationRevision: 4, mediaImageModelId: 'newer-image', mediaVideoModelId: '' } }) as typeof view
  response.resolve({ mediaImageModelId: 'requested', _meta: { configurationRevision: 3 } })
  assert.equal(await pending, undefined)
  view = applyState(view, { sessionId: 'session', eventSeq: 11, finish: false, state: { configurationRevision: 3, mediaImageModelId: 'old-image', mediaVideoModelId: 'old-video' } }) as typeof view
  const page: SessionHistoryPage = { session: { id: 'session', cwd: '/work', createdAt: '', updatedAt: '', mode: 'auto', status: 'idle', mediaImageModelId: 'old-image', configurationRevision: 3 }, messages: [], toolCalls: {}, eventSeq: 10, olderCursor: null, newerCursor: null }
  view = applyPage(view, page, 'refresh', []) as typeof view
  assert.equal(view.mediaImageModelId, 'newer-image')
  assert.equal(view.mediaVideoModelId, '')
  assert.equal(view.configurationRevision, 4)
  const reopened = applyPage(emptyView('session', '/work'), { ...page, session: { ...page.session, mediaImageModelId: 'persisted', configurationRevision: 4 } }, 'refresh', [])
  assert.equal(reopened.mediaImageModelId, 'persisted')
})
