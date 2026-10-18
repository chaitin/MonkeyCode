/**
 * [INPUT]: 依赖 preload 桥接、现代文件路径适配与文件替身。
 * [OUTPUT]: 验证拖入与粘贴文件的路径、字节、远程大小限制和 IPC 参数。
 * [POS]: preload 注入边界回归；保留现代 getPathForFile 的空路径和异常行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { loadPlatformModule } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/preload/bridge.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(paths, remote = false) {
  const requests = []
  let host
  const metadata = [{ name: '照片 #1.jpg', uri: 'file:///fixture/photo.jpg', size: 200000 }]
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { host = value } },
    ipcRenderer: { on() {}, invoke: async (...args) => { requests.push(args); return args[0] === 'devices:target' ? remote ? { transport: 'relay' } : null : metadata } },
    webUtils: { getPathForFile: (file) => paths.get(file) ?? '' },
  }
  const exports = {}
  new Function('require', 'exports', 'process', 'window', code)(
    (name) => {
      if (name === 'electron') return electron
      if (name === '@monkeyai/host-bridge') return { ACP_CLOSED_MESSAGE: 'closed', ACP_PORT_MESSAGE: 'port' }
      if (name === '@monkeyai/protocol') return require(name)
      throw new Error('Unexpected import: ' + name)
    }, exports, { platform: 'darwin' }, {},
  )
  exports.exposeHostApi(loadPlatformModule('preload-modern', { electron }).getPathForFile)
  return { host, requests, metadata }
}

test('preload resolves native Files with webUtils and sends only their unique paths over IPC', async () => {
  const first = { name: '照片 #1.jpg' }
  const second = { name: 'report.pdf' }
  const f = fixture(new Map([[first, '/fixture/照片 #1.jpg'], [second, '/fixture/report.pdf']]))
  assert.deepEqual(await f.host.resolveDroppedFiles([first, second, first]), f.metadata)
  assert.deepEqual(f.requests, [['attachments:resolve', ['/fixture/照片 #1.jpg', '/fixture/report.pdf']]])
})

test('pathless Files cannot use a forged File.path or silently reach the main process', async () => {
  const forged = { name: 'virtual.png', path: '/private/should-not-be-read' }
  const f = fixture(new Map())
  await assert.rejects(f.host.resolveDroppedFiles([forged]), /attachment_not_local: virtual.png/)
  assert.deepEqual(f.requests, [])
})

test('pasting reads bytes only for pathless clipboard files and sends copied files as paths', async () => {
  const file = { name:'copied.pdf', arrayBuffer:() => { throw new Error('A local file must not be read in preload') } }
  const data = new Uint8Array([0x89,0x50,0x4e,0x47,0,0xff])
  let reads = 0
  const screenshot = { name:'image.png', path:'/fake/path', arrayBuffer:async () => { reads++; return data.buffer } }
  const f = fixture(new Map([[file, '/fixture/copied.pdf']]))
  assert.deepEqual(await f.host.resolvePastedFiles([file,screenshot]), f.metadata)
  assert.equal(reads, 1)
  assert.deepEqual(f.requests, [['devices:target'], ['attachments:paste', [{path:'/fixture/copied.pdf'}, {name:'image.png',data}]]])
})

test('a failed clipboard file read does not send an incomplete paste batch', async () => {
  const f = fixture(new Map())
  await assert.rejects(f.host.resolvePastedFiles([{name:'image.png',arrayBuffer:async () => { throw new Error('clipboard unavailable') }}]), /clipboard unavailable/)
  assert.deepEqual(f.requests, [['devices:target']])
})

test('remote paste rejects an oversized clipboard file before allocating its bytes', async () => {
  const f = fixture(new Map(), true)
  let reads = 0
  await assert.rejects(f.host.resolvePastedFiles([{ name: 'large.png', size: 64 * 1024 * 1024 + 1, arrayBuffer: async () => { reads++; return new ArrayBuffer(0) } }]), /upload_too_large/)
  assert.equal(reads, 0)
  assert.deepEqual(f.requests, [['devices:target']])
})
