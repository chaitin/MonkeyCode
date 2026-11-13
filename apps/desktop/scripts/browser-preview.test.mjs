/**
 * [INPUT]: 独立截图通道源码、可控浏览器驱动及可选本机 Chrome/Edge。
 * [OUTPUT]: 验证选择、隔离、有限重试、超时/取消回收及真实尺寸/透明度/海报字体。
 * [POS]: node --test apps/desktop/scripts/browser-preview.test.mjs；无浏览器时仅跳过真实内核用例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'

const require = createRequire(new URL('../package.json', import.meta.url))
const ts = require('typescript')
const sharp = require('sharp')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
function load(path, overrides = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  const local = id => {
    if (id in overrides) return overrides[id]
    if (id === './image-worker') return { desktopImages: () => ({ ensure: async () => {}, request: imageOperations }) }
    if (id === '@monkeyai/capability-kit') return { ...load(join(desktop, '../../../../packages/capability-kit/src/preview-task.ts')), ...load(join(desktop, '../../../../packages/capability-kit/src/preview-trace.ts')) }
    if (id.startsWith('.')) return load(join(dirname(path), id + '.ts'), overrides)
    return require(id)
  }
  new Function('require', 'exports', 'module', code)(local, module.exports, module)
  return module.exports
}
const imageOperations = load(join(desktop, '../image-worker/operations.ts')).createImageOperations(async () => sharp)
const entry = join(desktop, 'browser-preview.ts')
const html = '<style>html,body{margin:0;width:100%;height:100%;background:white}b{display:block;width:50%;height:100vh;background:#123456}</style><b></b>'
const input = (extra = {}) => ({ content: html, width: 320, height: 180, requestId: 'test-browser', fontFamilies: [], fontCss: () => '', log() {}, ...extra })
const pixels = Buffer.alloc(320 * 180 * 4, 255)
for (let i = 0; i < pixels.length / 2; i += 4) { pixels[i] = 20; pixels[i + 1] = 30; pixels[i + 2] = 40 }
const png = await sharp(pixels, { raw: { width: 320, height: 180, channels: 4 } }).png().toBuffer()
function fixture(plans = ['ok'], fontError, imageError, imageJobError) {
  const launches = [], servers = []
  let launched, resumeLaunch
  const spawned = new Promise(resolve => { launched = resolve })
  const launchGate = new Promise(resolve => { resumeLaunch = resolve })
  let entered
  const capturing = new Promise(resolve => { entered = resolve })
  const driver = {
    async launchServer(options) {
      launches.push(options)
      launched()
      const plan = plans[launches.length - 1] ?? 'ok'
      if (plan === 'launch-error') throw new Error('launch failed')
      const server = new EventEmitter()
      server.kills = 0
      server.kill = async () => { server.kills++; await Promise.resolve(); if (plan === 'kill-error') throw new Error('kill failed'); server.emit('close') }
      server.process = () => ({ pid: 1234 })
      server.wsEndpoint = () => 'ws://127.0.0.1/fixture'
      server.plan = plan
      servers.push(server)
      if (plan === 'late-launch') await launchGate
      return server
    },
    async connect() {
      const server = servers.at(-1)
      const frame = {}
      const page = new EventEmitter()
      page.mainFrame = () => frame
      page.goto = async url => server.route({ request: () => ({ url: () => url, isNavigationRequest: () => true, frame: () => frame }), fulfill: async response => { server.response = response } })
      page.evaluate = async () => {}
      page.screenshot = async () => { entered(); if (server.plan === 'hang') return new Promise(() => {}); if (server.plan === 'capture-error') throw new Error('capture failed'); return png }
      const context = {
        newPage: async () => page,
        route: async (_pattern, run) => { server.route = run },
        newCDPSession: async () => ({ send: async () => ({}) }),
      }
      return { newContext: async options => { server.context = options; return context } }
    },
  }
  const module = load(entry, { 'node:fs': { existsSync: () => true }, 'playwright-core': { chromium: driver }, './poster-fonts': { preparePosterFonts: async () => { if (fontError) throw fontError } }, './image-worker': { desktopImages: () => ({ ensure: async () => { if (imageError) throw imageError }, request: async job => { if (imageJobError) throw imageJobError; return imageOperations(job) } }) } })
  return { ...module, launches, servers, capturing, spawned, resumeLaunch }
}

test('browser discovery requires an existing executable and honors explicit paths', () => {
  // 候选路径用宿主的 path.join 拼接：Windows 主机上是反斜杠，期望值必须同样拼，不能写死正斜杠
  const edge = join('/apps', 'Microsoft/Edge/Application/msedge.exe')
  const module = load(entry, { 'node:fs': { existsSync: path => path === '/chosen/browser' || path === edge } })
  assert.equal(module.previewBrowserExecutable('linux', { MONKEYAI_PREVIEW_BROWSER: '/chosen/browser' }), '/chosen/browser')
  assert.throws(() => module.previewBrowserExecutable('linux', { MONKEYAI_PREVIEW_BROWSER: '/missing' }), /browser_not_found/)
  assert.equal(module.previewBrowserExecutable('win32', { PROGRAMFILES: '/apps' }), edge)
  assert.throws(() => module.previewBrowserExecutable('linux', {}), /browser_not_found/)
})
test('dedicated browser uses a sandbox, fresh profile, fixed pixels and forceful cleanup', async () => {
  const f = fixture()
  const result = await f.renderBrowserPreview(input())
  assert.ok(result.startsWith('data:image/jpeg;base64,'))
  assert.equal(f.launches.length, 1)
  assert.equal(f.launches[0].chromiumSandbox, true)
  assert.equal(f.launches[0].host, '127.0.0.1')
  assert.equal(f.launches[0].env.NODE_OPTIONS, undefined)
  assert.equal(f.launches[0].env.ELECTRON_RUN_AS_NODE, undefined)
  assert.ok(!f.launches[0].args.some(arg => arg.includes('user-data-dir') || arg.includes('no-sandbox')))
  assert.equal(f.servers[0].kills, 1)
  assert.equal(f.servers[0].context.deviceScaleFactor, 1)
  assert.equal(f.servers[0].context.serviceWorkers, 'block')
  assert.equal(f.servers[0].context.acceptDownloads, false)
  assert.ok(f.servers[0].response.headers['Content-Security-Policy'].includes('connect-src'))
  for (const url of ['file:///private/secret', 'http://127.0.0.1/private', 'https://example.invalid/frame']) {
    let blocked = false
    await f.servers[0].route({ request: () => ({ url: () => url, resourceType: () => 'document' }), abort: async () => { blocked = true } })
    assert.equal(blocked, true)
  }
})
for (const reason of ['launch-error', 'capture-error']) test('one software retry uses a new process after ' + reason, async () => {
  const f = fixture([reason, 'ok'])
  await f.renderBrowserPreview(input())
  assert.equal(f.launches.length, 2)
  assert.deepEqual(f.launches[0].args, [])
  assert.deepEqual(f.launches[1].args, ['--disable-gpu'])
  assert.ok(f.servers.every(server => server.kills === 1))
})
test('two failures stop instead of silently using the desktop renderer', async () => {
  const f = fixture(['capture-error', 'capture-error'])
  await assert.rejects(f.renderBrowserPreview(input()), /capture failed/)
  assert.equal(f.launches.length, 2)
  assert.ok(f.servers.every(server => server.kills === 1))
})
test('cleanup failures are reported and never start another process', async () => {
  const f = fixture(['kill-error'])
  await assert.rejects(f.renderBrowserPreview(input()), /browser_cleanup_failed/)
  assert.equal(f.launches.length, 1)
})

test('font verification failure is not retried or replaced by default fonts', async () => {
  const f = fixture(['ok'], new Error('font verification failed'))
  await assert.rejects(f.renderBrowserPreview(input({ content: '<body data-monkeyai-poster-preview>text' })), /font verification failed/)
  assert.equal(f.launches.length, 1)
  assert.equal(f.servers[0].kills, 1)
})
test('cancel kills the owned process and the next request succeeds', async () => {
  const f = fixture(['hang', 'ok'])
  const controller = new AbortController()
  const pending = f.renderBrowserPreview(input({ signal: controller.signal }))
  const rejected = assert.rejects(pending)
  await f.capturing
  controller.abort()
  await rejected
  assert.equal(f.launches.length, 1)
  assert.equal(f.servers[0].kills, 1)
  await f.renderBrowserPreview(input())
  assert.equal(f.servers[1].kills, 1)
})
test('cancellation before launch readiness destroys late success without connecting', async () => {
  const f = fixture(['late-launch'])
  const controller = new AbortController()
  const pending = f.renderBrowserPreview(input({ signal: controller.signal }))
  const rejected = assert.rejects(pending)
  await f.spawned
  controller.abort()
  f.resumeLaunch()
  await rejected
  assert.equal(f.servers[0].kills, 1)
  assert.equal(f.servers[0].context, undefined)
  assert.equal(f.launches.length, 1)
})
test('pre-cancelled requests never launch a browser', async () => {
  const f = fixture()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(f.renderBrowserPreview(input({ signal: controller.signal })))
  assert.equal(f.launches.length, 0)
})

test('attempt deadline destroys a hung browser before the software retry', async t => {
  const f = fixture(['hang', 'ok'])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = f.renderBrowserPreview(input())
  await f.capturing
  t.mock.timers.tick(24_000)
  await pending
  assert.equal(f.launches.length, 2)
  assert.ok(f.servers.every(server => server.kills === 1))
})

const real = load(entry)
let executable
try { executable = real.previewBrowserExecutable() } catch {}
for (const alpha of [255, 128, 0]) test('real browser preserves output pixels and alpha ' + alpha, { skip: !executable, timeout: 30_000 }, async () => {
  const events = []
  const background = alpha === 255 ? 'white' : 'transparent'
  const content = '<style>html,body{margin:0;background:' + background + '}b{display:block;width:160px;height:180px;background:rgba(20,40,80,' + (alpha === 0 ? '1' : alpha / 255) + ')}</style><b></b>'
  const result = await real.renderBrowserPreview(input({ content, log: line => events.push(JSON.parse(line.slice('[preview-trace] '.length))) }))
  assert.ok(result.startsWith(alpha === 255 ? 'data:image/jpeg' : 'data:image/png'))
  const image = sharp(Buffer.from(result.split(',')[1], 'base64'))
  const metadata = await image.metadata()
  assert.equal(metadata.width, 320)
  assert.equal(metadata.height, 180)
  if (alpha !== 255) {
    const { data } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    assert.equal(data[(100 * 320 + 250) * 4 + 3], 0)
    if (alpha === 128) assert.ok(Math.abs(data[(100 * 320 + 20) * 4 + 3] - 128) <= 1)
  }
  for (const event of events.filter(event => event.stage === 'browser-process' && event.status === 'started')) assert.throws(() => process.kill(event.pid, 0), { code: 'ESRCH' })
})
test('real browser cancellation reaps a process running a non-returning page and recovers', { skip: !executable, timeout: 30_000 }, async () => {
  const controller = new AbortController()
  const events = []
  let cancelTimer
  try {
    await assert.rejects(real.renderBrowserPreview(input({ content: '<script>for(;;){}</script>', signal: controller.signal, log: line => {
      const event = JSON.parse(line.slice('[preview-trace] '.length)); events.push(event)
      if (event.stage === 'browser-load' && event.status === 'start') cancelTimer = setTimeout(() => controller.abort(), 300)
    } })))
    const processes = events.filter(event => event.stage === 'browser-process' && event.status === 'started')
    assert.equal(processes.length, 1)
    assert.throws(() => process.kill(processes[0].pid, 0), { code: 'ESRCH' })
    assert.ok((await real.renderBrowserPreview(input())).startsWith('data:image/'))
  } finally { clearTimeout(cancelTimer) }
})

test('real browser validates fonts inside srcdoc and rejects missing glyphs', { skip: !executable, timeout: 45_000 }, async () => {
  const asset = name => readFileSync(join(desktop, '../../../../packages/ui/src/assets/fonts/poster', name)).toString('base64')
  const css = family => '@font-face{font-family:"' + family + '";src:url(data:font/' + (family === 'ZCOOL KuaiLe' ? 'woff2;base64,' + asset('cjk-display/zcool-kuaile.woff2') : 'ttf;base64,' + asset('latin-display/bebas-neue.ttf')) + ')}'
  const poster = family => {
    const inner = '<style>body{margin:0;background:white}h1{font-family:' + family + ';font-size:36px;color:black}</style><h1>向上生长</h1>'
    return '<body data-monkeyai-poster-preview style="margin:0"><iframe style="width:320px;height:180px;border:0" srcdoc="' + inner.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>'
  }
  const result = await real.renderBrowserPreview(input({ content: poster('ZCOOL KuaiLe'), fontFamilies: ['ZCOOL KuaiLe'], fontCss: () => css('ZCOOL KuaiLe') }))
  assert.ok(result.startsWith('data:image/'))
  const events = []
  await assert.rejects(real.renderBrowserPreview(input({ content: poster('Bebas Neue'), fontFamilies: ['Bebas Neue'], fontCss: () => css('Bebas Neue'), log: line => events.push(JSON.parse(line.slice('[preview-trace] '.length))) })), /缺字或发生回退/)
  assert.equal(events.filter(event => event.stage === 'browser-process' && event.status === 'started').length, 1)
})

test('image capability failure is returned before browser launch and never retried', async () => {
  const { imageUnavailable } = require('@monkeyai/protocol')
  const f = fixture(['ok'], undefined, imageUnavailable('desktop_image', 'unsupported_cpu'))
  await assert.rejects(f.renderBrowserPreview(input()), error => error.failure?.reason === 'unsupported_cpu')
  assert.equal(f.launches.length, 0)
})

test('image queue failure does not repeat browser capture', async () => {
  const error = Object.assign(new Error('image_queue_full'), { code: 'image_queue_full' })
  const f = fixture(['ok'], undefined, undefined, error)
  await assert.rejects(f.renderBrowserPreview(input()), failure => failure === error)
  assert.equal(f.launches.length, 1)
  assert.equal(f.servers[0].kills, 1)
})
