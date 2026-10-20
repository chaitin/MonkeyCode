import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, sameProductionRevisionFrame, validProductionRevisionPlan, type ProductionRevisionPlan, type CanvasDocument, type CanvasProduction, type ProductionJob, type TextCanvasNode, type VideoModelConfig } from '@monkeyai/protocol'
import { ensureProductionProject, productionPlanIssues, productionVideoDurationOptions, repairProductionVideoStrategy } from './production-plan.ts'
import { alignRevisionEnd, applyRevision, assertRevisionCapabilities, bindRevisionAudio, revisionJobs, revisionPlan } from './production-revision.ts'
import { generateBackendVideo } from '../media/video-backend.ts'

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

test('revision settings bind mode audio defaults without inventing unsupported flags or legal durations', () => {
  const plan: ProductionRevisionPlan = { targetJobId: 'video-1', instructions: '改机位，不改剧情', first: { kind: 'image', nodeId: 'first' }, last: { kind: 'image', nodeId: 'last' }, durationSeconds: 10, settings: { modelId: 'video', mode: 'first_last_to_video', aspectRatio: '4:3', resolution: '720p', endFrameControl: true } }
  const config: VideoModelConfig = { modes: ['first_last_to_video', 'reference_image_to_video'], defaults: { first_last_to_video: { generate_audio: true } }, params: [{ name: 'duration_seconds', type: 'integer', choices: [4, 10] }, { name: 'aspect_ratio', type: 'string', choices: ['4:3'] }, { name: 'resolution', type: 'string', choices: ['720p'] }, { name: 'generate_audio', type: 'boolean' }], param_rules: [{ when: { param_equals: { generate_audio: true } }, name: 'duration_seconds', max: 4 }], references: [], reference_modes: [], prompt_max_characters: 2000 }
  bindRevisionAudio(plan, { video_config: config }, false)
  assert.equal(plan.settings.generateAudio, true)
  assert.throws(() => assertRevisionCapabilities(plan, { model: 'video', video_config: config }), /production_revision_capability_unsupported/)
  plan.settings.generateAudio = false
  bindRevisionAudio(plan, { video_config: config }, true)
  assert.doesNotThrow(() => assertRevisionCapabilities(plan, { model: 'video', video_config: config }))
  const noAudio = { ...config, params: config.params.filter(param => param.name !== 'generate_audio'), defaults: {} }
  assert.throws(() => bindRevisionAudio(plan, { video_config: noAudio }, true), /production_revision_audio_unsupported/)
  bindRevisionAudio(plan, { video_config: noAudio }, false)
  assert.equal(plan.settings.generateAudio, undefined, '不声明字段时不传false，也不据此宣称无声')
  assert.throws(() => bindRevisionAudio(plan, { video_config: { ...config, defaults: {} } }, false), /production_revision_audio_choice_required/)
  const references = [{ role: 'reference_image', media_type: 'image', max_count: 1, mime: ['image/png'], max_bytes: 1024 }]
  plan.settings.mode = 'reference_image_to_video'; delete plan.settings.endFrameControl
  assert.throws(() => assertRevisionCapabilities(plan, { model: 'video', video_config: { ...noAudio, references } }), /production_video_reference_limit/)
  assert.equal(validProductionRevisionPlan({ ...plan, instructions: '' }), false)
  assert.equal(validProductionRevisionPlan({ ...plan, last: { kind: 'original' } }), false)
})

test('revision plans pin frames, settings and segment membership while snapshots preserve all old jobs', () => {
  const f = fixture()
  for (const id of ['frame-node-1', 'end-node-1', 'frame-node-2', 'end-node-2']) f.document.nodes.push({ id, type: 'image', source: `assets/images/${id}.png`, x: 0, y: 0, width: 400, height: 300, zIndex: 1 })
  const original = structuredClone(f.production.jobs)
  const plan = revisionPlan(f.production, 'video-1', { instructions: '只改本段机位', first: { kind: 'original' }, last: { kind: 'image', nodeId: 'end-node-1' }, settings: { mode: 'first_last_to_video' } })
  const revision = applyRevision(f.production, f.document, plan, {}, {}, [])
  assert.deepEqual(revision.baseJobs, original)
  const target = job(f.production, 'video-1')
  assert.equal(target.approved, undefined)
  assert.notEqual(target.nodeId, job({ ...f.production, jobs: original }, target.id).nodeId)
  assert.ok(productionPlanIssues(f.production).some(issue => issue.code === 'production_revision_prompt_required'))
  if (target.media?.kind !== 'video') throw new Error('fixture')
  target.media.prompt = '按新机位完整表演本段，不改变镜长。'
  target.media.parameters.duration_seconds = 6
  assert.ok(productionPlanIssues(f.production).some(issue => issue.code === 'production_revision_settings_changed'))
  target.media.parameters.duration_seconds = 4
  target.media.references[0]!.nodeId = 'end-node-1'
  assert.ok(productionPlanIssues(f.production).some(issue => issue.code === 'production_revision_frames_changed'))
  target.media.references[0]!.nodeId = 'frame-node-1'
  target.members![0]!.shotId = 'shot-2'
  assert.ok(productionPlanIssues(f.production).some(issue => issue.code === 'production_revision_members_changed'))
  target.members![0]!.shotId = 'shot-1'
  target.status = 'completed'
  alignRevisionEnd(f.production, target, { id: target.nodeId, type: 'video', source: 'assets/videos/new.mp4', durationMs: 4500, x: 0, y: 0, width: 400, height: 300, zIndex: 1 })
  assert.deepEqual(target.members, [{ shotId: 'shot-1', sourceStartMs: 2500, sourceEndMs: 4500 }])
  assert.ok(!productionPlanIssues(f.production).some(issue => issue.code === 'production_invalid_clip_range'), '已返回素材按真实文件边界验收，不能把请求的4秒当成真实末尾')
  assert.deepEqual(parseProduction(f.production), f.production)
  assert.deepEqual(revision.baseJobs, original)
})

test('a newer partial revision does not supersede still-current tasks from an earlier revision', () => {
  const f = fixture()
  f.document.nodes.push({ id: 'frame-node-1', type: 'image', source: 'assets/images/first.png', x: 0, y: 0, width: 400, height: 300, zIndex: 1 })
  const plan = revisionPlan(f.production, 'video-1', { instructions: '改本段并继续下一段', continueFromJobId: 'video-2', first: { kind: 'original' }, last: { kind: 'none' } })
  const first = applyRevision(f.production, f.document, plan, {}, {}, [])
  first.status = 'working'
  const second = applyRevision(f.production, f.document, { ...plan, continueFromJobId: undefined }, {}, {}, [])
  assert.equal(first.status, 'working')
  assert.equal(job(f.production, 'video-2').revisionId, first.id)
  assert.equal(job(f.production, 'video-1').revisionId, second.id)
  assert.deepEqual(revisionJobs(f.production, { ...plan, continueFromJobId: undefined }).map(job => job.id), ['video-1'])
  assert.throws(() => revisionJobs(f.production, { ...plan, continueFromJobId: 'missing' }), /production_revision_continue_unavailable/)
})

test('revision capture equality is independent of JSON property ordering but keeps source and exact in-point bound', () => {
  const input = { nodeId: 'video', source: 'assets/videos/real.mp4', durationMs: 4000, trimStartMs: 0, trimEndMs: 4000, members: [{ shotId: 'shot', sourceStartMs: 1250, sourceEndMs: 3250 }], cutMs: 3250 }
  const frame = { side: 'last' as const, jobId: 'video-2', input, captureMs: 1250 }
  const reordered = { captureMs: frame.captureMs, input: { cutMs: input.cutMs, members: input.members, trimEndMs: input.trimEndMs, source: input.source, durationMs: input.durationMs, trimStartMs: input.trimStartMs, nodeId: input.nodeId }, jobId: frame.jobId, side: frame.side }
  assert.equal(sameProductionRevisionFrame(frame, reordered), true)
  assert.equal(sameProductionRevisionFrame(frame, { ...frame, captureMs: 0 }), false)
  assert.equal(sameProductionRevisionFrame(frame, { ...frame, input: { ...input, source: 'assets/videos/other.mp4' } }), false)
  assert.equal(sameProductionRevisionFrame(frame, { ...frame, input: { ...input, members: [{ ...input.members[0]!, sourceStartMs: 1000 }] } }), false)
})

test('grouping duration options intersect discrete slots, mode limits, conditional resolution rules and tool bounds', () => {
  const config: Pick<VideoModelConfig, 'modes' | 'params' | 'limits' | 'param_rules'> = {
    modes: ['image_to_video', 'text_to_video'],
    params: [{ name: 'duration_seconds', type: 'integer', min: 1, max: 30 }, { name: 'resolution', type: 'string', choices: ['720p', '1080p'] }],
    limits: { image_to_video: { duration_seconds: { choices: [6, 10] } }, text_to_video: { duration_seconds: { min: 4, max: 12, step: 4 } } },
    param_rules: [{ name: 'duration_seconds', max: 6, when: { param_equals: { resolution: '1080p' } } }],
  }
  const before = structuredClone(config)
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', { resolution: '720p' }), [6, 10])
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', { resolution: '1080p' }), [6])
  assert.deepEqual(productionVideoDurationOptions(config, 'text_to_video', { resolution: '720p' }), [4, 8, 12])
  assert.deepEqual(productionVideoDurationOptions(config, 'text_to_video', { resolution: '1080p' }), [4])
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', { resolution: 'unsupported' }), [])
  assert.deepEqual(productionVideoDurationOptions(config, 'first_last_to_video', {}), [])
  assert.deepEqual(config, before, '只读推导，不改能力或用户参数')
  delete config.limits
  delete config.param_rules
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', {}), Array.from({ length: 12 }, (_, index) => index + 4), '沿用production工具现有边界，不将供应商30秒当作当前工具可提交时长')
})

test('grouping distinguishes unknown duration capabilities from an impossible configured combination', () => {
  assert.equal(productionVideoDurationOptions(null, 'image_to_video', {}), undefined)
  assert.equal(productionVideoDurationOptions({ modes: ['image_to_video'], params: [] }, 'image_to_video', {}), undefined)
  assert.deepEqual(productionVideoDurationOptions({ modes: ['image_to_video'], params: [{ name: 'duration_seconds', type: 'integer', choices: [20, 30] }] }, 'image_to_video', {}), [])
})

test('duration options apply mode defaults exactly as the video backend does without overriding explicit false', async () => {
  const config: Pick<VideoModelConfig, 'modes' | 'params' | 'defaults' | 'param_rules'> = {
    modes: ['image_to_video', 'text_to_video'],
    params: [{ name: 'duration_seconds', type: 'integer', choices: [6, 10] }, { name: 'generate_audio', type: 'boolean' }],
    defaults: { image_to_video: { generate_audio: true }, text_to_video: { generate_audio: false } },
    param_rules: [{ name: 'duration_seconds', max: 6, when: { param_equals: { generate_audio: true } } }],
  }
  const before = structuredClone(config), parameters = { generate_audio: undefined }
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', parameters), [6], 'read中的undefined不能覆盖真实模式默认值')
  assert.deepEqual(productionVideoDurationOptions(config, 'text_to_video', {}), [6, 10])
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', { generate_audio: false }), [6, 10])
  assert.deepEqual(productionVideoDurationOptions(config, 'image_to_video', { seed: 0 }), [], '后端拒绝的未声明参数不能算作合法组合')
  assert.deepEqual(config, before)
  assert.deepEqual(parameters, { generate_audio: undefined })
  const model = { id: 'video', protocol: 'monkeyai_video' as const, model: 'video', baseUrl: 'https://gateway.test', apiKey: 'fixture-only', config }
  const requests: Array<{ params: Record<string, unknown> }> = []
  const fetchImpl: typeof globalThis.fetch = async (_url, init) => { requests.push(JSON.parse(String(init?.body))); throw new Error('normalization_checked') }
  const input = { mode: 'image_to_video' as const, prompt: '核对参数，不生成媒体', parameters: { duration_seconds: 10 }, references: [] }
  await assert.rejects(generateBackendVideo(model, input, fetchImpl), /unsupported_media_video_parameter_value:duration_seconds:10/)
  assert.equal(requests.length, 0)
  await assert.rejects(generateBackendVideo(model, { ...input, parameters: { duration_seconds: 6 } }, fetchImpl), /normalization_checked/)
  assert.deepEqual(requests[0]!.params, { generate_audio: true, duration_seconds: 6 })
  await assert.rejects(generateBackendVideo(model, { ...input, parameters: { duration_seconds: 10, generate_audio: false } }, fetchImpl), /normalization_checked/)
  assert.deepEqual(requests[1]!.params, { generate_audio: false, duration_seconds: 10 })
})

test('grouped video members retain every shot and require distinct room for the entire mapped core interval', () => {
  const f = fixture()
  f.production.jobs = f.production.jobs.filter(job => !['video-2', 'frame-2', 'end-2'].includes(job.id))
  const first = job(f.production, 'video-1')
  first.members = [{ shotId: 'shot-1', sourceStartMs: 1000, sourceEndMs: 3000 }, { shotId: 'shot-2', sourceStartMs: 3000, sourceEndMs: 5000 }]
  if (first.media?.kind !== 'video') assert.fail('fixture video missing')
  first.media.parameters.duration_seconds = 6
  job(f.production, 'assembly').dependsOn = ['video-1']
  assert.deepEqual(productionPlanIssues(f.production), [], '两镜共4秒加两端各1秒余量，可映射为一个6秒请求')
  first.media.parameters.duration_seconds = 4
  assert.ok(productionPlanIssues(f.production).some(issue => issue.code === 'production_invalid_clip_range'))
  first.media.parameters.duration_seconds = 6
  first.members[1] = { shotId: 'shot-2', sourceStartMs: 2000, sourceEndMs: 4000 }
  const before = structuredClone(f.production), issues = productionPlanIssues(f.production)
  assert.ok(issues.some(issue => issue.code === 'production_overlapping_clip_ranges' && issue.jobId === first.id && issue.field === 'members'))
  assert.ok(!issues.some(issue => issue.code === 'production_shot_coverage_mismatch'), '保持每镜完整镜长，只检验素材复用重叠')
  assert.deepEqual(f.production, before, '检测不能重排原members')
  first.members = [{ shotId: 'shot-1', sourceStartMs: 3000, sourceEndMs: 5000 }, { shotId: 'shot-2', sourceStartMs: 1000, sourceEndMs: 3000 }]
  assert.deepEqual(productionPlanIssues(f.production), [], '边界相接合法，镜序与素材顺序可以不同')
})

test('legacy accepted member mappings remain queryable but cannot be submitted again with overlapping clips', () => {
  const f = fixture(), first = job(f.production, 'video-1')
  f.production.jobs = f.production.jobs.filter(job => job.id !== 'video-2')
  job(f.production, 'assembly').dependsOn = [first.id]
  first.members = [{ shotId: 'shot-1', sourceStartMs: 0, sourceEndMs: 2000 }, { shotId: 'shot-2', sourceStartMs: 0, sourceEndMs: 2000 }]
  first.status = 'failed'; first.approved = false
  first.submitted = { kind: 'video', nodeId: first.nodeId, model: 'video', mode: 'first_last_to_video', prompt: '原接单请求', parameters: { duration_seconds: 4 }, references: [] }
  const before = structuredClone(f.production)
  assert.deepEqual(productionPlanIssues(f.production), [], '已接单恢复不重写原映射或要求重新付费')
  assert.deepEqual(f.production, before)
  first.approved = true
  assert.ok(productionPlanIssues(f.production).some(issue => issue.code === 'production_overlapping_clip_ranges'), '显式重新生成仍须通过新提交校验')
  first.status = 'completed'; first.approved = false; delete first.submitted
  assert.deepEqual(productionPlanIssues(f.production), [], '无submitted的旧完成记录也保留')
})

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
