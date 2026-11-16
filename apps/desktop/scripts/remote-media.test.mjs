/**
 * [INPUT]: 实际文件 IPC、远程读取器、回环代理和可控签发及网络响应。
 * [OUTPUT]: 验证远程图片、音频和视频使用鉴权代理，拒绝其他设备和主动内容。
 * [POS]: 桌面媒体读取链路回归；真实回环 HTTP，不连接外部设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { RemoteFiles } from '../src/main/remote-files.ts'
import { MediaProxy } from '../src/main/media-proxy.ts'
import { htmlResource } from '../src/main/html-resources.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/files.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }
const endpoint = { target: { ...target, transport: 'relay', name: '执行设备' }, httpBase: `https://control.test/api/v1/endpoints/${target.machineId}/proxy/`, token: 'test-ticket-'.repeat(4) }
function signed(ref) {
  const claims = { type: 'monkeyai.file-grant.v1', version: 1, authorization: { server_id: ref.serverId, owner_user_id: ref.userId, machine_id: ref.machineId }, session_id: ref.sessionId, path: ref.path, purpose: 'resource' }
  const grant = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
  return { fileRef: ref, url: `${endpoint.httpBase}files/${grant}/${ref.path}`, expires_in: 299, expires_at: '2026-11-16T00:05:00Z' }
}

function fixture(t, bytes) {
  const handlers = new Map(), calls = []
  const sender = new EventEmitter()
  const scope = { target, serverUrl: 'https://control.test', endpoint: async () => endpoint, assertCurrent() {} }
  const dependencies = {
    electron: { dialog: {} },
    './ipc': { handle: (name, validate, fn) => handlers.set(name, (...args) => fn({ sender }, ...validate(args))), record: value => value, text: value => value, trustedWindow: () => ({}) },
    './runtime': { captureRemoteRuntime: () => scope },
    './remote-files': { RemoteFiles }, './media-proxy': { MediaProxy }, './html-resources': { htmlResource },
    './file-link-requests': { FileLinkRequests: class { request(ref) { return Promise.resolve(signed(ref)) } close() {} } },
    './accounts': { addAccountChangeListener: () => () => {} }, './logging': { writeLog() {} },
    '../platform': {}, './media-save': {},
    './server-certificates': { fetchWithServerCertificate: async (url, options) => {
      calls.push({ url, options })
      assert.ok(url.startsWith(endpoint.httpBase + 'files/'))
      assert.equal(options.headers.Authorization, `Bearer ${endpoint.token}`)
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      const range = options.headers.Range?.match(/^bytes=(\d+)-(\d+)$/)
      const start = range ? Number(range[1]) : 0, end = range ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
      const body = bytes.subarray(start, end + 1)
      return new Response(options.method === 'HEAD' ? null : body, { status: range ? 206 : 200, headers: { 'Content-Length': String(body.length), ETag: '"file-v1"', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) } })
    } },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => dependencies[name] ?? require(name), module.exports, module)
  module.exports.setupFiles()
  t.after(() => sender.emit('destroyed'))
  return { calls, invoke: (name, ...args) => handlers.get(name)(...args) }
}

for (const [extension, type] of [['png', 'image/png'], ['gif', 'image/gif'], ['wav', 'audio/wav'], ['mp3', 'audio/mpeg'], ['mp4', 'video/mp4'], ['m4v', 'video/mp4'], ['ogv', 'video/ogg']]) test(`remote ${extension} bytes use the existing authenticated media proxy`, async t => {
  const bytes = Buffer.alloc(extension === 'png' ? 2 * 1024 * 1024 : 64, 7)
  const f = fixture(t, bytes), ref = { ...target, sessionId: 'session', path: `.monkeyai/design/s/assets/test.${extension}` }
  const url = await f.invoke('files:media', signed(ref))
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/files\/[a-f0-9]{64}\/media$/)
  assert.ok(!url.includes(endpoint.token))
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), type)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  assert.ok(f.calls.length > 0)
  await f.invoke('files:release-media', url)
  assert.equal((await fetch(url)).status, 404)
})

test('media IPC rejects other devices and executable document types before network access', async t => {
  const f = fixture(t, Buffer.from('unused'))
  const ref = { ...target, sessionId: 'session', path: 'image.png' }
  await assert.rejects(f.invoke('files:media', signed({ ...ref, machineId: '20000000-0000-4000-8000-000000000001' })), /invalid_file_link/)
  for (const path of ['page.html', 'script.js', 'style.css', 'font.woff']) await assert.rejects(f.invoke('files:media', signed({ ...ref, path })), /file_access_denied|invalid_file_link/)
  assert.deepEqual(f.calls, [])
})
