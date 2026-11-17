/**
 * [INPUT]: 依赖 Electron、真实 worker 产物、JSON 字节协议、独立 Node 和回环 ACP 替身。
 * [OUTPUT]: 验证跨运行时 PNG/PPT 与设计 MCP；包模式仅加载随包文件。
 * [POS]: Linux 发行的原生图片验收；Electron 发请求，独立 Node 执行，不接触用户数据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { rootCertificates } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { electronBinary, electronEnvironment } from './electron-environment.mjs'

// ---- 使用构建所用的 Electron；普通 Node 相互通信无法发现 V8 版本差异 ----
if (!process.versions.electron) {
  const host = spawn(electronBinary(), [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    env: { ...electronEnvironment(), ELECTRON_RUN_AS_NODE: '1', MONKEYAI_NATIVE_SMOKE_NODE: process.execPath }, stdio: 'inherit',
  })
  const timer = setTimeout(() => host.kill('SIGKILL'), 50_000)
  try { process.exitCode = (await once(host, 'exit'))[0] ?? 1 }
  finally { clearTimeout(timer) }
  process.exit(process.exitCode)
}

const desktop = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(new URL('../package.json', import.meta.url))
const { encodeNativeMessage, decodeNativeMessage } = require('./src/native-worker-ipc.ts')
const { WebSocketServer } = createRequire(new URL('../../design-provider/package.json', import.meta.url))('ws')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const index = process.argv.indexOf('--resources')
const resources = index < 0 ? undefined : resolve(process.argv[index + 1])
const entryDirectory = resources ? join(resources, 'app.asar.unpacked/out/main') : join(desktop, 'out/main')
const execPath = resources ? join(resources, 'bin/monkeyai-node') : process.env.MONKEYAI_NATIVE_SMOKE_NODE
assert.ok(execPath, '缺少独立 Node 路径；请使用 node 运行本脚本')
const expertDir = resources ? join(resources, 'design-expert') : resolve(desktop, '../../packages/design-expert')
const entries = readdirSync(entryDirectory).filter(name => name.endsWith('.js')).map(name => ({ name, path: join(entryDirectory, name), code: readFileSync(join(entryDirectory, name), 'utf8') }))
const bootstrap = entries.find(entry => /^native-worker-.+\.js$/.test(entry.name))
const worker = entries.find(entry => entry.code.includes('function createImageOperations('))
const design = entries.find(entry => entry.code.includes('function createImageProcessing('))
assert.ok(bootstrap && worker && design, '缺少正式 worker 构建入口')

// ---- 防止安装包漏依赖时，Node 向上查找到开发目录而误报成功 ----
const probeDirectory = resources ? mkdtempSync(join(tmpdir(), 'monkeyai-image-probe-')) : undefined
const guard = probeDirectory ? join(probeDirectory, 'package-only.cjs') : undefined
if (guard) writeFileSync(guard, `
const { registerHooks } = require('node:module')
const { fileURLToPath } = require('node:url')
const { realpathSync } = require('node:fs')
const { relative, isAbsolute, sep } = require('node:path')
const root = realpathSync(${JSON.stringify(resources)})
registerHooks({ resolve(specifier, context, next) {
  const result = next(specifier, context)
  if (result.url.startsWith('file:')) {
    const path = relative(root, realpathSync(fileURLToPath(result.url)))
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) throw new Error('依赖越过安装包边界：' + specifier)
  }
  return result
} })
`)

const environment = electronEnvironment()
for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH']) delete environment[key]
const children = [], pending = new Map()
let logs = '', client
const runtime = new WebSocketServer({ host: '127.0.0.1', port: 0 })
const start = entry => {
  const child = fork(bootstrap.path, [entry.path], { execPath, execArgv: guard ? ['--require', guard] : [], serialization: 'json', env: environment, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  child.stdout.resume()
  child.stderr.on('data', chunk => { logs = (logs + chunk).slice(-8000) })
  children.push(child)
  return child
}
const bounded = async work => {
  let timer
  try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('图片验收超时\n' + logs)), 25_000) })]) }
  finally { clearTimeout(timer) }
}

try {
  await once(runtime, 'listening')
  const manifest = new Promise((resolve, reject) => {
    runtime.on('connection', socket => socket.on('message', bytes => {
      const message = JSON.parse(String(bytes))
      if (message.method === 'initialize') socket.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }))
      else if (message.method === '_monkeyai/capabilities/register') {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
        resolve(message.params.manifest)
      } else if (message.id !== undefined) reject(new Error('意外 runtime 请求：' + message.method))
    }))
  })
  // ---- 图片 worker 使用真实原生模块，不注入加载或像素替身 ----
  const image = start(worker)
  image.on('error', error => { for (const waiter of pending.values()) waiter.reject(error); pending.clear() })
  image.on('message', message => {
    const reply = decodeNativeMessage(message)
    const waiter = pending.get(reply.requestId)
    if (!waiter) return
    pending.delete(reply.requestId)
    if (reply.ok) waiter.resolve(reply.result)
    else waiter.reject(new Error(JSON.stringify(reply.error)))
  })
  let sequence = 0
  const request = job => new Promise((resolve, reject) => {
    const requestId = String(++sequence)
    pending.set(requestId, { resolve, reject })
    image.send(encodeNativeMessage({ version: 1, generation: 1, requestId, timeoutMs: 10_000, job }), error => { if (error) reject(error) })
  })
  image.on('exit', (code, signal) => {
    for (const waiter of pending.values()) waiter.reject(new Error(`图片 worker 退出：${code}/${signal}\n${logs}`))
    pending.clear()
  })
  const preflight = await bounded(request({ type: 'probe' }))
  assert.deepEqual(preflight, { state: 'passed' }, logs)
  // 固定 8×8 PNG 夹具；宿主禁止加载 sharp，真实解码留在独立 Node。
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQYlWMQMgn7jw8zjAwFAKH0ZsEIeGQbAAAAAElFTkSuQmCC', 'base64')
  const pptx = await bounded(request({ type: 'preparePptxImages', source: png, rendered: png }))
  assert.equal(pptx.sourceBitmap.byteLength, 960 * 540 * 3)
  assert.deepEqual(pptx.sourceBitmap, pptx.renderedBitmap)
  assert.deepEqual(Buffer.from(pptx.sourcePng).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))

  // ---- 由真实设计进程注册 MCP，再走界面实际调用的 design_features ----
  const provider = start(design)
  const unavailable = new Promise((_, reject) => {
    provider.once('error', reject)
    provider.once('exit', (code, signal) => reject(new Error(`设计 worker 退出：${code}/${signal}\n${logs}`)))
  })
  provider.send(encodeNativeMessage({ type: 'image-preflight', result: preflight }))
  provider.send(encodeNativeMessage({ type: 'init', version: 'native-images-smoke', expertDir, ca: rootCertificates[0] }))
  provider.send(encodeNativeMessage({ type: 'runtime', endpoint: { httpBase: `http://127.0.0.1:${runtime.address().port}`, token: 'smoke-only' } }))
  const registered = await bounded(Promise.race([manifest, unavailable]))
  const server = registered.provides.mcp.find(server => server.name === 'monkeyai-design')
  assert.ok(server)
  client = new Client({ name: 'native-images-smoke', version: '1' })
  await bounded(client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } })))
  const result = await bounded(client.callTool({ name: 'design_features', arguments: {} }))
  assert.equal(result.structuredContent?.result?.features?.imageProcessing?.state, 'available', JSON.stringify(result))
  process.stdout.write(`Electron → ${resources ? '随包 Node' : '开发 Node'}：图片 worker PNG/PPT 与设计 MCP 检测通过\n`)
} finally {
  await client?.close()
  await Promise.all(children.map(async child => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    try { await exited } finally { clearTimeout(timer) }
  }))
  for (const socket of runtime.clients) socket.terminate()
  await new Promise(resolve => runtime.close(resolve))
  if (probeDirectory) rmSync(probeDirectory, { recursive: true, force: true })
}
