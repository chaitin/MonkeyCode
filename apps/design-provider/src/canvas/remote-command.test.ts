/**
 * [INPUT]: 依赖真实画布文件、上传槽位和命令上下文。
 * [OUTPUT]: 验证修订持久化、提交前冲突、部分提交的未知结果和上传连接隔离。
 * [POS]: 远程命令提交边界回归，覆盖旧文档和未知追加结果查询。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CanvasStore } from './store.ts'
import { canvasCommandContext } from './command-context.ts'
import { CanvasExportUploads } from './export-uploads.ts'
import { uiTools, type UiToolOptions } from '../ui.ts'
import { designCommands } from '../ui-commands.ts'
import type { DesignCanvasService } from './service.ts'

test('legacy canvases acquire a persistent revision and stale commands cannot overwrite a concurrent commit', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'remote-canvas-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: 'test', now: 1 })
  const path = join(workspace, '.monkeyai/design/canvas/canvas.json')
  const legacy = JSON.parse(readFileSync(path, 'utf8')); delete legacy.revision; writeFileSync(path, JSON.stringify(legacy))
  assert.equal(store.get(location).revision, 0)
  const operation = { type: 'node.create', node: { type: 'group', id: 'text', x: 0, y: 0, width: 300, height: 200, zIndex: 0 } }
  const next = store.apply(location, operation)
  assert.equal(new CanvasStore().get(location).revision, 1)
  const before = readFileSync(path, 'utf8')
  assert.throws(() => canvasCommandContext.run({ operationId: 'command', sessionId: 'session', expectedRevision: 0 }, () => store.apply(location, { type: 'node.move', nodeId: 'text', x: 9, y: 9 })), /Invalid params/)
  assert.equal(readFileSync(path, 'utf8'), before)
  const moved = canvasCommandContext.run({ operationId: 'next', sessionId: 'session', expectedRevision: next.revision }, () => store.apply(location, { type: 'node.move', nodeId: 'text', x: 9, y: 9 }))
  assert.equal(moved.revision, 2)
})

test('uploads bind their observer and report the committed offset without replaying an append', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'remote-upload-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const uploads = new CanvasExportUploads(), location = { workspace, canvasId: 'canvas' }
  const a = { operationId: 'begin', sessionId: 'session', observer: 'a' }, b = { ...a, observer: 'b' }
  const bytes = Buffer.from('0000ftyp0000')
  const id = canvasCommandContext.run(a, () => uploads.begin('session', location, 'mp4', bytes.length))
  assert.throws(() => canvasCommandContext.run(b, () => uploads.status('session', location, id)))
  canvasCommandContext.run(a, () => uploads.appendBytes('session', location, id, 0, bytes))
  assert.equal(canvasCommandContext.run(a, () => uploads.status('session', location, id)).receivedBytes, bytes.length)
  assert.throws(() => canvasCommandContext.run(a, () => uploads.appendBytes('session', location, id, 0, bytes)))
  await assert.rejects(canvasCommandContext.run(b, () => uploads.consume('session', location, id, 'video', async () => true)))
  const result = await canvasCommandContext.run(a, () => uploads.consume('session', location, id, 'video', async path => readFileSync(path)))
  assert.deepEqual(result, bytes)
  assert.throws(() => canvasCommandContext.run(a, () => uploads.status('session', location, id)))
})

for (const partial of [false, true]) test(`a conflict after preflight preserves certainty only before any commit: partial=${partial}`, async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'remote-command-conflict-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: 'test' })
  const node = { type: 'group', id: 'node', x: 0, y: 0, width: 100, height: 100, zIndex: 0 }
  store.apply(location, { type: 'node.create', node })
  const canvas = {
    activity: { assertIdle() {}, notify() {} },
    get: async () => ({ document: store.get(location) }),
    apply: async () => {
      if (partial) store.apply(location, { type: 'node.move', nodeId: node.id, x: 10, y: 0 })
      // 模拟异步准备完成前另一个客户端提交；不继承当前命令的版本上下文。
      canvasCommandContext.exit(() => store.apply(location, { type: 'node.move', nodeId: node.id, x: 99, y: 0 }))
      return store.apply(location, { type: 'node.move', nodeId: node.id, x: 20, y: 0 })
    },
  } as unknown as DesignCanvasService
  const call = designCommands(uiTools({ canvas, generations: {}, notify() {} } as unknown as UiToolOptions), canvas)
  const result = await call('canvas_apply', { sessionId: 'session', operation: { type: 'node.move', nodeId: node.id, x: 20, y: 0 } }, {
    headers: {}, signal: new AbortController().signal, progress: async () => {},
    meta: { monkeyaiOperation: { operationId: '10000000-0000-4000-8000-000000000001', sessionId: 'session', expectedRevision: 1 } },
  })
  assert.equal(result.isError, true)
  if (partial) assert.equal(result.structuredContent, undefined)
  else assert.deepEqual(result.structuredContent?.result, { reason: 'canvas_revision_conflict', revision: 2 })
  assert.equal(store.get(location).nodes[0]?.x, 99)
})
