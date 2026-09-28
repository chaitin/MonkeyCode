import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { CanvasStore } from '../store/design-canvas.ts'
import { MediaArtifactStore } from '../store/media.ts'
import type { SessionStore } from '../store/sessions.ts'
import { DesignCanvasService } from './design-canvas.ts'

test('grid slices a canvas SVG into aligned independent image nodes beside the source', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-grid-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { prepare: async () => {}, get: () => ({ cwd: workspace, design: { canvasId: 'test-canvas' } }) } as unknown as SessionStore
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Grid' })
  const canvas = new DesignCanvasService(sessions, canvases)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>'
  writeFileSync(join(workspace, 'source.svg'), svg)
  const original = (await canvas.createImage('session', { sourcePath: 'source.svg', width: 120, height: 80, x: 10, y: 20 })).node
  await assert.rejects(new MediaArtifactStore(sessions).read('session', `.monkeyai/design/test-canvas/${original.source}`), /invalid_media_source/)
  const result = await canvas.sliceImage('session', original.id, [0.25], [0.5])
  assert.equal(result.document.nodes.length, 5)
  assert.equal(result.operation.type, 'node.batch')
  assert.deepEqual(result.nodes.map(node => ({ x: node.x, y: node.y, width: node.width, height: node.height })), [
    { x: 162, y: 20, width: 30, height: 40 }, { x: 204, y: 20, width: 90, height: 40 },
    { x: 162, y: 72, width: 30, height: 40 }, { x: 204, y: 72, width: 90, height: 40 },
  ])
  for (const node of result.nodes) {
    const target = await canvas.imageTarget('session', node.id)
    const image = await new MediaArtifactStore(sessions).read('session', target.sourcePath)
    assert.equal((await sharp(image.data).metadata()).format, 'png')
  }
  assert.equal(result.document.nodes[0]?.id, original.id)
})
