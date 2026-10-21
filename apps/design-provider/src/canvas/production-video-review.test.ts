import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, productionOriginalFirstFrame, productionVideoInput, productionTailCaptureMs, productionVideoDecision, productionVideoTail, productionExecution, productionContinuityIssues, productionMediaPrompt, type CanvasDocument, type CanvasProduction, type TextCanvasNode } from '@monkeyai/protocol'

function fixture() {
  const production: CanvasProduction = { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'video', sealed: true, targetDurationMs: 4000, jobs: [
    { inputContent: 'source', id: 'script', kind: 'script', title: '剧本', nodeId: 'script', status: 'completed', dependsOn: [] },
    { inputContent: '时长：2 秒\n猫转头', id: 'shot1', kind: 'storyboard', title: '01', nodeId: 'shot1', status: 'completed', durationMs: 2000, order: 1, dependsOn: [] },
    { inputContent: '时长：2 秒\n猫伸爪', id: 'shot2', kind: 'storyboard', title: '02', nodeId: 'shot2', status: 'completed', durationMs: 2000, order: 2, dependsOn: [] },
    { id: 'frame1', kind: 'image', imageRole: 'keyframe', title: '首帧', nodeId: 'frame1', status: 'completed', reviewedSource: 'assets/images/start.png', dependsOn: [] },
    { id: 'v1', kind: 'video', title: '视频1', nodeId: 'v1', status: 'completed', dependsOn: ['frame1'], members: [{ shotId: 'shot1', sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'v', prompt: '猫转头', mode: 'image_to_video', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: 'frame1' }] }, continuity: { sceneId: 'room', boundary: 'opening', startState: { cat: '猫坐着' }, endState: { cat: '猫看碗' }, transitionIn: '猫坐着开始', transitionOut: '猫看碗后停稳' } },
    { id: 'v2', kind: 'video', title: '视频2', nodeId: 'v2', status: 'pending', approved: true, dependsOn: ['v1'], members: [{ shotId: 'shot2', sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'v', prompt: '猫伸爪', mode: 'image_to_video', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', tailOfJobId: 'v1' }] }, continuity: { sceneId: 'room', previousVideoJobId: 'v1', boundary: 'action', startState: { cat: '猫看碗' }, endState: { cat: '猫伸爪后收回' }, transitionIn: '从看碗状态继续', transitionOut: '爪收回后切出' } },
  ] }
  const root = { id: 'root', type: 'text', content: '猫的故事', production } as TextCanvasNode
  const document: CanvasDocument = { id: 'c', schemaVersion: 1, title: '测试', createdAt: 1, updatedAt: 1, nodes: [root, { id: 'v1', type: 'video', source: 'assets/videos/actual.mp4', durationMs: 4000, x: 0, y: 0, width: 400, height: 300, zIndex: 0 }, { id: 'frame1', type: 'image', source: 'assets/images/start.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 }] }
  return { production, root, document, first: production.jobs.find(job => job.id === 'v1')!, second: production.jobs.find(job => job.id === 'v2')! }
}

test('original multi-image first frame follows the submitted primary image, not image order or changed nodes', () => {
  const f = fixture(), frame = f.document.nodes.find(node => node.id === 'frame1')!
  if (f.first.media?.kind !== 'video' || frame.type !== 'image') throw new Error('fixture')
  f.document.nodes.push({ ...frame, id: 'style', source: 'assets/images/style.png' })
  f.first.media.mode = 'reference_image_to_video'
  f.first.media.references = [{ role: 'reference_image', nodeId: 'style' }, { role: 'reference_image', jobId: 'frame1', primary: true }]
  f.first.submitted = { nodeId: f.first.nodeId, kind: 'video', model: 'v', mode: 'reference_image_to_video', prompt: '原请求', parameters: { duration_seconds: 4 }, references: [{ role: 'reference_image', source_path: '.monkeyai/design/c/assets/images/style.png' }, { role: 'reference_image', source_path: '.monkeyai/design/c/assets/images/start.png' }] }
  f.first.referenceSources = { style: 'assets/images/style.png', frame1: 'assets/images/start.png' }
  assert.equal(productionOriginalFirstFrame(f.production, f.first, f.document)?.id, 'frame1')
  f.document.nodes.push({ ...frame, id: 'original-copy' })
  frame.source = 'assets/images/replaced.png'
  assert.equal(productionOriginalFirstFrame(f.production, f.first, f.document)?.id, 'original-copy', '相同原文件的真实副本可用，不采用同节点后来替换的新图')
  f.document.nodes = f.document.nodes.filter(node => node.id !== 'original-copy')
  assert.equal(productionOriginalFirstFrame(f.production, f.first, f.document), undefined, '原文件不可用时拒绝，不回退到其他参考图')
})

test('an unsubmitted original frame may resolve the planned tail but submitted text video has no original image', () => {
  const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
  f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
  f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 })
  assert.equal(productionOriginalFirstFrame(f.production, f.second, f.document)?.id, 'tail')
  f.second.referenceSources = { tail: 'assets/images/tail.png' }
  f.first.videoReview.tailFrame = { nodeId: 'new-tail', source: 'assets/images/new-tail.png', captureMs: 1999 }
  f.document.nodes.push({ id: 'new-tail', type: 'image', source: 'assets/images/new-tail.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 })
  assert.equal(productionOriginalFirstFrame(f.production, f.second, f.document)?.id, 'tail', '未提交但已有授权的原参考也保持referenceSources绑定')
  f.second.submitted = { nodeId: f.second.nodeId, kind: 'video', model: 'v', mode: 'text_to_video', prompt: '没有图像输入的原请求', parameters: { duration_seconds: 4 }, references: [] }
  assert.equal(productionOriginalFirstFrame(f.production, f.second, f.document), undefined)
})

test('actual cut tail uses final storyboard order, not file duration or maximum source time', () => {
  const f = fixture()
  f.first.members = [{ shotId: 'shot2', sourceStartMs: 0, sourceEndMs: 2000 }, { shotId: 'shot1', sourceStartMs: 2000, sourceEndMs: 4000 }]
  const input = productionVideoInput(f.production, f.first, f.document.nodes)!
  assert.equal(input.cutMs, 2000)
  assert.equal(productionTailCaptureMs(input), 1999)
  assert.match(productionMediaPrompt(f.production, f.first), /实际剪辑出点：素材第2秒/)
})

test('source-bound video adoption does not automatically select another segment', () => {
  const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
  f.production.selectedVideoJobId = 'v1'
  assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), undefined)
  assert.equal('review_video_job_ids' in productionExecution(f.root, f.document), false)
  assert.equal(productionExecution(f.root, f.document).active_video_job_id, 'v1')
  assert.deepEqual(productionExecution(f.root, f.document).run_job_ids, [])
  f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
  assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), undefined)
  f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0 })
  assert.equal(productionVideoDecision(f.production, f.first, f.document.nodes), 'accepted')
  assert.equal(productionVideoTail(f.production, 'v1', f.document.nodes)?.id, 'tail')
  assert.deepEqual(productionContinuityIssues(f.production, f.document.nodes), [])
  assert.equal(productionExecution(f.root, f.document).active_video_job_id, 'v1')
  assert.equal('next_video_job_id' in productionExecution(f.root, f.document), false)
  assert.deepEqual(productionExecution(f.root, f.document).run_job_ids, [])
  f.production.selectedVideoJobId = 'v2'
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

test('existing images are reviewed only for the user-selected segment', () => {
  const f = fixture(), input = productionVideoInput(f.production, f.first, f.document.nodes)!
  f.production.selectedVideoJobId = 'v1'
  f.production.jobs.push({ id: 'future-frame', kind: 'image', imageRole: 'keyframe', title: '已有后镜首帧', nodeId: 'future-frame', status: 'completed', dependsOn: [] })
  f.document.nodes.push({ id: 'future-frame', type: 'image', source: 'assets/images/existing.png', x: 0, y: 0, width: 100, height: 100, zIndex: 0 })
  if (f.second.media?.kind !== 'video') throw new Error('fixture')
  f.second.media.references = [{ role: 'first_frame', jobId: 'future-frame' }]
  assert.deepEqual(productionExecution(f.root, f.document).review_image_job_ids, [])
  f.first.videoReview = { input, decision: 'accepted', tailFrame: { nodeId: 'tail', source: 'assets/images/tail.png', captureMs: 1999 } }
  f.document.nodes.push({ id: 'tail', type: 'image', source: 'assets/images/tail.png', x: 0, y: 0, width: 100, height: 100, zIndex: 0 })
  assert.deepEqual(productionExecution(f.root, f.document).review_image_job_ids, [])
  f.production.selectedVideoJobId = 'v2'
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
