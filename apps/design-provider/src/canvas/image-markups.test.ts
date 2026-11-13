/**
 * [INPUT]: 依赖真实标注合成、画布存储与可替换的图片加载入口。
 * [OUTPUT]: 验证标注保留、缓存复用以及不可用时禁止发送未标注原图。
 * [POS]: 画布图片输入的语义与像素回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { imageUnavailable } from '@monkeyai/protocol'
import { imageProcessing } from '../media/image-processing.ts'
import type { ImageCanvasNode, ImageMarkup } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import { assignImageMarkups } from './image-markups.ts'
import { markupOverlaySvg } from './markup-view.ts'
import { CanvasStore } from './store.ts'
import { DesignCanvasService } from './service.ts'

const label: ImageMarkup = { id: 'label-1', kind: 'text', color: '#111111', x: 0.1, y: 0.2, width: 0.3, height: 0.08, text: '新品', fontSize: 0.05, fontWeight: 600 }

test('layer assignment keeps a label on the layer that contains its center', () => {
  const crops = [{ x: 0, y: 0, width: 1, height: 0.4 }, { x: 0.2, y: 0.5, width: 0.3, height: 0.3 }]
  const subjectLabel: ImageMarkup = { ...label, x: 0.25, y: 0.58 }
  const [background, subject] = assignImageMarkups([subjectLabel], crops, 1000, 800)
  assert.equal(background?.length, 0)
  assert.equal(subject?.[0]?.kind, 'text')
  if (subject?.[0]?.kind !== 'text') return
  assert.ok(Math.abs(subject[0].x - (0.25 - 0.2) / 0.3) < 1e-9)
  assert.equal(subject[0].text, '新品')
})

test('filling or replacing an image keeps markups on that container and a beside result does not copy them', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-markups-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore()
  store.create(workspace, { id: 'canvas', title: '标注' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  writeFileSync(join(workspace, 'blank.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')
  writeFileSync(join(workspace, 'result.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"/>')
  const empty = await service.createImage('s', { sourcePath: 'blank.svg', empty: true, width: 400, height: 400, x: 10, y: 20 })
  await service.apply('s', { type: 'node.update', nodeId: empty.node.id, patch: { type: 'image', markups: [label] } })
  const filled = await service.createImage('s', { sourcePath: 'result.svg', replaceNodeId: empty.node.id })
  assert.equal(filled.node.id, empty.node.id)
  assert.deepEqual(filled.node.markups, [label])
  const beside = await service.createImage('s', { sourcePath: 'result.svg', replaceNodeId: filled.node.id, placeBeside: true })
  assert.equal(beside.node.markups, undefined)
  assert.deepEqual((beside.document.nodes.find(node => node.id === filled.node.id) as ImageCanvasNode).markups, [label])
  const replaced = await service.createImage('s', { sourcePath: 'result.svg', replaceNodeId: filled.node.id, replaceOccupied: true })
  assert.equal(replaced.node.id, filled.node.id)
  assert.deepEqual(replaced.node.markups, [label])
})

test('markup overlay keeps the written text and does not treat it as markup', () => {
  const svg = markupOverlaySvg([{ id: 'label-1', kind: 'text', color: '#E23D3D', x: 0.1, y: 0.1, width: 0.4, height: 0.2, text: '你好<标注>', fontSize: 0.2, fontWeight: 600 }], 100, 80)
  assert.match(svg, /你好&lt;标注&gt;/)
  assert.doesNotMatch(svg, /<标注>/)
})

test('the image sent to the model includes drawings and the original file stays unmarked', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-markups-view-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore()
  store.create(workspace, { id: 'canvas', title: '标注' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  writeFileSync(join(workspace, 'photo.png'), await sharp({ create: { width: 80, height: 80, channels: 3, background: '#ffffff' } }).png().toBuffer())
  const created = await service.createImage('s', { sourcePath: 'photo.png', width: 80, height: 80, x: 0, y: 0 })
  const sourceFile = join(workspace, '.monkeyai/design/canvas', created.node.source)
  const original = readFileSync(sourceFile)
  await service.setSelection('s', { nodeIds: [created.node.id], focusedNodeId: created.node.id })
  assert.equal((await service.selectedAttachmentSources('s'))[0]?.path, sourceFile)
  const arrow: ImageMarkup = { id: 'arrow-1', kind: 'arrow', color: '#E23D3D', strokeWidth: 0.05, x: 0.15, y: 0.75, width: 0.6, height: -0.5 }
  const hello: ImageMarkup = { id: 'hello', kind: 'text', color: '#E23D3D', x: 0.05, y: 0.05, width: 0.6, height: 0.35, text: '你好', fontSize: 0.22, fontWeight: 600 }
  await service.apply('s', { type: 'node.update', nodeId: created.node.id, patch: { type: 'image', markups: [arrow, hello] } })
  const attached = await service.selectedAttachmentSources('s')
  assert.equal(attached.length, 1)
  assert.match(attached[0]!.path, /markup-views/)
  assert.notEqual(attached[0]!.path, sourceFile)
  assert.deepEqual(readFileSync(sourceFile), original)
  const viewed = await sharp(attached[0]!.path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let red = 0
  for (let index = 0; index < viewed.data.length; index += 4) {
    if (viewed.data[index]! > 180 && viewed.data[index]! > viewed.data[index + 2]! + 40) red += 1
  }
  assert.ok(red > 30, 'drawings are visible in the copy sent to the model')
  const selected = await service.getSelection('s')
  const node = selected.nodes.find(item => item.id === created.node.id)
  assert.equal(node?.type === 'image' && 'marked_source' in node && String(node.marked_source).includes('markup-views'), true)
  assert.equal(node?.type === 'image' ? node.source : '', created.node.source)
  t.mock.method(imageProcessing, 'require', async () => { throw imageUnavailable('design_image', 'load_failed') })
  assert.deepEqual(await service.selectedAttachmentSources('s'), attached, '有效标注缓存不依赖图片能力')
  await service.apply('s', { type: 'node.update', nodeId: created.node.id, patch: { type: 'image', markups: [{ ...arrow, color: '#00FF00' }] } })
  await assert.rejects(service.selectedAttachmentSources('s'), /image_processing_unavailable/, '缓存失效后不能静默发送未标注的原图')
  assert.deepEqual(readFileSync(sourceFile), original)
})
