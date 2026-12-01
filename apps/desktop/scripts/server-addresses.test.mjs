/**
 * [INPUT]: 依赖解析环境模块与替身的 Chromium、node:dns、netdns.node 解析器。
 * [OUTPUT]: 验证鸿蒙上同时下发 DNS 服务器与地址覆盖、优先用 Chromium 解析、兜底 node、字面量与其他平台不解析、结果有缓存。
 * [POS]: 鸿蒙解析兜底的回归；解析不出时必须返回空对象，让子进程保持原有行为。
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
const BIN = '/fake-ohos-bin'
const NATIVE = join(BIN, 'netdns.node')

/** 平台在调用时读取，所以切换要在测试结束前一直保持，不能只包住模块加载。 */
function load(t, { platform = 'ohos', chromium, node, native } = {}, logged = []) {
  const code = ts.transpileModule(readFileSync(join(desktop, 'server-addresses.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const module = { exports: {} }
  const dependencies = {
    electron: { session: { defaultSession: { resolveHost: chromium ?? (async () => undefined) } } },
    'node:dns': { promises: { lookup: node ?? (async () => []) } },
    './runtime-bin': { OHOS_BIN_DIR: BIN },
    // 原生模块按绝对路径 require；每条测试自行决定它返回什么、或者根本不提供（模拟模块缺失）。
    ...(native ? { [NATIVE]: { dnsServers: native } } : {}),
    './logging': { writeLog: (level, source, message) => logged.push([level, source, message]) },
  }
  const previous = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', { value: previous, configurable: true }))
  const fallback = require
  new Function('require', 'exports', 'module', code)(id => (id in dependencies ? dependencies[id] : fallback(id)), module.exports, module)
  return module.exports
}

const endpoint = address => ({ endpoint: { address } })
const servers = list => () => ({ servers: list, code: 0 })

test('other platforms are left alone', async t => {
  let called = false
  const { resolutionEnv } = load(t, { platform: 'linux', chromium: async () => { called = true; return endpoint('10.0.0.5') }, native: servers(['10.1.254.1']) })
  assert.deepEqual(await resolutionEnv('https://ai.example.com'), {})
  assert.equal(called, false, '非鸿蒙不走这层解析')
})

test('ohos sends both the system dns servers and the resolved address', async t => {
  const logged = []
  const { resolutionEnv } = load(t, {
    chromium: async () => endpoint('10.1.26.185'),
    native: servers(['10.1.254.1', '8.8.4.4']),
    node: async () => { throw new Error('node resolution must not run') },
  }, logged)
  assert.deepEqual(await resolutionEnv('http://tynagent.cecic.corp:8080'), {
    // DNS 服务器是根本解法：模型网关、MCP 等任意域名都能解析。
    MONKEYAI_DNS_SERVER: '10.1.254.1,8.8.4.4',
    // 地址覆盖是兜底：DNS 连不通时至少服务端那一台还能连上。
    MONKEYAI_SERVER_ADDRS: 'tynagent.cecic.corp=10.1.26.185',
  })
  assert.deepEqual(logged.map(line => line[0]), ['info', 'info'])
  assert.match(logged[0][2], /system dns servers: 10\.1\.254\.1,8\.8\.4\.4/)
  assert.match(logged[1][2], /tynagent\.cecic\.corp -> 10\.1\.26\.185 via chromium/)
})

test('falls back to node when Chromium cannot resolve', async t => {
  const logged = []
  const { resolutionEnv } = load(t, {
    chromium: async () => { throw new Error('resolveHost is not a function') },
    node: async () => [{ address: 'fd00::1', family: 6 }, { address: '10.0.0.5', family: 4 }],
    native: servers(['10.1.254.1']),
  }, logged)
  // IPv4 优先：内网的 IPv6 常常只有地址没有路由，先试它只会拖慢连接。
  assert.deepEqual(await resolutionEnv('https://ai.example.com'), {
    MONKEYAI_DNS_SERVER: '10.1.254.1',
    MONKEYAI_SERVER_ADDRS: 'ai.example.com=10.0.0.5,fd00::1',
  })
  assert.deepEqual(logged.map(line => line[0]), ['info', 'warn', 'info'])
})

test('a missing netdns module still yields the address override', async t => {
  const logged = []
  // 老版本安装包没有 netdns.node：DNS 服务器读不到，地址覆盖必须照常工作。
  const { resolutionEnv } = load(t, { chromium: async () => endpoint('10.0.0.5') }, logged)
  assert.deepEqual(await resolutionEnv('https://ai.example.com'), { MONKEYAI_SERVER_ADDRS: 'ai.example.com=10.0.0.5' })
  assert.ok(logged.some(([level, , message]) => level === 'warn' && /netdns\.node unavailable/.test(message)))
})

test('an empty dns list is reported and does not set the variable', async t => {
  const logged = []
  const { resolutionEnv } = load(t, { chromium: async () => endpoint('10.0.0.5'), native: () => ({ servers: [], code: 201 }) }, logged)
  assert.deepEqual(await resolutionEnv('https://ai.example.com'), { MONKEYAI_SERVER_ADDRS: 'ai.example.com=10.0.0.5' })
  // code=201 是缺 GET_NETWORK_INFO 权限，与「当前没有网络」要能分开看。
  assert.ok(logged.some(([level, , message]) => level === 'warn' && /code=201/.test(message)))
})

test('an unresolvable host adds nothing and says so', async t => {
  const logged = []
  const { resolutionEnv } = load(t, {
    chromium: async () => { throw new Error('nope') },
    node: async () => { throw new Error('nope') },
    native: servers(['10.1.254.1']),
  }, logged)
  // DNS 服务器仍然下发：让子进程自己试，比什么都不给好。
  assert.deepEqual(await resolutionEnv('https://ai.example.com'), { MONKEYAI_DNS_SERVER: '10.1.254.1' })
  assert.ok(logged.some(([level, , message]) => level === 'warn' && /cannot resolve ai\.example\.com/.test(message)))
})

test('literal addresses and malformed input are not resolved', async t => {
  let called = false
  const { resolutionEnv } = load(t, { chromium: async () => { called = true; return endpoint('10.0.0.5') }, native: servers(['10.1.254.1']) })
  for (const server of ['http://10.0.0.5:8080', 'http://[fd00::1]:8080', 'http://localhost:8080', 'not a url', undefined]) {
    // 服务端是字面量地址时不解析，但 DNS 服务器仍然要给：模型与 MCP 还会访问域名。
    assert.deepEqual(await resolutionEnv(server), { MONKEYAI_DNS_SERVER: '10.1.254.1' }, `unexpected result for ${server}`)
  }
  assert.equal(called, false)
})

test('a repeat lookup within the freshness window is cached', async t => {
  let calls = 0
  const { resolutionEnv } = load(t, { chromium: async () => { calls++; return endpoint('10.0.0.5') }, native: servers(['10.1.254.1']) })
  await resolutionEnv('http://ai.example.com')
  await resolutionEnv('http://ai.example.com/other/path')
  assert.equal(calls, 1)
})
