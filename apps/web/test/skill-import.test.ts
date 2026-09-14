import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { create } from 'zustand'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/features/settings/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
function fixture(request: (method: string, params: any) => Promise<unknown>) {
  const exports: any = {}
  new Function('require', 'exports', code)((name: string) => {
    if (name === 'zustand') return { create }
    if (name === '@/services/acp') return { connect: async () => ({ request }) }
    if (name === '@monkeyai/protocol') return protocol
    throw new Error('Unexpected dependency: ' + name)
  }, exports)
  return exports.useSettings
}

test('preview only reads sources and importing uses exactly the confirmed list without discovering more files', async () => {
  const calls: string[] = []
  const sources = [{ path: '/skills/first', name: 'first', skillName: 'first' }, { path: '/skills/second', name: 'second', skillName: 'second' }]
  const store = fixture(async (method, params) => {
    calls.push(method)
    if (method.endsWith('/skills/discover')) return sources
    assert.equal(params.path, '/skills/second')
    return { result: {}, config: {} }
  })
  assert.deepEqual(await store.getState().discoverSkills(['/skills']), sources)
  assert.deepEqual(calls, ['_monkeyai/resources/skills/discover'])
  await store.getState().importSkills([sources[1]])
  assert.deepEqual(calls, ['_monkeyai/resources/skills/discover', '_monkeyai/resources/skills/import'])
})

test('confirmed batch imports run in order, retain per-file errors, and continue after a failed upload', async () => {
  const sources = [
    { path: '/skills/first', name: 'first' },
    { path: '/skills/empty', name: 'empty', error: 'skill_import_no_skills' },
    { path: '/skills/duplicate.zip', name: 'duplicate.zip' },
    { path: '/skills/last.zip', name: 'last.zip' },
  ]
  const uploads: string[] = [], progress: any[] = []
  let active = 0
  const store = fixture(async (method, params) => {
    assert.equal(method, '_monkeyai/resources/skills/import')
    assert.equal(active++, 0, 'uploads must be sequential')
    uploads.push(params.path)
    await new Promise((resolve) => setImmediate(resolve))
    active--
    if (params.path.includes('duplicate')) throw { data: { details: 'HTTP 409: duplicate skill name' } }
    return { result: { resource: { name: params.path } }, config: { latest: params.path } }
  })
  const results = await store.getState().importSkills(sources, (value: unknown) => progress.push(value))
  assert.deepEqual(uploads, ['/skills/first', '/skills/duplicate.zip', '/skills/last.zip'])
  assert.deepEqual(results.map((result: any) => result.error), [null, 'skill_import_no_skills', 'HTTP 409: duplicate skill name', null])
  assert.deepEqual(results.map((result: any) => result.name), sources.map((source) => source.name))
  assert.deepEqual(progress.map((value) => value.completed), [0, 1, 2, 3, 4])
  assert.ok(progress.every((value) => value.total === 4))
  assert.deepEqual(progress.at(-1).results, results)
  assert.equal(progress[2].currentPath, '/skills/duplicate.zip')
  assert.equal(store.getState().config.latest, '/skills/last.zip')
})

test('changing accounts during a batch stops queued uploads and prevents stale results from replacing settings', async () => {
  const uploads: string[] = []
  const store = fixture(async (method, params) => {
    uploads.push(params.path)
    store.getState().reset()
    return { result: {}, config: { fromPreviousAccount: true } }
  })
  await assert.rejects(store.getState().importSkills([{ path: '/first', name: 'first' }, { path: '/second', name: 'second' }]), /Account changed/)
  assert.deepEqual(uploads, ['/first'])
  assert.equal(store.getState().config, null)
})
