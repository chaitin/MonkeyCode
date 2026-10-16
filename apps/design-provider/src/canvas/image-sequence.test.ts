import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import type { DesignSessions } from '../sessions.ts'
import { DesignCanvasService } from './service.ts'
import { CanvasStore, parseCanvasOperation } from './store.ts'

async function setup(t: TestContext) {
  const workspace = mkdtempSync(join(tmpdir(), 'image-sequence-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const store = new CanvasStore()
  const location = { workspace, canvasId: 'test-canvas' }
  store.create(workspace, { id: 'test-canvas', title: 'Sequence' })
  const canvas = new DesignCanvasService(sessions, store)
  const target = (await canvas.createBlankVideo('s', { x: 400, y: 0, width: 320, height: 180 })).node
  const bytes = await sharp({ create: { width: 80, height: 40, channels: 4, background: '#ff0000' } }).png().toBuffer()
  writeFileSync(join(workspace, 'red.png'), bytes)
  const image = (await canvas.createImage('s', { sourcePath: 'red.png', title: '红色帧', x: 10, y: 20, width: 80, height: 40 })).node
  return { workspace, location, store, canvas, target, image, dataUrl: `data:image/png;base64,${bytes.toString('base64')}` }
}

const rejectsWith = (reason: string) => (error: unknown) => {
  const value = error as { reason?: string; data?: { reason?: string } }
  return (value.reason ?? value.data?.reason) === reason
}

test('sequence batch references canvas images without moving or duplicating them', async t => {
  const { canvas, target, image } = await setup(t)
  const result = await canvas.appendVideoImages('s', { nodeId: target.id, images: [{ imageNodeId: image.id }, { imageNodeId: image.id }] })
  assert.deepEqual(result.node.clips?.map(clip => [clip.source, clip.startMs, clip.durationMs]), [[image.source, 0, 100], [image.source, 100, 100]])
  assert.deepEqual(result.document.nodes.find(node => node.id === image.id), image)
  assert.equal(result.document.nodes.length, 2)
  assert.equal(result.node.empty, undefined)
  assert.equal(result.node.durationMs, 200)
  await assert.rejects(canvas.createVideo('s', { replaceNodeId: target.id, sourcePath: 'new.mp4', durationMs: 1000 }), rejectsWith('invalid_canvas_video_target'), '视频生成不能静默覆盖图片序列')
})

test('sequence batch is atomic when an item is invalid or the sequence is full', async t => {
  const { canvas, store, location, target, image, dataUrl } = await setup(t)
  await assert.rejects(canvas.appendVideoImages('s', { nodeId: target.id, images: [{ dataUrl, name: 'valid.png' }, { dataUrl: 'data:image/png;base64,YmFk', name: 'bad.png' }] }))
  assert.deepEqual(store.get(location).nodes.find(node => node.id === target.id), target)
  store.apply(location, { type: 'node.update', nodeId: target.id, patch: { type: 'video', empty: null, durationMs: 12000, clips: Array.from({ length: 120 }, (_, index) => ({ id: `frame-${index}`, source: image.source, startMs: index * 100, durationMs: 100 })) } })
  const full = store.get(location)
  await assert.rejects(canvas.appendVideoImages('s', { nodeId: target.id, images: [{ imageNodeId: image.id }] }), rejectsWith('invalid_canvas_video_clips'))
  assert.deepEqual(store.get(location), full)
})

test('sequence append rejects real video, locked targets and busy sources', async t => {
  const { canvas, store, location, target, image } = await setup(t)
  const input = { nodeId: target.id, images: [{ imageNodeId: image.id }] }
  store.apply(location, { type: 'node.update', nodeId: target.id, patch: { type: 'video', source: 'assets/videos/original.mp4' } })
  await assert.rejects(canvas.appendVideoImages('s', input), rejectsWith('invalid_canvas_video_target'))
  store.apply(location, { type: 'node.delete', nodeId: target.id })
  store.apply(location, { type: 'node.create', node: { ...target, locked: true } })
  await assert.rejects(canvas.appendVideoImages('s', input), rejectsWith('invalid_canvas_video_target'))
  store.apply(location, { type: 'node.update', nodeId: target.id, patch: { type: 'video', locked: false } })
  await canvas.activity.run('s', [image.id], 'generating', async () => {
    await assert.rejects(canvas.appendVideoImages('s', input), /canvas_node_busy/)
  })
})

test('animated GIF requires confirmation and appends decoded frames with original timing and looping', async t => {
  const { canvas, target, workspace } = await setup(t)
  const gif = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]), { raw: { width: 1, height: 2, channels: 4, pageHeight: 1 } }).gif({ delay: [100, 250], loop: 3 }).toBuffer()
  const image = (await canvas.importImage('s', { name: '动作.gif', dataUrl: `data:image/gif;base64,${gif.toString('base64')}`, x: 0, y: 0 })).node
  await assert.rejects(canvas.appendVideoImages('s', { nodeId: target.id, images: [{ imageNodeId: image.id }] }), rejectsWith('canvas_gif_expansion_required'))
  const result = await canvas.appendVideoImages('s', { nodeId: target.id, images: [{ imageNodeId: image.id, expandGif: true }] })
  assert.deepEqual(result.node.clips?.map(clip => [clip.startMs, clip.durationMs]), [[0, 100], [100, 250]])
  assert.equal(result.node.loopCount, 3)
  assert.ok(result.node.clips?.every(clip => clip.source.endsWith('.png')))
  assert.ok(result.document.nodes.some(node => node.id === image.id && node.type === 'image' && node.source.endsWith('.gif')))
  const exported = await canvas.exportVideoGif('s', target.id)
  const metadata = await sharp(join(workspace, '.monkeyai/design/test-canvas', exported.source), { animated: true }).metadata()
  assert.deepEqual(metadata.delay, [100, 250])
  assert.equal(metadata.loop, 3)
})

test('sequence canvas persists, rejects invalid settings and supports clearing', async t => {
  const { store, location, target } = await setup(t)
  const settings = { width: 240, height: 180, fit: 'cover', positionX: .75, positionY: .25 }
  const update = (sequenceCanvas: unknown) => parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'video', sequenceCanvas } })
  store.apply(location, update(settings))
  assert.deepEqual((new CanvasStore().get(location).nodes.find(node => node.id === target.id) as any).sequenceCanvas, settings)
  for (const invalid of [{ ...settings, width: 801 }, { ...settings, height: 0 }, { ...settings, width: 1.5 }, { ...settings, positionX: -1 }, { ...settings, positionY: 2 }, { ...settings, fit: 'stretch' }, { ...settings, unexpected: true }]) {
    assert.throws(() => update(invalid), rejectsWith('invalid_canvas_video_sequence_canvas'))
  }
  store.apply(location, update(null))
  assert.equal((store.get(location).nodes.find(node => node.id === target.id) as any).sequenceCanvas, undefined)
})

test('GIF export uses exact output size and selected crop instead of container dimensions', async t => {
  const { canvas, target, store, location, workspace } = await setup(t)
  const bytes = await sharp({ create: { width: 20, height: 10, channels: 4, background: '#ff0000' } }).composite([{ input: await sharp({ create: { width: 10, height: 10, channels: 4, background: '#0000ff' } }).png().toBuffer(), left: 10, top: 0 }]).png().toBuffer()
  await canvas.appendVideoImages('s', { nodeId: target.id, images: [{ dataUrl: `data:image/png;base64,${bytes.toString('base64')}` }] })
  const exportFrame = async (fit: 'contain' | 'cover', positionX: number) => {
    store.apply(location, parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'video', width: 700, height: 400, sequenceCanvas: { width: 10, height: 10, fit, positionX, positionY: .5 } } }))
    const result = await canvas.exportVideoGif('s', target.id)
    assert.deepEqual([result.width, result.height], [10, 10])
    return sharp(join(workspace, '.monkeyai/design/test-canvas', result.source)).ensureAlpha().raw().toBuffer()
  }
  const right = await exportFrame('cover', 1)
  assert.ok(right[2]! > 240 && right[0]! < 20)
  assert.equal(right[3], 255, '裁剪填满，不留透明边')
  const left = await exportFrame('cover', 0)
  assert.ok(left[0]! > 240 && left[2]! < 20)
  const contain = await exportFrame('contain', .5)
  assert.equal(contain[3], 0, '完整显示保留透明留白')
})

test('crop geometry is applied after EXIF orientation', async t => {
  const { canvas, target, store, location, workspace } = await setup(t)
  const bytes = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#ff0000' } }).composite([{ input: await sharp({ create: { width: 10, height: 10, channels: 3, background: '#0000ff' } }).png().toBuffer(), left: 10, top: 0 }]).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).withMetadata({ orientation: 6 }).toBuffer()
  writeFileSync(join(workspace, 'oriented.jpg'), bytes)
  const image = (await canvas.createImage('s', { sourcePath: 'oriented.jpg', x: 0, y: 0 })).node
  await canvas.appendVideoImages('s', { nodeId: target.id, images: [{ imageNodeId: image.id }] })
  store.apply(location, parseCanvasOperation({ type: 'node.update', nodeId: target.id, patch: { type: 'video', sequenceCanvas: { width: 10, height: 10, fit: 'cover', positionX: .5, positionY: 1 } } }))
  const result = await canvas.exportVideoGif('s', target.id)
  const raw = await sharp(join(workspace, '.monkeyai/design/test-canvas', result.source)).ensureAlpha().raw().toBuffer()
  assert.ok(raw[2]! > 230 && raw[0]! < 30, '旋转后的底部对应原图右侧蓝色区域')
})

test('uploaded GIF expansion and duration quantization match exported frame delays', async t => {
  const { canvas, target, dataUrl, workspace } = await setup(t)
  const gif = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]), { raw: { width: 1, height: 2, channels: 4, pageHeight: 1 } }).gif({ delay: [100, 200], loop: 1 }).toBuffer()
  const result = await canvas.appendVideoImages('s', { nodeId: target.id, images: [{ name: 'still.png', dataUrl }, { name: 'move.gif', dataUrl: `data:image/gif;base64,${gif.toString('base64')}`, expandGif: true }], durationMs: 83 })
  assert.deepEqual(result.node.clips?.map(clip => [clip.startMs, clip.durationMs]), [[0, 80], [80, 100], [180, 200]])
  const exported = await canvas.exportVideoGif('s', target.id)
  const raw = await sharp(join(workspace, '.monkeyai/design/test-canvas', exported.source)).ensureAlpha().raw().toBuffer()
  assert.equal(raw[3], 0, '不同尺寸图片的留白透明，不拉伸或填成黑色')
})
