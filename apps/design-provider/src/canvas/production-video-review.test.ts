import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, productionVideoInput, productionTailCaptureMs, productionVideoDecision, productionVideoTail, productionExecution, productionContinuityIssues, productionMediaPrompt, type CanvasDocument, type CanvasProduction, type TextCanvasNode } from '@monkeyai/protocol'

function fixture() {
  const production: CanvasProduction = { version: 1, revision: 0, stage: 'film', sealed: true, targetDurationMs: 4000, jobs: [
    { id: 'script', kind: 'script', title: '剧本', nodeId: 'script', status: 'completed', dependsOn: [] },
    { id: 'shot1', kind: 'storyboard', title: '01', nodeId: 'shot1', status: 'completed', durationMs: 2000, order: 1, dependsOn: [] },
    { id: 'shot2', kind: 'storyboard', title: '02', nodeId: 'shot2', status: 'completed', durationMs: 2000, order: 2, dependsOn: [] },
    { id: 'frame1', kind: 'image', imageRole: 'keyframe', title: '首帧', nodeId: 'frame1', status: 'completed', reviewedSource: 'assets/images/start.png', dependsOn: [] },
    { id: 'v1', kind: 'video', title: '视频1', nodeId: 'v1', status: 'completed', dependsOn: ['frame1'], members: [{ shotId: 'shot1', sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'v', prompt: '猫转头', mode: 'image_to_video', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: 'frame1' }] }, continuity: { sceneId: 'room', boundary: 'opening', startState: { cat: '猫坐着' }, endState: { cat: '猫看碗' }, transitionIn: '猫坐着开始', transitionOut: '猫看碗后停稳' } },
    { id: 'v2', kind: 'video', title: '视频2', nodeId: 'v2', status: 'pending', approved: true, dependsOn: ['v1'], members: [{ shotId: 'shot2', sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'v', prompt: '猫伸爪', mode: 'image_to_video', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', tailOfJobId: 'v1' }] }, continuity: { sceneId: 'room', previousVideoJobId: 'v1', boundary: 'action', startState: { cat: '猫看碗' }, endState: { cat: '猫伸爪后收回' }, transitionIn: '从看碗状态继续', transitionOut: '爪收回后切出' } },
  ] }
  const root = { id: 'root', type: 'text', content: '猫的故事', production } as TextCanvasNode
  const document: CanvasDocument = { id: 'c', schemaVersion: 1, title: '测试', createdAt: 1, updatedAt: 1, nodes: [root, { id: 'v1', type: 'video', source: 'assets/videos/actual.mp4', durationMs: 4000, x: 0, y: 0, width: 400, height: 300, zIndex: 0 }, { id: 'frame1', type: 'image', source: 'assets/images/start.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 }] }
  return { production, root, document, first: production.jobs.find(job => job.id === 'v1')!, second: production.jobs.find(job => job.id === 'v2')! }
}

test('actual cut tail uses final storyboard order, not file duration or maximum source time', () => {
  const f = fixture()
  f.first.members = [{ shotId: 'shot2', sourceStartMs: 0, sourceEndMs: 2000 }, { shotId: 'shot1', sourceStartMs: 2000, sourceEndMs: 4000 }]
  const input = productionVideoInput(f.production, f.first, f.document.nodes)!
  assert.equal(input.cutMs, 2000)
  assert.equal(productionTailCaptureMs(input), 1999)
  assert.match(productionMediaPrompt(f.production, f.first), /实际剪辑出点：素材第2秒/)
})

test('completed video is not accepted without an actual source-bound tail and blocks the next video', () => {
  const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
  assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), undefined)
  assert.deepEqual(productionExecution(f.root, f.document).review_video_job_ids, ['v1'])
  assert.equal(productionExecution(f.root, f.document).active_video_job_id, 'v1')
  assert.deepEqual(productionExecution(f.root, f.document).run_job_ids, [])
  f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
  assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), undefined)
  f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 })
  assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), 'accepted')
  assert.equal(productionVideoTail(f.production, 'v1', f.document.nodes)?.id, 'tail')
  assert.deepEqual(productionContinuityIssues(f.production, f.document.nodes), [])
  assert.equal(productionExecution(f.root, f.document).active_video_job_id, 'v2')
})

test('a direct actual-tail node reference is trusted only while its source-bound review is still valid', () => {
  const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
  f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
  f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 })
  if (f.second.media?.kind !== 'video') throw new Error('fixture')
  f.second.media.references = [{ role: 'first_frame', nodeId: 'tail' }]
  assert.deepEqual(productionContinuityIssues(f.production, f.document.nodes), [])
  const original = productionMediaPrompt(f.production, f.second)
  assert.match(original, /前段交出：猫看碗后停稳/)
  assert.match(original, /前段已完成的动作和对白不在本段重演/)
  f.first.videoReview.decision = 'rejected'
  assert.ok(productionContinuityIssues(f.production, f.document.nodes).some(issue => issue.code === 'production_actual_tail_required'))
  assert.equal(productionMediaPrompt(f.production, f.second), original, '验收状态变化不偷偷改变已批准符号请求的正文')
  f.first.videoReview.decision = 'accepted'
  const tail = f.document.nodes.find(node => node.id === 'tail')!
  if (tail.type !== 'image') throw new Error('fixture')
  tail.source = 'assets/images/replaced.png'
  assert.ok(productionContinuityIssues(f.production, f.document.nodes).some(issue => issue.code === 'production_actual_tail_required'), '真实尾帧文件被替换时不能继续信任旧验收')
})

test('trim edits, member edits, source replacement and tail replacement invalidate prior video acceptance', () => {
  for (const change of ['trim', 'members', 'source', 'tail']) {
    const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
    f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
    f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 })
    const video = f.document.nodes.find(node => node.id === 'v1')!
    if (change === 'trim' && video.type === 'video') video.trimEndMs = 3000
    if (change === 'members') f.first.members![0]!.sourceEndMs = 1900
    if (change === 'source' && video.type === 'video') video.source = 'assets/videos/replaced.mp4'
    if (change === 'tail') (f.document.nodes.at(-1) as any).source = 'assets/images/replaced.png'
    assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), undefined, change)
  }
})

test('multi-image fallback marks one primary image and compiles its position into the actual video request', () => {
  const f = fixture()
  f.second.media = { kind: 'video', model: 'v', prompt: '猫伸爪', mode: 'reference_image_to_video', parameters: { duration_seconds: 4 }, references: [{ role: 'reference_image', nodeId: 'character' }, { role: 'reference_image', primary: true, tailOfJobId: 'v1' }, { role: 'reference_image', nodeId: 'scene' }] }
  f.document.nodes.push(...['character', 'scene'].map(id => ({ id, type: 'image' as const, source: `assets/images/${id}.png`, x: 0, y: 0, width: 100, height: 100, zIndex: 0 })))
  assert.deepEqual(productionContinuityIssues(f.production, f.document.nodes), [])
  assert.match(productionMediaPrompt(f.production, f.second), /以第2张图片为主要起始画面/)
  assert.match(productionMediaPrompt(f.production, f.second), /不是严格首尾帧控制/)
  f.second.media.references[0]!.primary = true
  assert.ok(productionContinuityIssues(f.production, f.document.nodes).some(issue => issue.code === 'production_first_frame_required'))
})

test('future first frames cannot be smuggled into the current video through dependsOn', () => {
  const f = fixture()
  f.first.status = 'pending'; f.first.approved = true
  f.production.jobs.push({ id: 'future-frame', kind: 'image', imageRole: 'keyframe', title: '未来首帧', nodeId: 'future-frame', status: 'pending', dependsOn: [], media: { kind: 'image', model: 'i', prompt: '后镜', parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 }, reference: { jobId: 'frame1' } } })
  if (f.second.media?.kind !== 'video') throw new Error('fixture')
  f.second.media.references = [{ role: 'first_frame', jobId: 'future-frame' }]
  f.first.dependsOn.push('future-frame')
  assert.ok(productionContinuityIssues(f.production, f.document.nodes).some(issue => issue.jobId === 'v1' && issue.code === 'production_future_frame_dependency'))
})

test('already generated future images are preserved but not reviewed until their own video becomes current', () => {
  const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
  f.production.jobs.push({ id: 'future-frame', kind: 'image', imageRole: 'keyframe', title: '已有后镜首帧', nodeId: 'future-frame', status: 'completed', dependsOn: [] })
  f.document.nodes.push({ id: 'future-frame', type: 'image', source: 'assets/images/existing.png', x: 0, y: 0, width: 100, height: 100, zIndex: 0 })
  if (f.second.media?.kind !== 'video') throw new Error('fixture')
  f.second.media.references = [{ role: 'first_frame', jobId: 'future-frame' }]
  assert.deepEqual(productionExecution(f.root, f.document).review_image_job_ids, [])
  f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
  f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 100, height: 100, zIndex: 0 })
  assert.deepEqual(productionExecution(f.root, f.document).review_image_job_ids, ['future-frame'])
  assert.ok(f.document.nodes.some(node => node.id === 'future-frame'), '不能因改成逐段生产而删除已有图片')
})

test('tail references persist as symbolic approved inputs, and ambiguous references are rejected', () => {
  const f = fixture()
  assert.equal(parseProduction(f.production).jobs.find(job => job.id === 'v2')!.media?.kind, 'video')
  if (f.second.media?.kind !== 'video') throw new Error('fixture')
  f.second.media.references[0]!.nodeId = 'also-a-node'
  assert.throws(() => parseProduction(f.production), /invalid_canvas_production/)
})
