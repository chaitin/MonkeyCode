import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TextCanvasNode } from '@monkeyai/protocol'
import { CanvasStore } from './store.ts'
import { CANVAS_TOOLS, CanvasTools } from './tools.ts'
import { DesignCanvasService } from './service.ts'
import type { DesignSessions } from '../sessions.ts'

test('Canvas MCP advertises typed patches and the editable storyboard fields', () => {
  const schema = CANVAS_TOOLS.find(tool => tool.name === 'canvas_update_node')!.inputSchema
  const operation = schema.properties!.operation as { oneOf: Array<{ properties: { type: { const: string }; patch?: { oneOf: Array<{ properties: Record<string, unknown>; required: string[]; minProperties: number; additionalProperties: boolean }> } } }> }
  const patches = operation.oneOf.find(item => item.properties.type.const === 'node.update')!.properties.patch!.oneOf
  assert.deepEqual(patches.map(patch => (patch.properties.type as { const: string }).const).sort(), ['audio', 'group', 'html', 'image', 'media-project', 'text', 'video'])
  for (const patch of patches) {
    assert.deepEqual(patch.required, ['type'])
    assert.equal(patch.minProperties, 2)
    assert.equal(patch.additionalProperties, false)
  }
  const text = patches.find(patch => (patch.properties.type as { const: string }).const === 'text')!
  assert.deepEqual(text.properties.textRole, { enum: ['note', 'outline', 'script', 'storyboard', 'assets', null] })
  assert.equal((text.properties.content as { maxLength: number }).maxLength, 20000)
  for (const key of ['contentFormat', 'sourceNodeId', 'sourceContent', 'fontSize', 'fontFamily', 'lineHeight', 'width', 'height']) assert.ok(text.properties[key], key)
  for (const key of ['id', 'style', 'versions', 'text_role', 'source_node_id']) assert.equal(text.properties[key], undefined, key)
})

test('Agent creates and updates a Markdown whiteboard through Canvas MCP', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-text-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Notes' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, canvases)
  const notifications: unknown[] = []
  const tools = new CanvasTools({ service, session: () => 's', changed: (...args) => notifications.push(args), capture: async () => { throw new Error('not used') }, juryChanged: () => {} })
  const call = (name: string, args: Record<string, unknown>) => tools.handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  const created = await call('canvas_create_text', { title: '故事方案', content: '## 一句话\n猫咪侦探', x: 10, y: 20 })
  assert.equal(created.isError, undefined)
  const node = (created.structuredContent as { node: TextCanvasNode }).node
  assert.deepEqual([node.width, node.height, node.fontSize], [280, 180, 14])
  assert.equal(node.contentFormat, 'markdown')
  const updated = await call('canvas_update_node', { operation: { type: 'node.update', nodeId: node.id, patch: { type: 'text', content: '# 第一场\n雨夜。', textRole: 'script' } } })
  assert.equal(updated.isError, undefined)
  const document = (await service.get('s')).document
  const script = document.nodes[0] as TextCanvasNode
  assert.equal(script.textRole, 'script')
  assert.equal(script.versions?.[0]?.content, node.content)
  assert.equal(notifications.length, 2)
  const beforeInvalid = (await service.get('s')).document
  for (const [patch, hint] of [
    [{ content: '漏了节点类型', textRole: 'storyboard' }, 'patch.type 必填'],
    [{ type: 'text', content: '嵌套样式不合法', style: { fontSize: 50 } }, 'style'],
    [{ type: 'text', text_role: 'storyboard' }, 'text_role'],
    [{ type: 'text', versions: [] }, 'versions'],
    [{ type: 'text' }, '至少需要一个可更新字段'],
    [{ type: 'toString', content: '无效类型' }, 'patch.type 必填'],
  ] as const) {
    const failed = await call('canvas_update_node', { operation: { type: 'node.update', nodeId: node.id, patch } })
    assert.equal(failed.isError, true)
    assert.match(JSON.stringify(failed.content), /invalid_canvas_node_patch/)
    assert.ok(JSON.stringify(failed.content).includes(hint))
    assert.match(JSON.stringify(failed.content), /先修正参数再继续/)
  }
  assert.deepEqual((await service.get('s')).document, beforeInvalid, '无效补丁不能改变正文和版本')
  assert.equal(notifications.length, 2, '无效补丁不推送画布改动')
  const corrected = await call('canvas_update_node', { operation: { type: 'node.update', nodeId: node.id, patch: { type: 'text', content: '## 镜头 06\n雨夜近景。', textRole: 'storyboard', fontSize: 50 } } })
  assert.equal(corrected.isError, undefined, '按提示修正后可以继续写入分镜')
  const storyboard = (await service.get('s')).document.nodes[0] as TextCanvasNode
  assert.equal(storyboard.textRole, 'storyboard')
  assert.equal(storyboard.fontSize, 50)
  assert.equal(storyboard.content, '## 镜头 06\n雨夜近景。')
  for (const args of [{ x: 'bad', y: 1 }, { x: 1, y: 2, content: 'x'.repeat(20001) }, { x: 1, y: 2, width: 0 }, { x: 1, y: 2, source_node_id: 123 }]) {
    assert.equal((await call('canvas_create_text', args)).isError, true)
  }
})

test('storyboards persist complete content, role and provenance atomically and resume partial progress', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-incremental-shots-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'shots' }
  store.create(workspace, { id: location.canvasId, title: '画布' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: location.canvasId } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, store)
  const changes: unknown[] = []
  const tools = new CanvasTools({ service, session: () => 's', changed: (...args) => changes.push(args), capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const call = (name: string, args: Record<string, unknown>) => tools.handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  const source = await call('canvas_create_text', { x: 500, y: 600, content: '# 已确认剧本', text_role: 'script' })
  const script = (source.structuredContent as { node: TextCanvasNode }).node
  assert.equal(script.textRole, 'script')
  const content = '## 分镜 01\n**对白**：“不要删改。”\n真实参考 assets/images/role.png'
  const first = await call('canvas_create_text', { source_node_id: script.id, placement_node_id: script.id, title: '分镜 01 · 开场', text_role: 'storyboard', content })
  assert.equal(first.isError, undefined)
  const shot = (first.structuredContent as { node: TextCanvasNode }).node
  assert.deepEqual([shot.textRole, shot.content, shot.sourceNodeId, shot.sourceContent], ['storyboard', content, script.id, script.content])
  assert.equal(changes.length, 2, '每镜仅一次原子创建通知，不再补角色更新')
  const before = store.get(location)
  for (const text_role of ['invalid', null, 123]) assert.equal((await call('canvas_create_text', { source_node_id: script.id, text_role, content: '失败镜头' })).isError, true)
  assert.equal((await call('canvas_create_text', { source_node_id: script.id, text_role: 'storyboard', content: '超'.repeat(20001) })).isError, true)
  assert.deepEqual(store.get(location), before, '失败镜头不能产生占位或影响前面已完成镜头')
  assert.equal(changes.length, 2)
  const current = await call('canvas_get_document', {})
  const existing = (current.structuredContent as { document: { nodes: TextCanvasNode[] } }).document.nodes.filter(node => node.textRole === 'storyboard' && node.sourceNodeId === script.id)
  assert.deepEqual(existing.map(node => node.id), [shot.id], '断点恢复从真实文档找到已完成镜头')
  const second = await call('canvas_create_text', { source_node_id: script.id, text_role: 'storyboard', title: '分镜 02 · 继续', content: '只补缺失镜头。' })
  assert.equal(second.isError, undefined)
  assert.equal(store.get(location).nodes.filter(node => node.type === 'text' && node.textRole === 'storyboard').length, 2)
  assert.deepEqual(store.get(location).nodes.find(node => node.id === shot.id), shot, '补镜不改前镜正文或坐标')
})

test('downstream whiteboards inherit current source dimensions and typography through MCP', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-text-source-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const canvases = new CanvasStore()
  canvases.create(workspace, { id: 'test-canvas', title: 'Script' })
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'test-canvas', designType: 'video' } }) } as unknown as DesignSessions
  const service = new DesignCanvasService(sessions, canvases)
  const notifications: unknown[] = []
  const tools = new CanvasTools({ service, session: () => 's', changed: (...args) => notifications.push(args), capture: async () => { throw new Error('not used') }, juryChanged: () => {} })
  const call = (name: string, args: Record<string, unknown>) => tools.handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  assert.ok(CANVAS_TOOLS.find(tool => tool.name === 'canvas_create_text')?.inputSchema.properties?.source_node_id)
  const { node: script } = await service.createText('s', { x: 10, y: 20, width: 1600, height: 1600, fontSize: 50, content: '旧剧本' })
  await call('canvas_update_node', { operation: { type: 'node.update', nodeId: script.id, patch: { type: 'text', content: '# 最新剧本\n猫咪做糖。', textRole: 'script', fontFamily: 'Inter', lineHeight: 1.8 } } })
  const before = (await service.get('s')).document.nodes[0]
  const created = await call('canvas_create_text', { title: '分镜', content: '## 镜头 1\n近景。', source_node_id: script.id, x: 1800, y: 20 })
  assert.equal(created.isError, undefined)
  const board = (created.structuredContent as { node: TextCanvasNode }).node
  assert.deepEqual([board.width, board.height, board.fontSize, board.fontFamily, board.lineHeight], [1600, 1600, 50, 'Inter', 1.8])
  assert.deepEqual([board.x, board.y, board.contentFormat], [1800, 20, 'markdown'])
  assert.equal(board.content, '## 镜头 1\n近景。')
  assert.equal(board.sourceNodeId, script.id)
  assert.equal(board.sourceContent, '# 最新剧本\n猫咪做糖。')
  assert.deepEqual((await service.get('s')).document.nodes[0], before, '创建分镜不能修改原剧本')
  for (const scale of [0.05, 0.29, 0.5, 1, 2]) {
    assert.equal(board.fontSize * scale, script.fontSize * scale, '同一镜头下字号保持一致')
    assert.equal(board.width * scale, script.width * scale, '同一镜头下宽度保持一致')
  }
  const resized = await call('canvas_create_text', { source_node_id: script.id, x: 3600, y: 20, width: 1800, height: 1200 })
  const resizedBoard = (resized.structuredContent as { node: TextCanvasNode }).node
  assert.deepEqual([resizedBoard.width, resizedBoard.height, resizedBoard.fontSize], [1800, 1200, 50], '显式尺寸仍优先，字号继续继承')
  const shots: TextCanvasNode[] = []
  for (let index = 1; index <= 3; index++) {
    const shot = await call('canvas_create_text', { title: `分镜 0${index}`, content: `## 镜头 ${index}\n本镜动作 ${index}`, source_node_id: script.id, x: 1800 + (index - 1) * 1800, y: 1800 })
    assert.equal(shot.isError, undefined)
    const node = (shot.structuredContent as { node: TextCanvasNode }).node
    const updated = await call('canvas_update_node', { operation: { type: 'node.update', nodeId: node.id, patch: { type: 'text', textRole: 'storyboard' } } })
    assert.equal(updated.isError, undefined)
    shots.push(node)
  }
  assert.equal(new Set(shots.map(node => node.id)).size, 3, '同一剧本的每个镜头创建不同容器')
  const shotDocument = (await service.get('s')).document
  for (const shot of shots) {
    const stored = shotDocument.nodes.find(node => node.id === shot.id) as TextCanvasNode
    assert.equal(stored.content, shot.content, '后续镜头不覆盖前一镜正文')
    assert.equal(stored.textRole, 'storyboard')
    assert.deepEqual([stored.width, stored.height, stored.fontSize, stored.sourceNodeId], [1600, 1600, 50, script.id])
  }
  const { node: video } = await service.createBlankVideo('s', { x: 0, y: 1800 })
  const document = (await service.get('s')).document
  const count = notifications.length
  for (const source_node_id of ['missing', '', video.id]) {
    assert.equal((await call('canvas_create_text', { x: 10, y: 20, source_node_id })).isError, true)
  }
  assert.deepEqual((await service.get('s')).document, document, '无效来源不创建节点')
  assert.equal(notifications.length, count, '无效来源不推送改动')
})
