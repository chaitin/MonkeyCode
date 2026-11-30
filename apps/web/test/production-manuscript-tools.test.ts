/**
 * [INPUT]: 读取文稿角色、来源快照、分镜与视频任务。
 * [OUTPUT]: 验证可见动作、制作提示和原请求恢复。
 * [POS]: 制作流程的纯规则回归，根据稳定动作词条核对角色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { isProductionRecord, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
import { canvasScopeNodes, canvasSelectedContentNodes } from '../src/features/design-canvas/canvas-groups.ts'
import { productionManuscriptAction, productionPrompt, productionSegmentPrompt, productionVideoPlanPrompt } from '../src/features/design-canvas/production-workflow.ts'

const text = (id: string, role: TextCanvasNode['textRole'] = 'note'): TextCanvasNode => ({ id, type: 'text', textRole: role, content: '创作正文', x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 })
const root: TextCanvasNode = { ...text('operation'), production: { version: 2, id: 'operation', kind: 'storyboard', revision: 3, source: { nodeId: 'idea', content: '故事想法' }, sealed: false, jobs: [
  { id: 'script', nodeId: 'script', title: '剧本', kind: 'script', status: 'completed', adoptedContent: '创作正文', dependsOn: [] },
  { id: 'assets', nodeId: 'assets', title: '视觉设定', kind: 'assets', status: 'completed', dependsOn: ['script'] },
  { id: 'shot', nodeId: 'shot', title: '分镜一', kind: 'storyboard', status: 'completed', dependsOn: ['assets'], durationMs: 2000 },
] } }
const document: CanvasDocument = { id: 'canvas', title: '创作', schemaVersion: 1, createdAt: 1, updatedAt: 1, nodes: [text('idea'), root, text('script', 'script'), text('assets', 'assets'), text('shot', 'storyboard')] }

test('video-plan prompt carries the clicked group job through every read despite an older pending plan', () => {
  const current = structuredClone(root)
  current.production!.jobs.push(
    { id: 'plan-a', nodeId: 'plan-a-output', title: 'A 组方案', kind: 'plan', status: 'pending', dependsOn: ['shot'], storyboardGroupId: 'group-a' },
    { id: 'plan-b', nodeId: 'plan-b-output', title: 'B 组方案', kind: 'plan', status: 'pending', dependsOn: ['shot'], storyboardGroupId: 'group-b' },
  )
  const prompt = productionVideoPlanPrompt(current, 'group-b')
  assert.match(prompt, /root_id="operation"/)
  assert.match(prompt, /group_id="group-b"/)
  assert.match(prompt, /job_id="plan-b"/)
  assert.match(prompt, /read,root_id,job_id/)
  assert.match(prompt, /每次read均保留本次job_id/)
  assert.doesNotMatch(prompt, /plan-a|group-a/)
})

test('generic manuscript keeps the full script-to-storyboard creative entry', () => {
  assert.deepEqual(productionManuscriptAction(document.nodes[0] as TextCanvasNode), 'whiteboard.generateScript')
})
test('workflow script and visual-setting manuscripts keep role-specific labels without resuming a saved operation', () => {
  for (const [id, label] of [['script', 'whiteboard.generateVisuals'], ['assets', 'whiteboard.generateStoryboard'], ['operation', 'whiteboard.generateScript']]) {
    const action = productionManuscriptAction(document.nodes.find(node => node.id === id) as TextCanvasNode)
    assert.equal(action, label)
  }
})
test('an edited script creates from its new content rather than an old adopted snapshot', () => {
  const changed = { ...text('script', 'script'), content: '用户修改后的新剧本' }
  const action = productionManuscriptAction(changed)
  assert.equal(action, 'whiteboard.generateVisuals')
})

test('an individual storyboard has no creation entry', () => {
  assert.equal(productionManuscriptAction(text('shot', 'storyboard')), undefined)
})
test('group video plans have no creation entry even after renaming or editing', () => {
  const current = structuredClone(document)
  const plan = { ...text('video-plan'), title: '用户改名后的文稿', content: '用户修改后的方案' }
  const operation = current.nodes.find(node => node.id === root.id) as TextCanvasNode
  operation.production!.jobs.push({ id: 'plan', nodeId: plan.id, title: '视频制作方案', kind: 'plan', status: 'completed', dependsOn: ['shot'], storyboardGroupId: 'group' })
  current.nodes.push(plan)
  assert.equal(productionManuscriptAction(plan, current), undefined)
  assert.deepEqual(productionManuscriptAction({ ...plan, id: 'ordinary-note' }, current), 'whiteboard.generateScript')
  delete operation.production!.jobs.at(-1)!.storyboardGroupId
  assert.deepEqual(productionManuscriptAction(plan, current), 'whiteboard.generateScript')
})

test('an independent script can create downstream content without being forced back through script writing', () => {
  assert.deepEqual(productionManuscriptAction(text('independent', 'script')), 'whiteboard.generateVisuals')
})
test('source manuscripts never turn a saved operation into a resume entry', () => {
  const idea = { ...text('idea'), content: root.production!.source.content }
  const internal = { ...structuredClone(root), sourceNodeId: idea.id }
  const current = { ...document, nodes: [idea, internal] }
  assert.deepEqual(productionManuscriptAction(idea), 'whiteboard.generateScript')
  const changed = { ...idea, content: '改写后的全新想法' }
  assert.deepEqual(productionManuscriptAction(changed), 'whiteboard.generateScript')
  assert.equal(current.nodes.some(node => node.id === internal.id), true)
})

test('both new and previously saved operation records are absent from canvas scopes and content selections', () => {
  const source = text('idea'), script = text('script', 'script')
  for (const kind of ['storyboard', 'video'] as const) {
    const internal = { ...structuredClone(root), sourceNodeId: source.id, hidden: false, production: { ...structuredClone(root.production!), kind } }
    const nodes = [source, internal, script]
    assert.equal(isProductionRecord(internal), true)
    assert.deepEqual(canvasScopeNodes(nodes), [source, script])
    assert.deepEqual(canvasSelectedContentNodes(nodes, [internal.id, script.id]), [script])
    assert.equal(isProductionRecord({ ...internal, production: undefined }), false, '普通来源文稿不是内部任务')
  }
})

test('existing video recovery only queries the original request without generating', () => {
  const root = text('operation')
  const prompt = productionSegmentPrompt(root, 'video-02')
  assert.match(prompt, /root_id="operation"/)
  assert.match(prompt, /job_id="video-02"/)
  assert.match(prompt, /recovery.submitted_tasks.*resume_task查询原请求/)
  assert.match(prompt, /不POST新请求/)
  assert.match(prompt, /最多查询一次/)
  assert.doesNotMatch(prompt, /prepare_confirmation|prepare_revision|点击.*确认此片段/)
})

test('creative prompt restores script and visual-setting steps without restoring global stage transitions', () => {
  const prompt = productionPrompt(root)
  assert.match(prompt, /创作独立完整剧本/)
  assert.match(prompt, /视觉设定和可编辑的逐镜分镜组/)
  assert.match(prompt, /已有来源剧本直接复用/)
  assert.match(prompt, /root_id="operation"/)
  assert.match(prompt, /本次只生成到分镜为止，不进入视频制作/)
  assert.doesNotMatch(prompt, /创作正文|故事想法/)
})
