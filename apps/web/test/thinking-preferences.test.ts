import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { create } = require('zustand')
const code = ts.transpileModule(readFileSync(new URL('../src/features/settings/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))

function fixture() {
  let respond: (method: string, params: any) => Promise<unknown> = async (_, params) => params
  const requests: { method: string; params: any }[] = []
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (id: string) =>
      id === 'zustand'
        ? { create }
        : {
            connect: async () => ({
              request: (method: string, params: unknown) => {
                requests.push({ method, params })
                return respond(method, params)
              },
            }),
          },
    module.exports,
    module,
  )
  const store = module.exports.useSettings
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

test('MCP changes require a restart; saving rules preserves the pending restart', async () => {
  const { store, requests, setResponder } = fixture()
  setResponder(async (method) => (method === '_monkeyai/resources/save' ? { config: { models: { all: [] } }, result: {} } : { models: { all: [] } }))
  await store.getState().saveMcp([])
  assert.equal(store.getState().needsRestart, true)
  await store.getState().saveResource('rule', { name: 'Rule', content: 'My rule' })
  assert.equal(store.getState().needsRestart, true)
  await store.getState().restartEngine()
  assert.equal(requests.at(-2)?.method, '_monkeyai/runtime/restart')
  assert.equal(store.getState().needsRestart, false)
  const f = fixture(),
    fresh = f.store
  f.setResponder(async () => ({ config: { models: { all: [] } }, result: {} }))
  await fresh.getState().saveResource('rule', { name: 'Rule', content: 'My rule' })
  assert.equal(fresh.getState().needsRestart, false)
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
