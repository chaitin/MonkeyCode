import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, type CanvasDocument, type CanvasProduction, type ProductionJob, type TextCanvasNode } from '@monkeyai/protocol'
import { ensureProductionProject, productionPlanIssues, repairProductionVideoStrategy } from './production-plan.ts'

function fixture() {
  const text = (id: string, content: string): TextCanvasNode => ({ id, type: 'text', content, x: 0, y: 0, width: 280, height: 180, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 })
  const timing = { events: [{ kind: 'action' as const, startMs: 0, endMs: 2000, description: '猫观察蓝碗后停稳', basis: '文本估计，完整观察与反应' }] }
  const state = { cat: '白猫在蓝碗旁，视线落在蓝碗' }
  const shots: ProductionJob[] = [1, 2].map(index => ({ id: `shot-${index}`, nodeId: `shot-node-${index}`, kind: 'storyboard', status: 'completed', title: `镜头${index}`, order: index, durationMs: 2000, dependsOn: [], timing, timingReview: { content: `镜头${index}\n时长：2秒`, durationMs: 2000, timing, passed: true, notes: '完整动作并留足可剪点' } }))
  const frames: ProductionJob[] = [1, 2].flatMap(index => [
    { id: `frame-${index}`, nodeId: `frame-node-${index}`, kind: 'image', status: 'pending', title: `首帧${index}`, imageRole: 'keyframe', dependsOn: index === 2 ? ['frame-1'] : [], approved: true, media: { kind: 'image', model: 'image', prompt: '当前机位的冻结首帧', parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 }, ...(index === 2 ? { reference: { jobId: 'frame-1' } } : {}) } },
    { id: `end-${index}`, nodeId: `end-node-${index}`, kind: 'image', status: 'pending', title: `计划尾帧${index}`, imageRole: 'keyframe', dependsOn: [`frame-${index}`], approved: true, media: { kind: 'image', model: 'image', prompt: '旧计划的结束画面', parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 }, reference: { jobId: `frame-${index}` } } },
  ])
  const videos: ProductionJob[] = [1, 2].map(index => ({ id: `video-${index}`, nodeId: `video-node-${index}`, kind: 'video', status: 'pending', title: `视频${index}`, dependsOn: [`shot-${index}`, `frame-${index}`, `end-${index}`, ...(index === 2 ? ['video-1'] : [])], approved: true, members: [{ shotId: `shot-${index}`, sourceStartMs: 0, sourceEndMs: 2000 }], continuity: { sceneId: 'kitchen', ...(index === 2 ? { previousVideoJobId: 'video-1' } : {}), boundary: index === 1 ? 'opening' : 'action', startState: state, endState: state, transitionIn: '延续观察动作', transitionOut: '视线落定在蓝碗' }, media: { kind: 'video', model: 'video', mode: 'first_last_to_video', prompt: '猫观察蓝碗后停稳。', references: [{ role: 'first_frame', jobId: `frame-${index}` }, { role: 'last_frame', jobId: `end-${index}` }], parameters: { duration_seconds: 4, aspect_ratio: '4:3', resolution: '720p' } } }))
  const nodes = [text('script', '猫咪观察蓝碗'), ...shots.map(job => text(job.nodeId, `镜头${job.order}\n时长：2秒`))]
  const document: CanvasDocument = { schemaVersion: 1, id: 'canvas', title: '续拍', nodes, createdAt: 1, updatedAt: 1 }
  const production: CanvasProduction = parseProduction({ version: 1, revision: 4, stage: 'film', sealed: true, targetDurationMs: 4000, scriptSnapshot: nodes[0]!.content, storyboardSnapshots: nodes.slice(1).map(node => ({ nodeId: node.id, content: node.content })), videoSettings: { modelId: 'video', mode: 'image_to_video', aspectRatio: '4:3', resolution: '720p' }, jobs: [{ id: 'script', nodeId: 'script', kind: 'script', status: 'completed', title: '剧本', dependsOn: [] }, ...shots, ...frames, ...videos, { id: 'assembly', nodeId: 'user-project-node', kind: 'project', title: '用户改名的成片', status: 'pending', dependsOn: ['video-1', 'video-2'] }] })
  return { production, document }
}
const job = (p: CanvasProduction, id: string) => p.jobs.find(job => job.id === id)!

test('native strategy repair preserves assembly and shot mapping while relaying the real previous tail', () => {
  const f = fixture(), before = structuredClone(f), project = structuredClone(job(f.production, 'assembly'))
  const repaired = repairProductionVideoStrategy(f.production, f.document)
  assert.deepEqual(f, before, '计划纯函数不改输入、节点或文件')
  assert.deepEqual(repaired.issues, [])
  assert.equal(repaired.production.sealed, true)
  assert.deepEqual(job(repaired.production, 'assembly'), project)
  const second = job(repaired.production, 'video-2')
  assert.deepEqual(second.media?.kind === 'video' && second.media.references, [{ role: 'first_frame', tailOfJobId: 'video-1' }])
  assert.deepEqual(second.members, job(f.production, 'video-2').members)
  assert.deepEqual(second.continuity, job(f.production, 'video-2').continuity)
  assert.equal(second.approved, undefined, '只撤回已改变输入的授权，不偷偷生成')
  assert.ok(!repaired.production.jobs.some(job => ['end-1', 'end-2', 'frame-2'].includes(job.id)))
  assert.equal(job(repaired.production, 'frame-1').approved, true, '未改变首帧不重复索取授权')
  assert.deepEqual(repairProductionVideoStrategy(repaired.production, f.document).production, repaired.production, '重复恢复不改ID、不追加任务')
})

test('assembly metadata is completed deterministically but missing video content is never invented', () => {
  const f = fixture()
  f.production.jobs = f.production.jobs.filter(job => job.kind !== 'project')
  assert.ok(productionPlanIssues(f.production).some(issue => issue.field === 'jobs.project'))
  const repaired = repairProductionVideoStrategy(f.production, f.document)
  const project = repaired.production.jobs.find(job => job.kind === 'project')!
  assert.equal(repaired.production.sealed, true)
  assert.deepEqual(project.dependsOn, ['video-1', 'video-2'])
  assert.equal(ensureProductionProject(repaired.production, f.document), project.id)
  assert.equal(repaired.production.jobs.filter(job => job.kind === 'project').length, 1)
  f.production.jobs = f.production.jobs.filter(job => job.kind !== 'video')
  const incomplete = repairProductionVideoStrategy(f.production, f.document)
  assert.equal(incomplete.production.sealed, false)
  assert.equal(incomplete.production.jobs.filter(job => job.kind === 'video').length, 0)
  assert.ok(incomplete.issues.some(issue => issue.field === 'jobs.video' && issue.missing_ids?.includes('shot-1')))
})

test('plan diagnostics distinguish project, media and exact shot coverage instead of guessing from one error', () => {
  const f = fixture()
  f.production.jobs = f.production.jobs.filter(job => job.kind !== 'project')
  delete job(f.production, 'video-1').media
  job(f.production, 'video-2').members = []
  const issues = productionPlanIssues(f.production)
  assert.ok(issues.some(issue => issue.code === 'production_plan_incomplete' && issue.field === 'jobs.project'))
  assert.ok(issues.some(issue => issue.code === 'production_plan_incomplete' && issue.field === 'media' && issue.jobId === 'video-1'))
  assert.ok(issues.some(issue => issue.field === 'members' && issue.missing_ids?.includes('shot-2')))
})

test('paid and protected tasks are never rewritten or removed to force sealing', () => {
  const f = fixture(), first = job(f.production, 'video-1')
  first.status = 'running'
  first.submitted = { kind: 'video', nodeId: first.nodeId, model: 'video', mode: 'first_last_to_video', prompt: '原接单正文', parameters: { duration_seconds: 4 }, references: [] }
  const original = structuredClone(first)
  const protectedImage = structuredClone(job(f.production, 'end-2'))
  const repaired = repairProductionVideoStrategy(f.production, f.document, new Set([protectedImage.nodeId]))
  assert.deepEqual(job(repaired.production, first.id), original)
  assert.deepEqual(job(repaired.production, protectedImage.id), protectedImage)
  assert.deepEqual(job(repaired.production, 'end-1'), job(f.production, 'end-1'))
  const protectedVideo = repairProductionVideoStrategy(f.production, f.document, new Set(['video-node-2']))
  assert.deepEqual(job(protectedVideo.production, 'video-2'), job(f.production, 'video-2'))
  assert.equal(protectedVideo.production.sealed, false)
  assert.ok(protectedVideo.issues.some(issue => issue.code === 'production_video_mode_mismatch'))
})

test('camera changes derive a new keyframe from the actual tail, while scene changes keep their own first frame', () => {
  const f = fixture(), second = job(f.production, 'video-2')
  second.continuity!.boundary = 'cut'
  const reframed = repairProductionVideoStrategy(f.production, f.document)
  const frame = job(reframed.production, 'frame-2').media, video = job(reframed.production, 'video-2').media
  assert.ok(frame?.kind === 'image' && video?.kind === 'video')
  assert.deepEqual(frame.reference, { tailOfJobId: 'video-1' })
  assert.equal(job(reframed.production, 'frame-2').approved, undefined)
  assert.deepEqual(video.references, [{ role: 'first_frame', jobId: 'frame-2' }])
  second.continuity!.boundary = 'scene_change'; second.continuity!.sceneId = 'yard'
  const changed = repairProductionVideoStrategy(f.production, f.document)
  assert.deepEqual(job(changed.production, 'frame-2'), job(f.production, 'frame-2'))
  assert.ok(!changed.issues.some(issue => issue.code === 'production_tail_scene_change'))
})
