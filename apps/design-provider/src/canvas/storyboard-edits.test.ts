import assert from 'node:assert/strict'
import test from 'node:test'
import { productionTimingState, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
import { applyCanvasOperation } from './store.ts'

const text = (id: string, content: string, extra: Partial<TextCanvasNode> = {}): TextCanvasNode => ({ id, type: 'text', content, x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0, ...extra })
function fixture(): CanvasDocument {
  const shots = [1, 2, 3].map(index => text(`shot-${index}`, '时长：20 秒\n猫看向窗外。', { textRole: 'storyboard', groupId: 'boards' }))
  const jobs = shots.map((node, index) => {
    const timing = { events: [{ kind: 'action' as const, startMs: 0, endMs: 20000, description: '猫看向窗外', basis: '完整动作与观察预算' }] }
    return { id: node.id, kind: 'storyboard' as const, title: `分镜 ${index + 1}`, nodeId: node.id, order: index + 1, durationMs: 20000, status: 'completed' as const, dependsOn: index ? [`shot-${index}`] : ['script'], timing, timingReview: { content: node.content, durationMs: 20000, timing, passed: true, notes: '独立复核完整表演' } }
  })
  const root = text('root', '原始剧本', { production: { version: 2, id: 'root', kind: 'storyboard', revision: 5, sealed: true, source: { nodeId: 'script', content: '原始剧本' }, targetDurationMs: 60000, jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: 'script', status: 'completed', dependsOn: [], inputContent: '原始剧本' }, ...jobs] } })
  const video = text('video-operation', '原始剧本', { production: { version: 2, id: 'video-operation', kind: 'video', revision: 9, sealed: false, source: { nodeId: 'root', content: root.content }, jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: 'script', status: 'completed', dependsOn: [], inputContent: '原始剧本' }, { ...jobs[0]!, inputContent: shots[0]!.content }] } })
  return { schemaVersion: 1, id: 'canvas', title: '分镜', createdAt: 1, updatedAt: 1, nodes: [text('script', '原始剧本'), root, { id: 'boards', type: 'group', title: '分镜组', x: 0, y: 400, width: 300, height: 220, zIndex: 1 }, ...shots, video] }
}
const production = (doc: CanvasDocument) => (doc.nodes.find(node => node.id === 'root') as TextCanvasNode).production!

test('deleting a storyboard removes its ledger entry, dependencies and counted duration without changing video snapshots', () => {
  const before = fixture()
  const after = applyCanvasOperation(before, { type: 'node.delete', nodeId: 'shot-2' })
  const result = production(after)
  assert.deepEqual(result.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order]), [['shot-1', 1], ['shot-3', 2]])
  assert.deepEqual(result.jobs.find(job => job.id === 'shot-3')!.dependsOn, [])
  assert.equal(productionTimingState(result, after.nodes).shotsDurationMs, 40000)
  assert.equal(result.targetDurationMs, 60000, '用户目标不能被合计反推覆盖')
  assert.equal(result.revision, 6)
  assert.equal(result.sealed, false)
  assert.deepEqual(after.nodes.find(node => node.id === 'video-operation'), before.nodes.find(node => node.id === 'video-operation'))
  assert.equal(production(before).jobs.length, 4, '输入文档不可被原地修改')
})

test('editing and merging a shot in one batch synchronizes the ledger once and invalidates the review', () => {
  const before = fixture()
  const after = applyCanvasOperation(before, { type: 'node.batch', operations: [{ type: 'node.update', nodeId: 'shot-1', patch: { type: 'text', content: '时长：30 秒\n猫走向窗边并观察窗外。' } }, { type: 'node.delete', nodeId: 'shot-2' }] })
  const result = production(after), shot = result.jobs.find(job => job.id === 'shot-1')!
  assert.equal(shot.durationMs, 30000)
  assert.equal(shot.timingReview, undefined)
  assert.equal(result.revision, 6, '一个原子编辑只增加一次制作版本')
  assert.equal(productionTimingState(result, after.nodes).shotsDurationMs, 50000)
  assert.deepEqual(after.nodes.find(node => node.id === 'video-operation'), before.nodes.find(node => node.id === 'video-operation'))
})

test('deleting the whole storyboard group clears all live shots but keeps input snapshots', () => {
  const before = fixture(), after = applyCanvasOperation(before, { type: 'node.delete', nodeId: 'boards' })
  assert.equal(production(after).jobs.filter(job => job.kind === 'storyboard').length, 0)
  assert.equal(productionTimingState(production(after), after.nodes).shotsDurationMs, 0)
  assert.deepEqual(after.nodes.find(node => node.id === 'video-operation'), before.nodes.find(node => node.id === 'video-operation'))
})

test('an explicit production transaction is not reconciled a second time', () => {
  const before = fixture(), next = structuredClone(production(before))
  next.jobs = next.jobs.filter(job => job.id !== 'shot-3'); next.revision++
  const after = applyCanvasOperation(before, { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: 'shot-3' }, { type: 'node.update', nodeId: 'root', patch: { type: 'text', production: next } }] })
  assert.deepEqual(production(after), next)
})
