/**
 * [INPUT]: 依赖 runtime-cli 与模拟登录子命令的真实子进程。
 * [OUTPUT]: 验证登录选项、保存握手、取消与退出协议。
 * [POS]: 宿主到 runtime 的进程边界回归；凭据仅经 stdin 传递。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// runtime-cli.ts 驱动真实子进程：这里用 fixtures/fake-runtime-cli.mjs 演 monkeyai-runtime 的 login / logout 协议。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = fileURLToPath(new URL('../src/main/runtime-cli.ts', import.meta.url))
const fake = fileURLToPath(new URL('./fixtures/fake-runtime-cli.mjs', import.meta.url))

function fixture(t, scenario = 'login', binary = process.execPath, { runtimeBin = () => 'fake' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'monkeyai-runtime-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const children = []
  const code = ts.transpileModule(readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  const dependencies = {
    'node:child_process': { spawn: (bin, args, options) => { const child = spawn(bin === 'fake' ? binary : bin, bin === 'fake' ? [fake, ...args] : args, { ...options, env: { ...process.env, FAKE_RUNTIME_SCENARIO: scenario } }); children.push(child); return child } },
    './runtime-bin': { runtimeBin },
    './runtime-env': { runtimeSpawnEnv: () => ({}) },
    './server-addresses': { serverAddressEnv: async () => ({}) },
    './logging': { runtimeOutputLogger: () => ({ write() {}, flush() {} }) },
  }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  const exited = child => new Promise(resolve => { if (child.exitCode !== null) resolve(child.exitCode); else child.once('exit', resolve) })
  return { api: module.exports, dir, children, exited }
}

const server = 'https://server.invalid'
const dataKey = Buffer.alloc(32, 7).toString('base64')

test('login opens the authorize URL, lets main pick the profile once the user is known, and resolves with the user', async t => {
  const f = fixture(t)
  const opened = [], targets = []
  const user = await f.api.runLogin({
    server, lang: 'en-US', desktopReturn: 'monkeyai-dev://open', signal: new AbortController().signal,
    authorize: url => opened.push(url),
    target: async signedIn => { targets.push(signedIn); return { profileDir: join(f.dir, 'profiles', signedIn.id), dataKey } },
  })
  assert.deepEqual(user, { id: 'fixture-user', name: 'Fixture', email: 'fixture@example.invalid' })
  assert.deepEqual(opened, [`${server}/oauth/authorize?state=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%3A1%2Foauth%2Fcallback`])
  assert.deepEqual(targets, [user])
  const saved = JSON.parse(readFileSync(join(f.dir, 'profiles/fixture-user/credentials.enc.json'), 'utf8'))
  assert.equal(saved.dataKey, dataKey, 'the data key reaches the runtime through the save line')
  assert.deepEqual(saved.lines.map(line => JSON.parse(line)), [{ type: 'init' }, { type: 'save', profileDir: join(f.dir, 'profiles/fixture-user'), dataKey }], 'the init line carries no key: the profile is not known yet')
  assert.deepEqual(saved.args, ['--server', server, '--no-browser', '--lang', 'en-US', '--desktop-return', 'monkeyai-dev://open'], 'main opens the browser and enables the registered return link')
  assert.equal(await f.exited(f.children[0]), 0)
})

test('failure reasons from the runtime become login errors; cancellation and timeout use the shared codes', async t => {
  for (const [reason, check] of [['network_error', error => error.name === 'LoginError' && error.reason === 'network_error'], ['cancelled', error => error.message === 'login_cancelled'], ['timeout', error => error.message === 'login_timeout']]) {
    const f = fixture(t, `login-error:${reason}`)
    await assert.rejects(f.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => { throw new Error('unreachable') } }), check, reason)
    await f.exited(f.children[0])
  }
})

test('a runtime that exits without a verdict or cannot be started is reported as such', async t => {
  const exited = fixture(t, 'login-exit')
  await assert.rejects(exited.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => ({ profileDir: exited.dir, dataKey }) }), error => error.name === 'LoginError' && error.reason === 'runtime_exited')
  t.mock.method(console, 'error', () => {})
  const missing = fixture(t, 'login', join(exited.dir, 'missing-runtime'))
  await assert.rejects(missing.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => ({ profileDir: missing.dir, dataKey }) }), error => error.name === 'LoginError' && error.reason === 'runtime_unavailable')
})

test('cancelling while the browser is awaited rejects at once and closes the runtime\'s stdin so it revokes and exits', async t => {
  const f = fixture(t, 'login-hang')
  const controller = new AbortController()
  let authorized
  const opened = new Promise(resolve => { authorized = resolve })
  const pending = f.api.runLogin({ server, lang: 'zh-CN', signal: controller.signal, authorize: () => authorized(), target: async () => { throw new Error('unreachable') } })
  await opened
  controller.abort()
  await assert.rejects(pending, error => error.message === 'login_cancelled')
  assert.equal(await f.exited(f.children[0]), 1, 'the runtime saw its stdin close and gave up')
  // 已经取消的登录连进程都不起
  const aborted = fixture(t, 'login')
  await assert.rejects(aborted.api.runLogin({ server, lang: 'zh-CN', signal: controller.signal, authorize() {}, target: async () => ({ profileDir: aborted.dir, dataKey }) }), error => error.message === 'login_cancelled')
  assert.equal(aborted.children.length, 0)
})

test('once the save line is out, cancelling no longer interrupts: the credentials file and the account index must agree', async t => {
  const f = fixture(t, 'login-slow-done')
  const controller = new AbortController()
  const user = await f.api.runLogin({
    server, lang: 'zh-CN', signal: controller.signal, authorize() {},
    // save 行在 target 返回后立刻写出；替身 300ms 后才报 done，这期间的取消不能再打断
    target: async () => { setTimeout(() => controller.abort(), 50); return { profileDir: f.dir, dataKey } },
  })
  assert.equal(user.id, 'fixture-user')
  assert.equal(existsSync(join(f.dir, 'credentials.enc.json')), true)
  // target 还没回来（save 行还没写）时取消照样生效，什么都不落盘
  const early = fixture(t, 'login-slow-done')
  const cancelling = new AbortController()
  await assert.rejects(early.api.runLogin({
    server, lang: 'zh-CN', signal: cancelling.signal, authorize() {},
    target: () => new Promise(resolve => { cancelling.abort(); setTimeout(() => resolve({ profileDir: early.dir, dataKey }), 20) }),
  }), error => error.message === 'login_cancelled')
  assert.equal(await early.exited(early.children[0]), 1)
  assert.equal(existsSync(join(early.dir, 'credentials.enc.json')), false)
})

test('a profile that cannot be prepared aborts the login before anything is saved', async t => {
  const f = fixture(t)
  await assert.rejects(f.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => { throw new Error('credentials_locked') } }), /credentials_locked/)
  assert.equal(await f.exited(f.children[0]), 1)
  assert.equal(existsSync(join(f.dir, 'credentials.enc.json')), false)
})

test('stray stdout lines do not derail the protocol', async t => {
  const f = fixture(t, 'login-garbage')
  const user = await f.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => ({ profileDir: f.dir, dataKey }) })
  assert.equal(user.id, 'fixture-user')
  const saved = JSON.parse(readFileSync(join(f.dir, 'credentials.enc.json'), 'utf8'))
  assert.equal(saved.args.includes('--desktop-return'), false, '没有宿主能力声明时不启用桌面链接')
})

test('a failure after the save line is still a failure, and malformed events are rejected', async t => {
  const failed = fixture(t, 'login-save-fail')
  await assert.rejects(failed.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => ({ profileDir: failed.dir, dataKey }) }), error => error.name === 'LoginError' && error.reason === 'credentials_write_failed')
  for (const [scenario, reason] of [['login-bad-user', 'invalid_user'], ['login-bad-url', 'invalid_authorize_url']]) {
    const f = fixture(t, scenario)
    await assert.rejects(f.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => ({ profileDir: f.dir, dataKey }) }), error => error.name === 'LoginError' && error.reason === reason, scenario)
    await f.exited(f.children[0])
  }
  t.mock.method(console, 'error', () => {})
  const missing = fixture(t, 'login', process.execPath, { runtimeBin: () => { throw new Error('runtime binary is missing') } })
  await assert.rejects(missing.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize() {}, target: async () => ({ profileDir: missing.dir, dataKey }) }), error => error.name === 'LoginError' && error.reason === 'runtime_unavailable')
  assert.equal(missing.children.length, 0)
})

test('a login that never finishes is given up after the deadline, and a runtime that ignores the cancel is killed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t, 'login-ignore-close')
  let authorized
  const opened = new Promise(resolve => { authorized = resolve })
  const pending = f.api.runLogin({ server, lang: 'zh-CN', signal: new AbortController().signal, authorize: () => authorized(), target: async () => { throw new Error('unreachable') } })
  await opened
  t.mock.timers.tick(6 * 60_000)
  await assert.rejects(pending, error => error.message === 'login_timeout')
  const child = f.children[0]
  assert.equal(child.exitCode, null, 'the runtime ignored its closed stdin')
  t.mock.timers.tick(3_000)
  assert.equal(await f.exited(child), null, 'it was killed')
  assert.equal(child.signalCode, 'SIGKILL')
})

test('a logout that hangs is killed after its deadline and still resolves', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'warn', () => {})
  const f = fixture(t, 'logout-hang')
  const pending = f.api.runLogout(join(f.dir, 'profile'), dataKey, server)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(35_000)
  await pending
  assert.equal(await f.exited(f.children[0]), null)
  assert.equal(f.children[0].signalCode, 'SIGKILL')
})

test('logout hands the data key over stdin and always resolves, even when the runtime fails', async t => {
  const f = fixture(t, 'logout')
  const profile = join(f.dir, 'profile')
  await f.api.runLogout(profile, dataKey, server)
  assert.deepEqual(JSON.parse(readFileSync(join(profile, 'logout.json'), 'utf8')), { dataKey, server, args: ['--profile-dir', profile, '--server', server] })
  t.mock.method(console, 'warn', () => {})
  const failing = fixture(t, 'logout-fail')
  await failing.api.runLogout(join(failing.dir, 'profile'), dataKey, server)
  const missing = fixture(t, 'logout', join(f.dir, 'missing-runtime'))
  await missing.api.runLogout(join(missing.dir, 'profile'), dataKey, server)
})
