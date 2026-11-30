/**
 * [INPUT]: 依赖更新源解析模块、共享 client_updates 协议源码与 TypeScript 转译。
 * [OUTPUT]: 验证组件目录拼接、离线本地回退、非法配置回报和账号切换的迟到响应丢弃。
 * [POS]: 桌面更新源单元回归；不访问真实服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

function loadProtocol() {
  const exports = {}
  new Function('exports', 'module', compile('../../../packages/protocol/src/client-updates.ts'))(exports, { exports })
  return exports
}

function loadSource(protocol, dependencies) {
  const exports = {}
  const requireMock = name => dependencies[name] ?? require(name)
  new Function('require', 'exports', 'module', compile('../src/main/update-source.ts'))(requireMock, exports, { exports })
  return exports
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('定制桌面与 runtime 在 branding 缺失、失败或 online 时均没有更新源', async () => {
  const protocol = loadProtocol()
  let result
  const source = loadSource(protocol, {
    '@monkeyai/host-bridge': { readServerClientUpdates: async () => result },
    '@monkeyai/protocol/client-updates': protocol,
    './accounts': { currentAccount: () => ({ server: { url: 'https://server.test' } }) },
    '../platform': { desktopPlatform: () => ({ updateTargetPath: 'win7/x64' }) },
    './server-certificates': {},
  })
  for (result of [{ state: 'absent' }, { state: 'unavailable' }, { state: 'valid', value: { mode: 'online', feedUrls: { desktop: 'https://feed.test/', runtime: 'https://feed.test/' } } }]) {
    for (const component of ['desktop', 'runtime']) assert.equal(await source.currentOemFeed(component), null)
  }
  result = { state: 'valid', value: { mode: 'offline', feedUrls: {} } }
  assert.equal(await source.currentOemFeed('desktop'), 'https://server.test/client-dl/desktop/win7/x64/')
  assert.equal(await source.currentOemFeed('runtime'), 'https://server.test/client-dl/desktop/runtime/')
})

test('desktop 组件目录先追加平台，再按 offline 缺失回退当前实例', () => {
  const protocol = loadProtocol()
  const source = loadSource(protocol, {
    '@monkeyai/host-bridge': {},
    '@monkeyai/protocol/client-updates': protocol,
    './accounts': {},
    '../platform': { desktopPlatform: () => ({ updateTargetPath: 'win/x64' }) },
    './server-certificates': {},
    './updater': {},
  })
  assert.equal(source.desktopUpdateFeed({ state: 'absent' }, 'https://server.test', 'win/x64'), null)
  assert.equal(
    source.desktopUpdateFeed({ state: 'valid', value: { mode: 'offline', feedUrls: {} } }, 'https://server.test', 'win/x64'),
    'https://server.test/client-dl/desktop/win/x64/',
  )
  assert.equal(
    source.desktopUpdateFeed(
      { state: 'valid', value: { mode: 'online', feedUrls: { desktop: 'https://feed.test/releases/desktop/' } } },
      'https://server.test',
      'win7/x64',
    ),
    'https://feed.test/releases/desktop/win7/x64/',
  )
})

test('登录服务器变化后应用新源，非法配置清掉旧候选并报错', async () => {
  const protocol = loadProtocol()
  const protocolDeps = {
    '@monkeyai/host-bridge': {},
    '@monkeyai/protocol/client-updates': protocol,
    './accounts': {},
    '../platform': { desktopPlatform: () => ({ updateTargetPath: 'win/x64' }) },
    './server-certificates': {},
    './updater': {},
  }
  const source = loadSource(protocol, protocolDeps)
  let account = { server: { url: 'https://first.test' } }
  let listener = () => {}
  const reads = new Map([
    ['https://first.test', { state: 'valid', value: { mode: 'offline', feedUrls: {} } }],
    ['https://invalid.test', { state: 'invalid', message: 'desktop 更新地址必须是 HTTPS' }],
  ])
  const feeds = [], errors = []
  const handle = { setServerFeed: feed => feeds.push(feed), reportSourceError: message => errors.push(message) }
  const stop = source.setupUpdateSource(handle, {
    targetPath: 'win/x64',
    account: () => account,
    subscribe: fn => { listener = fn; return () => {} },
    read: async url => reads.get(url),
  })
  await tick()
  assert.equal(feeds.at(-1), 'https://first.test/client-dl/desktop/win/x64/')
  account = { server: { url: 'https://invalid.test' } }
  listener()
  await tick()
  assert.equal(feeds.at(-1), null, '切换服务器先恢复内置源')
  assert.deepEqual(errors, ['desktop 更新地址必须是 HTTPS'])
  stop()
})

test('账号切换时上一台服务器的迟到结果不能改到更新器', async () => {
  const protocol = loadProtocol()
  const source = loadSource(protocol, {
    '@monkeyai/host-bridge': {},
    '@monkeyai/protocol/client-updates': protocol,
    './accounts': {},
    '../platform': { desktopPlatform: () => ({ updateTargetPath: 'win/x64' }) },
    './server-certificates': {},
    './updater': {},
  })
  let account = { server: { url: 'https://first.test' } }
  let resolveFirst
  let listener = () => {}
  const feeds = []
  const handle = { setServerFeed: feed => feeds.push(feed), reportSourceError: () => {} }
  source.setupUpdateSource(handle, {
    targetPath: 'win/x64',
    account: () => account,
    subscribe: fn => { listener = fn; return () => {} },
    read: url => url === 'https://first.test'
      ? new Promise(resolve => { resolveFirst = resolve })
      : Promise.resolve({ state: 'valid', value: { mode: 'offline', feedUrls: {} } }),
  })
  await tick()
  account = { server: { url: 'https://second.test' } }
  listener()
  await tick()
  assert.equal(feeds.at(-1), 'https://second.test/client-dl/desktop/win/x64/')
  resolveFirst({ state: 'valid', value: { mode: 'online', feedUrls: { desktop: 'https://first.test/feed/' } } })
  await tick()
  assert.equal(feeds.at(-1), 'https://second.test/client-dl/desktop/win/x64/')
  assert.ok(feeds.length >= 3)
})
