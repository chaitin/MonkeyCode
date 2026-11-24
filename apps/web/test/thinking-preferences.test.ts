/**
 * [INPUT]: 依赖真实设置仓库、共享源码加载器、宿主替身与可控 ACP 应答。
 * [OUTPUT]: 验证偏好单项提交和串行保存、配置版本保护和账号切换后的响应隔离。
 * [POS]: 设置仓库的数据层回归；宿主和网络使用替身，保留内部默认规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise((resolve) => setImmediate(resolve))

function fixture() {
  let respond: (method: string, params: any) => Promise<unknown> = async (_, params) => params
  const requests: { method: string; params: any }[] = []
  const loader = createSourceLoader({ '@/services/acp': {
    connect: async () => ({ request: (method: string, params: unknown) => {
      requests.push({ method, params })
      return respond(method, params)
    } }),
  }, '@/services/host': { host: {}, windowTarget: () => undefined } })
  const store = loader.load(loader.source('features/settings/store.ts')).useSettings
  return {
    store,
    requests,
    setResponder: (fn: typeof respond) => {
      respond = fn
    },
  }
}

test('remembered thinking updates only its model after persistence and discards late account responses', async () => {
  const { store, requests, setResponder } = fixture()
  store.setState({ config: { models: { thinking: { other: { enabled: false } } } } })
  await store.getState().rememberThinking('model', { enabled: true, effort: 'high' })
  assert.equal(requests[0].method, '_monkeyai/preferences/model-thinking/set')
  assert.deepEqual(store.getState().config.models.thinking, { other: { enabled: false }, model: { enabled: true, effort: 'high' } })
  let release!: (value: unknown) => void
  setResponder(
    async () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const writing = store.getState().rememberThinking('model', { enabled: false })
  await tick()
  store.getState().reset()
  release({ model: 'model', thinking: { enabled: false } })
  await writing
  assert.equal(store.getState().config, null)
})

test('MCP and resource saves apply live without requiring an engine restart', async () => {
  const { store, requests, setResponder } = fixture()
  setResponder(async (method) => (method === '_monkeyai/resources/save' ? { config: { models: { all: [] } }, result: {} } : { models: { all: [] } }))
  await store.getState().saveMcp([])
  assert.equal(store.getState().needsRestart, false)
  await store.getState().saveResource('rule', { name: 'Rule', content: 'My rule' })
  assert.equal(store.getState().needsRestart, false)
  await store.getState().restartEngine()
  assert.equal(requests.at(-2)?.method, '_monkeyai/runtime/restart')
  assert.equal(store.getState().needsRestart, false)
  const f = fixture(),
    fresh = f.store
  f.setResponder(async () => ({ config: { models: { all: [] } }, result: {} }))
  await fresh.getState().saveResource('rule', { name: 'Rule', content: 'My rule' })
  assert.equal(fresh.getState().needsRestart, false)
})

test('resource switches save in order without losing other choices and reject stale views', async () => {
  const { store, requests, setResponder } = fixture()
  store.setState({ config: { viewRevision: 1, defaultResourceChanges: true, resourcePreferences: { connector_bindings: {}, enabled: {}, tool_states: {}, builtin_tools: {} } } })
  let finish!: () => void
  let revision = 1
  setResponder(async (method, params) => {
    assert.equal(method, '_monkeyai/resources/preferences/change')
    if (requests.length === 1) await new Promise<void>(resolve => { finish = resolve })
    const prefs = structuredClone(store.getState().config.resourcePreferences)
    const change = params.change
    if (change.kind === 'resource') prefs.enabled[change.id] = change.enabled
    if (change.kind === 'mcp_tool') prefs.tool_states[change.server] = { [change.name]: change.enabled }
    return { viewRevision: ++revision, defaultResourceChanges: true, resourcePreferences: prefs }
  })
  const first = store.getState().setResourceEnabled('skill/server/review', false)
  await tick()
  const second = store.getState().setToolEnabled('workspace', 'write', false)
  assert.equal(requests.length, 1)
  finish()
  await Promise.all([first, second])
  assert.deepEqual(requests[1].params, { change: { kind: 'mcp_tool', server: 'workspace', name: 'write', enabled: false } })
  assert.equal(store.getState().config.resourcePreferences.enabled['skill/server/review'], false)
  assert.equal(store.getState().config.viewRevision, 3)
  setResponder(async () => ({ viewRevision: 2, resourcePreferences: { connector_bindings: {}, enabled: {}, tool_states: {}, builtin_tools: {} } }))
  await store.getState().saveMcp([])
  assert.equal(store.getState().config.viewRevision, 3)
  assert.equal(store.getState().config.resourcePreferences.tool_states.workspace.write, false)
})

test('resource snapshots ignore older instances and state versions, and reset on account changes', () => {
  const { store } = fixture()
  const state = { sessionId: 'session', instance: 2, snapshot: { revision: 3, state_version: 8, items: [] }, updating: true, error: null }
  store.getState().receiveResources(state)
  store.getState().receiveResources({ ...state, snapshot: { ...state.snapshot, state_version: 7 }, updating: false })
  assert.equal(store.getState().sessionResources.session.snapshot.state_version, 8)
  assert.equal(store.getState().sessionResources.session.updating, false)
  store.getState().receiveResources({ ...state, instance: 1, error: 'old instance' })
  assert.equal(store.getState().sessionResources.session.error, null)
  store.getState().receiveResources({ ...state, instance: 3, snapshot: { revision: 4, state_version: 1, items: [] } })
  assert.equal(store.getState().sessionResources.session.snapshot.state_version, 1)
  store.getState().reset()
  assert.deepEqual(store.getState().sessionResources, {})
})

test('changing accounts before resource inspection prevents a request for the previous session', async () => {
  const { store, requests } = fixture()
  const loading = store.getState().loadResources('previous-session')
  store.getState().reset()
  await loading
  assert.deepEqual(requests, [])
})

test('session resource edits target their own session and do not write defaults or block other sessions', async () => {
  const { store, requests, setResponder } = fixture()
  const defaults = { viewRevision: 1, resourcePreferences: { connector_bindings: {}, enabled: { 'skill/review': true }, tool_states: {}, builtin_tools: {} } }
  store.setState({ config: defaults })
  let release!: () => void
  const revisions = new Map<string, number>()
  setResponder(async (method, params) => {
    assert.equal(method, '_monkeyai/session/resources/set')
    const revision = (revisions.get(params.sessionId) ?? 0) + 1
    revisions.set(params.sessionId, revision)
    if (params.sessionId === 'first' && revision === 1) await new Promise<void>(resolve => { release = resolve })
    return { sessionId: params.sessionId, instance: 1, updating: false, error: null, snapshot: null, preferences: defaults.resourcePreferences, preferencesRevision: revision }
  })
  const first = store.getState().setSessionResourceEnabled('first', 'skill/review', false)
  await tick()
  const queued = store.getState().setSessionToolEnabled('first', 'workspace', 'write', false)
  await store.getState().setSessionBuiltinToolEnabled('second', 'Bash', false)
  assert.deepEqual(requests.map(request => request.params.sessionId), ['first', 'second'])
  release()
  await Promise.all([first, queued])
  assert.deepEqual(requests.map(request => request.params.change), [
    { kind: 'resource', id: 'skill/review', enabled: false },
    { kind: 'builtin_tool', name: 'Bash', enabled: false },
    { kind: 'mcp_tool', server: 'workspace', name: 'write', enabled: false },
  ])
  assert.equal(store.getState().config, defaults)
  assert.equal(store.getState().sessionResources.first.preferencesRevision, 2)
  assert.equal(store.getState().sessionResources.second.preferencesRevision, 1)
})

test('older resource replies cannot replace newer session choices', () => {
  const { store } = fixture()
  const state = { sessionId: 'session', instance: 1, snapshot: null, updating: false, error: null, preferencesRevision: 3,
    preferences: { connector_bindings: {}, enabled: { 'skill/review': false }, tool_states: {}, builtin_tools: {} } }
  store.getState().receiveResources(state)
  store.getState().receiveResources({ ...state, preferencesRevision: 2, preferences: { ...state.preferences, enabled: { 'skill/review': true } } })
  assert.equal(store.getState().sessionResources.session.preferences.enabled['skill/review'], false)
  assert.equal(store.getState().sessionResources.session.preferencesRevision, 3)
})

test('model and local resource saves reject after an account change instead of reporting success', async () => {
  for (const save of [(s: any) => s.saveModel({}), (s: any) => s.deleteModel('model'), (s: any) => s.saveMcp([]), (s: any) => s.saveExperts([])]) {
    const waiting = fixture()
    const beforeRequest = save(waiting.store.getState())
    waiting.store.getState().reset()
    await assert.rejects(beforeRequest, /Account changed/)
    assert.deepEqual(waiting.requests, [])
    const { store, setResponder } = fixture()
    let release!: (value: unknown) => void
    setResponder(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const writing = save(store.getState())
    await tick()
    store.getState().reset()
    release({ models: { all: [] } })
    await assert.rejects(writing, /Account changed/)
    assert.equal(store.getState().config, null)
    assert.equal(store.getState().needsRestart, false)
  }
})
