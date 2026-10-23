import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CanvasDocument, CanvasNode, TextCanvasNode } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import { avoidContainerOverlap, placementNear, textPlacementNear } from './source-placement.ts'
import { planStoryGroup } from './story-groups.ts'
import { composeMediaProject } from './composition.ts'
import { CanvasStore } from './store.ts'
import { DesignCanvasService } from './service.ts'
import { CANVAS_TOOLS, CanvasTools } from './tools.ts'

const note = (id: string, x = 2000, y = 1000): TextCanvasNode => ({ id, type: 'text', content: '当前文稿', x, y, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 })
const image = (id: string, x: number, y: number): CanvasNode => ({ id, type: 'image', source: `assets/images/${id}.png`, x, y, width: 400, height: 300, zIndex: 1 })
const document = (nodes: CanvasNode[]): CanvasDocument => ({ id: 'canvas', schemaVersion: 1, title: '画布', nodes, createdAt: 1, updatedAt: 1 })
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

test('all independent containers avoid occupied positions without moving existing content', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-auto-placement-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(); store.create(workspace, { id: 'canvas', title: '放置' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', styleDecision: 'skipped' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  writeFileSync(join(workspace, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>')
  writeFileSync(join(workspace, 'video.mp4'), Buffer.from('video'))
  const first = await service.createHtml('s', { x: 0, y: 0 })
  const original = structuredClone(first.node)
  const nodes: CanvasNode[] = [first.node]
  nodes.push((await service.createHtml('s', {})).node)
  nodes.push((await service.createImage('s', { sourcePath: 'image.svg' })).node)
  nodes.push((await service.createVideo('s', { sourcePath: 'video.mp4', durationMs: 1000 })).node)
  nodes.push((await service.createText('s', { x: 0, y: 0 })).node)
  nodes.push((await service.createMediaProject('s', { x: 0, y: 0, projectKind: 'video' })).node)
  nodes.push((await service.createHtml('s', { slideIndex: 1, width: 1200, height: 900 })).node)
  nodes.push((await service.createHtml('s', { slideIndex: 2, width: 400, height: 300 })).node)
  const addedSlide = (await service.createHtml('s', { userInitiated: true, empty: true })).node
  assert.equal(addedSlide.slideIndex, 3, '通用工作区手动追加页面仍沿用 PPT 页序')
  nodes.push(addedSlide)
  for (let i = 0; i < nodes.length; i++) for (let j = 0; j < i; j++) assert.equal(overlaps(nodes[i]!, nodes[j]!), false)
  const current = (await service.get('s')).document
  assert.deepEqual(current.nodes.find(node => node.id === original.id), original)
  assert.deepEqual(current.nodes.map(node => [node.x, node.y]), nodes.map(node => [node.x, node.y]))
})

test('same-group siblings avoid each other but intentional layers and fills stay aligned', () => {
  const old = { ...image('old', 0, 0), groupId: 'g' }
  const current = document([old])
  const sibling = { ...image('new', 0, 0), groupId: 'g' }
  avoidContainerOverlap(current, sibling)
  assert.equal(overlaps(old, sibling), false)
  const fill = { ...old }; avoidContainerOverlap(current, fill)
  assert.deepEqual(fill, old)
  const layer = { ...image('layer', 0, 0), groupId: 'g', layerGroupId: 'layers' }
  avoidContainerOverlap(current, layer)
  assert.deepEqual([layer.x, layer.y], [0, 0])
  const overlay: CanvasNode = { id: 'text', type: 'html', entry: 'artifacts/text/index.html', passThrough: true, groupId: 'g', x: 0, y: 0, width: 400, height: 300, zIndex: 2 }
  avoidContainerOverlap(current, overlay)
  assert.deepEqual([overlay.x, overlay.y], [0, 0])
})

test('placement stays by the source instead of the canvas origin or a distant node', () => {
  const source = note('source')
  const current = document([source, image('distant', 90000, -80000)])
  const original = structuredClone(current)
  assert.deepEqual(placementNear(current, source, { width: 300, height: 220 }, undefined), { x: 2448, y: 1000 })
  assert.deepEqual(current, original)
  const busy = document([...current.nodes, image('right', 2448, 1000)])
  assert.deepEqual(placementNear(busy, source, { width: 300, height: 220 }, undefined), { x: 2000, y: 1348 })
})

test('internal task snapshots do not occupy layout space for real generated manuscripts or media', () => {
  const source = note('source')
  const record: TextCanvasNode = { ...note('operation', 2448, 1000), sourceNodeId: source.id, production: { version: 2, id: 'operation', kind: 'storyboard', source: { nodeId: source.id, content: source.content }, revision: 0, sealed: false, jobs: [] } }
  const before = document([source]), after = document([source, record])
  assert.deepEqual(textPlacementNear(after, source, source, undefined), textPlacementNear(before, source, source, undefined))
  assert.deepEqual(placementNear(after, source, source, undefined), placementNear(before, source, source, undefined))
})

test('crowded and rotated sources find an actual free nearby slot without moving existing containers', () => {
  const source = note('source')
  const blockers = [image('r', 2448, 1000), image('b', 2000, 1348), image('l', 1552, 1000), image('t', 2000, 652)]
  const current = document([source, ...blockers, image('far', 80000, 50000)])
  const point = placementNear(current, source, { width: 400, height: 300 }, undefined)
  for (const node of current.nodes) assert.equal(overlaps({ ...point, width: 400, height: 300 }, node), false)
  assert.ok(Math.hypot(point.x - source.x, point.y - source.y) < 1500)
  const rotated = { ...source, rotation: 90 }
  const rotatedPoint = placementNear(document([rotated]), rotated, { width: 100, height: 100 }, undefined)
  assert.ok(rotatedPoint.x >= 2398 - 0.001, '使用旋转后的真实包围盒避让')
})

test('generated text fills a nearby three-column grid without moving existing content', () => {
  const source = note('script')
  const current = document([source, image('far', 90000, 50000)])
  const original = structuredClone(current)
  const positions = []
  for (let index = 0; index < 7; index++) {
    const position = textPlacementNear(current, source, source, undefined)
    positions.push(position)
    current.nodes.push({ ...note(`shot-${index}`), ...position })
  }
  assert.deepEqual(positions, [
    { x: 2448, y: 1000 }, { x: 2896, y: 1000 }, { x: 3344, y: 1000 },
    { x: 2448, y: 1348 }, { x: 2896, y: 1348 }, { x: 3344, y: 1348 }, { x: 2448, y: 1696 },
  ])
  assert.deepEqual(current.nodes.slice(0, 2), original.nodes)
  const blocked = document([source, { ...image('block', 2448, 1000), width: 1300, height: 1000000 }])
  const point = textPlacementNear(blocked, source, source, undefined)
  assert.ok(point.y >= 1001048)
  assert.equal(overlaps({ ...point, ...{ width: 400, height: 300 } }, blocked.nodes[1]!), false)
  const grouped = { ...source, groupId: 'group' }
  assert.deepEqual(textPlacementNear(document([grouped, image('outside', 2448, 1000)]), grouped, source, 'group'), { x: 2448, y: 1000 })
})

test('new story groups use the triggering document and ignore members about to be collected', () => {
  const script = note('script', 100, 100)
  const visuals = { ...note('visuals'), sourceNodeId: script.id }
  const role = image('role', 90000, 1000)
  const current = document([script, visuals, role, image('far', 100000, 1000)])
  const request = { source_node_id: script.id, placement_node_id: visuals.id, kind: 'characters' as const, node_ids: [role.id] }
  const plan = planStoryGroup(current, request)
  assert.deepEqual([plan.group!.x, plan.group!.y], [2448, 1000])
  const parent = { id: 'manual', type: 'group' as const, x: 3000, y: 2000, width: 300, height: 220, zIndex: 3 }
  const inside = { ...visuals, groupId: parent.id, x: 50000, y: 50000 }
  const grouped = planStoryGroup(document([script, inside, parent, role]), request)
  assert.deepEqual([grouped.group!.x, grouped.group!.y, grouped.group!.groupId], [3348, 2000, undefined])
  assert.throws(() => planStoryGroup(document([script, { ...visuals, sourceNodeId: 'other' }, role]), request), /invalid_canvas_story_group/)
  assert.throws(() => planStoryGroup(current, { ...request, placement_node_id: role.id }), /invalid_canvas_placement_source/)
})

test('assembled projects can stay next to the production document rather than inside the image collection', () => {
  const source = note('plan')
  const group = { id: 'frames', type: 'group' as const, x: 10000, y: 0, width: 300, height: 220, zIndex: 2 }
  const frame = { ...image('frame', 90000, 0), groupId: group.id }
  const current = document([source, group, frame, image('far', 100000, 0)])
  const result = composeMediaProject(current, { title: '动态分镜预览', placement_node_id: source.id, clips: [{ node_id: frame.id, duration_ms: 2000 }] })
  assert.deepEqual([result.node.x, result.node.y, result.node.groupId], [2448, 1000, undefined])
  assert.deepEqual([result.node.width, result.node.height], [frame.width, frame.height], '放置不改变工程分辨率')
})

test('real MCP text, image and video placement uses current document geometry and preserves explicit positions', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-near-source-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '画布' })
  store.apply(location, { type: 'node.batch', operations: [note('script', 100, 100), { ...note('visuals'), sourceNodeId: 'script' }, image('far', 90000, 1000)].map(node => ({ type: 'node.create', node })) })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const tools = new CanvasTools({ service, session: () => 's', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const call = (name: string, args: Record<string, unknown>) => tools.handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  for (const name of ['canvas_create_text', 'canvas_create_image', 'canvas_create_video', 'canvas_group_story_assets', 'canvas_compose_media_project']) assert.ok(CANVAS_TOOLS.find(tool => tool.name === name)!.inputSchema.properties!.placement_node_id)
  const result = await call('canvas_create_text', { source_node_id: 'script', placement_node_id: 'visuals', content: '分镜' })
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const shot = (result.structuredContent as { node: TextCanvasNode }).node
  assert.deepEqual([shot.x, shot.y, shot.sourceNodeId, shot.width, shot.fontSize], [2448, 1000, 'script', 400, 14])
  writeFileSync(join(workspace, 'role.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"/>')
  const picture = await call('canvas_create_image', { source_path: 'role.svg', placement_node_id: 'visuals' })
  assert.equal(picture.isError, undefined)
  const pic = (picture.structuredContent as { node: CanvasNode }).node
  assert.ok(Math.max(pic.width, pic.height) <= 400)
  assert.ok(Math.abs(pic.x - 2000) < 1500 && Math.abs(pic.y - 1000) < 1500)
  assert.equal(overlaps(pic, shot), false)
  const header = Buffer.alloc(32); header.writeUInt32BE(32); header.write('ftypisom', 4)
  writeFileSync(join(workspace, 'clip.mp4'), header)
  const video = await call('canvas_create_video', { source_path: 'clip.mp4', duration_ms: 4000, placement_node_id: 'visuals', generation_parameters: { aspect_ratio: '9:16' } })
  assert.equal(video.isError, undefined, JSON.stringify(video))
  const clip = (video.structuredContent as { node: CanvasNode }).node
  assert.equal(Math.max(clip.width, clip.height), 400)
  assert.ok(Math.abs(clip.x - 2000) < 1500 && Math.abs(clip.y - 1000) < 1500)
  assert.equal(overlaps(clip, pic), false)
  const explicit = await call('canvas_create_text', { source_node_id: 'script', placement_node_id: 'visuals', x: -100, y: -200 })
  assert.deepEqual([(explicit.structuredContent as { node: CanvasNode }).node.x, (explicit.structuredContent as { node: CanvasNode }).node.y], [-100, -200])
  const before = store.get(location)
  for (const placement_node_id of ['missing', pic.id, 123]) {
    assert.equal((await call('canvas_create_image', { source_path: 'role.svg', placement_node_id })).isError, true)
    assert.equal((await call('canvas_create_text', { source_node_id: 'script', placement_node_id })).isError, true)
  }
  assert.deepEqual(store.get(location), before, '非法放置引用不能创建半个节点')
})

test('empty canvas imports accept nullable targets and invalid placement can be corrected without regenerating', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-null-target-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '空画布' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const tools = new CanvasTools({ service, session: () => 's', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const call = (args: Record<string, unknown>) => tools.handle('canvas_create_image', args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  writeFileSync(join(workspace, 'result.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>')
  for (const name of ['canvas_create_image', 'canvas_create_video', 'canvas_create_layer_group']) {
    const schema = CANVAS_TOOLS.find(tool => tool.name === name)!.inputSchema
    assert.deepEqual((schema.properties!.anchor_node_id as { type: string[] }).type, ['string', 'null'])
    assert.ok(!schema.required?.includes('anchor_node_id'))
  }
  const before = store.get(location)
  for (const anchor_node_id of ['', '   ', 123]) {
    const invalidAnchor = await call({ source_path: 'result.svg', anchor_node_id, placement_node_id: null })
    assert.equal(invalidAnchor.isError, true)
    assert.match(JSON.stringify(invalidAnchor), /invalid_canvas_anchor.*省略或传 null/)
    assert.deepEqual(store.get(location), before)
  }
  const bad = await call({ source_path: 'result.svg', anchor_node_id: null, placement_node_id: '' })
  assert.equal(bad.isError, true)
  assert.match(JSON.stringify(bad), /invalid_canvas_placement_source.*省略或传 null.*不要重新生图/)
  assert.deepEqual(store.get(location), before)
  const created = await call({ source_path: 'result.svg', anchor_node_id: null, placement_node_id: null })
  assert.notEqual(created.isError, true, JSON.stringify(created))
  const node = created.structuredContent!.node as CanvasNode
  const filled = await call({ source_path: 'result.svg', anchor_node_id: node.id, placement_node_id: null })
  assert.notEqual(filled.isError, true, JSON.stringify(filled))
  assert.equal(store.get(location).nodes.length, 2, '真实非空目标保留原图，结果旁置')
  const invalid = await call({ source_path: 'result.svg', anchor_node_id: 'new-monkey-patrol', placement_node_id: null })
  assert.equal(invalid.isError, true, '不存在的显式目标不能被静默降级为新建')
  assert.equal(store.get(location).nodes.length, 2)
})

for (const [width, height] of [[1600, 900], [900, 1600], [1200, 800]]) test(`first image fill replaces the square placeholder with the actual ${width}:${height} aspect ratio`, async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-image-ratio-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(); store.create(workspace, { id: 'canvas', title: '比例' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  writeFileSync(join(workspace, 'blank.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
  writeFileSync(join(workspace, 'result.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="red"/></svg>`)
  const empty = await service.createImage('s', { sourcePath: 'blank.svg', empty: true, width: 400, height: 400, x: 123, y: 456 })
  const filled = await service.createImage('s', { sourcePath: 'result.svg', replaceNodeId: empty.node.id })
  assert.equal(filled.node.id, empty.node.id)
  assert.equal(filled.node.empty, undefined)
  assert.ok(Math.abs(filled.node.width / filled.node.height - width / height) < 1e-10)
  assert.equal(Math.max(filled.node.width, filled.node.height), 400)
  assert.deepEqual([filled.node.x, filled.node.y], [123, 456])
  const edited = await service.createImage('s', { sourcePath: 'result.svg', replaceNodeId: filled.node.id, placeBeside: true })
  assert.notEqual(edited.node.id, filled.node.id)
  assert.ok(Math.abs(edited.node.width / edited.node.height - width / height) < 1e-10)
  assert.equal(edited.document.nodes.find(node => node.id === filled.node.id && node.type === 'image')?.type, 'image')
})

for (const aspectRatio of [undefined, 'adaptive', '1:1']) test(`video writeback uses actual output pixels instead of the square placeholder (${aspectRatio})`, async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-video-ratio-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(); store.create(workspace, { id: 'canvas', title: '比例' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const bytes = Buffer.alloc(32); bytes.writeUInt32BE(32); bytes.write('ftypisom', 4)
  writeFileSync(join(workspace, 'blank.mp4'), bytes); writeFileSync(join(workspace, 'actual.mp4'), bytes)
  const empty = await service.createVideo('s', { sourcePath: 'blank.mp4', durationMs: 4000, width: 400, height: 400, x: 123, y: 456 })
  const result = await service.createVideo('s', { sourcePath: 'actual.mp4', replaceNodeId: empty.node.id, durationMs: 4000, width: 1280, height: 720, parameters: aspectRatio ? { aspectRatio } : {} })
  assert.equal(result.node.id, empty.node.id)
  assert.ok(Math.abs(result.node.width / result.node.height - 16 / 9) < 1e-10)
  assert.ok(Math.abs(result.node.width * result.node.height - 160000) < 1)
  assert.equal(result.node.versions?.length, 1)
})
