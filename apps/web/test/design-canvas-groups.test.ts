/**
 * [INPUT]: 依赖画布分组函数、DOM 与宿主替身。
 * [OUTPUT]: 验证分组、拖放与视口恢复，以及分镜冲突时的历史和版本保护。
 * [POS]: 画布分组交互回归；设备目标由宿主替身明确提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import * as HugeiconsReact from '@hugeicons/react'
import * as HugeiconsCore from '@hugeicons/core-free-icons'
import type { CanvasDocument, CanvasNode, CanvasOperation, GroupCanvasNode, TextCanvasNode } from '@monkeyai/protocol'
import { MAX_CANVAS_GROUP_MEMBERS } from '@monkeyai/protocol'
import { applyCanvasOperation } from '../../design-provider/src/canvas/store.ts'
import { arrangeCanvasGroup, canvasGroupDropTarget, canvasGroupLeaveTarget, canvasScopeNodes, canvasSelectedContentNodes, canvasSelectionWithoutContentNode, createCanvasGroup, groupBreadcrumbAvoidance, groupBreadcrumbChromeEdges, moveCanvasNodesToGroup, removeCanvasNodesFromGroup, ungroupCanvasNodes } from '../src/features/design-canvas/canvas-groups.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

const shot = (id: string, x = 0, overrides: Partial<TextCanvasNode> = {}): TextCanvasNode => ({ id, type: 'text', title: `分镜 ${id}`, content: `## ${id}\n本镜动作`, textRole: 'storyboard', contentFormat: 'markdown', x, y: 0, width: 500, height: 400, zIndex: 1, fontFamily: 'Arial', fontSize: 20, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...overrides })
const documentOf = (nodes: CanvasNode[]): CanvasDocument => ({ schemaVersion: 1, id: 'canvas', title: '分镜', nodes, createdAt: 1, updatedAt: 1 })

test('group operations keep original nodes and expose only the current level', () => {
  const original = documentOf(Array.from({ length: 100 }, (_, i) => shot(String(i), i * 520)))
  const grouped = applyCanvasOperation(original, createCanvasGroup(original.nodes, original.nodes.map(node => node.id), .5, 'group'))
  assert.equal(canvasScopeNodes(grouped.nodes).length, 1)
  assert.equal(canvasScopeNodes(grouped.nodes, 'group').length, 100)
  assert.deepEqual(canvasSelectedContentNodes(grouped.nodes, ['group', '0']).map(node => node.id), original.nodes.map(node => node.id))
  const dismissed = canvasSelectionWithoutContentNode(grouped.nodes, { nodeIds: ['group', '0'], focusedNodeId: 'group' }, '0')
  assert.equal(dismissed.nodeIds.includes('0'), false)
  assert.equal(dismissed.nodeIds.includes('group'), false)
  assert.equal(dismissed.nodeIds.includes('1'), true)
  assert.equal(grouped.nodes.some(node => node.id === '0'), true, '叉掉只取消选中，不删除容器')
  assert.deepEqual(grouped.nodes[0], { ...original.nodes[0], groupId: 'group' })
  const restored = applyCanvasOperation(grouped, ungroupCanvasNodes(grouped.nodes, 'group'))
  assert.deepEqual(restored.nodes, original.nodes)
  assert.throws(() => createCanvasGroup(grouped.nodes, ['group', '0'], 1, 'nested'))
  assert.throws(() => createCanvasGroup(original.nodes, ['missing', '0'], 1, 'invalid'))
})

test('dismissing one selected container leaves the others selected and does not delete nodes', () => {
  const nodes = [shot('a'), shot('b'), shot('c')]
  assert.deepEqual(canvasSelectionWithoutContentNode(nodes, { nodeIds: ['a', 'b', 'c'], focusedNodeId: 'a' }, 'b'), { nodeIds: ['a', 'c'], focusedNodeId: 'a' })
  assert.deepEqual(canvasSelectionWithoutContentNode(nodes, { nodeIds: ['a', 'b'], focusedNodeId: 'b' }, 'b'), { nodeIds: ['a'], focusedNodeId: 'a' })
  assert.deepEqual(canvasSelectionWithoutContentNode(nodes, { nodeIds: ['a'], focusedNodeId: 'a' }, 'a'), { nodeIds: [] })
  assert.deepEqual(canvasSelectionWithoutContentNode(nodes, { nodeIds: ['a', 'mystery'], focusedNodeId: 'a' }, 'a'), { nodeIds: ['mystery'], focusedNodeId: 'mystery' })
  const grouped = applyCanvasOperation(documentOf(nodes), createCanvasGroup(nodes, ['a', 'b', 'c'], 1, 'group'))
  const member = canvasSelectionWithoutContentNode(grouped.nodes, { nodeIds: ['group'], focusedNodeId: 'group' }, 'b')
  assert.deepEqual(new Set(member.nodeIds), new Set(['a', 'c']))
  assert.equal(member.nodeIds.includes('group'), false)
  assert.equal(member.nodeIds.includes('b'), false)
  assert.equal(grouped.nodes.some(node => node.id === 'b'), true)
  const outside = [...grouped.nodes, shot('d')]
  assert.deepEqual(canvasSelectionWithoutContentNode(outside, { nodeIds: ['group', 'd'], focusedNodeId: 'd' }, 'd'), { nodeIds: ['group'], focusedNodeId: 'group' })
  assert.deepEqual(canvasSelectionWithoutContentNode(grouped.nodes, { nodeIds: ['a', 'b'], focusedNodeId: 'a' }, 'a'), { nodeIds: ['b'], focusedNodeId: 'b' })
})

test('arranging a group sorts names naturally and preserves content, sizes and undo history', async () => {
  const group: GroupCanvasNode = { id: 'group', type: 'group', title: '分组', x: 10, y: 20, width: 300, height: 220, zIndex: 2 }
  const initial = documentOf([
    group,
    shot('ten', 400, { title: '分镜 10', groupId: group.id, width: 80, height: 50 }),
    shot('two', -30, { title: '分镜 2', groupId: group.id, width: 200, height: 140 }),
    shot('one', 200, { title: '分镜 1', groupId: group.id, width: 100, height: 60, y: -20 }),
    shot('three', 300, { title: '分镜 3', groupId: group.id, width: 120, height: 80 }),
    shot('four', 600, { title: '分镜 4', groupId: group.id, width: 150, height: 90 }),
    shot('outside', 1000),
  ])
  const operation = arrangeCanvasGroup(initial.nodes, group.id)!
  const arranged = applyCanvasOperation(initial, operation)
  const expected = new Map([['one', [-30, -20]], ['two', [160, -20]], ['three', [400, -20]], ['four', [-30, 160]], ['ten', [160, 160]]])
  assert.deepEqual(arranged.nodes, initial.nodes.map(node => expected.has(node.id) ? { ...node, x: expected.get(node.id)![0], y: expected.get(node.id)![1] } : node))
  assert.equal(arrangeCanvasGroup(arranged.nodes, group.id), undefined, '重复整理不产生多余历史')
  assert.equal(arrangeCanvasGroup([group], group.id), undefined)
  assert.equal(arrangeCanvasGroup([group, initial.nodes[1]!], group.id), undefined)
  assert.throws(() => arrangeCanvasGroup(initial.nodes, 'missing'), /invalid_canvas_group_selection/)
  for (const id of ['group', 'two']) assert.throws(() => arrangeCanvasGroup(initial.nodes.map(node => node.id === id ? { ...node, locked: true } : node), group.id), /canvas_node_locked/)
  const sameNames = [group, shot('first', 500, { title: '相同名称', groupId: group.id }), shot('second', 0, { title: '相同名称', groupId: group.id })]
  const sameArranged = applyCanvasOperation(documentOf(sameNames), arrangeCanvasGroup(sameNames, group.id)!)
  assert.ok(sameArranged.nodes[1]!.x < sameArranged.nodes[2]!.x, '同名容器保留原有顺序')
  const f = storeFixture(initial), store = f.useDesignCanvas.getState()
  await store.apply('s', operation)
  assert.deepEqual(f.persisted().nodes, arranged.nodes)
  await store.undo('s')
  assert.deepEqual(f.persisted().nodes, initial.nodes, '一次撤销还原所有位置')
  await store.redo('s')
  assert.deepEqual(f.persisted().nodes, arranged.nodes)
  f.useDesignCanvas.getState().reset()
})

test('move into an existing group appends content, preserves relative layout and rejects invalid membership', () => {
  const grouped = applyCanvasOperation(documentOf([shot('a'), shot('b', 520), shot('c', 1100), shot('d', 1620)]), createCanvasGroup([shot('a'), shot('b', 520)], ['a', 'b'], 1, 'group'))
  const moved = applyCanvasOperation(grouped, moveCanvasNodesToGroup(grouped.nodes, ['c', 'd'], 'group'))
  assert.equal(canvasScopeNodes(moved.nodes, 'group').length, 4)
  assert.deepEqual(moved.nodes.filter(node => ['c', 'd'].includes(node.id)), [
    { ...shot('c', 1060), groupId: 'group' }, { ...shot('d', 1580), groupId: 'group' },
  ])
  for (const ids of [[], ['missing'], ['group'], ['a']]) assert.throws(() => moveCanvasNodesToGroup(grouped.nodes, ids, 'group'))
  assert.throws(() => moveCanvasNodesToGroup(grouped.nodes, ['c'], 'missing'))
  assert.throws(() => moveCanvasNodesToGroup(grouped.nodes.map(node => node.id === 'a' ? { ...node, locked: true } : node), ['c'], 'group'), /canvas_node_locked/)
  const blocked = (node: CanvasNode) => Boolean(node.locked)
  assert.equal(canvasGroupDropTarget(grouped.nodes, ['c', 'd'], { x: 20, y: 20 }, blocked)?.id, 'group')
  for (const ids of [['group'], ['a'], ['missing']]) assert.equal(canvasGroupDropTarget(grouped.nodes, ids, { x: 20, y: 20 }, blocked), undefined)
  assert.equal(canvasGroupDropTarget(grouped.nodes, ['c'], { x: -1, y: -1 }, blocked), undefined)
  const group = grouped.nodes.find(node => node.id === 'group')!
  const empty = { ...group, id: 'empty', x: -100, y: -200 }
  const transfer = applyCanvasOperation({ ...grouped, nodes: [...grouped.nodes, empty] }, moveCanvasNodesToGroup([...grouped.nodes, empty], ['a', 'b'], 'empty'))
  assert.deepEqual(transfer.nodes.filter(node => node.groupId === 'empty').map(node => [node.id, node.x, node.y]), [['a', -100, -200], ['b', 420, -200]])
  assert.equal(canvasScopeNodes(transfer.nodes, 'group').length, 0, '跨组移动不删除原组')
  assert.equal(canvasGroupDropTarget([...grouped.nodes, { ...group, id: 'top', zIndex: 10, locked: true }], ['c'], { x: 20, y: 20 }, blocked), undefined, '不能穿透锁定的顶层组')
  assert.equal(canvasGroupDropTarget(grouped.nodes.map(node => node.id === 'group' ? { ...node, hidden: true } : node), ['c'], { x: 20, y: 20 }, blocked), undefined)
})

test('removing members from a group returns them beside the card and stays undoable', async () => {
  const initial = documentOf([shot('a'), shot('b', 520), shot('c', 1100)])
  const grouped = applyCanvasOperation(initial, createCanvasGroup(initial.nodes, ['a', 'b'], 1, 'group'))
  const group = grouped.nodes.find(node => node.id === 'group') as GroupCanvasNode
  const beside = group.x + group.width + 40
  const removed = applyCanvasOperation(grouped, removeCanvasNodesFromGroup(grouped.nodes, ['a'], 'group'))
  const a = removed.nodes.find(node => node.id === 'a') as TextCanvasNode
  assert.equal(a.groupId, undefined)
  assert.deepEqual([a.x, a.y], [beside, group.y], '移出后落在卡片右侧而不是被卡片盖住')
  assert.equal(a.content, shot('a').content, '移出只改归属和位置')
  assert.equal(canvasScopeNodes(removed.nodes, 'group').length, 1)
  const both = applyCanvasOperation(grouped, removeCanvasNodesFromGroup(grouped.nodes, ['a', 'b'], 'group'))
  assert.deepEqual(both.nodes.filter(node => ['a', 'b'].includes(node.id)).map(node => [node.x, node.y]), [[beside, group.y], [beside + 520, group.y]], '多个容器一起移出保留相对排布')
  const once = applyCanvasOperation(grouped, removeCanvasNodesFromGroup(grouped.nodes, ['a'], 'group'))
  const twice = applyCanvasOperation(once, removeCanvasNodesFromGroup(once.nodes, ['b'], 'group'))
  assert.deepEqual(twice.nodes.filter(node => ['a', 'b'].includes(node.id)).map(node => [node.x, node.y]), [[beside, group.y], [beside + 540, group.y]], '连续移出顺延到上一个落点右侧，不会叠在同一位置')
  const empty = applyCanvasOperation(grouped, removeCanvasNodesFromGroup(grouped.nodes, ['a', 'b'], 'group'))
  assert.equal(canvasScopeNodes(empty.nodes, 'group').length, 0)
  assert.equal(empty.nodes.some(node => node.id === 'group'), true, '全部移出后保留空分组卡片，与逐个删除成员一致')
  for (const ids of [[], ['missing'], ['c'], ['group']]) assert.throws(() => removeCanvasNodesFromGroup(grouped.nodes, ids, 'group'))
  assert.throws(() => removeCanvasNodesFromGroup(grouped.nodes, ['a'], 'missing'))
  assert.throws(() => removeCanvasNodesFromGroup(grouped.nodes.map(node => node.id === 'a' ? { ...node, locked: true } : node), ['b'], 'group'), /canvas_node_locked/)
  const f = storeFixture(initial), store = f.useDesignCanvas.getState()
  await store.apply('s', createCanvasGroup(initial.nodes, ['a', 'b'], 1, 'group'))
  await store.apply('s', removeCanvasNodesFromGroup(f.persisted().nodes, ['a'], 'group'))
  assert.equal(f.persisted().nodes.find(node => node.id === 'a')!.groupId, undefined)
  await store.undo('s')
  assert.deepEqual(f.persisted().nodes, grouped.nodes, '一次撤销还原归属与位置')
  f.useDesignCanvas.getState().reset()
})

test('group breadcrumb yields only when the centered pill would cover the surface switch', () => {
  const band = { top: 14, bottom: 54 }
  const clear = groupBreadcrumbChromeEdges(1200, band.top, band.bottom, [
    { kind: 'switch', top: 8, bottom: 40, left: 12, right: 160, width: 148, height: 32 },
    { kind: 'navigation', top: 200, bottom: 360, left: 980, right: 1180, width: 200, height: 160 },
  ])
  assert.deepEqual(clear, { switchRight: 160, rightLimit: 1200 }, '低于面包屑的小地图不构成右缘障碍')
  assert.equal(groupBreadcrumbAvoidance({ frameWidth: 1200, naturalWidth: 220, switchRight: clear.switchRight, rightLimit: clear.rightLimit }), null, '收起的入口不碰到居中胶囊时保持居中')

  const expanded = groupBreadcrumbChromeEdges(800, band.top, band.bottom, [
    { kind: 'switch', top: 8, bottom: 40, left: 12, right: 430, width: 418, height: 32 },
    { kind: 'navigation', top: 16, bottom: 58, left: 620, right: 784, width: 164, height: 42 },
    { kind: 'switch', top: 8, bottom: 40, left: 0, right: 0, width: 0, height: 0 },
  ])
  assert.deepEqual(expanded, { switchRight: 430, rightLimit: 620 })
  assert.deepEqual(groupBreadcrumbAvoidance({ frameWidth: 800, naturalWidth: 220, switchRight: expanded.switchRight, rightLimit: expanded.rightLimit }), { minLeft: 438, maxWidth: 174 })
  assert.equal(groupBreadcrumbAvoidance({ frameWidth: 0, naturalWidth: 220, switchRight: 430, rightLimit: 620 }), null)
  assert.equal(groupBreadcrumbAvoidance({ frameWidth: 800, naturalWidth: 0, switchRight: 430, rightLimit: 620 }), null)
})

test('the breadcrumb only accepts group members as a leave target', () => {
  const grouped = applyCanvasOperation(documentOf([shot('a'), shot('b', 520), shot('outside', 1100)]), createCanvasGroup([shot('a'), shot('b', 520), shot('outside', 1100)], ['a', 'b'], 1, 'group'))
  const zone = { x: 100, y: 0, width: 240, height: 36 }
  const blocked = (node: CanvasNode) => Boolean(node.locked)
  assert.equal(canvasGroupLeaveTarget(grouped.nodes, ['a'], 'group', { x: 200, y: 18 }, zone, blocked)?.id, 'group')
  assert.equal(canvasGroupLeaveTarget(grouped.nodes, ['a', 'b'], 'group', { x: 340, y: 36 }, zone, blocked)?.id, 'group')
  assert.equal(canvasGroupLeaveTarget(grouped.nodes, ['a'], 'group', { x: 200, y: 60 }, zone, blocked), undefined, '落在面包屑之外不平移')
  assert.equal(canvasGroupLeaveTarget(grouped.nodes, ['a'], 'group', { x: 200, y: 18 }, undefined, blocked), undefined)
  for (const ids of [[], ['missing'], ['outside'], ['group']]) assert.equal(canvasGroupLeaveTarget(grouped.nodes, ids, 'group', { x: 200, y: 18 }, zone, blocked), undefined)
  assert.equal(canvasGroupLeaveTarget(grouped.nodes, ['a'], 'group', { x: 200, y: 18 }, zone, () => true), undefined, '组成员忙碌时整组锁定')
  assert.equal(canvasGroupLeaveTarget(grouped.nodes, ['a'], 'missing', { x: 200, y: 18 }, zone, blocked), undefined)
})

function storeFixture(initial: CanvasDocument) {
  let persisted = structuredClone(initial)
  const calls: Array<{ name: string; input: any }> = []
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, input: any) => {
      calls.push({ name, input })
      if (name === 'canvas_get') return { document: structuredClone(persisted) }
      if (name === 'canvas_select') return {}
      if (name === 'canvas_apply') {
        persisted = applyCanvasOperation(persisted, input.operation, persisted.updatedAt + 1)
        return { document: structuredClone(persisted) }
      }
      if (name === 'canvas_create_image') {
        const node: CanvasNode = { id: 'new', type: 'image', source: 'assets/images/blank.png', empty: true, x: input.x, y: input.y, width: input.width, height: input.height, zIndex: 1, groupId: input.groupId }
        persisted = applyCanvasOperation(persisted, { type: 'node.create', node }, persisted.updatedAt + 1)
        return { document: structuredClone(persisted), nodeIds: [node.id] }
      }
      if (name === 'canvas_duplicate') {
        const ids = new Set<string>(input.nodeIds)
        const originals = persisted.nodes.filter(node => ids.has(node.id) || node.groupId && ids.has(node.groupId)).sort((a, b) => Number(b.type === 'group') - Number(a.type === 'group'))
        const copied = originals.map(node => ({ ...node, id: `${node.id}-copy`, ...(node.groupId ? { groupId: ids.has(node.groupId) ? `${node.groupId}-copy` : node.groupId } : {}) }))
        persisted = applyCanvasOperation(persisted, { type: 'node.batch', operations: copied.map(node => ({ type: 'node.create', node })) })
        return { document: structuredClone(persisted), nodeIds: copied.map(node => node.id) }
      }
      throw new Error(`Unexpected call: ${name}`)
    } },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable', reason: 'missing' }) }) },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'web', platform: 'linux' } },
    'sonner': { toast: { success() {}, error() {}, info() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.setState({ documents: { s: initial } })
  return {
    loader,
    useDesignCanvas,
    calls,
    persisted: () => persisted,
    // Provider 先落盘再通知画布：模拟 Agent 在历史条目之后改动分组
    external: (operation: CanvasOperation) => {
      persisted = applyCanvasOperation(persisted, operation, persisted.updatedAt + 1)
      useDesignCanvas.getState().changed({ sessionId: 's', document: structuredClone(persisted), operation })
    },
  }
}

test('storyboard deletion undo and redo restore the ledger with monotonic revisions and protect later edits', async () => {
  const source = shot('script', 0, { textRole: 'script' })
  const boards = [shot('a', 0, { content: '时长：2 秒\n猫回头。' }), shot('b', 520, { content: '时长：2 秒\n猫观察。' })]
  const root = shot('operation', 1000, { textRole: 'note', production: { version: 2, id: 'operation', kind: 'storyboard', source: { nodeId: source.id, content: source.content }, revision: 0, sealed: true, targetDurationMs: 4000, jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: source.id, status: 'completed', dependsOn: [], inputContent: source.content }, ...boards.map((node, index) => ({ id: node.id, kind: 'storyboard' as const, title: node.title!, nodeId: node.id, status: 'completed' as const, dependsOn: ['script'], durationMs: 2000, order: index + 1 }))] } })
  const f = storeFixture(documentOf([source, root, ...boards])), store = f.useDesignCanvas.getState()
  const current = () => (f.persisted().nodes.find(node => node.id === root.id) as TextCanvasNode).production!
  const shotIds = () => current().jobs.filter(job => job.kind === 'storyboard').map(job => job.id)
  await store.apply('s', { type: 'node.delete', nodeId: 'a' })
  assert.deepEqual(shotIds(), ['b'])
  assert.equal(current().revision, 1)
  await store.undo('s')
  assert.deepEqual(shotIds(), ['a', 'b'])
  assert.equal(current().revision, 2)
  assert.equal(f.persisted().nodes.some(node => node.id === 'a'), true)
  await store.redo('s')
  assert.deepEqual(shotIds(), ['b'])
  assert.equal(current().revision, 3)
  const external = structuredClone(current())
  external.jobs.find(job => job.id === 'b')!.title = '其他任务修改过的镜头'
  external.revision++
  f.external({ type: 'node.update', nodeId: root.id, patch: { type: 'text', production: external } })
  const before = f.useDesignCanvas.getState()
  const writes = f.calls.filter(call => call.name === 'canvas_apply').length
  await assert.rejects(store.undo('s'), { message: 'canvas_storyboard_history_conflict' })
  assert.equal(f.calls.filter(call => call.name === 'canvas_apply').length, writes)
  assert.strictEqual(f.useDesignCanvas.getState().past.s, before.past.s)
  assert.strictEqual(f.useDesignCanvas.getState().future.s, before.future.s)
  assert.deepEqual(current(), external)
  f.useDesignCanvas.getState().reset()
})

test('grouping, moving, ungrouping, deletion and copying support undo/redo with valid membership', async () => {
  const initial = documentOf([shot('a'), shot('b', 520), shot('outside', 1100)])
  const f = storeFixture(initial), store = f.useDesignCanvas.getState()
  const groupOp = createCanvasGroup(initial.nodes, ['a', 'b'], 1, 'group')
  await store.apply('s', groupOp)
  assert.equal(canvasScopeNodes(f.persisted().nodes).length, 2)
  await store.undo('s')
  assert.deepEqual(f.persisted().nodes, initial.nodes)
  await store.redo('s')
  await store.apply('s', { type: 'node.move', nodeId: 'group', x: 70, y: 90 })
  assert.deepEqual(f.persisted().nodes.slice(0, 2).map(node => [node.x, node.y]), [[70, 90], [590, 90]])
  await store.undo('s')
  assert.deepEqual(f.persisted().nodes.slice(0, 2).map(node => [node.x, node.y]), [[0, 0], [520, 0]])
  await store.apply('s', ungroupCanvasNodes(f.persisted().nodes, 'group'))
  assert.deepEqual(f.persisted().nodes, initial.nodes)
  await store.undo('s')
  await store.apply('s', { type: 'node.delete', nodeId: 'group' })
  assert.deepEqual(f.persisted().nodes, [initial.nodes[2]])
  await store.undo('s')
  assert.equal(canvasScopeNodes(f.persisted().nodes, 'group').length, 2)
  await store.redo('s')
  await store.undo('s')
  await store.duplicate('s', ['group'])
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, ['group-copy'])
  await store.undo('s')
  assert.equal(f.persisted().nodes.some(node => node.id.endsWith('-copy')), false)
  await store.redo('s')
  assert.equal(canvasScopeNodes(f.persisted().nodes, 'group-copy').length, 2)
  f.useDesignCanvas.setState({ processing: { s: { a: true } } })
  await assert.rejects(store.apply('s', { type: 'node.delete', nodeId: 'group' }), /canvas_node_busy/)
  await assert.rejects(store.apply('s', moveCanvasNodesToGroup(f.persisted().nodes, ['outside'], 'group')), /canvas_node_busy/)
  f.useDesignCanvas.setState({ processing: {} })
  await store.apply('s', moveCanvasNodesToGroup(f.persisted().nodes, ['outside'], 'group'))
  f.useDesignCanvas.setState({ processing: { s: { a: true } } })
  const blockedUndo = structuredClone(f.persisted())
  await store.undo('s')
  assert.deepEqual(f.persisted(), blockedUndo, '组内有忙碌成员时撤销不得改变归属和位置')
  f.useDesignCanvas.setState({ processing: {} })
  await store.undo('s')
  assert.deepEqual(f.persisted().nodes.find(node => node.id === 'outside'), initial.nodes[2])
  f.useDesignCanvas.getState().reset()
})

test('undoing a grouping keeps content that joined the group afterwards', async () => {
  const initial = documentOf([shot('a'), shot('b', 520), shot('outside', 1100)])
  const f = storeFixture(initial), store = f.useDesignCanvas.getState()
  await store.apply('s', createCanvasGroup(initial.nodes, ['a', 'b'], 1, 'group'))
  const joined = shot('later', 1040, { groupId: 'group' })
  f.external({ type: 'node.create', node: joined })
  assert.equal(canvasScopeNodes(f.persisted().nodes, 'group').length, 3)
  await store.undo('s')
  const nodes = f.persisted().nodes
  assert.equal(nodes.some(node => node.type === 'group'), false, '撤销分组要移除已经空了的分组节点')
  assert.deepEqual(nodes.filter(node => node.id === 'a' || node.id === 'b').map(node => node.groupId ?? null), [null, null])
  const kept = nodes.find(node => node.id === 'later') as TextCanvasNode | undefined
  assert.equal(kept?.groupId, undefined, '分组之后加入的成员脱组保留')
  assert.equal(kept?.content, joined.content)
  f.useDesignCanvas.getState().reset()
})

test('group membership stops before the undoable batch limit', () => {
  const group: GroupCanvasNode = { id: 'group', type: 'group', title: '分镜组 1', x: 0, y: 0, width: 300, height: 220, zIndex: 9 }
  const members = Array.from({ length: MAX_CANVAS_GROUP_MEMBERS }, (_, index) => shot(`member-${index}`, 0, { groupId: group.id }))
  assert.throws(() => moveCanvasNodesToGroup([group, ...members, shot('outside', 4000)], ['outside'], group.id), /invalid_canvas_group_selection/)
  assert.doesNotThrow(() => moveCanvasNodesToGroup([group, ...members.slice(0, -1), shot('outside', 4000)], ['outside'], group.id))
})

test('real canvas groups from the context menu, navigates isolated content, restores the parent camera and confirms group deletion', async t => {
  const dom = createMarkdownDom()
  // 普通容器内容不接收鼠标，分组名称和输入框必须显式恢复命中。
  const style = document.createElement('style')
  style.textContent = `.design-canvas-node-content { pointer-events: none; }\n${readFileSync(new URL('../src/features/design-canvas/canvas-groups.css', import.meta.url), 'utf8')}`
  document.head.append(style)
  const previousResize = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const resizeCallbacks = new Set<() => void>()
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class {
    callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { resizeCallbacks.add(this.callback) }
    disconnect() { resizeCallbacks.delete(this.callback) }
  } })
  // 'a' 的来源文稿放在组外；来源迭代不应额外显示同步状态或改写组内文稿。
  const initial = documentOf([shot('a', 0, { sourceNodeId: 'outside', sourceContent: shot('outside').content }), shot('b', 520), shot('outside', 1100)])
  const f = storeFixture(initial)
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  let navigation: any
  const load = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas: f.useDesignCanvas },
    '@/services/design': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable', reason: 'missing' }) }) },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'web', platform: 'linux' } },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success() {}, error() {}, info() {} } },
    '@hugeicons/react': HugeiconsReact,
    '@hugeicons/core-free-icons': HugeiconsCore,
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: wrapper, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: wrapper, DropdownMenuSeparator: () => null },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigation = props; return null } },
    './CanvasAssetSidebar': { canvasLayers: () => [], CanvasAssetSidebar: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    './TextWhiteboard': { TextNodeCard: ({ node }: any) => React.createElement('span', null, node.content), TextWhiteboardEditor: ({ node, onSave, onClose }: any) => React.createElement('button', { 'aria-label': '保存白板', onClick: async () => { await onSave(`${node.content}\n已编辑`); onClose() } }, '保存') },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
  })
  const { DesignCanvas } = load.load(load.source('features/design-canvas/DesignCanvas.tsx'))
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    f.useDesignCanvas.getState().reset()
    if (previousResize) Object.defineProperty(globalThis, 'ResizeObserver', previousResize)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  const render = () => React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/canvas', agentRunning: true })))
  await render()
  const globalToolbar = () => container.querySelector<HTMLElement>('[aria-label="画布工具"]')!
  const globalArrange = () => globalToolbar().querySelector<HTMLButtonElement>('[aria-label="分组排布"]')
  assert.match(globalToolbar().textContent!, /合成图片/, '主画布保留合成图片')
  assert.equal(globalArrange(), null)
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}; viewport.hasPointerCapture = () => false
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 900 })
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 700 })
  const pointer = async (target: Element, type: string, x: number, y: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  })
  const menu = async (id: string) => React.act(async () => container.querySelector(`[data-canvas-node="${id}"]`)!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 })))
  const action = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === label)!
  // 下拉走公共 Select，浮层挂在 body 上，选项只能按文字定位
  const openMenu = async (trigger: HTMLElement) => { await React.act(async () => trigger.click()); return [...document.querySelectorAll<HTMLElement>('[role="option"]')] }
  const choose = async (trigger: HTMLElement, text: string) => {
    const option = (await openMenu(trigger)).find(item => item.textContent === text)
    assert.ok(option, `应有「${text}」选项`)
    await React.act(async () => { option!.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); option!.click() })
  }
  await React.act(async () => f.useDesignCanvas.getState().select('s', ['a', 'b'], 'b'))
  await menu('b')
  assert.ok(action('分组'))
  await React.act(async () => action('分组').click())
  const group = f.persisted().nodes.find(node => node.type === 'group')!
  assert.equal(group.title, '分镜组 1')
  assert.equal(container.querySelectorAll('[data-canvas-node]').length, 2)
  assert.deepEqual(navigation.nodes.map((node: CanvasNode) => node.id), ['outside', group.id])
  assert.equal(container.querySelector('[data-canvas-node="a"]'), null)
  assert.match(container.querySelector('.design-canvas-group-card')!.textContent!, /2 个分镜/)
  const enterGroupButton = container.querySelector<HTMLButtonElement>('.design-canvas-group-card > button')!
  assert.equal(enterGroupButton.textContent, '进入分组', '入口使用图标加文字，不再显示字符箭头')
  const enterGroupIcon = enterGroupButton.querySelector('svg')!
  assert.ok(enterGroupIcon)
  assert.equal(enterGroupIcon.getAttribute('aria-hidden'), 'true')
  assert.equal(enterGroupIcon.getAttribute('width'), '1.25em', '图标跟随分组卡片字号缩放')
  assert.equal(enterGroupButton.firstElementChild, enterGroupIcon, '图标位于按钮文字前')
  assert.equal(getComputedStyle(enterGroupButton).alignSelf, 'flex-end', '入口靠卡片右侧对齐')
  assert.equal(getComputedStyle(enterGroupButton).marginTop, 'auto', '入口位于卡片底部')

  const groupToolbar = () => container.querySelector<HTMLElement>('[aria-label="分组容器工具"]')!
  const arrangeButton = () => groupToolbar().querySelector<HTMLButtonElement>('button')!
  assert.ok(groupToolbar(), '单选分组显示专属工具栏')
  assert.equal(arrangeButton().textContent, '分组排布')
  assert.equal(groupToolbar().querySelectorAll('button').length, 1, '不重复右键通用操作')
  const beforeArrange = structuredClone(f.persisted().nodes)
  await React.act(async () => arrangeButton().click())
  assert.deepEqual(f.persisted().nodes.filter(node => node.groupId === group.id).map(node => [node.x, node.y]), [[0, 0], [540, 0]])
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.deepEqual(f.persisted().nodes, beforeArrange)
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { a: true } } }))
  assert.equal(arrangeButton().disabled, true, '组内成员忙碌时禁止整理')
  assert.equal(container.querySelector('.design-canvas-resize'), null, '成员忙碌时隐藏分组缩放手柄')
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))
  await React.act(async () => f.useDesignCanvas.getState().select('s', ['outside', group.id], group.id))
  assert.equal(groupToolbar(), null, '多选不显示单组工具栏')
  assert.equal(container.querySelector('.design-canvas-resize'), null, '多选时不显示单节点缩放手柄')
  await React.act(async () => f.useDesignCanvas.getState().select('s', [group.id], group.id))

  // Drop hit-testing uses world coordinates, not the pointer-captured event target.
  await React.act(async () => navigation.onView({ x: 100, y: 80 }, .5, 'custom'))
  const groupElement = () => container.querySelector(`[data-canvas-node="${group.id}"]`)!
  const resizeHandle = () => groupElement().querySelector<HTMLButtonElement>('[aria-label="调整节点尺寸"]')
  assert.ok(resizeHandle(), '单选分组显示右下角缩放手柄')
  for (const direction of [1, -1]) {
    const beforeResize = structuredClone(f.persisted().nodes)
    const x = 100 + (group.x + group.width) * .5, y = 80 + (group.y + group.height) * .5
    const endX = x + 30 * direction, endY = y + 20 * direction
    const expected = beforeResize.map(node => node.id === group.id ? { ...node, width: node.width + 60 * direction, height: node.height + 40 * direction } : node)
    await pointer(resizeHandle()!, 'pointerdown', x, y)
    await pointer(viewport, 'pointermove', endX, endY)
    assert.equal((groupElement() as HTMLElement).style.width, `${group.width + 60 * direction}px`, '缩放预览按画布比例换算')
    assert.equal((groupElement() as HTMLElement).style.height, `${group.height + 40 * direction}px`)
    assert.deepEqual(f.persisted().nodes, beforeResize, '松手前不提交尺寸变更')
    await pointer(viewport, 'pointerup', endX, endY)
    assert.deepEqual(f.persisted().nodes, expected, '只调整分组卡片尺寸，不改变成员内容、尺寸和排布')
    assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '缩放手柄不会触发进入分组')
    await React.act(async () => f.useDesignCanvas.getState().undo('s'))
    assert.deepEqual(f.persisted().nodes, beforeResize, '一次撤销恢复卡片尺寸')
    await React.act(async () => f.useDesignCanvas.getState().redo('s'))
    assert.deepEqual(f.persisted().nodes, expected)
    await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  }
  const dragOutside = async () => {
    await pointer(container.querySelector('[data-canvas-node="outside"]')!, 'pointerdown', 660, 90)
    await pointer(viewport, 'pointermove', 120, 100)
  }
  await dragOutside()
  assert.ok(groupElement().classList.contains('is-group-drop-target'))
  assert.match(groupElement().textContent!, /松手加入分组/)
  const draggedZIndex = Number((container.querySelector('[data-canvas-node="outside"]') as HTMLElement).style.zIndex)
  assert.ok(draggedZIndex > Number((groupElement() as HTMLElement).style.zIndex), '拖动中的容器显示在分组卡片之上，不能被卡片遮住')
  await pointer(viewport, 'pointerup', 120, 100)
  assert.equal(f.persisted().nodes.find(node => node.id === 'outside')!.groupId, group.id)
  assert.equal(container.querySelector('[data-canvas-node="outside"]'), null)
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '入组后不自动进入组内')
  assert.match(groupElement().textContent!, /3 个分镜/)
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.deepEqual(f.persisted().nodes.find(node => node.id === 'outside'), initial.nodes[2])
  await React.act(async () => f.useDesignCanvas.getState().redo('s'))
  assert.equal(f.persisted().nodes.find(node => node.id === 'outside')!.groupId, group.id)
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))

  await React.act(async () => f.useDesignCanvas.getState().apply('s', { type: 'node.create', node: shot('extra', 1650) }))
  await React.act(async () => f.useDesignCanvas.getState().select('s', ['outside', 'extra'], 'outside'))
  await dragOutside()
  await pointer(viewport, 'pointerup', 120, 100)
  const incoming = f.persisted().nodes.filter(node => ['outside', 'extra'].includes(node.id))
  assert.ok(incoming.every(node => node.groupId === group.id))
  assert.equal(incoming[1]!.x - incoming[0]!.x, 550)
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.ok(f.persisted().nodes.filter(node => ['outside', 'extra'].includes(node.id)).every(node => !node.groupId))
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))

  await menu('outside')
  await React.act(async () => action('移入分组…').click())
  const moveDialog = container.querySelector<HTMLFormElement>('[aria-labelledby="design-group-move-title"]')!
  await choose(moveDialog.querySelector<HTMLButtonElement>('[aria-label="目标分组"]')!, group.title)
  await React.act(async () => moveDialog.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(f.persisted().nodes.find(node => node.id === 'outside')!.groupId, group.id)
  assert.equal(container.querySelector('[aria-labelledby="design-group-move-title"]'), null)
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))

  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { a: true } } }))
  await menu('outside')
  await React.act(async () => action('移入分组…').click())
  const lockedTarget = container.querySelector<HTMLButtonElement>('[aria-label="目标分组"]')!
  const lockedOption = (await openMenu(lockedTarget)).find(item => item.textContent === `${group.title}（已锁定或处理中）`)!
  assert.equal(lockedOption.getAttribute('aria-disabled'), 'true', '处理中的分组不能作为移入目标')
  await React.act(async () => lockedTarget.click())
  await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(container.querySelector('[aria-labelledby="design-group-move-title"]'), null)
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))

  await dragOutside()
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { outside: true } } }))
  await pointer(viewport, 'pointerup', 120, 100)
  assert.deepEqual(f.persisted().nodes.find(node => node.id === 'outside'), initial.nodes[2], '来源容器在拖拽中变忙时取消整次操作')
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))

  await dragOutside()
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { a: true } } }))
  assert.equal(groupElement().classList.contains('is-group-drop-target'), false)
  await pointer(viewport, 'pointerup', 120, 100)
  assert.equal(f.persisted().nodes.find(node => node.id === 'outside')!.groupId, undefined, '目标组在拖拽中变忙不能入组')
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))

  await dragOutside()
  await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await pointer(viewport, 'pointerup', 120, 100)
  assert.deepEqual(f.persisted().nodes.find(node => node.id === 'outside'), initial.nodes[2], 'Escape 取消入组和位置变更')
  await dragOutside()
  await pointer(viewport, 'pointercancel', 120, 100)
  assert.equal(f.persisted().nodes.find(node => node.id === 'outside')!.groupId, undefined, '取消指针不会意外入组')
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  await React.act(async () => navigation.onView({ x: 0, y: 0 }, 1, 'custom'))

  // A group-body drag moves the whole family and must not enter it.
  await pointer(container.querySelector(`[data-canvas-node="${group.id}"]`)!, 'pointerdown', 10, 10)
  await pointer(viewport, 'pointermove', 40, 50)
  await pointer(viewport, 'pointerup', 40, 50)
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null)
  assert.deepEqual(f.persisted().nodes.filter(node => node.groupId === group.id).map(node => [node.x, node.y]), [[30, 40], [550, 40]])
  await React.act(async () => navigation.onView({ x: 125, y: 80 }, .75, 'custom'))
  const parentCamera = container.querySelector<HTMLElement>('.design-canvas-world')!.style.transform
  await React.act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="进入分组：${group.title}"]`)!.click())
  const groupNavigation = container.querySelector('[aria-label="分组导航"]')!
  assert.ok(groupNavigation)
  const backButton = groupNavigation.querySelector<HTMLButtonElement>('button')!
  assert.equal(backButton.textContent, '主画布', '返回入口使用简洁文字，不再用左右箭头夹住文字')
  assert.equal(backButton.getAttribute('title'), '返回主画布')
  assert.equal(backButton.querySelector('svg'), null)
  const separator = groupNavigation.querySelector('.design-canvas-group-breadcrumb-separator')!
  assert.equal(separator.textContent, '/')
  assert.equal(separator.getAttribute('aria-hidden'), 'true', '层级分隔符不作为操作或朗读内容')
  assert.equal(getComputedStyle(backButton).backgroundColor, 'rgba(0, 0, 0, 0)', '与画布工具栏一致，返回按钮默认无底色')
  assert.equal(getComputedStyle(backButton).textDecoration, 'none', '返回入口不使用链接下划线')
  const currentLocation = groupNavigation.querySelector('[aria-current="location"]')!
  assert.equal(currentLocation.textContent, group.title)
  assert.equal(currentLocation.getAttribute('title'), group.title, '长分组名可悬停查看全称')
  assert.ok(currentLocation.querySelector('svg[aria-hidden="true"]'))
  assert.equal(getComputedStyle(currentLocation).backgroundColor, 'rgba(0, 0, 0, 0)', '当前位置不再叠加一层胶囊底色')
  assert.deepEqual(navigation.nodes.map((node: CanvasNode) => node.id), ['a', 'b'])
  assert.equal(container.querySelector('[data-canvas-node="outside"]'), null)
  assert.equal(container.querySelector(`[data-canvas-node="${group.id}"]`), null)
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, [])
  assert.equal(globalArrange()!.textContent, '分组排布', '组内底部显示分组排布')
  assert.doesNotMatch(globalToolbar().textContent!, /合成图片/)
  assert.equal(globalToolbar().querySelector('.design-global-compose-group'), null, '组内也隐藏合成模式菜单')
  assert.equal(globalArrange()!.disabled, false, '无需选中容器即可排布整个分组')
  const beforeGlobalArrange = structuredClone(f.persisted().nodes)
  await React.act(async () => globalArrange()!.click())
  assert.deepEqual(f.persisted().nodes.filter(node => node.groupId === group.id).map(node => [node.x, node.y]), [[30, 40], [570, 40]])
  assert.deepEqual(f.persisted().nodes.find(node => node.id === 'outside'), beforeGlobalArrange.find(node => node.id === 'outside'), '排布不影响组外容器')
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, [])
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.deepEqual(f.persisted().nodes, beforeGlobalArrange, '底部入口的排布同样支持一次撤销')
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { a: true } } }))
  assert.equal(globalArrange()!.disabled, true, '成员忙碌时底部排布按钮禁用')
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))
  await React.act(async () => navigation.onView({ x: -30, y: -40 }, .4, 'custom'))
  const sourceNotice = () => /待同步|上游文稿已修改/.test(container.querySelector('[aria-label="文本容器工具"]')?.textContent ?? '')
  await React.act(async () => f.useDesignCanvas.getState().select('s', ['a'], 'a'))
  assert.equal(sourceNotice(), false)
  const source = f.persisted().nodes.find(node => node.id === 'outside') as TextCanvasNode
  f.external({ type: 'node.update', nodeId: source.id, patch: { type: 'text', content: `${source.content}\n补充` } })
  await React.act(async () => {})
  assert.equal(sourceNotice(), false, '正常迭代不额外展示来源变化状态')
  await React.act(async () => container.querySelector('[data-canvas-node="a"]')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="保存白板"]')!.click())
  assert.match((f.persisted().nodes.find(node => node.id === 'a') as TextCanvasNode).content, /已编辑/)
  await React.act(async () => f.useDesignCanvas.getState().select('s', ['a', 'b'], 'b'))
  await menu('b')
  assert.equal(action('分组'), undefined, '组内不提供嵌套分组')
  await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  // The first blank press exits the existing node edit, matching the normal canvas interaction.
  await pointer(viewport, 'pointerdown', -1000, -1000)
  await pointer(viewport, 'pointerup', -1000, -1000)
  await pointer(viewport, 'pointerdown', -1000, -1000)
  await pointer(viewport, 'pointerup', 10000, 10000)
  assert.deepEqual(new Set(f.useDesignCanvas.getState().selected.s.nodeIds), new Set(['a', 'b']), '框选不能包含其他层级节点')

  await React.act(async () => viewport.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, clientX: 800, clientY: 600 })))
  const createImage = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="选择容器类型"] button')].find(button => button.textContent?.includes('图片容器'))!
  assert.equal(createImage.disabled, false)
  await React.act(async () => createImage.click())
  assert.equal(f.persisted().nodes.find(node => node.id === 'new')!.groupId, group.id, '组内创建的容器直接保存在当前组')
  assert.ok(container.querySelector('[data-canvas-node="new"]'))
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))

  // 组内的分镜既可以从右键菜单移出，也可以拖到面包屑上松手移出。
  const breadcrumb = () => container.querySelector<HTMLElement>('[aria-label="分组导航"]')!
  breadcrumb().getBoundingClientRect = () => ({ left: 350, top: 0, width: 240, height: 36 }) as DOMRect
  const dragToBreadcrumb = async () => {
    await React.act(async () => f.useDesignCanvas.getState().select('s', ['a'], 'a'))
    await pointer(container.querySelector('[data-canvas-node="a"]')!, 'pointerdown', 80, 120)
    await pointer(viewport, 'pointermove', 400, 18)
  }
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { b: true } } }))
  await dragToBreadcrumb()
  assert.equal(breadcrumb().classList.contains('is-group-leave-target'), false, '组内有成员忙碌时整组锁定，不接受移出')
  await pointer(viewport, 'pointerup', 400, 18)
  assert.equal(f.persisted().nodes.find(node => node.id === 'a')!.groupId, group.id)
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))

  await dragToBreadcrumb()
  assert.ok(breadcrumb().classList.contains('is-group-leave-target'))
  assert.match(breadcrumb().textContent!, /松手移出分组/)
  await pointer(viewport, 'pointerup', 400, 18)
  const left = f.persisted().nodes.find(node => node.id === 'a')!
  assert.equal(left.groupId, undefined, '拖到面包屑上松手即移出分组')
  assert.equal(globalArrange()!.disabled, true, '组内只剩一个容器时无需排布')
  assert.equal(container.querySelector('[data-canvas-node="a"]'), null, '移出后不再留在组内层级')
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, [], '移出后清空选中，避免停在不可见层级上')
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.equal(f.persisted().nodes.find(node => node.id === 'a')!.groupId, group.id)
  assert.ok(container.querySelector('[data-canvas-node="a"]'))

  await menu('a')
  await React.act(async () => action('移出分组').click())
  assert.equal(f.persisted().nodes.find(node => node.id === 'a')!.groupId, undefined)
  assert.equal(container.querySelector('[data-canvas-node="a"]'), null)
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.equal(f.persisted().nodes.find(node => node.id === 'a')!.groupId, group.id)
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { a: true } } }))
  await menu('b')
  assert.equal(action('移出分组').disabled, true, '成员忙碌时不能只移出其中一个')
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))

  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="分组导航"] button')!.click())
  assert.equal(container.querySelector<HTMLElement>('.design-canvas-world')!.style.transform, parentCamera)
  assert.equal(globalArrange(), null, '返回主画布后移除组内排布入口')
  assert.match(globalToolbar().textContent!, /合成图片/, '返回主画布后恢复合成图片')
  await menu(group.id)
  await React.act(async () => action('重命名').click())
  const input = container.querySelector<HTMLInputElement>('[aria-label="容器名称"]')!
  await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '第一幕'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => input.closest('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(f.persisted().nodes.find(node => node.id === group.id)!.title, '第一幕')

  // The card title is an in-place rename entry, sharing the context menu update.
  const cardTitle = () => container.querySelector<HTMLElement>('.design-canvas-group-title')!
  const typeInto = async (target: HTMLInputElement, value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(target, value)
    target.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(getComputedStyle(cardTitle()).pointerEvents, 'auto', '标题不能继承容器内容的 pointer-events: none')
  await pointer(cardTitle(), 'pointerdown', 160, 120)
  await pointer(cardTitle(), 'pointerup', 160, 120)
  await React.act(async () => cardTitle().click())
  const cardInput = container.querySelector<HTMLInputElement>('[aria-label="分组名称"]')!
  assert.equal(cardInput.value, '第一幕', '点击标题直接进入改名')
  assert.equal(getComputedStyle(cardInput).pointerEvents, 'auto', '改名输入框也必须能接收鼠标')
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '点击名称不会进入分组')
  await typeInto(cardInput, '第二幕')
  await React.act(async () => cardInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(f.persisted().nodes.find(node => node.id === group.id)!.title, '第一幕', 'Escape 放弃卡片改名')
  await React.act(async () => cardTitle().click())
  await typeInto(container.querySelector<HTMLInputElement>('[aria-label="分组名称"]')!, '第二幕')
  await React.act(async () => container.querySelector<HTMLInputElement>('[aria-label="分组名称"]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  assert.equal(f.persisted().nodes.find(node => node.id === group.id)!.title, '第二幕')
  await React.act(async () => cardTitle().click())
  const blurInput = container.querySelector<HTMLInputElement>('[aria-label="分组名称"]')!
  await typeInto(blurInput, '第三幕')
  await React.act(async () => blurInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })))
  assert.equal(f.persisted().nodes.find(node => node.id === group.id)!.title, '第三幕', '失焦保存卡片改名')
  // 标题是 role="button" 的焦点目标，聚焦时不能落回画布快捷键，否则 Delete 会删掉选中容器。
  const nodeCountBeforeDelete = f.persisted().nodes.length
  await React.act(async () => f.useDesignCanvas.getState().select('s', [group.id], group.id))
  cardTitle().focus()
  await React.act(async () => cardTitle().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })))
  assert.equal(f.persisted().nodes.length, nodeCountBeforeDelete, '标题聚焦时 Delete 不应删除选中容器')
  await React.act(async () => f.useDesignCanvas.setState({ processing: { s: { a: true } } }))
  assert.equal(cardTitle().getAttribute('role'), null, '成员忙碌时卡片标题不可点')
  assert.equal(container.querySelector('[aria-label="分组名称"]'), null)
  await pointer(groupElement(), 'pointerdown', 160, 120)
  await pointer(viewport, 'pointerup', 160, 120)
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '忙碌的分组单击也只选中')
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, [group.id])
  await menu(group.id)
  for (const label of ['取消分组', '删除', '创建副本']) assert.equal(action(label).disabled, true, '成员忙碌时保护整个组')
  assert.equal(action('进入分组').disabled, false)
  await React.act(async () => f.useDesignCanvas.setState({ processing: {} }))
  await menu(group.id)
  await React.act(async () => action('删除').click())
  const dialog = container.querySelector('[aria-labelledby="design-group-delete-title"]')!
  assert.match(dialog.textContent!, /2 个容器/)
  assert.equal(f.persisted().nodes.length, 4, '确认前不删除组内内容')
  await React.act(async () => [...dialog.querySelectorAll('button')].find(button => button.textContent === '取消')!.click())
  await menu(group.id)
  await React.act(async () => action('删除').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('[aria-labelledby="design-group-delete-title"] button')].find(button => button.textContent === '删除分组及内容')!.click())
  assert.deepEqual(f.persisted().nodes.map(node => node.id), ['outside'])
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.equal(container.querySelectorAll('[data-canvas-node]').length, 2)
  await menu(group.id)
  await React.act(async () => action('取消分组').click())
  assert.equal(container.querySelectorAll('[data-canvas-node]').length, 3)
  assert.equal(f.persisted().nodes.some(node => node.groupId), false)
  await React.act(async () => f.useDesignCanvas.getState().undo('s'))
  assert.equal(container.querySelectorAll('[data-canvas-node]').length, 2)
  await React.act(async () => f.useDesignCanvas.getState().select('s'))
  const beforePress = structuredClone(f.persisted())
  await pointer(groupElement(), 'pointerdown', 160, 120)
  await pointer(viewport, 'pointerup', 160, 120)
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '单击卡片正文只选中，不进入分组')
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, [group.id])
  assert.deepEqual(f.persisted(), beforePress, '单击不提交移动操作')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="进入分组：第三幕"]')!.click())
  assert.ok(container.querySelector('[aria-label="分组导航"]'), '通过进入分组按钮打开组内内容')
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 'other', cwd: '/workspace', designPath: '.monkeyai/design/canvas' })))
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '切换会话不继承组内位置')
  assert.equal(container.querySelectorAll('[data-canvas-node]').length, 2)
  await render()
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="进入分组：第三幕"]')!.click())
  await React.act(async () => f.useDesignCanvas.getState().apply('s', ungroupCanvasNodes(f.persisted().nodes, group.id)))
  assert.equal(container.querySelector('[aria-label="分组导航"]'), null, '组在另一端取消时安全返回主画布')
  assert.equal(container.querySelectorAll('[data-canvas-node]').length, 3)

  await React.act(async () => resizeCallbacks.forEach(callback => callback()))
  await React.act(async () => navigation.onView({ x: 125, y: 80 }, .75, 'custom'))
  const cameraBeforeResult = container.querySelector<HTMLElement>('.design-canvas-world')!.style.transform
  const resultGroup: GroupCanvasNode = { id: 'generated-roles', type: 'group', title: '角色图', x: 120000, y: 90000, width: 300, height: 220, zIndex: 9 }
  await React.act(async () => f.external({ type: 'node.batch', operations: [
    { type: 'node.create', node: resultGroup },
    { type: 'node.create', node: { id: 'generated-cat', type: 'image', source: 'assets/images/cat.png', groupId: resultGroup.id, x: 50000, y: 1000, width: 400, height: 300, zIndex: 10 } },
  ] }))
  assert.equal(container.querySelector<HTMLElement>('.design-canvas-world')!.style.transform, cameraBeforeResult, '异步新增结果不能抢走用户的手动视野')
  const locate = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === '定位新增结果')
  assert.ok(locate, '视野外的新增结果有明确定位入口')
  assert.match(locate!.textContent!, /角色图/, '点击前显示要进入的容器')
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) })
  const resultGeometry = structuredClone(f.persisted().nodes)
  await React.act(async () => locate!.click())
  assert.ok(container.querySelector('[aria-label="分组导航"]'), '主动定位进入目标容器')
  assert.deepEqual(f.useDesignCanvas.getState().selected.s.nodeIds, ['generated-cat'], '对准该批新结果，而不是停在主画布收纳卡')
  const result = { x: 50000, y: 1000, width: 400, height: 300 }
  const resultLeft = navigation.offset.x + result.x * navigation.scale, resultTop = navigation.offset.y + result.y * navigation.scale
  assert.ok(resultLeft >= 24 && resultTop >= 72 && resultLeft + result.width * navigation.scale <= 876 && resultTop + result.height * navigation.scale <= 604, '点击后结果完整进入实际可视区')
  assert.deepEqual(f.persisted().nodes, resultGeometry, '定位只改变镜头，不搬动原容器')
})
