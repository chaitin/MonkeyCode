/**
 * [INPUT]: 依赖画布存储、节点分组与临时会话目录。
 * [OUTPUT]: 验证分组变换、恢复及旧画布版本读取。
 * [POS]: 画布分组回归，覆盖持久文档兼容行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CanvasDocument, GroupCanvasNode, TextCanvasNode } from '@monkeyai/protocol'
import { MAX_CANVAS_BATCH_OPERATIONS, MAX_CANVAS_GROUP_MEMBERS } from '@monkeyai/protocol'
import { CanvasStore, applyCanvasOperation, parseCanvasDocument } from './store.ts'
import { DesignCanvasService } from './service.ts'
import type { DesignSessions } from '../sessions.ts'
import type { MediaService } from '../media/media-service.ts'
import { UI_TOOLS, uiTools } from '../ui.ts'
import { designCatalogSource } from '../catalog/catalog.ts'
import { createFixtureResources } from '../../test/resource-fixtures.ts'

const group: GroupCanvasNode = { id: 'group-1', type: 'group', title: '第一幕', x: 10, y: 20, width: 300, height: 220, zIndex: 4 }
const shot = (id: string, overrides: Partial<TextCanvasNode> = {}): TextCanvasNode => ({ id, type: 'text', title: id, content: `## ${id}\n镜头正文`, textRole: 'storyboard', contentFormat: 'markdown', x: 10, y: 20, width: 500, height: 500, zIndex: 1, fontFamily: 'Arial', fontSize: 20, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...overrides })
const document = (nodes: CanvasDocument['nodes'] = []): CanvasDocument => ({ schemaVersion: 1, revision: 0, id: 'canvas', title: '分镜', nodes, createdAt: 1, updatedAt: 1 })

test('groups preserve independent content and validate flat membership', () => {
  const current = document([group, shot('shot-1', { groupId: group.id }), shot('outside')])
  assert.deepEqual(parseCanvasDocument(JSON.parse(JSON.stringify(current))), current)
  for (const groupId of ['missing', 'outside', '']) assert.throws(() => parseCanvasDocument(document([group, shot('shot-1', { groupId }), shot('outside')])))
  assert.throws(() => parseCanvasDocument(document([{ ...group, groupId: group.id }])), /canvas_nested_group_unsupported/)
  const ungrouped = applyCanvasOperation(current, { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: 'shot-1', patch: { type: 'text', groupId: null } },
    { type: 'node.delete', nodeId: group.id },
  ] })
  assert.deepEqual(ungrouped.nodes, [shot('shot-1'), shot('outside')])
  assert.deepEqual(current.nodes[1], shot('shot-1', { groupId: group.id }), '取消分组不能改变原文档')
})

test('group moves and deletes include hidden members without changing content or size', () => {
  const current = document([group, shot('shot-1', { groupId: group.id }), shot('shot-2', { groupId: group.id, x: 600, hidden: true }), shot('outside')])
  const moved = applyCanvasOperation(current, { type: 'node.move', nodeId: group.id, x: 100, y: -80 })
  assert.deepEqual(moved.nodes.slice(0, 3).map(node => [node.x, node.y]), [[100, -80], [100, -80], [690, -80]])
  assert.deepEqual(moved.nodes[3], current.nodes[3])
  assert.deepEqual(moved.nodes[1], { ...current.nodes[1], x: 100, y: -80 })
  const updated = applyCanvasOperation(moved, { type: 'node.update', nodeId: group.id, patch: { type: 'group', x: 10, y: 20, title: '改名' } })
  assert.deepEqual(updated.nodes.slice(1), current.nodes.slice(1))
  const deleted = applyCanvasOperation(current, { type: 'node.delete', nodeId: group.id })
  assert.deepEqual(deleted.nodes, [shot('outside')])
  const locked = document([group, shot('shot-1', { groupId: group.id, locked: true })])
  for (const operation of [{ type: 'node.move', nodeId: group.id, x: 1, y: 2 }, { type: 'node.delete', nodeId: group.id }]) assert.throws(() => applyCanvasOperation(locked, operation), /canvas_node_locked/)
})

test('group capacity keeps deleting a full group undoable in one batch', () => {
  const members = Array.from({ length: MAX_CANVAS_GROUP_MEMBERS }, (_, index) => shot(`shot-${index}`, { groupId: group.id }))
  const full = document([group, ...members, shot('outside')])
  assert.throws(() => applyCanvasOperation(full, { type: 'node.update', nodeId: 'outside', patch: { type: 'text', groupId: group.id } }), /canvas_group_full/)
  assert.throws(() => applyCanvasOperation(full, { type: 'node.create', node: shot('overflow', { groupId: group.id }) }), /canvas_group_full/)
  assert.doesNotThrow(() => applyCanvasOperation(document([group, ...members.slice(0, -1)]), { type: 'node.create', node: members.at(-1)! }))
  const deleted = applyCanvasOperation(full, { type: 'node.delete', nodeId: group.id })
  assert.deepEqual(deleted.nodes, [shot('outside')])
  const undo = { type: 'node.batch' as const, operations: [group, ...members].map(node => ({ type: 'node.create' as const, node })) }
  assert.equal(undo.operations.length, MAX_CANVAS_BATCH_OPERATIONS, '满员分组的删除必须还能一次撤销')
  const restored = applyCanvasOperation(deleted, undo)
  const byId = (nodes: CanvasDocument['nodes']) => [...nodes].sort((a, b) => a.id.localeCompare(b.id))
  assert.deepEqual(byId(restored.nodes), byId(full.nodes))
})

test('membership changes protect locked source and target group families', () => {
  const other = { ...group, id: 'other' }
  const initial = document([group, other, shot('inside', { groupId: group.id }), shot('outside')])
  const operation = { type: 'node.update', nodeId: 'outside', patch: { type: 'text', groupId: group.id } } as const
  for (const id of [group.id, 'inside']) {
    const locked = { ...initial, nodes: initial.nodes.map(node => node.id === id ? { ...node, locked: true } : node) }
    assert.throws(() => applyCanvasOperation(locked, operation), /canvas_node_locked/)
    assert.deepEqual(locked.nodes.find(node => node.id === 'outside'), shot('outside'))
  }
  const lockedSource = { ...initial, nodes: initial.nodes.map(node => node.id === group.id ? { ...node, locked: true } : node) }
  assert.throws(() => applyCanvasOperation(lockedSource, { type: 'node.update', nodeId: 'inside', patch: { type: 'text', groupId: other.id } }), /canvas_node_locked/)
})

test('membership changes reject busy source and destination families before persisting', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-group-membership-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '分镜' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const nodes = [group, { ...group, id: 'other' }, shot('inside', { groupId: group.id }), shot('also', { groupId: group.id }), shot('outside')]
  await service.apply('s', { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) })
  const before = store.get(location)
  const move = (nodeId: string, groupId: string) => service.apply('s', { type: 'node.update', nodeId, patch: { type: 'text', groupId } })
  // 被移动的容器本身在 UI 层校验，这里只保证来源与目标两组的成员忙碌时整批不落盘。
  await service.activity.run('s', ['inside'], 'generating', async () => {
    await assert.rejects(move('outside', group.id), /canvas_node_busy/)
    await assert.rejects(move('also', 'other'), /canvas_node_busy/)
    assert.deepEqual(store.get(location), before, '忙碌保护失败时不落盘任何部分')
  })
  await move('outside', group.id)
  assert.equal(store.get(location).nodes.find(node => node.id === 'outside')!.groupId, group.id)
})

test('large storyboard groups persist atomically and reload with their members', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-groups-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '分镜' })
  const shots = Array.from({ length: 100 }, (_, index) => shot(`shot-${index}`))
  store.apply(location, { type: 'node.batch', operations: shots.map(node => ({ type: 'node.create', node })) })
  store.apply(location, { type: 'node.batch', operations: [{ type: 'node.create', node: group }, ...shots.map(node => ({ type: 'node.update' as const, nodeId: node.id, patch: { type: 'text' as const, groupId: group.id } }))] })
  const reloaded = new CanvasStore().get(location)
  assert.equal(reloaded.nodes.filter(node => node.groupId === group.id).length, 100)
  const before = store.get(location)
  assert.throws(() => store.apply(location, { type: 'node.batch', operations: [{ type: 'node.move', nodeId: group.id, x: 999, y: 999 }, { type: 'node.update', nodeId: 'shot-1', patch: { type: 'text', groupId: 'missing' } }] }))
  assert.deepEqual(store.get(location), before, '失败的批操作不落盘任何部分')
})

test('group duplication remaps members, copies HTML independently and includes children in prompt selection', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-group-copy-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '分镜' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  await service.apply('s', { type: 'node.create', node: group })
  const text = await service.createText('s', { groupId: group.id, x: 10, y: 20, content: '原始正文' })
  const page = await service.createHtml('s', { groupId: group.id, x: 600, y: 20, content: '<main>原始页面</main>' })
  const copied = await service.duplicate('s', [group.id])
  const copiedGroup = copied.nodes.find(node => node.type === 'group')!
  assert.notEqual(copiedGroup.id, group.id)
  assert.equal(copied.nodes.filter(node => node.groupId === copiedGroup.id).length, 2)
  const copiedPage = copied.nodes.find(node => node.type === 'html')!
  assert.equal(copiedPage.type, 'html')
  if (copiedPage.type === 'html') {
    assert.equal(readFileSync(join(workspace, '.monkeyai/design/canvas', copiedPage.entry), 'utf8'), '<main>原始页面</main>')
    writeFileSync(join(workspace, '.monkeyai/design/canvas', copiedPage.entry), '<main>副本</main>')
    assert.equal(readFileSync(join(page.artifactPath, 'index.html'), 'utf8'), '<main>原始页面</main>')
  }
  const image = await service.createBlankImage('s', { groupId: group.id, x: 10, y: 700, width: 32, height: 32 })
  await service.setSelection('s', { nodeIds: [group.id], focusedNodeId: group.id })
  assert.deepEqual(new Set((await service.getSelection('s')).nodes.map(node => node.id)), new Set([group.id, text.node.id, page.node.id, image.node.id]))
  assert.equal((await service.selectedAttachmentSources('s'))[0]?.canvasNodeId, image.node.id)
  await service.activity.run('s', [text.node.id], 'generating', async () => {
    await assert.rejects(service.apply('s', { type: 'node.move', nodeId: group.id, x: 1, y: 2 }), /canvas_node_busy/)
    await assert.rejects(service.apply('s', { type: 'node.delete', nodeId: group.id }), /canvas_node_busy/)
    await assert.rejects(service.duplicate('s', [group.id]), /canvas_node_busy/)
  })
  const ordered = await service.duplicate('s', [page.node.id, text.node.id])
  assert.deepEqual(ordered.nodes.map(node => node.type), ['html', 'text'], '普通多选复制继续保留原来的选区顺序')
  const downstream = await service.createText('s', { sourceNodeId: text.node.id, x: 1000, y: 20 })
  assert.equal(downstream.node.groupId, group.id)
})

test('UI creation persists scope immediately and generated media retains its group', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-group-ui-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '分镜' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  await service.apply('s', { type: 'node.create', node: group })
  const handle = uiTools({ catalog: designCatalogSource(createFixtureResources()), resources: createFixtureResources(), source: async () => 'respub', canvas: service, sessions, media: {} as MediaService, request: async <T>() => ({} as T), notify() {}, mcpServers: async () => [], resolveStyleChoice() {} })
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  for (const name of ['canvas_create_text', 'canvas_create_video', 'canvas_create_image', 'canvas_create_html', 'canvas_create_media_project', 'canvas_import_image', 'canvas_import_video', 'canvas_import_audio']) assert.ok(UI_TOOLS.find(tool => tool.name === name)?.inputSchema.properties?.groupId)
  for (const name of ['canvas_create_text', 'canvas_create_video', 'canvas_create_image', 'canvas_create_html', 'canvas_create_media_project']) {
    const result = await handle(name, { sessionId: 's', groupId: group.id, x: 10, y: 20, width: 32, height: 32, projectKind: 'video' }, context)
    assert.equal(result.isError, undefined, name)
    const data = (result.structuredContent as { result: { document: CanvasDocument; nodeIds: string[] } }).result
    assert.equal(data.document.nodes.find(node => node.id === data.nodeIds[0])?.groupId, group.id)
  }
  const nodes = store.get(location).nodes
  const video = nodes.find(node => node.type === 'video')!
  const image = nodes.find(node => node.type === 'image')!
  writeFileSync(join(workspace, 'generated.mp4'), Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisomvideo')]))
  writeFileSync(join(workspace, 'generated.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>')
  assert.equal((await service.createVideo('s', { replaceNodeId: video.id, sourcePath: 'generated.mp4', durationMs: 6000 })).node.groupId, group.id)
  assert.equal((await service.createImage('s', { replaceNodeId: image.id, sourcePath: 'generated.svg' })).node.groupId, group.id)
  const invalid = await handle('canvas_create_text', { sessionId: 's', groupId: 'missing', x: 0, y: 0 }, context)
  assert.equal(invalid.isError, true)
})
