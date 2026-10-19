import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capturePreview, readWorkspacePreview } from './render.ts'
import { errorReason } from '../canvas/tools.ts'
import { parseCanvasOperation } from '../canvas/store.ts'
import { errorDetail } from '../errors.ts'

function workspace(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'canvas-preview-errors-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

test('preview reads preserve path length errors instead of reporting a missing file', { skip: process.platform === 'win32' }, t => {
  const cwd = workspace(t)
  assert.throws(() => readWorkspacePreview(cwd, `${'x'.repeat(300)}.png`), (error: NodeJS.ErrnoException) => {
    assert.equal(error.code, 'ENAMETOOLONG')
    assert.ok(error.message.includes(cwd))
    return true
  })
  assert.deepEqual(readWorkspacePreview(cwd, 'missing.png'), { path: 'missing.png', kind: 'unavailable', reason: 'missing' })
})

test('preview reads preserve permission errors instead of reporting a missing file', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, t => {
  const cwd = workspace(t)
  const locked = join(cwd, 'locked')
  mkdirSync(locked)
  writeFileSync(join(locked, 'image.png'), 'image')
  chmodSync(locked, 0o000)
  try {
    assert.throws(() => readWorkspacePreview(cwd, 'locked/image.png'), (error: NodeJS.ErrnoException) => {
      assert.equal(error.code, 'EACCES')
      return true
    })
  } finally { chmodSync(locked, 0o700) }
})

test('canvas tool errors retain nested filesystem causes across the tool boundary', () => {
  const source = Object.assign(new Error('ENAMETOOLONG: name too long, realpath C:\\Users\\test\\assets\\logo.svg'), { code: 'ENAMETOOLONG' })
  const error = new Error('图片资源读取失败：assets/logo.svg', { cause: source })
  const message = errorReason(error)
  assert.match(message, /图片资源读取失败/)
  assert.match(message, /ENAMETOOLONG/)
  assert.match(message, /C:\\Users\\test\\assets\\logo.svg/)
})

test('diagnostic messages retain structured reasons without dumping requests or cycling causes', () => {
  const error = Object.assign(new Error('图片资源读取失败'), {
    cause: { message: 'Invalid params', data: { reason: 'workspace_path_denied' }, request: { headers: { Authorization: 'must-not-serialize' } } },
  })
  assert.equal(errorDetail(error), '图片资源读取失败\n原因：workspace_path_denied')
  const cyclic = new Error('original error')
  cyclic.cause = cyclic
  assert.equal(errorDetail(cyclic), 'original error')
})

test('composite errors preserve full long-path diagnostics on create and update', () => {
  const message = `ENAMETOOLONG: name too long, realpath C:\\Users\\${'workspace\\'.repeat(30)}assets\\logo.svg`
  assert.ok(message.length > 260)
  const node = { id: 'composite', type: 'image', x: 0, y: 0, width: 320, height: 240, zIndex: 0, source: 'assets/images/composite.png', compositeError: message }
  const create = parseCanvasOperation({ type: 'node.create', node })
  assert.ok(create.type === 'node.create' && create.node.type === 'image')
  assert.equal(create.node.compositeError, message)
  const update = parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'image', compositeError: message } })
  assert.ok(update.type === 'node.update' && update.patch.type === 'image')
  assert.equal(update.patch.compositeError, message)
  assert.throws(() => parseCanvasOperation({ type: 'node.update', nodeId: node.id, patch: { type: 'image', compositeError: 'x'.repeat(20_001) } }), /invalid_canvas_composite_error/)
})

test('standalone preview errors identify the unavailable source and returned reason', async t => {
  const cwd = workspace(t)
  const input = {
    canvas: { previewTarget: async () => ({ path: 'missing.png', width: 320, height: 240 }) },
    sessions: { context: async () => ({ cwd }) },
    render: async () => { throw new Error('must not render') },
    sessionId: 'session', nodeId: 'image',
  } as unknown as Parameters<typeof capturePreview>[0]
  await assert.rejects(capturePreview(input), /canvas_preview_source_unavailable \(missing\): missing\.png/)
})

test('composite failures persist the actual render error and resource path', async t => {
  const cwd = workspace(t)
  writeFileSync(join(cwd, 'index.html'), '<h1>Preview</h1>')
  let saved: { message: string } | undefined
  const input = {
    canvas: {
      previewTarget: async () => ({ path: 'index.html', width: 320, height: 240 }),
      saveCompositeFailure: async (_sessionId: string, value: { message: string }) => { saved = value; return {} },
    },
    sessions: { context: async () => ({ cwd }) },
    render: async () => { throw new Error('MCP error -32001: Request timed out') },
    sessionId: 'session', nodeId: 'html', includeNodeIds: ['image'],
  } as unknown as Parameters<typeof capturePreview>[0]
  const result = await capturePreview(input)
  assert.equal(result.failureReason, 'canvas_preview_failed')
  assert.match(saved!.message, /MCP error -32001: Request timed out/)
  assert.match(saved!.message, /index\.html/)
})
