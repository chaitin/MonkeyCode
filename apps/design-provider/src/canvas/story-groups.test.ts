import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESIGN_CANVAS_TOOLS, MAX_CANVAS_GROUP_MEMBERS, type CanvasDocument, type CanvasNode, type GroupCanvasNode, type TextCanvasNode } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import { planStoryGroup, type StoryGroupInput } from './story-groups.ts'
import { CanvasStore, applyCanvasOperation } from './store.ts'
import { DesignCanvasService } from './service.ts'
import { CANVAS_TOOLS, CanvasTools } from './tools.ts'

const text = (id: string, overrides: Partial<TextCanvasNode> = {}): TextCanvasNode => ({ id, type: 'text', title: '同名剧本', content: '原始正文', textRole: 'script', x: 20, y: 40, width: 500, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...overrides })
const image = (id: string): CanvasNode => ({ id, type: 'image', title: id, source: `assets/images/${id}.png`, x: 900, y: 40, width: 400, height: 300, zIndex: 1 })
const document = (nodes: CanvasNode[] = [text('script'), text('shot', { textRole: 'storyboard', sourceNodeId: 'script' }), image('cat'), image('room')]): CanvasDocument => ({ schemaVersion: 1, id: 'canvas', title: '短剧', nodes, createdAt: 1, updatedAt: 1 })
const input = (kind: StoryGroupInput['kind'], ...ids: string[]): StoryGroupInput => ({ source_node_id: 'script', kind, node_ids: ids })

function fixture(t: { after(fn: () => void): void }, nodes = document().nodes) {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-story-groups-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '短剧' })
  store.apply(location, { type: 'node.batch', operations: nodes.map(node => ({ type: 'node.create', node })) })
  const sessions = { context: async (sessionId: string) => ({ cwd: workspace, payload: { canvasId: sessionId === 'other' ? 'other' : 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  return { workspace, store, location, service: new DesignCanvasService(sessions, store) }
}

test('current clip group can exist before any media and is reused when the first frame arrives', () => {
  const initial = document([text('script'), image('first')])
  const request = { ...input('clips'), segment_id: 'video-01', segment_title: '片段 01' }
  const empty = planStoryGroup(initial, request)
  assert.ok(empty.operation)
  let current = applyCanvasOperation(initial, empty.operation)
  assert.equal(current.nodes.filter(node => node.groupId === empty.group!.id).length, 0)
  assert.equal(planStoryGroup(current, request).operation, undefined)
  const populated = planStoryGroup(current, { ...request, node_ids: ['first'] })
  assert.equal(populated.group!.id, empty.group!.id)
  current = applyCanvasOperation(current, populated.operation!)
  assert.equal(current.nodes.find(node => node.id === 'first')!.groupId, empty.group!.id)
  assert.throws(() => planStoryGroup(initial, input('characters')), /invalid_canvas_story_group/)
})

test('video clip placement accepts only registered storyboard snapshots without moving the original shots', () => {
  const boards: GroupCanvasNode = { id: 'boards', type: 'group', title: '原分镜', x: 3000, y: 2000, width: 300, height: 220, zIndex: 1 }
  const shot = text('shot', { textRole: 'storyboard', sourceNodeId: 'script', groupId: boards.id, x: 90000, y: 90000 })
  const other = text('other-shot', { textRole: 'storyboard', sourceNodeId: 'script' })
  const root = text('video-task', { sourceNodeId: 'script', production: {
    version: 2, id: 'video-task', kind: 'video', revision: 0, sealed: false,
    source: { nodeId: 'script', content: '原始正文' },
    jobs: [
      { id: 'script', kind: 'script', title: '剧本', nodeId: 'video-task', status: 'completed', dependsOn: [], inputContent: '原始正文' },
      { id: 'shot-01', kind: 'storyboard', title: '分镜 01', nodeId: shot.id, status: 'completed', dependsOn: ['script'], inputContent: shot.content, order: 1, durationMs: 4000 },
    ],
  } })
  const current = document([text('script'), boards, shot, other, root, image('frame')])
  const original = structuredClone(current)
  const request: StoryGroupInput = { source_node_id: root.id, kind: 'clips', segment_id: root.id, placement_node_id: shot.id, node_ids: [] }
  const plan = planStoryGroup(current, request)
  const saved = applyCanvasOperation(current, plan.operation!)
  assert.deepEqual(current, original, '分组规划不修改输入文档')
  assert.deepEqual(saved.nodes.find(node => node.id === shot.id), shot, '原分镜的来源、内容、分组和位置均不改变')
  assert.deepEqual([plan.group!.x, plan.group!.y], [boards.x, boards.y + boards.height + 48], '使用原分镜组的主画布坐标定位')
  assert.equal(saved.nodes.filter(node => node.groupId === plan.group!.id).length, 0)
  const populated = planStoryGroup(saved, { ...request, node_ids: ['frame'] })
  assert.equal(populated.group!.id, plan.group!.id, '后续媒体收纳复用同一片段组')
  assert.equal(applyCanvasOperation(saved, populated.operation!).nodes.find(node => node.id === 'frame')!.groupId, plan.group!.id)
  assert.equal(planStoryGroup(saved, request).operation, undefined, '重试不会重复创建分组')

  const second = structuredClone(root)
  second.id = 'video-task-2'; second.production!.id = second.id; second.production!.jobs[0]!.nodeId = second.id
  const another = planStoryGroup({ ...saved, nodes: [...saved.nodes, second] }, { ...request, source_node_id: second.id, segment_id: second.id })
  assert.notEqual(another.group!.id, plan.group!.id, '两次视频任务引用同一分镜时仍保留独立分组')
  assert.throws(() => planStoryGroup(current, { ...request, placement_node_id: other.id }), /invalid_canvas_story_group/, '未选中的同源分镜不能借用定位')
  assert.throws(() => planStoryGroup(current, { ...request, node_ids: [shot.id] }), /invalid_canvas_story_group/, '定位授权不等于允许搬走原分镜')
  assert.throws(() => planStoryGroup(current, { ...request, kind: 'characters', segment_id: undefined, node_ids: ['frame'] }), /invalid_canvas_story_group/, '快照定位仅用于视频片段分组')
  const unfrozen = structuredClone(current)
  const unfrozenRoot = unfrozen.nodes.find(node => node.id === root.id) as TextCanvasNode
  delete unfrozenRoot.production!.jobs[1]!.inputContent
  assert.throws(() => planStoryGroup(unfrozen, request), /invalid_canvas_story_group/, '没有输入快照的分镜引用仍被拒绝')
})

test('internal persisted clip binding wins over a newly inferred segment number', async t => {
  const f = fixture(t)
  const original = await f.service.groupStoryAssets('s', { ...input('clips'), segment_id: 'segment-5', segment_title: '片段 05' })
  const groupId = original.group!.id
  f.store.apply(f.location, { type: 'node.update', nodeId: groupId, patch: { type: 'group', title: '用户的片段 05', x: 4200, y: 1800 } })
  const inferred = { ...input('clips', 'cat'), segment_id: 'segment-1', segment_title: '片段 01' }
  const result = await f.service.groupStoryAssets('s', inferred, groupId)
  assert.equal(result.group!.id, groupId)
  assert.equal(result.group!.title, '用户的片段 05')
  assert.deepEqual([result.group!.x, result.group!.y], [4200, 1800])
  assert.equal(result.document.nodes.find(node => node.id === 'cat')!.groupId, groupId)
  assert.equal(result.document.nodes.filter(node => node.type === 'group').length, 1)
  assert.equal((await f.service.groupStoryAssets('s', inferred, groupId)).operation, undefined)
  f.store.apply(f.location, { type: 'node.update', nodeId: groupId, patch: { type: 'group', locked: true } })
  const before = f.store.get(f.location)
  await assert.rejects(f.service.groupStoryAssets('s', { ...inferred, node_ids: ['room'] }, groupId), (error: any) => error.data?.reason === 'canvas_node_locked')
  assert.deepEqual(f.store.get(f.location), before)
})

test('MCP storyboard placement leaves new media on the main canvas and verifies the final clip group', async t => {
  const board: GroupCanvasNode = { id: 'boards', type: 'group', title: '分镜', x: 3000, y: 2000, width: 300, height: 220, zIndex: 2 }
  const shot = text('shot', { textRole: 'storyboard', sourceNodeId: 'script', groupId: board.id, x: 90000, y: 90000 })
  const f = fixture(t, [text('script'), board, shot])
  const tools = new CanvasTools({ service: f.service, session: () => 's', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const call = (name: string, args: Record<string, unknown>) => tools.handle(name, args, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  writeFileSync(join(f.workspace, 'frame.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>')
  const header = Buffer.alloc(32); header.writeUInt32BE(32); header.write('ftypisom', 4)
  writeFileSync(join(f.workspace, 'clip.mp4'), header)
  const ids: string[] = []
  for (const [name, args] of [
    ['canvas_create_image', { source_path: 'frame.svg' }],
    ['canvas_create_video', { source_path: 'clip.mp4', duration_ms: 4000 }],
  ] as const) {
    const result = await call(name, { ...args, placement_node_id: shot.id })
    assert.equal(result.isError, undefined, JSON.stringify(result))
    const node = (result.structuredContent as { node: CanvasNode }).node
    assert.equal(node.groupId, undefined, '分镜位置参考不能隐式决定媒体归属')
    assert.ok(Math.hypot(node.x - board.x, node.y - board.y) < 2000, '使用主画布上的分镜组卡片，而非组内远处坐标')
    ids.push(node.id)
  }
  const args = { ...input('clips', ...ids), segment_id: 'video-05', placement_node_id: shot.id }
  for (let retry = 0; retry < 2; retry++) {
    const result = await call('canvas_group_story_assets', args)
    assert.equal(result.isError, undefined, JSON.stringify(result))
    const grouped = result.structuredContent as { group: GroupCanvasNode; grouping_complete: boolean; group_on_main_canvas: boolean }
    assert.equal(grouped.grouping_complete, true)
    assert.equal(grouped.group_on_main_canvas, true)
    const persisted = new CanvasStore().get(f.location)
    assert.equal(persisted.nodes.find(node => node.id === grouped.group.id)!.groupId, undefined)
    for (const id of ids) assert.equal(persisted.nodes.find(node => node.id === id)!.groupId, grouped.group.id)
    assert.deepEqual(persisted.nodes.find(node => node.id === shot.id), shot)
  }
  const explicit = await f.service.createVideo('s', { sourcePath: 'clip.mp4', durationMs: 4000, placementNodeId: shot.id, groupId: board.id })
  assert.equal(explicit.node.groupId, board.id, '显式归属仍生效')
})

test('MCP reports incomplete grouping instead of claiming preserved media reached the main canvas group', async t => {
  const board: GroupCanvasNode = { id: 'boards', type: 'group', x: 3000, y: 2000, width: 300, height: 220, zIndex: 2 }
  const f = fixture(t, [text('script'), board, { ...image('old'), groupId: board.id }, image('new')])
  const tools = new CanvasTools({ service: f.service, session: () => 's', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const call = (ids: string[]) => tools.handle('canvas_group_story_assets', { ...input('clips', ...ids), segment_id: 'video-05' }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  const skipped = (await call(['old'])).structuredContent as Record<string, unknown>
  assert.equal(skipped.grouping_complete, false)
  assert.equal(skipped.group_on_main_canvas, false)
  assert.deepEqual(skipped.preserved_node_ids, ['old'])
  assert.ok(skipped.guidance)
  const partial = (await call(['old', 'new'])).structuredContent as Record<string, unknown>
  assert.equal(partial.grouping_complete, false)
  assert.equal(partial.group_on_main_canvas, true, '目标组在主画布不代表所有素材已收入')
  assert.equal(f.store.get(f.location).nodes.find(node => node.id === 'old')!.groupId, board.id)
})

test('MCP can move a clip out of a group without a self busy error but still blocks real activity', async t => {
  const board: GroupCanvasNode = { id: 'boards', type: 'group', x: 3000, y: 2000, width: 300, height: 220, zIndex: 2 }
  const video: CanvasNode = { id: 'video', type: 'video', title: '视频05', source: 'assets/videos/clip.mp4', groupId: board.id, x: 0, y: 0, width: 400, height: 300, zIndex: 1 }
  const f = fixture(t, [board, video, { ...image('sibling'), groupId: board.id }])
  const tools = new CanvasTools({ service: f.service, session: () => 's', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const move = () => tools.handle('canvas_update_node', { operation: { type: 'node.update', nodeId: video.id, patch: { type: 'video', groupId: null, x: 1235, y: 1400 } } }, { headers: {}, signal: new AbortController().signal, progress: async () => {} })
  const before = f.store.get(f.location)
  for (const busy of [video.id, 'sibling']) await f.service.activity.run('s', [busy], 'generating', async () => {
    const blocked = await move()
    assert.equal(blocked.isError, true)
    assert.match(JSON.stringify(blocked), /canvas_node_busy/)
    assert.deepEqual(f.store.get(f.location), before)
  })
  const moved = await move()
  assert.equal(moved.isError, undefined, JSON.stringify(moved))
  const persisted = new CanvasStore().get(f.location).nodes.find(node => node.id === video.id)!
  assert.deepEqual([persisted.groupId, persisted.x, persisted.y], [undefined, 1235, 1400])
  assert.deepEqual(f.service.activity.tasks('s'), [])
})

test('story grouping keeps independent content, with separate source-bound categories and tidy text positions', () => {
  let current = document()
  const original = structuredClone(current)
  const groups = []
  for (const [kind, id] of [['storyboards', 'shot'], ['characters', 'cat'], ['scenes', 'room']] as const) {
    const before = structuredClone(current)
    const plan = planStoryGroup(current, input(kind, id))
    assert.deepEqual(current, before, '计划不能改变传入文档')
    assert.deepEqual(plan.grouped_node_ids, [id])
    assert.deepEqual(plan.preserved_node_ids, [])
    groups.push(plan.group!)
    current = applyCanvasOperation(current, plan.operation!)
  }
  assert.deepEqual(groups.map(group => group.title), ['同名剧本 · 分镜', '同名剧本 · 角色图', '同名剧本 · 场景图'])
  assert.equal(new Set(groups.map(group => group.id)).size, 3)
  for (const before of original.nodes) {
    const after = current.nodes.find(node => node.id === before.id)!
    const { groupId: _groupId, x: _x, y: _y, ...content } = after
    const { x: _oldX, y: _oldY, ...originalContent } = before
    assert.deepEqual(content, originalContent)
    if (before.id !== 'shot') assert.deepEqual([after.x, after.y], [before.x, before.y])
  }
  assert.deepEqual([current.nodes.find(node => node.id === 'shot')!.x, current.nodes.find(node => node.id === 'shot')!.y], [groups[0]!.x, groups[0]!.y])
  const other = planStoryGroup(document([text('other-script'), image('other-image')]), { source_node_id: 'other-script', kind: 'characters', node_ids: ['other-image'] })
  assert.notEqual(other.group!.id, groups[1]!.id, '同名剧本不共用分组')
})

test('storyboard batches are sorted numerically into a compact grid and later appends preserve earlier positions', () => {
  const shots = ['10', '02', '01', '03'].map(number => text(`shot-${number}`, { title: `分镜 ${number}`, textRole: 'storyboard', sourceNodeId: 'script', x: 90000, y: -80000 }))
  const initial = document([text('script'), ...shots])
  const plan = planStoryGroup(initial, input('storyboards', ...shots.map(node => node.id)))
  const current = applyCanvasOperation(initial, plan.operation!)
  const group = plan.group!
  const positions = ['01', '02', '03', '10'].map(number => {
    const node = current.nodes.find(node => node.id === `shot-${number}`)!
    return [node.x - group.x, node.y - group.y]
  })
  assert.deepEqual(positions, [[0, 0], [548, 0], [1096, 0], [0, 348]])
  const late = text('shot-11', { title: '分镜 11', textRole: 'storyboard', sourceNodeId: 'script' })
  const withLate = applyCanvasOperation(current, { type: 'node.create', node: late })
  const append = planStoryGroup(withLate, input('storyboards', late.id))
  const saved = applyCanvasOperation(withLate, append.operation!)
  for (const node of current.nodes) assert.deepEqual(saved.nodes.find(item => item.id === node.id), node)
  const appended = saved.nodes.find(node => node.id === late.id)!
  assert.deepEqual([appended.x - group.x, appended.y - group.y], [548, 348])
  assert.equal(planStoryGroup(saved, input('storyboards', late.id)).operation, undefined)
})

test('clip groups collect multiple original storyboards from the source-bound automatic group', async t => {
  const shots = [1, 2, 3].map(index => text(`shot-${index}`, { title: `分镜 ${index}`, textRole: 'storyboard', sourceNodeId: 'script' }))
  const f = fixture(t, [text('script'), ...shots, image('frame')])
  const boards = await f.service.groupStoryAssets('s', input('storyboards', ...shots.map(shot => shot.id)))
  await f.service.apply('s', { type: 'node.update', nodeId: boards.group!.id, patch: { type: 'group', title: '已改名的分镜' } })
  const before = f.store.get(f.location)
  const request = { ...input('clips', 'shot-1', 'shot-2', 'frame'), segment_id: 'segment-1', segment_title: '片段 01' }
  const result = await f.service.groupStoryAssets('s', request)
  assert.deepEqual(result.preserved_node_ids, [])
  assert.equal(result.grouping_complete, true)
  for (const id of request.node_ids) assert.equal(result.document.nodes.find(node => node.id === id)!.groupId, result.group!.id)
  assert.deepEqual(result.document.nodes.find(node => node.id === 'shot-3'), before.nodes.find(node => node.id === 'shot-3'))
  for (const shot of shots) assert.equal((result.document.nodes.find(node => node.id === shot.id) as TextCanvasNode).content, shot.content)
  assert.equal((await f.service.groupStoryAssets('s', request)).operation, undefined)
  assert.equal((await f.service.groupStoryAssets('s', input('storyboards', 'shot-1'))).operation, undefined, '旧的分镜收纳不能把分镜再搬回去')
  const other = await f.service.groupStoryAssets('s', { ...request, segment_id: 'segment-2' })
  assert.deepEqual(other.preserved_node_ids, request.node_ids, '其他片段组不能抢走已收纳分镜或共享帧')
})

for (const blocker of ['locked-group', 'locked-shot', 'busy-group', 'busy-sibling'] as const) test(`moving storyboards into a clip group respects source protection: ${blocker}`, async t => {
  const f = fixture(t, [text('script'), ...['shot-1', 'shot-2'].map(id => text(id, { textRole: 'storyboard', sourceNodeId: 'script' })), image('frame')])
  const boards = await f.service.groupStoryAssets('s', input('storyboards', 'shot-1', 'shot-2'))
  const id = blocker.endsWith('group') ? boards.group!.id : 'shot-2'
  if (blocker.startsWith('locked')) await f.service.apply('s', { type: 'node.update', nodeId: id, patch: { type: id === boards.group!.id ? 'group' : 'text', locked: true } })
  const before = f.store.get(f.location)
  const move = () => f.service.groupStoryAssets('s', { ...input('clips', 'shot-1', 'frame'), segment_id: 'segment-1' })
  if (blocker.startsWith('busy')) await f.service.activity.run('s', [id], 'generating', async () => { await assert.rejects(move(), /canvas_node_busy/) })
  else await assert.rejects(move(), (error: any) => error.data?.reason === 'canvas_node_locked')
  assert.deepEqual(f.store.get(f.location), before, '分镜转组失败时整个批次不落盘')
})

test('clip groups reject unrelated text and preserve manually grouped storyboards', () => {
  const manual: GroupCanvasNode = { id: 'manual', type: 'group', title: '分镜', x: 0, y: 0, width: 300, height: 220, zIndex: 2 }
  const current = document([text('script'), manual, text('shot', { textRole: 'storyboard', sourceNodeId: 'script', groupId: manual.id }), text('note'), text('foreign', { textRole: 'storyboard', sourceNodeId: 'other-script' })])
  for (const id of ['note', 'foreign']) assert.throws(() => planStoryGroup(current, { ...input('clips', 'shot', id), segment_id: 'segment-1' }), /invalid_canvas_story_group/)
  const plan = planStoryGroup(current, { ...input('clips', 'shot'), segment_id: 'segment-1' })
  assert.deepEqual(plan.preserved_node_ids, ['shot'])
  assert.equal(plan.operation, undefined)
})

test('segment groups mix frames and video, isolate segments and reuse renamed stable identities', () => {
  const video: CanvasNode = { id: 'clip', type: 'video', source: 'assets/videos/clip.mp4', title: '片段 01', durationMs: 4000, x: 900, y: 40, width: 400, height: 300, zIndex: 2 }
  const initial = document([text('script'), image('first'), image('last'), video, image('next')])
  const request = { ...input('clips', 'first', 'last', 'clip'), segment_id: 'video-01', segment_title: '片段 01' }
  const plan = planStoryGroup(initial, request)
  let current = applyCanvasOperation(initial, plan.operation!)
  assert.equal(plan.group!.title, '同名剧本 · 片段 01')
  const members = current.nodes.filter(node => node.groupId === plan.group!.id)
  assert.equal(members.length, 3)
  for (const a of members) for (const b of members) if (a !== b) assert.ok(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y)
  assert.equal((current.nodes.find(node => node.id === 'clip') as typeof video).source, video.source)
  const next = planStoryGroup(current, { ...input('clips', 'next'), segment_id: 'video-02', segment_title: '片段 02' })
  assert.notEqual(next.group!.id, plan.group!.id)
  current = applyCanvasOperation(current, { type: 'node.update', nodeId: plan.group!.id, patch: { type: 'group', title: '已改组名' } })
  const repeated = planStoryGroup(current, request)
  assert.equal(repeated.group!.title, '已改组名')
  assert.equal(repeated.operation, undefined)
  for (const bad of [input('clips', 'clip'), { ...request, segment_id: '' }, { ...request, segment_title: ' ' }, { ...input('characters', 'first'), segment_id: 'video-01' }, { ...request, node_ids: ['script'] }]) assert.throws(() => planStoryGroup(initial, bad), /invalid_canvas_story_group/)
  const blankVideo: CanvasNode = { ...video, source: undefined, empty: true }
  const blankFrames = [{ ...image('first'), empty: true }, { ...image('last'), empty: true }]
  const placeholders = document([text('script'), ...blankFrames, blankVideo])
  const grouped = planStoryGroup(placeholders, request)
  const saved = applyCanvasOperation(placeholders, grouped.operation!)
  assert.equal(saved.nodes.filter(node => node.groupId === grouped.group!.id).length, 3, '空首尾帧与无source的空视频占位可同组')
  assert.ok(saved.nodes.filter(node => node.groupId === grouped.group!.id).every(node => 'empty' in node && node.empty), '入组不能把空容器冒充生成成功')
  assert.throws(() => planStoryGroup(document([text('script'), { ...video, source: undefined }]), { ...request, node_ids: ['clip'] }), /invalid_canvas_story_group/)
  assert.throws(() => planStoryGroup(placeholders, input('characters', 'first')), /invalid_canvas_story_group/)
})

test('segment cards start on the next row below storyboards and fill three columns without moving manuscripts', () => {
  const storyboardGroup: GroupCanvasNode = { id: 'storyboards', type: 'group', title: '分镜', x: 1000, y: 200, width: 300, height: 220, zIndex: 1 }
  const shots = Array.from({ length: 7 }, (_, index) => text(`shot-${index}`, { textRole: 'storyboard', sourceNodeId: 'script', groupId: storyboardGroup.id, x: -9000 + index * 500, y: -8000 }))
  let current = document([text('script', { x: 0 }), storyboardGroup, ...shots, text('distant', { x: 90000 })])
  const cards: GroupCanvasNode[] = []
  for (const [index, shot] of shots.entries()) {
    const frame = { ...image(`frame-${index}`), x: 1348, y: 200, empty: true }
    current = applyCanvasOperation(current, { type: 'node.create', node: frame })
    const plan = planStoryGroup(current, { ...input('clips', frame.id), segment_id: `video-${index}`, segment_title: `片段 ${index + 1}`, placement_node_id: shot.id })
    current = applyCanvasOperation(current, plan.operation!)
    cards.push(plan.group!)
  }
  assert.deepEqual(cards.map(group => [group.x - storyboardGroup.x, group.y - storyboardGroup.y]), [[0, 268], [348, 268], [696, 268], [0, 536], [348, 536], [696, 536], [0, 804]])
  for (const node of [storyboardGroup, ...shots]) assert.deepEqual(current.nodes.find(item => item.id === node.id), node)
  const first = cards[0]!
  current = applyCanvasOperation(current, { type: 'node.update', nodeId: first.id, patch: { type: 'group', x: -3000, y: 4000 } })
  const retry = planStoryGroup(current, { ...input('clips', 'frame-0'), segment_id: 'video-0', placement_node_id: shots[0]!.id })
  assert.equal(retry.operation, undefined)
  assert.deepEqual([retry.group!.x, retry.group!.y], [-3000, 4000], '重读不能覆盖手动位置')
})

test('segment grid skips occupied cells on the next row instead of overlapping existing content', () => {
  let current = document([text('script'), image('first'), text('obstacle', { x: 20, y: 388, width: 300, height: 220 })])
  const plan = planStoryGroup(current, { ...input('clips', 'first'), segment_id: 'video-01' })
  current = applyCanvasOperation(current, plan.operation!)
  assert.deepEqual([plan.group!.x, plan.group!.y], [368, 388])
  assert.equal(current.nodes.find(node => node.id === 'first')!.groupId, plan.group!.id)
})

test('renamed groups are reused by stable identity and repeated grouping is a no-op', () => {
  const first = planStoryGroup(document(), input('characters', 'cat'))
  let current = applyCanvasOperation(document(), first.operation!)
  current = applyCanvasOperation(current, { type: 'node.update', nodeId: first.group!.id, patch: { type: 'group', title: '我的角色' } })
  const next = planStoryGroup(current, input('characters', 'cat', 'room'))
  assert.equal(next.group!.id, first.group!.id)
  assert.equal(next.group!.title, '我的角色')
  current = applyCanvasOperation(current, next.operation!)
  assert.equal(current.nodes.filter(node => node.type === 'group').length, 1)
  assert.equal(planStoryGroup(current, input('characters', 'cat', 'room')).operation, undefined)
})

test('user groups remain untouched and no empty automatic group is created', () => {
  const manual: GroupCanvasNode = { id: 'manual', type: 'group', title: '用户收纳', x: 0, y: 0, width: 300, height: 220, zIndex: 3, locked: true }
  const current = document([text('script'), manual, { ...image('cat'), groupId: manual.id }, image('room')])
  const onlyExisting = planStoryGroup(current, input('characters', 'cat'))
  assert.deepEqual(onlyExisting.preserved_node_ids, ['cat'])
  assert.equal(onlyExisting.group, undefined)
  assert.equal(onlyExisting.operation, undefined)
  const mixed = planStoryGroup(current, input('characters', 'cat', 'room'))
  const saved = applyCanvasOperation(current, mixed.operation!)
  assert.deepEqual(mixed.preserved_node_ids, ['cat'])
  assert.deepEqual(saved.nodes.find(node => node.id === 'cat'), current.nodes.find(node => node.id === 'cat'))
  assert.deepEqual(saved.nodes.find(node => node.id === 'manual'), manual)
})

test('invalid, missing, cross-source, empty and oversized selections fail without partial grouping', () => {
  const current = document([...document().nodes, text('foreign', { textRole: 'storyboard', sourceNodeId: 'other-script' }), { ...image('blank'), empty: true } as CanvasNode])
  const original = structuredClone(current)
  const bad: StoryGroupInput[] = [
    input('characters'), input('characters', 'cat', 'cat'), input('characters', 'cat', 'missing'), input('characters', 'shot'), input('characters', 'script'), input('characters', 'blank'), input('storyboards', 'foreign'),
    { ...input('characters', 'cat'), kind: 'unknown' } as never,
    { ...input('characters', 'cat'), source_node_id: 'missing' },
    { ...input('characters', 'cat'), extra: true } as never,
    input('characters', ...Array.from({ length: MAX_CANVAS_GROUP_MEMBERS + 1 }, (_, index) => `image-${index}`)),
  ]
  for (const value of bad) assert.throws(() => planStoryGroup(current, value), /invalid_canvas_story_group/)
  assert.deepEqual(current, original)
})

test('real Canvas MCP persists grouping, preserves files, notifies once and isolates sessions', async t => {
  const f = fixture(t)
  writeFileSync(join(f.workspace, 'role.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>')
  const created = await f.service.createImage('s', { sourcePath: 'role.svg', title: '猫咪' })
  const imagePath = join(f.workspace, '.monkeyai/design/canvas', created.node.source)
  const bytes = readFileSync(imagePath)
  const notifications: unknown[] = []
  const tools = new CanvasTools({ service: f.service, session: headers => typeof headers.session === 'string' ? headers.session : 's', changed: (...args) => notifications.push(args), capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  assert.deepEqual(CANVAS_TOOLS.map(tool => tool.name), [...DESIGN_CANVAS_TOOLS], '运行时按协议顺序发布全部工具')
  assert.ok(DESIGN_CANVAS_TOOLS.includes('canvas_group_story_assets'))
  assert.ok(CANVAS_TOOLS.find(tool => tool.name === 'canvas_group_story_assets'))
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  const request = input('characters', created.node.id)
  const result = await tools.handle('canvas_group_story_assets', request as unknown as Record<string, unknown>, context)
  assert.equal(result.isError, undefined, JSON.stringify(result))
  const data = result.structuredContent as { group: GroupCanvasNode; grouped_node_ids: string[] }
  assert.equal(notifications.length, 1)
  const saved = new CanvasStore().get(f.location)
  assert.deepEqual(saved.nodes.find(node => node.id === created.node.id), { ...created.node, groupId: data.group.id })
  assert.deepEqual(readFileSync(imagePath), bytes)
  await f.service.setSelection('s', { nodeIds: [data.group.id], focusedNodeId: data.group.id })
  assert.deepEqual(new Set((await f.service.getSelection('s')).nodes.map(node => node.id)), new Set([data.group.id, created.node.id]))
  assert.deepEqual((await f.service.selectedAttachmentSources('s')).map(item => [item.canvasNodeId, item.path]), [[created.node.id, imagePath]], '分组后的图片仍可作为真实参考输入')
  assert.ok((await f.service.get('s')).document.nodes.some(node => node.id === created.node.id), '读取完整画布不丢失组内成员')
  assert.equal((await tools.handle('canvas_group_story_assets', request as unknown as Record<string, unknown>, context)).isError, undefined)
  assert.equal(notifications.length, 1, '重试无变化不发出伪更新')
  f.store.create(f.workspace, { id: 'other', title: '另一会话' })
  const foreign = await tools.handle('canvas_group_story_assets', request as unknown as Record<string, unknown>, { ...context, headers: { session: 'other' } })
  assert.equal(foreign.isError, true)
  assert.equal(f.store.get({ workspace: f.workspace, canvasId: 'other' }).nodes.length, 0)
  assert.deepEqual(f.store.get(f.location), saved)
})

test('Canvas MCP exposes and persists mixed segment groups without merging media files', async t => {
  const video: CanvasNode = { id: 'video', type: 'video', source: 'assets/videos/original.mp4', durationMs: 4000, title: '片段视频', x: 2000, y: 40, width: 400, height: 300, zIndex: 4 }
  const f = fixture(t, [text('script'), image('first'), image('last'), video])
  const tools = new CanvasTools({ service: f.service, session: () => 's', changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {} })
  const schema = CANVAS_TOOLS.find(tool => tool.name === 'canvas_group_story_assets')!.inputSchema.properties!
  assert.ok(schema.segment_id)
  assert.ok(schema.segment_title)
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  const request = { ...input('clips', 'first', 'last', 'video'), segment_id: 'video-job-01', segment_title: '片段 01' }
  assert.equal((await tools.handle('canvas_group_story_assets', request, context)).isError, undefined)
  const saved = new CanvasStore().get(f.location)
  const group = saved.nodes.find(node => node.type === 'group')!
  assert.deepEqual(new Set(saved.nodes.filter(node => node.groupId === group.id).map(node => node.type)), new Set(['image', 'video']))
  assert.equal((saved.nodes.find(node => node.id === video.id) as typeof video).source, video.source)
  assert.equal((await tools.handle('canvas_group_story_assets', { ...request, segment_id: undefined }, context)).isError, true)
  assert.deepEqual(new CanvasStore().get(f.location), saved, '无片段身份的错误请求不改动已保存媒体')
})

test('busy or locked membership changes and capacity overflow are atomic', async t => {
  const f = fixture(t)
  const before = f.store.get(f.location)
  await f.service.activity.run('s', ['cat'], 'generating', async () => {
    await assert.rejects(f.service.groupStoryAssets('s', input('characters', 'cat', 'room')), /canvas_node_busy/)
  })
  assert.deepEqual(f.store.get(f.location), before)
  await f.service.apply('s', { type: 'node.update', nodeId: 'cat', patch: { type: 'image', locked: true } })
  const locked = f.store.get(f.location)
  await assert.rejects(f.service.groupStoryAssets('s', input('characters', 'cat', 'room')))
  assert.deepEqual(f.store.get(f.location), locked, '失败时连空组也不能写入')
  await f.service.apply('s', { type: 'node.update', nodeId: 'cat', patch: { type: 'image', locked: false } })
  const grouped = await f.service.groupStoryAssets('s', input('characters', 'cat'))
  const groupId = grouped.group!.id
  const extra = Array.from({ length: MAX_CANVAS_GROUP_MEMBERS - 1 }, (_, index) => ({ ...image(`extra-${index}`), groupId }))
  await f.service.apply('s', { type: 'node.batch', operations: extra.map(node => ({ type: 'node.create', node })) })
  const full = f.store.get(f.location)
  await assert.rejects(f.service.groupStoryAssets('s', input('characters', 'room')))
  assert.deepEqual(f.store.get(f.location), full)
})

test('parallel appends reuse one group and busy destination members prevent partial changes', async t => {
  const f = fixture(t)
  const [a, b] = await Promise.all([f.service.groupStoryAssets('s', input('characters', 'cat')), f.service.groupStoryAssets('s', input('characters', 'room'))])
  assert.equal(a.group!.id, b.group!.id)
  assert.equal(f.store.get(f.location).nodes.filter(node => node.type === 'group').length, 1)
  await f.service.apply('s', { type: 'node.create', node: image('new-role') })
  const before = f.store.get(f.location)
  for (const busyId of ['cat', a.group!.id]) {
    await f.service.activity.run('s', [busyId], 'processing', async () => {
      await assert.rejects(f.service.groupStoryAssets('s', input('characters', 'new-role')), /canvas_node_busy/)
    })
    assert.deepEqual(f.store.get(f.location), before)
  }
  await f.service.apply('s', { type: 'node.update', nodeId: a.group!.id, patch: { type: 'group', locked: true } })
  const locked = f.store.get(f.location)
  await assert.rejects(f.service.groupStoryAssets('s', input('characters', 'new-role')))
  assert.deepEqual(f.store.get(f.location), locked)
})
