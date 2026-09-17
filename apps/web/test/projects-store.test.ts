import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { create } = require('zustand')
const code = ts.transpileModule(readFileSync(new URL('../src/features/projects/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))
function fixture(request: (method: string, params: unknown) => Promise<unknown>) {
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)((name: string) => (name === 'zustand' ? { create } : { connect: async () => ({ request }) }), module.exports, module)
  return module.exports.useProjects
}

test('a project created while the list loads is retained when the older response arrives', async () => {
  let resolve!: (value: unknown) => void
  const project = { id: 'project', name: 'Project', cwd: '/workspace', createdAt: '' }
  const store = fixture(async (method) =>
    method === '_monkeyai/projects/list'
      ? new Promise((done) => {
          resolve = done
        })
      : project,
  )
  const loading = store.getState().load()
  await tick()
  await store.getState().create({ name: project.name, cwd: project.cwd })
  resolve([])
  await loading
  assert.deepEqual(store.getState().projects, [project])
  assert.equal(store.getState().loaded, true)
})

test('account changes discard pending project reads and writes', async () => {
  let resolve!: (value: unknown) => void
  const store = fixture(
    async () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  const loading = store.getState().load()
  await tick()
  store.getState().reset()
  resolve([{ id: 'old', name: 'Old', cwd: '/old' }])
  await loading
  assert.deepEqual(store.getState().projects, [])
  const creating = store.getState().create({ name: 'Old', cwd: '/old' })
  const rejected = assert.rejects(creating, /Account changed/)
  await tick()
  store.getState().reset()
  resolve({ id: 'old', name: 'Old', cwd: '/old' })
  await rejected
  assert.deepEqual(store.getState().projects, [])
})

test('expanding a project applies immediately and is saved through the runtime', async () => {
  const calls: { method: string; params: unknown }[] = []
  const project = { id: 'project', name: 'Project', cwd: '/workspace', createdAt: '' }
  const store = fixture(async (method, params) => {
    calls.push({ method, params })
    return method === '_monkeyai/projects/list' ? [project] : { ...project, ...(params as object), createdAt: 'saved' }
  })
  await store.getState().load()
  const saving = store.getState().setExpanded('project', false)
  assert.equal(store.getState().projects[0].expanded, false, 'the sidebar toggles before the runtime answers')
  await saving
  assert.deepEqual(calls.at(-1), { method: '_monkeyai/projects/update', params: { id: 'project', expanded: false } })
  assert.deepEqual(store.getState().projects, [{ ...project, expanded: false, createdAt: 'saved' }])

  let resolve!: (value: unknown) => void
  const switching = fixture(async (method) => (method === '_monkeyai/projects/list' ? [project] : new Promise((done) => { resolve = done })))
  await switching.getState().load()
  const pending = switching.getState().setExpanded('project', true)
  await tick()
  switching.getState().reset()
  resolve({ ...project, expanded: true })
  await pending
  assert.deepEqual(switching.getState().projects, [], 'a save from the previous account never lands in the new one')
})

test('reordering applies immediately and settles on the order the runtime returns', async () => {
  const calls: { method: string; params: unknown }[] = []
  const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id, name: id, cwd: '/' + id, createdAt: '' }))
  const store = fixture(async (method, params) => {
    calls.push({ method, params })
    return method === '_monkeyai/projects/list' ? [a, b, c] : [c, a, b]
  })
  await store.getState().load()
  const moving = store.getState().move('c', 'a')
  assert.deepEqual(store.getState().projects.map((p: { id: string }) => p.id), ['c', 'a', 'b'], 'the sidebar reorders before the runtime answers')
  await moving
  assert.deepEqual(calls.at(-1), { method: '_monkeyai/projects/move', params: { id: 'c', beforeId: 'a' } })
  const settling = store.getState().move('a', null)
  assert.deepEqual(store.getState().projects.map((p: { id: string }) => p.id), ['c', 'b', 'a'], 'null means the end')
  await settling
  assert.deepEqual(store.getState().projects.map((p: { id: string }) => p.id), ['c', 'a', 'b'], 'the runtime order wins over the optimistic one')
})

test('renaming replaces only its own project and removing settles on the list the runtime returns', async () => {
  const a = { id: 'a', name: 'A', cwd: '/workspace/a', createdAt: '' }
  const b = { id: 'b', name: 'B', cwd: '/workspace/b', createdAt: '' }
  const calls: { method: string; params: unknown }[] = []
  const store = fixture(async (method, params) => {
    calls.push({ method, params })
    if (method === '_monkeyai/projects/list') return [a, b]
    if (method === '_monkeyai/projects/update') return { ...a, name: 'Renamed' }
    if (method === '_monkeyai/projects/remove') return [b]
    return null
  })
  await store.getState().load()
  await store.getState().rename('a', 'Renamed')
  assert.deepEqual(calls.at(-1), { method: '_monkeyai/projects/update', params: { id: 'a', name: 'Renamed' } })
  assert.deepEqual(store.getState().projects, [{ ...a, name: 'Renamed' }, b], 'the other project is untouched')
  await store.getState().remove('a')
  assert.deepEqual(calls.at(-1), { method: '_monkeyai/projects/remove', params: { id: 'a' } })
  assert.deepEqual(store.getState().projects, [b])
})

test('account changes discard a pending rename or removal', async () => {
  let resolve!: (value: unknown) => void
  const store = fixture(async (method) =>
    method === '_monkeyai/projects/list'
      ? [{ id: 'a', name: 'A', cwd: '/workspace/a', createdAt: '' }]
      : new Promise((done) => {
          resolve = done
        }),
  )
  await store.getState().load()
  const removing = store.getState().remove('a')
  await tick()
  store.getState().reset()
  resolve([])
  await removing
  assert.deepEqual(store.getState().projects, [], 'a late response cannot repopulate another account’s list')
  assert.equal(store.getState().loaded, false)
})
