import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/file-save.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function fixture(options = {}) {
  const calls = []
  const window = {}
  const event = { trusted: true }
  const dependencies = {
    electron: {
      app: { getPath: () => '/Downloads' },
      dialog: { showSaveDialog: async (owner, settings) => { assert.equal(owner, window); calls.push(['dialog', settings]); return options.result ?? { canceled: false, filePath: '/Desktop/video.mp4' } } },
    },
    './ipc': { trustedWindow: event => { if (!event.trusted) throw new Error('invalid_sender'); return window } },
    'node:fs/promises': { writeFile: async (path, data) => { calls.push(['write', path, data]); await options.write?.(path, data) } },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => dependencies[name] ?? require(name), module.exports, module)
  return { saveFile: module.exports.saveFile, calls, event }
}

test('native save waits for the write to finish and preserves the exact bytes', async () => {
  let finish
  const gate = new Promise(resolve => { finish = resolve })
  const f = fixture({ write: () => gate })
  const data = new Uint8Array([0, 1, 2, 255]).subarray(1, 3)
  let settled = false
  const pending = f.saveFile(f.event, data, '../video.mp4').then(result => { settled = true; return result })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  // 默认路径由 join(app.getPath('downloads'), name) 拼出来：Windows 上是反斜杠
  assert.equal(f.calls[0][1].defaultPath, join('/Downloads', 'video.mp4'))
  assert.deepEqual(f.calls[0][1].filters, [{ name: 'MP4', extensions: ['mp4'] }])
  assert.equal(f.calls[1][1], '/Desktop/video.mp4')
  assert.deepEqual([...f.calls[1][2]], [1, 2])
  finish()
  assert.deepEqual(await pending, { saved: true, path: '/Desktop/video.mp4' })
})

test('canceling the native save dialog writes nothing', async () => {
  for (const result of [{ canceled: true, filePath: '/Desktop/video.mp4' }, { canceled: false }]) {
    const f = fixture({ result })
    assert.deepEqual(await f.saveFile(f.event, new Uint8Array([1]), 'video.mp4'), { saved: false })
    assert.equal(f.calls.length, 1)
  }
})

test('invalid senders or payloads never reach the dialog or filesystem', async () => {
  const f = fixture()
  await assert.rejects(f.saveFile({ trusted: false }, new Uint8Array([1]), 'video.mp4'), /invalid_sender/)
  for (const data of [null, 'data', [1, 2], new ArrayBuffer(1), new Uint8Array()]) await assert.rejects(f.saveFile(f.event, data, 'video.mp4'), /invalid_path/)
  for (const name of [null, 42, '', ' ', '.', '..', 'x'.repeat(256)]) await assert.rejects(f.saveFile(f.event, new Uint8Array([1]), name), /invalid_path/)
  assert.deepEqual(f.calls, [])
})

test('write failures propagate instead of reporting success', async () => {
  const error = new Error('ENOSPC')
  const f = fixture({ write: () => { throw error } })
  await assert.rejects(f.saveFile(f.event, new Uint8Array([1]), 'video.mp4'), actual => actual === error)
})

test('a successful native save returns only after the file is readable at its destination', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'monkeyai-save-file-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'video.mp4')
  const f = fixture({ result: { canceled: false, filePath: path }, write: writeFile })
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])
  assert.deepEqual(await f.saveFile(f.event, bytes, 'video.mp4'), { saved: true, path })
  assert.deepEqual(new Uint8Array(await readFile(path)), bytes)
})
