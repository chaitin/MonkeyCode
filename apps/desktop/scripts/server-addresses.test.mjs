/**
 * [INPUT]: 依赖服务端地址解析模块与替身的 Chromium、node:dns 解析器。
 * [OUTPUT]: 验证鸿蒙上优先用 Chromium 解析、兜底 node、字面量与其它平台不解析、结果有缓存。
 * [POS]: 鸿蒙解析兜底的回归；解析不出时必须返回空对象，让运行时保持原有行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

/** 平台在调用时读取，所以切换要在测试结束前一直保持，不能只包住模块加载。 */
function load(t, { platform = 'ohos', chromium, node } = {}, logged = []) {
  const code = ts.transpileModule(readFileSync(join(desktop, 'server-addresses.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  const dependencies = {
    electron: { session: { defaultSession: { resolveHost: chromium ?? (async () => undefined) } } },
    'node:dns': { promises: { lookup: node ?? (async () => []) } },
    './logging': { writeLog: (level, source, message) => logged.push([level, source, message]) },
  }
  const previous = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', { value: previous, configurable: true }))
  new Function('require', 'exports', 'module', code)(id => (id in dependencies ? dependencies[id] : require(id)), module.exports, module)
  return module.exports
}

const endpoint = address => ({ endpoint: { address } })

test('other platforms are left alone', async (t) => {
  let called = false
  const { serverAddressEnv } = load(t, { platform: 'linux', chromium: async () => { called = true; return endpoint('10.0.0.5') } })
  assert.deepEqual(await serverAddressEnv('https://ai.example.com'), {})
  assert.equal(called, false, '非鸿蒙不走这层解析')
})

test('ohos prefers the Chromium resolver', async (t) => {
  const logged = []
  const { serverAddressEnv } = load(t, {
    chromium: async () => endpoint('10.1.26.185'),
    node: async () => { throw new Error('node resolution must not run') },
  }, logged)
  assert.deepEqual(await serverAddressEnv('http://tynagent.cecic.corp:8080'), { MONKEYAI_SERVER_ADDRS: 'tynagent.cecic.corp=10.1.26.185' })
  assert.deepEqual(logged.map(line => line[0]), ['info'])
  assert.match(logged[0][2], /tynagent\.cecic\.corp -> 10\.1\.26\.185 via chromium/)
})

test('falls back to node when Chromium cannot resolve', async (t) => {
  const logged = []
  const { serverAddressEnv } = load(t, {
    chromium: async () => { throw new Error('resolveHost is not a function') },
    node: async () => [{ address: 'fd00::1', family: 6 }, { address: '10.0.0.5', family: 4 }],
  }, logged)
  // IPv4 优先：内网的 IPv6 常常只有地址没有路由，先试它只会拖慢连接。
  assert.deepEqual(await serverAddressEnv('https://ai.example.com'), { MONKEYAI_SERVER_ADDRS: 'ai.example.com=10.0.0.5,fd00::1' })
  assert.deepEqual(logged.map(line => line[0]), ['warn', 'info'])
})

test('an unresolvable host adds nothing and says so', async (t) => {
  const logged = []
  const { serverAddressEnv } = load(t, {
    chromium: async () => { throw new Error('nope') },
    node: async () => { throw new Error('nope') },
  }, logged)
  assert.deepEqual(await serverAddressEnv('https://ai.example.com'), {})
  // 两个解析器都失败时要留下可诊断的一行：设备网络问题不该看起来像 runtime 的解析器问题。
  assert.deepEqual(logged.map(line => line[0]), ['warn', 'warn', 'warn'])
  assert.match(logged[2][2], /cannot resolve ai\.example\.com/)
})

test('literal addresses and malformed input are not resolved', async (t) => {
  let called = false
  const { serverAddressEnv } = load(t, { chromium: async () => { called = true; return endpoint('10.0.0.5') } })
  for (const server of ['http://10.0.0.5:8080', 'http://[fd00::1]:8080', 'http://localhost:8080', 'not a url', undefined]) {
    assert.deepEqual(await serverAddressEnv(server), {}, `unexpected result for ${server}`)
  }
  assert.equal(called, false)
})

test('a repeat lookup within the freshness window is cached', async (t) => {
  let calls = 0
  const { serverAddressEnv } = load(t, { chromium: async () => { calls++; return endpoint('10.0.0.5') } })
  await serverAddressEnv('http://ai.example.com')
  await serverAddressEnv('http://ai.example.com/other/path')
  assert.equal(calls, 1)
})
