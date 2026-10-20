import assert from 'node:assert/strict'
import sharp from 'sharp'
import test from 'node:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { productionVideoInput, productionDurationSource, productionState, productionExecution, productionPlanEntries, type ProductionContinuity, type CanvasDocument, type ModelListing, type TextCanvasNode } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import type { MediaService } from '../media/media-service.ts'
import { uiTools } from '../ui.ts'
import { CanvasStore } from './store.ts'
import { DesignCanvasService } from './service.ts'
import { CanvasGenerationService } from './generation.ts'
import { CanvasProductionService } from './production.ts'

async function fixture(t: { after(fn: () => void): void }, timeout: boolean | string = false, imageError?: string, waitForImage?: () => Promise<void>) {
  const workspace = mkdtempSync(join(tmpdir(), 'canvas-production-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: '制作' })
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions, store)
  const { node: root } = await canvas.createText('s', { x: 100, y: 200, content: '猫咪找到了丢失的鱼', title: '故事想法' })
  const imagePath = join(workspace, 'reference.svg'), videoPath = join(workspace, 'result.mp4')
  writeFileSync(imagePath, '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="orange"/></svg>')
  writeFileSync(videoPath, Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]))
  let submissions = 0, resumes = 0, images = 0, imageQueries = 0
  const requests: Array<{ kind: string; prompt: string; mode?: string; source_path?: string; references?: any[]; parameters?: Record<string, unknown> }> = []
  const videoResult: { durationMs: number; wait?: () => Promise<void> } = { durationMs: 4000 }
  const media = {
    generate: async (_session: string, input: any, options: any) => {
      requests.push({ ...input, kind: 'image' })
      if (imageError?.startsWith('unsupported_')) throw new Error(imageError)
      if (options.resume) { imageQueries++; assert.equal(options.resume.id, 'image-task') }
      else { images++; await options.accepted?.({ id: 'image-task', baseUrl: 'https://gateway.test', modelId: 'image-model', providerModel: 'image' }) }
      if (imageError) throw new Error(imageError)
      await waitForImage?.()
      return { source_path: 'reference.svg' }
    },
    edit: async (session: string, input: any, options: any) => (media as any).generate(session, input, options),
    generateVideo: async (_session: string, input: any, _progress: unknown, options: any) => {
      requests.push({ ...input, kind: 'video' })
      if (input.references.length) assert.match(input.references[0].source_path, /assets\/images\//)
      if (options.resume) resumes++
      else { submissions++; await options.accepted?.({ id: 'video-task', baseUrl: 'https://gateway.test', modelId: 'video-model', providerModel: 'video' }) }
      if (timeout) { const reason = typeof timeout === 'string' ? timeout : 'media_video_generation_timeout'; timeout = false; throw new Error(reason) }
      await videoResult.wait?.()
      return { source_path: 'result.mp4', duration_ms: videoResult.durationMs, width: 400, height: 300, model: 'video-model' }
    },
  } as unknown as MediaService
  const changes: CanvasDocument[] = []
  const changed = (_sessionId: string, result: { document: CanvasDocument }) => { changes.push(result.document) }
  const generations = new CanvasGenerationService(canvas, media, sessions, changed)
  const videoConfig: import('./production-questions.ts').ProductionVideoConfig = { modes: ['image_to_video', 'text_to_video'], params: [{ name: 'aspect_ratio', type: 'string', choices: ['4:3', '16:9', '9:16', '1:1'] }, { name: 'resolution', type: 'string', choices: ['720p', '1080p'] }], defaults: {} }
  const videoModelIds = new Set(['video-model'])
  const videoModel = async (_session: string, modelId?: string) => ({ model: modelId && videoModelIds.has(modelId) ? modelId : 'video-model', video_config: videoConfig })
  const models: ModelListing[] = []
  const imageSelection = { model: 'image-model', image_config: { default_quality: '2K', default_aspect_ratio: '16:9' } as import('@monkeyai/protocol').ImageModelConfig | null, configured: true }
  const imageModelCalls: Array<{ sessionId: string; modelId?: string }> = []
  const imageModel = async (sessionId: string, modelId?: string) => {
    imageModelCalls.push({ sessionId, modelId })
    if (!imageSelection.configured) throw new Error('media_model_not_configured')
    return { model: modelId ?? imageSelection.model, image_config: imageSelection.image_config }
  }
  let production = new CanvasProductionService(canvas, generations, sessions, changed, async () => models, videoModel, imageModel)
  const document = () => store.get(location)
  const current = () => document().nodes.find(node => node.id === root.id) as TextCanvasNode
  const call = (action: string, args: Record<string, unknown> = {}, user = false) => production.call('s', { root_id: root.id, action, ...args }, user).catch(error => { throw new Error(error.data?.reason ?? error.message) })
  const revise = (action: string, args: Record<string, unknown> = {}, user = false) => {
    const parentId = args.job_id === 'script' ? root.id : current().production!.jobs.find(job => job.kind === 'script')?.nodeId
    const parent = document().nodes.find(node => node.id === parentId) as TextCanvasNode | undefined
    return call(action, { expected_revision: current().production!.revision, ...(action === 'write' ? { expected_source_content: parent?.content } : {}), ...args }, user)
  }
  const restart = () => { production = new CanvasProductionService(new DesignCanvasService(sessions, new CanvasStore()), new CanvasGenerationService(canvas, media, sessions, changed), sessions, changed, async () => models, videoModel, imageModel) }
  const ui = () => uiTools({ canvas, media, sessions, generations, production, request: async () => { throw new Error('unexpected_runtime_request') }, notify: () => {}, mcpServers: async () => [], resolveStyleChoice: () => {} })
  return { ui, workspace, root, canvas, document, current, call, revise, restart, models, videoConfig, videoModelIds, videoResult, imageSelection, imageModelCalls, requests, changes, imageQueries: () => imageQueries, setImageError: (value?: string) => { imageError = value }, counts: () => ({ submissions, resumes, images }) }
}

async function toStoryboards(f: Awaited<ReturnType<typeof fixture>>, shots = [{ id: 'shot-01', kind: 'storyboard', title: '分镜 01', durationMs: 4000, order: 1, dependsOn: ['plan'] }]) {
  await f.call('initialize', { target_duration_ms: 4000 }, true)
  await f.revise('write', { job_id: 'script', content: '# 剧本\n猫咪发现丢失的鱼。' })
  await f.revise('advance', {}, true)
  await f.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫，厨房，鱼。' })
  await f.revise('plan', { sealed: true, jobs: shots })
  await f.revise('write', { job_id: 'plan', content: '# 整片制作计划\n入镜厨房，接视线，猫咪发现鱼。' })
  for (const shot of shots) {
    const content = `# ${shot.title}\n时长：${shot.durationMs / 1000} 秒\n猫咪发现鱼。`
    const timing = { events: [{ kind: 'action', startMs: 0, endMs: shot.durationMs, description: '橘猫看向鱼', basis: '文本估计：转头与视线落定，完整动作在镜内完成' }] }
    await f.revise('write', { job_id: shot.id, content, timing })
    await f.revise('review_timing', { job_id: shot.id, expected_content: content, passed: true, notes: '第二遍核对原文，无对白，转头后保留视线落定反应；未将估时当实测。' })
  }
}

async function continueNext(f: Awaited<ReturnType<typeof fixture>>) {
  const nextId = productionExecution(f.current(), f.document()).next_video_job_id
  if (!nextId) return
  const next = f.current().production!.jobs.find(job => job.id === nextId)!
  await f.revise('continue_segment', { job_id: next.continuity!.previousVideoJobId }, true)
}

async function confirm(f: Awaited<ReturnType<typeof fixture>>, kind: 'duration' | 'advance' | 'video_settings' | 'segment_start' | 'image_review' | 'segment_review' | 'payment', choose?: (header: string, labels: string[]) => string, frameColor = 'orange'): Promise<Record<string, unknown> | undefined> {
  if (kind === 'segment_review') {
    const id = productionExecution(f.current(), f.document()).review_video_job_ids[0]
    if (!id) return
    const job = f.current().production!.jobs.find(job => job.id === id)!
    const selection = choose?.('片段验收', ['确认此片段', '需要修改', '暂不确认']) ?? '确认此片段'
    if (selection === '暂不确认') return
    const input = productionVideoInput(f.current().production!, job, f.document().nodes)
    const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: frameColor } }).png().toBuffer()
    return f.revise(selection === '需要修改' ? 'reject_segment' : 'accept_segment', { job_id: id, review_frame: { input, data_url: `data:image/png;base64,${bytes.toString('base64')}` } }, true)
  }
  if (kind === 'image_review' && !productionExecution(f.current(), f.document()).review_image_job_ids.length) return
  if (kind === 'payment' || kind === 'segment_start') await continueNext(f)
  if (kind === 'payment' && productionExecution(f.current(), f.document()).start_choice_required) await confirm(f, 'segment_start')
  if (kind === 'payment' && (!productionExecution(f.current(), f.document()).pending_approval_job_ids.length || productionExecution(f.current(), f.document()).run_job_ids.length)) return
  const existing = f.current().production!.confirmation
  const read = kind === 'video_settings' && existing?.kind === kind && existing.revision === f.current().production!.revision ? { production: f.current().production } : await f.revise('prepare_confirmation', { confirmation_kind: kind })
  const pending = (read.production as NonNullable<TextCanvasNode['production']>).confirmation!
  if (!pending && kind === 'video_settings') return
  if (kind === 'segment_start') assert.deepEqual(read.next_action && { tool: (read.next_action as any).tool, arguments: (read.next_action as any).arguments }, { tool: 'AskUserQuestion', arguments: { questions: pending.questions } }, '本段起始方式必须通过next_action实际展示，不能直接提交未展示的答案')
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: [choose?.(q.header, q.options.map(o => o.label)) ?? q.options[0]!.label] }))
  const result = await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  if (kind === 'video_settings' && f.current().production!.confirmation?.kind === kind) return confirm(f, kind, choose)
  return result
}

async function recommend(f: Awaited<ReturnType<typeof fixture>>, contentMs = 4000, recommendedMs = 6000) {
  const source = productionDurationSource(f.current().production!, f.document().nodes, f.current())!
  return f.revise('recommend_duration', { expected_source_content: source.content, timing: { events: [{ kind: 'action', startMs: 0, endMs: contentMs, description: '猫寻找并发现物品，完成注意与反应', basis: '测试夹具的文本估时，顺序动作与反应，不是实测' }] }, recommended_duration_ms: recommendedMs, notes: '文本估计：完整动作之后留出观察和镜头交接空间。' })
}

const continuity = (previousVideoJobId?: string): ProductionContinuity => ({
  sceneId: 'kitchen', boundary: previousVideoJobId ? 'cut' : 'opening', ...(previousVideoJobId ? { previousVideoJobId } : {}),
  startState: { cat: '橘猫坐在厨房桌前', bowl: '蓝碗里是黄豆' }, endState: { cat: '橘猫坐在厨房桌前', bowl: '蓝碗里是黄豆' },
  transitionIn: previousVideoJobId ? '从前镜视线落点切入，保持猫与碗的位置' : '厨房建立镜头，猫看向桌前的蓝碗',
  transitionOut: '猫的视线落定在蓝碗，完整反应后在此状态切出，不新起动作',
})

async function toFilm(f: Awaited<ReturnType<typeof fixture>>, chooseStart = true) {
  await toStoryboards(f)
  await f.revise('advance', {}, true)
  await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'reference', kind: 'image', title: '橘猫与厨房', dependsOn: [], media: { kind: 'image', prompt: '橘猫在厨房寻找鱼', model: 'image-model', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    { id: 'video-01', kind: 'video', continuity: continuity(), title: '镜头任务 01', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', prompt: '橘猫发现鱼', model: 'video-model', mode: 'image_to_video', parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' }, references: [{ role: 'first_frame', jobId: 'reference' }] } },
    { id: 'project', kind: 'project', title: '猫咪成片', dependsOn: ['video-01'] },
  ] })
  if (chooseStart) await confirm(f, 'segment_start')
}

function defaultFilmJobs() {
  return [
    { id: 'reference', kind: 'image', title: '橘猫与厨房', dependsOn: [], media: { kind: 'image', prompt: '橘猫在厨房寻找鱼' } },
    { id: 'video-01', kind: 'video', continuity: continuity(), title: '镜头任务 01', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', prompt: '橘猫发现鱼', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: 'reference' }] } },
  ]
}

test('starting film atomically creates only the first empty group before settings or media planning', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const before = f.document()
  const started = await f.revise('advance', {}, true)
  const groups = (started.document as CanvasDocument).nodes.filter(node => node.type === 'group' && node.title?.includes('片段'))
  assert.equal(groups.length, 1)
  assert.ok(before.nodes.every(node => (started.document as CanvasDocument).nodes.some(saved => saved.id === node.id)))
  assert.equal(f.current().production!.videoSettings, undefined)
  assert.equal(f.current().production!.jobs.some(job => job.kind === 'video'), false)
  assert.equal(f.document().nodes.some(node => node.groupId === groups[0]!.id), false)
  await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: defaultFilmJobs() })
  assert.equal(f.current().production!.jobs.find(job => job.kind === 'video')!.segmentGroupId, groups[0]!.id)
  assert.equal(f.document().nodes.filter(node => node.type === 'group' && node.title?.includes('片段')).length, 1)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('storyboard UI can prepare and save all real ratio choices without authorizing generation or other confirmation kinds', async t => {
  const f = await fixture(t)
  f.videoConfig.params = [{ name: 'aspect_ratio', type: 'string', choices: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] }, { name: 'resolution', type: 'string', choices: ['720P'] }]
  await toStoryboards(f); await f.revise('advance', {}, true)
  const ui = f.ui(), context = {} as Parameters<typeof ui>[2]
  const prepared = await ui('canvas_production', { sessionId: 's', root_id: f.root.id, action: 'prepare_confirmation', confirmation_kind: 'video_settings', expected_revision: f.current().production!.revision }, context)
  assert.notEqual(prepared.isError, true)
  const pending = f.current().production!.confirmation!
  assert.equal(pending.kind, 'video_settings')
  assert.deepEqual(pending.questions[0]!.options.map(option => option.label), ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'])
  const before = f.document()
  for (const kind of ['payment', 'segment_start', undefined]) {
    const refused = await ui('canvas_production', { sessionId: 's', root_id: f.root.id, action: 'prepare_confirmation', confirmation_kind: kind, expected_revision: pending.revision }, context)
    assert.equal(refused.isError, true)
    assert.deepEqual(f.document(), before)
  }
  const saved = await ui('canvas_production', { sessionId: 's', root_id: f.root.id, action: 'answer_confirmation', confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: ['16:9'] })) }, context)
  assert.notEqual(saved.isError, true)
  assert.equal(f.current().production!.videoSettings!.aspectRatio, '16:9')
  assert.equal(f.current().production!.videoSettings!.resolution, '720P')
  f.restart(); await f.call('read')
  assert.equal(f.current().production!.videoSettings!.aspectRatio, '16:9')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('fixed model parameters are saved without a separate confirmation or any generation', async t => {
  const f = await fixture(t)
  f.videoConfig.params = [{ name: 'aspect_ratio', type: 'string', choices: ['4:3'] }, { name: 'resolution', type: 'string', choices: ['720p'] }]
  await toStoryboards(f); await f.revise('advance', {}, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.videoSettings!.aspectRatio, '4:3')
  assert.equal(f.current().production!.videoSettings!.resolution, '720p')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('image-only adoption pauses persistently and resumes without losing the chosen start or re-reviewing the image', async t => {
  const f = await fixture(t); await toFilm(f)
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review', () => '只采用，暂不生成')
  const video = f.current().production!.jobs.find(job => job.kind === 'video')!
  assert.equal(video.approved, undefined)
  assert.equal(video.generationPaused, true)
  assert.equal(video.startChoice!.method, 'new_image')
  f.restart()
  assert.equal((await f.call('read')).next_action, undefined)
  assert.deepEqual(productionExecution(f.current(), f.document()).review_image_job_ids, [])
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_generation_paused/)
  await f.revise('continue_segment', { job_id: video.id }, true)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'payment')
  await confirm(f, 'payment'); await f.call('run', { job_id: video.id })
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('changed image input cannot partially adopt or authorize a combined confirmation', async t => {
  const f = await fixture(t); await toFilm(f)
  await f.call('run', { job_id: 'reference' })
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  const pending = f.current().production!.confirmation!
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: image.nodeId, patch: { type: 'image', source: 'assets/images/replaced.png' } })
  const before = f.document()
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  assert.notEqual(f.current().production!.jobs.find(job => job.kind === 'video')!.approved, true)
})

test('first film planning exposes real duration slots without changing shots or creating media, and leaves existing jobs alone', async t => {
  const f = await fixture(t)
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [6, 10] })
  f.models.push({ id: 'video-model', display_name: '视频模型', ready: true, kind: 'video', video_config: f.videoConfig } as unknown as ModelListing)
  await toStoryboards(f); await f.revise('advance', {}, true)
  assert.equal(((await f.call('read')).recovery as any).video_grouping, undefined)
  await confirm(f, 'video_settings')
  const before = f.document(), state = structuredClone(f.current().production!)
  const read = await f.call('read')
  assert.deepEqual((read.recovery as any).video_grouping.duration_choices_seconds, [6, 10])
  assert.equal((read.recovery as any).video_grouping.mode, 'image_to_video')
  assert.deepEqual(f.current().production, state)
  assert.deepEqual(f.document(), before)
  f.videoConfig.limits = { image_to_video: { duration_seconds: { max: 5 } } }
  assert.deepEqual(((await f.call('read')).recovery as any).video_grouping.duration_choices_seconds, [])
  delete f.videoConfig.limits
  f.models[0]!.ready = false
  assert.equal(((await f.call('read')).recovery as any).video_grouping.duration_choices_seconds, undefined, '目录缺失不猜默认档位')
  await f.revise('plan', { sealed: false, jobs: [{ id: 'existing-video', kind: 'video', title: '原有片段', dependsOn: [] }] })
  assert.equal(((await f.call('read')).recovery as any).video_grouping, undefined, '已有清单不因减少调用重排')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('mode defaults constrain grouping and reject incompatible requests before any first-frame authorization', async t => {
  const f = await fixture(t)
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [6, 10] })
  await f.call('initialize', { target_duration_ms: 8000 }, true)
  await toStoryboards(f, [1, 2].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜${index}`, durationMs: 4000, order: index, dependsOn: ['plan'] })))
  await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.generateAudio, undefined)
  f.videoConfig.params.push({ name: 'generate_audio', type: 'boolean' })
  f.videoConfig.defaults = { image_to_video: { generate_audio: true } }
  f.videoConfig.param_rules = [{ name: 'duration_seconds', max: 6, when: { param_equals: { generate_audio: true } } }]
  f.models.push({ id: 'video-model', display_name: '视频模型', ready: true, kind: 'video', video_config: f.videoConfig } as unknown as ModelListing)
  const settings = structuredClone(f.current().production!.videoSettings)
  assert.deepEqual(((await f.call('read')).recovery as any).video_grouping.duration_choices_seconds, [6])
  assert.deepEqual(f.current().production!.videoSettings, settings, '只核算有效参数，不替用户修改已确认设置')
  const jobs = defaultFilmJobs()
  jobs[1]!.media.parameters!.duration_seconds = 10
  jobs[1]!.members = [0, 1].map(index => ({ shotId: `shot-${index + 1}`, sourceStartMs: 1000 + index * 4000, sourceEndMs: 5000 + index * 4000 }))
  await f.revise('plan', { sealed: true, jobs })
  const before = f.document()
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_video_duration_unsupported/)
  assert.deepEqual(f.document(), before)
  assert.ok(f.current().production!.jobs.filter(job => job.media).every(job => !job.approved))
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('overlapping full-length members cannot seal or authorize a new generation even when its slot is legal', async t => {
  const f = await fixture(t)
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [6, 10] })
  await f.call('initialize', { target_duration_ms: 12000 }, true)
  await toStoryboards(f, [1, 2, 3].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜${index}`, durationMs: 4000, order: index, dependsOn: ['plan'] })))
  await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  const jobs = defaultFilmJobs()
  jobs[1]!.media.parameters!.duration_seconds = 6
  jobs[1]!.members = [1, 2, 3].map(index => ({ shotId: `shot-${index}`, sourceStartMs: 1000, sourceEndMs: 5000 }))
  const original = f.document()
  await assert.rejects(f.revise('plan', { sealed: true, jobs }), /production_overlapping_clip_ranges/)
  assert.deepEqual(f.document(), original, '失败的封口不登记任务、改分镜或留下部分状态')
  await f.revise('plan', { sealed: false, jobs })
  const read = await f.call('read')
  assert.ok((read.recovery as any).plan_repair.issues.some((issue: any) => issue.code === 'production_overlapping_clip_ranges' && issue.jobId === 'video-01' && issue.field === 'members'))
  const before = f.document()
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_overlapping_clip_ranges/)
  assert.deepEqual(f.document(), before, '未封口的旧式清单也不能借生成确认绕过')
  assert.ok(f.current().production!.jobs.filter(job => job.media).every(job => !job.approved))
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('accepted legacy overlap and changed duration defaults still resume only the original task after restart', async t => {
  const f = await fixture(t, true)
  await toStoryboards(f, [1, 2].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜${index}`, durationMs: 2000, order: index, dependsOn: ['plan'] })))
  await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  const jobs = defaultFilmJobs()
  jobs[1]!.members = [0, 1].map(index => ({ shotId: `shot-${index + 1}`, sourceStartMs: index * 2000, sourceEndMs: (index + 1) * 2000 }))
  await f.revise('plan', { sealed: true, jobs })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const legacy = structuredClone(f.current().production!), video = legacy.jobs.find(job => job.id === 'video-01')!
  video.members![1] = { shotId: 'shot-2', sourceStartMs: 0, sourceEndMs: 2000 }
  const originalRequest = structuredClone(video.submitted), members = structuredClone(video.members)
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [6, 10] }, { name: 'generate_audio', type: 'boolean' })
  f.videoConfig.defaults = { image_to_video: { generate_audio: true } }
  f.videoConfig.param_rules = [{ name: 'duration_seconds', max: 6, when: { param_equals: { generate_audio: true } } }]
  f.restart()
  const read = await f.call('read')
  assert.deepEqual((read.execution as any).resume_job_ids, ['video-01'])
  assert.equal((read.recovery as any).plan_repair, undefined)
  await f.call('run', { job_id: 'video-01' })
  const restored = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(restored.status, 'completed')
  assert.deepEqual(restored.submitted, originalRequest)
  assert.deepEqual(restored.members, members, '已接单查询不重排原镜头映射')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
})

test('unsupported duration slots are rejected before authorizing any grouped-segment image or video', async t => {
  const f = await fixture(t)
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [6, 10] })
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  const jobs = defaultFilmJobs()
  jobs[1]!.media.parameters!.duration_seconds = 8
  await f.revise('plan', { sealed: true, jobs })
  const before = f.document()
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_video_duration_unsupported/)
  assert.deepEqual(f.document(), before)
  assert.ok(f.current().production!.jobs.filter(job => job.media).every(job => !job.approved))
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('four unchanged storyboards use two legal ten-second tasks with handles and separate per-segment acceptance', async t => {
  const f = await fixture(t)
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [6, 10] })
  f.videoResult.durationMs = 10000
  await f.call('initialize', { target_duration_ms: 16000 }, true)
  const shots = [1, 2, 3, 4].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜${index}`, durationMs: 4000, order: index, dependsOn: ['plan'] }))
  await toStoryboards(f, shots)
  await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  const savedShots = structuredClone(f.document().nodes.filter(node => node.type === 'text' && node.textRole === 'storyboard'))
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'first-frame', kind: 'image', title: '第一段起点', imageRole: 'keyframe', dependsOn: [], media: { kind: 'image', prompt: '橘猫在厨房看向蓝碗，第一成员镜的冻结起点。' } },
    ...[0, 1].map(index => ({
      id: `group-${index + 1}`, kind: 'video', title: `分镜${index * 2 + 1}–${index * 2 + 2}`, dependsOn: [], continuity: continuity(index ? 'group-1' : undefined),
      members: [0, 1].map(member => ({ shotId: `shot-${index * 2 + member + 1}`, sourceStartMs: 1000 + member * 4000, sourceEndMs: 5000 + member * 4000 })),
      media: { kind: 'video', prompt: '0–1秒原动作准备；1–5秒完成第一成员镜的观察与反应；5秒切镜，5–9秒完成第二成员镜的视线落定；9–10秒原动作自然延续。不重复前段或抢演后段。', parameters: { duration_seconds: 10 }, references: [{ role: 'first_frame', ...(index ? { tailOfJobId: 'group-1' } : { jobId: 'first-frame' }) }] },
    })),
  ] })
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'storyboard').length, 4)
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'video').length, 2)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'first-frame' }); await confirm(f, 'image_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'group-1' })
  assert.deepEqual(productionExecution(f.current(), f.document()).review_video_job_ids, ['group-1'])
  const first = f.current().production!.jobs.find(job => job.id === 'group-1')!
  for (const [index, shot] of savedShots.entries()) assert.equal(f.document().nodes.find(node => node.id === shot.id)!.groupId, index < 2 ? first.segmentGroupId : shot.groupId, '只收纳已生成片段的全部成员分镜，未来片段仍保留在分镜组')
  assert.ok(!f.current().production!.jobs.find(job => job.id === 'group-2')!.approved)
  await confirm(f, 'segment_review')
  f.restart()
  await confirm(f, 'payment'); await f.call('run', { job_id: 'group-2' }); await confirm(f, 'segment_review')
  const project = f.current().production!.jobs.find(job => job.kind === 'project')!
  await f.revise('preview_film', {}, true)
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
  assert.deepEqual(f.requests.filter(request => request.kind === 'video').map(request => request.parameters?.duration_seconds), [10, 10])
  for (const [index, before] of savedShots.entries()) {
    const after = f.document().nodes.find(node => node.id === before.id)!
    const video = f.current().production!.jobs.find(job => job.id === `group-${Math.floor(index / 2) + 1}`)!
    assert.equal(after.groupId, video.segmentGroupId)
    const { groupId: _groupId, x: _x, y: _y, ...content } = after
    const { groupId: _oldGroupId, x: _oldX, y: _oldY, ...original } = before
    assert.deepEqual(content, original, '收纳只改变分组和位置，不改变分镜内容、来源、镜长或版本')
  }
  const output = f.document().nodes.find(node => node.id === project.nodeId)
  assert.equal(output?.type === 'media-project' && output.durationMs, 16000, '20秒生成素材仅装配16秒核心，余量不计入用户目标')
})

test('reading an older generated clip backfills its original storyboards without changing production or submitting tasks', async t => {
  const f = await fixture(t)
  await toFilm(f); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await f.call('run', { job_id: 'video-01' })
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!, shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  const boards = f.document().nodes.find(node => node.type === 'group' && node.title?.endsWith(' · 分镜'))!
  await f.canvas.apply('s', { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', groupId: boards.id } })
  const before = structuredClone(f.current().production), counts = f.counts(), original = structuredClone(f.document().nodes.find(node => node.id === shot.nodeId))
  assert.equal(original?.type === 'text' && original.sourceNodeId, script.nodeId)
  await f.canvas.apply('s', { type: 'node.update', nodeId: video.segmentGroupId!, patch: { type: 'group', title: '我命名的片段' } })
  f.restart()
  const result = await f.call('read')
  assert.equal(result.grouping_errors, undefined)
  assert.equal(f.document().nodes.find(node => node.id === shot.nodeId)!.groupId, video.segmentGroupId)
  assert.equal(f.document().nodes.find(node => node.id === video.segmentGroupId)!.title, '我命名的片段')
  assert.deepEqual(f.current().production, before)
  assert.deepEqual(f.counts(), counts)
  const saved = f.document()
  await f.call('read')
  assert.deepEqual(f.document(), saved, '重复读取不重排、不重复创建分镜或片段组')
})

test('blocked storyboard regrouping preserves generated video and retries only grouping after unlock', async t => {
  const f = await fixture(t)
  await toFilm(f); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  const shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const boardId = f.document().nodes.find(node => node.id === shot.nodeId)!.groupId!
  await f.canvas.apply('s', { type: 'node.update', nodeId: boardId, patch: { type: 'group', locked: true } })
  const result = await f.call('run', { job_id: 'video-01' })
  assert.ok((result.grouping_errors as any[])?.some(error => error.error === 'canvas_node_locked'))
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(video.status, 'completed')
  assert.equal(f.document().nodes.find(node => node.id === shot.nodeId)!.groupId, boardId)
  const counts = f.counts(), before = structuredClone(video)
  await f.canvas.apply('s', { type: 'node.update', nodeId: boardId, patch: { type: 'group', locked: false } })
  await f.call('read')
  assert.equal(f.document().nodes.find(node => node.id === shot.nodeId)!.groupId, video.segmentGroupId)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === video.id), before)
  assert.deepEqual(f.counts(), counts)
})

test('production schema retains explicit configuration fields but permits host-bound defaults', async () => {
  const { CANVAS_TOOLS } = await import('./tools.ts')
  const tool = CANVAS_TOOLS.find(tool => tool.name === 'canvas_production')!
  const media = (tool.inputSchema.properties!.jobs as any).items.properties.media.oneOf
  for (const schema of media) {
    assert.ok(schema.properties.model)
    assert.equal(schema.required.includes('model'), false)
  }
  assert.equal(media[0].required.includes('parameters'), false)
  assert.equal(media[1].required.includes('mode'), false)
  assert.deepEqual(media[1].properties.parameters.required, ['duration_seconds'])
  assert.match(tool.description!, /无需为补齐模型ID读取本地文件/)
  assert.ok(tool.description!.length < 1800, '工具只保留调用契约，详细状态由read给出，不堆叠整套任务提示')
})

test('video aspect ratio options explain use cases without changing supported values or saved answers', async t => {
  const entries = [
    ['21:9', /超宽横屏.*电影感短片/],
    ['16:9', /标准横屏.*B站.*YouTube/],
    ['4:3', /经典横屏.*复古影像.*人物访谈/],
    ['1:1', /正方形.*社交信息流.*商品展示/],
    ['3:4', /竖向画幅.*小红书.*人像/],
    ['9:16', /全屏竖屏.*抖音.*快手.*视频号.*Shorts/],
    ['adaptive', /自动适配.*参考素材.*手动选择/],
    ['5:4', /^$/],
  ] as const
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  const ratios = entries.map(([ratio]) => ratio)
  f.videoConfig.params.find(param => param.name === 'aspect_ratio')!.choices = ['16:9', '1:1']
  f.videoConfig.params.find(param => param.name === 'resolution')!.choices = ['720p']
  f.videoConfig.limits = { image_to_video: { aspect_ratio: { choices: [...ratios, '2:1'] } } }
  f.videoConfig.param_rules = [{ name: 'aspect_ratio', choices: [...ratios], when: { param_equals: { resolution: '720p' } } }]
  const read = await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const pending = (read.production as NonNullable<TextCanvasNode['production']>).confirmation!
  const question = pending.questions.find(question => question.header === '画面比例')!
  assert.deepEqual(question.options.map(option => option.label), ratios, '展示当前模式和已锁定分辨率下的全部合法比例，不截成前四项，也不用参数总表代替模式限制')
  for (const [index, [, description]] of entries.entries()) assert.match(question.options[index]!.description, description)
  assert.deepEqual((read.next_action as any).arguments.questions, pending.questions, '适用场景随原生问答发送到前端')
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.videoSettings!.aspectRatio, ratios[0], '说明不能混入供应商参数')
  assert.equal(f.current().production!.videoSettings!.resolution, '720p')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a pending video settings confirmation issued under older capabilities is refreshed instead of re-asked', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  const ratios = f.videoConfig.params.find(param => param.name === 'aspect_ratio')!.choices as string[]
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const issued = f.current().production!.confirmation!
  await f.revise('read')
  assert.equal(((await f.revise('read')).next_action as any)?.tool, 'AskUserQuestion', '能力未变时复用已签发的问题，不重复签发')
  f.videoConfig.params.find(param => param.name === 'aspect_ratio')!.choices = [...ratios, '21:9', '3:4']
  const stale = (await f.revise('read')).next_action as any
  assert.equal(stale.tool, 'canvas_production', '重启或能力变化后不得把旧选项再问一遍')
  assert.equal(stale.arguments.action, 'prepare_confirmation')
  const read = await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const pending = (read.production as NonNullable<TextCanvasNode['production']>).confirmation!
  assert.notEqual(pending.id, issued.id, '旧确认被替换而不是沿用')
  assert.deepEqual(pending.questions.find(question => question.header === '画面比例')!.options.map(option => option.label), [...ratios, '21:9', '3:4'])
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.videoSettings!.aspectRatio, ratios[0])
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('restarting with a truncated ratio confirmation reissues all unchanged model choices before accepting an answer', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  const ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
  f.videoConfig.params.find(param => param.name === 'aspect_ratio')!.choices = ratios
  f.videoConfig.params.find(param => param.name === 'resolution')!.choices = ['720p']
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const legacy = structuredClone(f.current().production!)
  const old = legacy.confirmation!
  old.questions.find(question => question.header === '画面比例')!.options = old.questions.find(question => question.header === '画面比例')!.options.slice(0, 4)
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  f.restart()
  const action = (await f.call('read')).next_action as any
  assert.equal(action.tool, 'canvas_production')
  assert.equal(action.arguments.action, 'prepare_confirmation', '模型没有变化也要识别旧版截断问题，不重复显示旧卡片')
  const oldAnswers = old.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] }))
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: old.id, answers: oldAnswers }, true), /production_video_capabilities_changed/)
  await f.call(action.arguments.action, action.arguments)
  const pending = f.current().production!.confirmation!
  assert.notEqual(pending.id, old.id)
  assert.deepEqual(pending.questions.find(question => question.header === '画面比例')!.options.map(option => option.label), ratios)
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.header === '画面比例' ? '9:16' : question.options[0]!.label] })) }, true)
  assert.equal(f.current().production!.videoSettings!.aspectRatio, '9:16')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('video parameter questions avoid repeated instructions and keep fixed values visible once', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  f.videoConfig.params.find(param => param.name === 'resolution')!.choices = ['720p']
  f.videoConfig.params.push({ name: 'generate_audio', type: 'boolean', choices: [true, false] })
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const pending = f.current().production!.confirmation!
  assert.deepEqual(pending.questions.map(question => question.header), ['画面比例', '生成声音'])
  assert.equal(pending.questions.filter(question => question.question.includes('固定参数：输出分辨率=720p')).length, 1)
  assert.equal(pending.questions.filter(question => question.question.includes('尾帧')).length, 1)
  for (const question of pending.questions) {
    assert.match(question.question, /」\n/)
    assert.doesNotMatch(question.question, /采用此参数|其他支持值|同一轮|保存本次确认/)
  }
  assert.ok(pending.questions.find(question => question.header === '生成声音')!.options.every(option => option.description === ''))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true)
  assert.equal(f.current().production!.videoSettings!.resolution, '720p')
  assert.equal(f.current().production!.videoSettings!.generateAudio, true)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('plan binds the selected image model and confirmed video settings before authorization without generating', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  f.imageSelection.model = 'user-selected-image'
  const jobs = defaultFilmJobs(), input = structuredClone(jobs)
  await f.revise('plan', { sealed: true, jobs })
  assert.deepEqual(jobs, input, '补齐不能修改调用方传入对象')
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.deepEqual(image.media, { kind: 'image', prompt: '橘猫在厨房寻找鱼', model: 'user-selected-image', parameters: { quality: '2K', aspect_ratio: '16:9', count: 1 } })
  assert.deepEqual(video.media, { kind: 'video', prompt: '橘猫发现鱼', model: 'video-model', mode: 'image_to_video', parameters: { duration_seconds: 4, aspect_ratio: '4:3', resolution: '720p' }, references: [{ role: 'first_frame', jobId: 'reference' }] })
  assert.deepEqual(f.imageModelCalls, [{ sessionId: 's', modelId: undefined }])
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  assert.equal(image.approved, undefined)
  assert.equal(video.approved, undefined)
  f.restart()
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === image.id)!.media, image.media)
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_(?:payment|segment_start)_confirmation_required/)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  assert.equal((f.requests[0] as any).model, 'user-selected-image')
  assert.deepEqual((f.requests[0] as any).parameters, image.media!.parameters)
  assert.equal((f.requests[1] as any).model, 'video-model')
  assert.deepEqual((f.requests[1] as any).parameters, video.media!.parameters)
})

test('plan shares one session image lookup and retains explicit image overrides', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  await f.revise('plan', { sealed: false, jobs: [
    { id: 'a', kind: 'image', title: '默认图片', dependsOn: [], media: { kind: 'image', prompt: '厨房' } },
    { id: 'b', kind: 'image', title: '指定画质', dependsOn: [], media: { kind: 'image', prompt: '橘猫', parameters: { quality: '4K' } } },
    { id: 'c', kind: 'image', title: '指定模型', dependsOn: [], media: { kind: 'image', model: 'explicit-image', prompt: '鱼', parameters: { quality: '1K', aspect_ratio: '1:1', count: 1 } } },
  ] })
  assert.equal(f.imageModelCalls.length, 1)
  const media = (id: string) => f.current().production!.jobs.find(job => job.id === id)!.media!
  assert.deepEqual(media('a').parameters, { quality: '2K', aspect_ratio: '16:9', count: 1 })
  assert.deepEqual(media('b').parameters, { quality: '4K', aspect_ratio: '16:9', count: 1 })
  assert.equal(media('c').model, 'explicit-image')
  assert.deepEqual(media('c').parameters, { quality: '1K', aspect_ratio: '1:1', count: 1 })
  await f.revise('plan', { sealed: false, jobs: [{ id: 'e', kind: 'image', title: '指定模型补齐参数', dependsOn: [], media: { kind: 'image', model: 'explicit-image', prompt: '鱼', parameters: { aspect_ratio: '3:4' } } }] })
  assert.deepEqual(f.imageModelCalls[1], { sessionId: 's', modelId: 'explicit-image' })
  assert.equal(media('e').model, 'explicit-image')
  assert.deepEqual(media('e').parameters, { quality: '2K', aspect_ratio: '3:4', count: 1 })
  f.imageSelection.configured = false
  await f.revise('plan', { sealed: false, jobs: [{ id: 'd', kind: 'image', title: '全部显式参数', dependsOn: [], media: { kind: 'image', model: 'explicit-image', prompt: '鱼', parameters: { quality: '4K', aspect_ratio: '3:4', count: 1 } } }] })
  assert.equal(f.imageModelCalls.length, 2, '完整显式请求不应依赖默认模型解析')
})

for (const field of ['aspect_ratio', 'quality'] as const) test(`image defaults respect quality/ratio combinations while preserving explicit ${field}`, async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  f.imageSelection.image_config = {
    qualities: ['1K', '4K'], aspect_ratios: ['1:1', '16:9'],
    default_quality: field === 'aspect_ratio' ? '4K' : '1K', default_aspect_ratio: field === 'aspect_ratio' ? '1:1' : '16:9',
    allowed_aspect_ratios: { '1K': ['1:1', '16:9'], '4K': ['1:1'] },
  }
  const parameters = field === 'aspect_ratio' ? { aspect_ratio: '16:9' } : { quality: '4K' }
  await f.revise('plan', { sealed: false, jobs: [{ id: 'frame', kind: 'image', title: '受组合约束的图片', dependsOn: [], media: { kind: 'image', prompt: '厨房首帧', parameters } }] })
  const media = f.current().production!.jobs.find(job => job.id === 'frame')!.media!
  assert.deepEqual(media.parameters, field === 'aspect_ratio' ? { aspect_ratio: '16:9', quality: '1K', count: 1 } : { quality: '4K', aspect_ratio: '1:1', count: 1 })
  assert.equal(media.parameters[field], parameters[field])
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('image defaults reject incompatible explicit constraints before registering or authorizing a plan', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  f.imageSelection.image_config = { qualities: ['1K', '4K'], aspect_ratios: ['1:1', '16:9'], default_quality: '4K', default_aspect_ratio: '1:1', allowed_aspect_ratios: { '1K': ['1:1', '16:9'], '4K': ['1:1'] } }
  const before = structuredClone(f.document())
  for (const parameters of [{ quality: '4K', aspect_ratio: '16:9' }, { aspect_ratio: '2:3' }]) {
    await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'frame', kind: 'image', title: '冲突配置', dependsOn: [], media: { kind: 'image', prompt: '厨房首帧', parameters } }] }), /unsupported_media_parameter_combination/)
    assert.deepEqual(f.document(), before, '已知冲突不能进入计划或留下待确认任务')
  }
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('partial image replanning validates inherited settings without resolving unchanged requests again', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  f.imageSelection.image_config = { qualities: ['1K', '4K'], aspect_ratios: ['1:1', '16:9'], default_quality: '4K', default_aspect_ratio: '1:1', allowed_aspect_ratios: { '1K': ['1:1', '16:9'], '4K': ['1:1'] } }
  const frame = { id: 'frame', kind: 'image', title: '保留原画质', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '厨房首帧', parameters: { quality: '4K', aspect_ratio: '1:1', count: 1 } } }
  await f.revise('plan', { sealed: false, jobs: [frame] })
  assert.equal(f.imageModelCalls.length, 0)
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ ...frame, media: { kind: 'image', prompt: frame.media.prompt, parameters: { aspect_ratio: '16:9' } } }] }), /unsupported_media_parameter_combination/)
  assert.deepEqual(f.document(), before)
  assert.equal(f.imageModelCalls.length, 1)
  f.imageSelection.configured = false
  await f.revise('plan', { sealed: false, jobs: [{ ...frame, media: { kind: 'image', prompt: frame.media.prompt } }] })
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === frame.id)!.media, frame.media)
  assert.equal(f.imageModelCalls.length, 1, '旧请求未改参数时不依赖当前模型查询')
})

for (const configured of [false, true]) test(`missing image selection/defaults fails atomically without guessed values: configured=${configured}`, async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  f.imageSelection.configured = configured
  f.imageSelection.image_config = null
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: true, jobs: defaultFilmJobs() }), configured ? /production_image_defaults_required/ : /media_model_not_configured/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('automatic video defaults require user-confirmed settings and never invent generation duration', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  const video = defaultFilmJobs()[1]!
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [video] }), /production_video_settings_required/)
  await confirm(f, 'video_settings')
  const incomplete = { ...video, media: { ...video.media, parameters: {} } }
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [{ ...defaultFilmJobs()[0]!, media: { kind: 'image', prompt: '厨房' } }, incomplete] }), /invalid_canvas_production/)
  assert.deepEqual(f.document(), before)
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'invalid', kind: 'image', title: '非法显式值', dependsOn: [], media: { kind: 'image', prompt: '厨房', model: 'image-model', parameters: { quality: '1K', aspect_ratio: '4:3', count: 0 } } }] }), /invalid_canvas_production/)
  assert.deepEqual(f.document(), before)
})

test('automatic video defaults preserve confirmed false audio and explicit parameter values', async t => {
  const f = await fixture(t)
  f.videoConfig.params.push({ name: 'generate_audio', type: 'boolean', choices: [false, true] })
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.generateAudio, false)
  await f.revise('plan', { sealed: true, jobs: defaultFilmJobs() })
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.ok(video.media?.kind === 'video')
  assert.equal(video.media.parameters.generate_audio, false)
  await f.revise('plan', { sealed: false, jobs: [{ id: video.id, kind: video.kind, title: video.title, dependsOn: video.dependsOn, members: video.members, continuity: video.continuity, media: { kind: 'video', prompt: video.media!.prompt, references: [{ role: 'first_frame', jobId: 'reference' }], parameters: { duration_seconds: 8, aspect_ratio: '9:16', generate_audio: true, seed: 0 } } }] })
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === video.id)!.media!.parameters, { duration_seconds: 8, aspect_ratio: '9:16', resolution: '720p', generate_audio: true, seed: 0 })
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('omitted configuration on replanning preserves accepted requests across selection changes and restart', async t => {
  const f = await fixture(t, true); await toFilm(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const before = structuredClone(f.current().production!)
  f.imageSelection.model = 'different-default'
  f.imageSelection.configured = false
  f.restart()
  const jobs = before.jobs.filter(job => ['image', 'video', 'project'].includes(job.kind)).map(job => {
    const fields = Object.fromEntries(['id', 'kind', 'title', 'dependsOn', 'durationMs', 'order', 'members', 'media', 'continuity', 'imageRole'].filter(key => job[key as keyof typeof job] !== undefined).map(key => [key, structuredClone(job[key as keyof typeof job])]))
    if (job.media) {
      const media: Record<string, unknown> = { ...job.media }
      delete media.model
      delete media.parameters
      delete media.mode
      return { ...fields, media }
    }
    return fields
  })
  await f.revise('plan', { sealed: true, jobs })
  assert.deepEqual(f.current().production!.jobs, before.jobs, '省略参数不应清除批准、变更请求或新建任务')
  assert.equal(f.imageModelCalls.length, 0, '旧请求不能读取并套用新的默认模型')
  await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
})

async function restoreLegacyTiming(f: Awaited<ReturnType<typeof fixture>>, content = '# 分镜 01\n时长4秒，猫咪发现鱼。') {
  const production = structuredClone(f.current().production!)
  const shot = production.jobs.find(job => job.id === 'shot-01')!
  delete shot.timing
  delete shot.timingReview
  delete production.targetDurationMs
  production.storyboardSnapshots!.find(snapshot => snapshot.nodeId === shot.nodeId)!.content = content
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', content } },
    { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } },
  ] })
  return { shot, content, timing: { events: [{ kind: 'action', startMs: 0, endMs: 4000, description: '猫咪转头，视线落到鱼上并反应', basis: '文本估计：转头与视线落定，末尾保留反应时间' }] } }
}

async function toSequentialFilm(f: Awaited<ReturnType<typeof fixture>>, derived = false) {
  await toStoryboards(f, [1, 2].map(index => ({ id: `shot-0${index}`, kind: 'storyboard', title: `分镜0${index}`, durationMs: 2000, order: index, dependsOn: ['plan'] })))
  await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'reference', kind: 'image', imageRole: 'keyframe', title: '首镜首帧', dependsOn: [], media: { kind: 'image', prompt: '厨房中的橘猫', model: 'image-model', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    ...(derived ? [{ id: 'next-frame', kind: 'image', imageRole: 'keyframe', title: '实际尾帧换机位', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '以实际前镜尾帧切换机位，保持角色场景与道具', reference: { tailOfJobId: 'video-01' }, parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 } } }] : []),
    ...[1, 2].map(index => ({ id: `video-0${index}`, kind: 'video', title: `镜头${index}`, dependsOn: [], continuity: { ...continuity(index === 2 ? 'video-01' : undefined), ...(index === 2 && !derived ? { boundary: 'action' as const } : {}) }, members: [{ shotId: `shot-0${index}`, sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'video-model', prompt: '猫看向蓝碗', mode: 'image_to_video', parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' }, references: [{ role: 'first_frame', ...(index === 1 ? { jobId: 'reference' } : derived ? { jobId: 'next-frame' } : { tailOfJobId: 'video-01' }) }] } })),
    { id: 'project', kind: 'project', title: '逐段成片', dependsOn: ['video-01', 'video-02'] },
  ] })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
}

test('trusted segment cards persist acceptance separately from starting the next segment, including after restart', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  await f.call('run', { job_id: 'video-01' })
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
  const frame = { input: productionVideoInput(f.current().production!, first, f.document().nodes), data_url: `data:image/png;base64,${(await sharp({ create: { width: 4, height: 3, channels: 3, background: 'orange' } }).png().toBuffer()).toString('base64')}` }
  const before = f.document(), revision = f.current().production!.revision
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'video_review' }), /invalid_production_confirmation_kind/)
  await assert.rejects(f.call('compose', { job_id: 'project' }), /invalid_production_action/)
  for (const action of ['accept_segment', 'continue_segment', 'preview_film']) await assert.rejects(f.revise(action, { job_id: first.id, review_frame: frame }), /production_user_confirmation_required/)
  await assert.rejects(f.revise('continue_segment', { job_id: first.id }, true), /production_next_segment_unavailable/)
  await assert.rejects(f.revise('accept_segment', { job_id: first.id }, true), /production_video_frame_required/)
  await assert.rejects(f.revise('accept_segment', { job_id: first.id, review_frame: { ...frame, input: { ...frame.input, cutMs: 3000 } } }, true), /production_video_frame_required/)
  assert.deepEqual(f.document(), before, '无效验收不能留下确认问答或部分制作状态')
  await f.revise('accept_segment', { job_id: first.id, review_frame: frame }, true)
  await assert.rejects(f.call('accept_segment', { job_id: first.id, review_frame: frame, expected_revision: revision }, true), /production_revision_conflict/)
  f.restart()
  const read = await f.call('read'), execution = read.execution as ReturnType<typeof productionExecution>
  assert.equal(read.next_action, undefined)
  assert.equal(execution.active_video_job_id, 'video-01')
  assert.equal(execution.next_video_job_id, 'video-02')
  assert.deepEqual(execution.pending_approval_job_ids, [])
  assert.deepEqual(execution.run_job_ids, [])
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal((read.recovery as any).segment_card.next_job_id, 'video-02')
  await assert.rejects(f.revise('approve', { job_ids: ['next-frame'] }, true), /production_segment_not_selected/)
  await assert.rejects(f.call('run', { job_id: 'next-frame' }), /production_segment_not_selected/)
  await assert.rejects(f.revise('preview_film', {}, true), /production_dependencies_pending|production_video_review_required/)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
  const continued = await f.revise('continue_segment', { job_id: first.id }, true)
  assert.equal((continued.execution as ReturnType<typeof productionExecution>).active_video_job_id, 'video-02')
  assert.equal(f.current().production!.jobs.find(job => job.id === first.id)!.nextSegmentRequested, true)
  f.restart()
  assert.equal(productionExecution(f.current(), f.document()).active_video_job_id, 'video-02')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'next-frame' }); await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' })
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  await f.revise('accept_segment', { job_id: second.id, review_frame: { ...frame, input: productionVideoInput(f.current().production!, second, f.document().nodes) } }, true)
  assert.equal((await f.call('read')).next_action, undefined)
  const preview = await f.revise('preview_film', {}, true)
  const project = f.current().production!.jobs.find(job => job.kind === 'project')!
  assert.ok((preview.document as CanvasDocument).nodes.some(node => node.id === project.nodeId && node.type === 'media-project'))
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

function revisionVideoFields(job: NonNullable<TextCanvasNode['production']>['jobs'][number], prompt?: string) {
  return { id: job.id, kind: job.kind, title: job.title, dependsOn: job.dependsOn, members: job.members, continuity: job.continuity, media: job.media ? { ...job.media, prompt: prompt ?? job.media.prompt } : undefined }
}
async function acceptRevision(f: Awaited<ReturnType<typeof fixture>>, jobId: string, plan: Record<string, unknown>, approve = true) {
  const prepared = await f.revise('prepare_revision', { job_id: jobId, revision_plan: { instructions: '调整本段机位与角色表演，保留全部分镜动作、原文对白和镜长。', first: { kind: 'original' }, last: { kind: 'none' }, ...plan } })
  const pending = structuredClone(f.current().production!.confirmation!)
  assert.equal(pending.kind, 'segment_revision')
  assert.deepEqual((prepared.next_action as any).arguments.questions, pending.questions)
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: 'orange' } }).png().toBuffer()
  return f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[approve ? 0 : 2]!.label] })), revision_frames: (pending.revisionFrames ?? []).map(frame => ({ side: frame.side, frame, data_url: `data:image/png;base64,${bytes.toString('base64')}` })) }, true)
}
async function sealRevision(f: Awaited<ReturnType<typeof fixture>>) {
  await f.revise('plan', { sealed: true, jobs: f.current().production!.jobs.filter(job => job.kind === 'video' && job.status === 'pending' && job.revisionId).map(job => revisionVideoFields(job, '按本次用户确认的新画面与机位完整执行各成员镜，保留对白、动作与镜长；在已确认素材秒段内完成动作，交出指定结束状态。')) })
}
function revisionCapabilities(f: Awaited<ReturnType<typeof fixture>>) {
  f.videoConfig.modes.push('first_last_to_video', 'reference_image_to_video')
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [4, 6, 10] })
}

test('segment groups appear only on demand: planning and acceptance keep one group until continue creates the second', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  const videos = f.current().production!.jobs.filter(job => job.kind === 'video')
  const first = videos.find(job => job.id === 'video-01')!, second = videos.find(job => job.id === 'video-02')!
  const exists = (job: typeof first) => f.document().nodes.some(node => node.id === job.segmentGroupId)
  assert.equal(exists(first), true)
  assert.equal(exists(second), false, '登记全片任务不预建后段组')
  f.restart(); await f.call('read')
  await f.revise('plan', { sealed: true, jobs: [] })
  assert.equal(exists(second), false, '重开、read、重规划都不能铺开空片段组')
  await confirm(f, 'payment'); await f.call('run', { job_id: first.id }); await confirm(f, 'segment_review')
  assert.equal(exists(second), false, '采用本段不等于请求下一段')
  const counts = f.counts()
  await f.revise('continue_segment', { job_id: first.id }, true)
  assert.equal(exists(second), true, '点击下一段后才出现第二段组')
  assert.equal(f.current().production!.selectedVideoJobId, second.id)
  assert.deepEqual(f.counts(), counts, '建组不提交任何生成任务')
})

for (const protection of ['empty', 'renamed', 'locked', 'has-content'] as const) test(`old precreated future groups are cleaned without touching user work: ${protection}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  const created = await f.canvas.groupStoryAssets('s', { source_node_id: script.nodeId, kind: 'clips', segment_id: 'segment-2', segment_title: '片段 02', node_ids: [] })
  assert.equal(created.group!.id, second.segmentGroupId)
  if (protection === 'empty') await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const confirmationId = f.current().production!.confirmation?.id
  if (protection === 'renamed') await f.canvas.apply('s', { type: 'node.update', nodeId: created.group!.id, patch: { type: 'group', title: '用户自定义分组' } })
  if (protection === 'locked') await f.canvas.apply('s', { type: 'node.update', nodeId: created.group!.id, patch: { type: 'group', locked: true } })
  if (protection === 'has-content') {
    const text = await f.canvas.createText('s', { x: 0, y: 0, content: '保留我的素材说明', title: '我的说明' })
    await f.canvas.apply('s', { type: 'node.update', nodeId: text.node.id, patch: { type: 'text', groupId: created.group!.id } })
  }
  const before = structuredClone(f.current().production!.jobs), counts = f.counts()
  const result = await f.call('read')
  assert.equal(f.document().nodes.some(node => node.id === second.segmentGroupId), protection !== 'empty')
  assert.deepEqual(f.current().production!.jobs, before, '只清理空UI，不改任务、授权或供应商记录')
  assert.equal(result.revision, f.current().production!.revision)
  const saved = f.document(); f.restart(); await f.call('read')
  assert.deepEqual(f.document(), saved)
  if (confirmationId) {
    const pending = f.current().production!.confirmation!
    assert.equal(pending.id, confirmationId)
    assert.equal(pending.revision, f.current().production!.revision, '纯UI清理不使已经展示的确认失效')
    await f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true)
  }
  assert.deepEqual(f.counts(), counts)
})

for (const duplicate of ['missing', 'empty', 'renamed', 'locked'] as const) test(`next segment preserves legacy populated groups instead of backfilling an empty segment one: ${duplicate}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const first = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  const legacy = await f.canvas.groupStoryAssets('s', { source_node_id: script.nodeId, kind: 'clips', segment_id: first.id, segment_title: '片段 01 · 已有视频', node_ids: [] })
  const legacyId = legacy.group!.id
  const members = f.document().nodes.filter(node => node.groupId === first.segmentGroupId)
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    ...members.map(node => ({ type: 'node.update' as const, nodeId: node.id, patch: { type: node.type, groupId: legacyId } })),
    ...(duplicate === 'missing' ? [{ type: 'node.delete' as const, nodeId: first.segmentGroupId! }] : []),
    ...(duplicate === 'renamed' ? [{ type: 'node.update' as const, nodeId: first.segmentGroupId!, patch: { type: 'group' as const, title: '用户留存的空分组' } }] : []),
    ...(duplicate === 'locked' ? [{ type: 'node.update' as const, nodeId: first.segmentGroupId!, patch: { type: 'group' as const, locked: true } }] : []),
  ] })
  const counts = f.counts()
  const result = await f.revise('continue_segment', { job_id: first.id }, true)
  assert.equal(f.current().production!.selectedVideoJobId, 'video-02', '继续动作仍选真正的下一段')
  const repaired = f.current().production!.jobs.find(job => job.id === first.id)!
  assert.equal(repaired.segmentGroupId, legacyId, '按真实已有视频及稳定旧组身份校正持久绑定')
  assert.deepEqual(repaired.submitted, first.submitted)
  assert.deepEqual(repaired.videoReview, first.videoReview)
  assert.equal(f.document().nodes.find(node => node.id === first.nodeId)!.groupId, legacyId)
  assert.equal(f.document().nodes.some(node => node.id === first.segmentGroupId), duplicate === 'renamed' || duplicate === 'locked', '不补建片段1，清理空系统副本，但保留用户改名或锁定的组')
  assert.equal(result.revision, f.current().production!.revision, '返回修复后的最新版本，不能让下一次确认使用旧版本')
  const next = result.next_action as any
  if (next?.arguments.expected_revision !== undefined) assert.equal(next.arguments.expected_revision, result.revision)
  assert.deepEqual(f.counts(), counts)
  const saved = f.document()
  f.restart(); await f.call('read')
  assert.deepEqual(f.document(), saved, '重开后再次读取幂等，不反复补组或改版本')
})

test('segment group binding: preparing an ungenerated fifth segment keeps its selected group through frames, replanning and restart', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toStoryboards(f, Array.from({ length: 5 }, (_, index) => ({ id: `shot-0${index + 1}`, kind: 'storyboard', title: `分镜 ${index + 1}`, durationMs: 800, order: index + 1, dependsOn: ['plan'] })))
  await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    defaultFilmJobs()[0],
    ...Array.from({ length: 5 }, (_, index) => ({ id: `video-0${index + 1}`, kind: 'video', title: `片段 ${index + 1}`, dependsOn: [], continuity: continuity(), members: [{ shotId: `shot-0${index + 1}`, sourceStartMs: 0, sourceEndMs: 800 }], media: { kind: 'video', prompt: '橘猫发现鱼，保留完整动作。', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: 'reference' }] } })),
  ] })
  const original = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-05')!)
  const groupId = original.segmentGroupId!
  assert.ok(!f.document().nodes.some(node => node.id === groupId), '仅登记未来任务，不提前创建第五段空组')
  await f.revise('select_segment', { job_id: original.id }, true)
  const groups = f.document().nodes.filter(node => node.type === 'group').map(node => node.id).sort()
  await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', title: '我选中的片段 05' } })
  await acceptRevision(f, original.id, { first: { kind: 'new_image', prompt: '片段5的首帧：橘猫看向鱼，保持厨房场景。' } })
  assert.equal(f.current().production!.jobs.find(job => job.id === original.id)!.segmentGroupId, groupId)
  assert.deepEqual(f.document().nodes.filter(node => node.type === 'group').map(node => node.id).sort(), groups, '首次选择首尾方案不能另建修订卡片')
  await sealRevision(f)
  const selected = f.current().production!.jobs.find(job => job.id === original.id)!
  const imageId = selected.media?.kind === 'video' ? selected.media.references[0]!.jobId : undefined
  const image = f.current().production!.jobs.find(job => job.id === imageId)!
  await confirm(f, 'payment'); await f.call('run', { job_id: image.id })
  assert.equal(f.document().nodes.find(node => node.id === image.nodeId)!.groupId, groupId, '新首帧必须落入选中的片段5原组')
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: original.id })
  f.restart(); await f.call('read')
  const completed = f.current().production!.jobs.find(job => job.id === original.id)!
  assert.equal(completed.segmentGroupId, groupId)
  assert.equal(f.document().nodes.find(node => node.id === completed.nodeId)!.groupId, groupId)
  assert.equal(f.document().nodes.find(node => node.id === groupId)!.title, '我选中的片段 05')
  assert.deepEqual(f.document().nodes.filter(node => node.type === 'group').map(node => node.id).sort(), groups)
  assert.equal(f.requests.filter(request => request.kind === 'video').length, 1)
  assert.ok(f.current().production!.jobs.filter(job => job.kind === 'video' && job.id !== original.id).every(job => job.status === 'pending'))
  await acceptRevision(f, original.id, { first: { kind: 'none' }, settings: { mode: 'text_to_video' } })
  const revised = f.current().production!.jobs.find(job => job.id === original.id)!
  assert.notEqual(revised.segmentGroupId, groupId, '真正重做已有视频仍另存版本')
  assert.match(f.document().nodes.find(node => node.id === revised.segmentGroupId)!.title!, /我选中的片段 05 · 修订2$/)
  assert.ok(f.document().nodes.some(node => node.id === completed.nodeId && node.groupId === groupId), '保留旧视频与原卡片')
})

test('independent segment: select a later group before the first video exists and generate without whole-film sealing', async t => {
  const f = await fixture(t); revisionCapabilities(f); await toSequentialFilm(f)
  await assert.rejects(f.revise('select_segment', { job_id: 'video-02' }), /production_user_confirmation_required/)
  const selected = await f.revise('select_segment', { job_id: 'video-02' }, true)
  assert.equal((selected.execution as any).active_video_job_id, 'video-02')
  f.restart()
  assert.equal(productionExecution(f.current(), f.document()).active_video_job_id, 'video-02')
  await acceptRevision(f, 'video-02', { first: { kind: 'none' }, settings: { mode: 'text_to_video' } })
  const target = f.current().production!.jobs.find(job => job.id === 'video-02')!
  await f.revise('plan', { sealed: false, jobs: [revisionVideoFields(target, '只演本段猫咪发现鱼的完整动作，保留对白与镜长。')] })
  assert.equal(f.current().production!.sealed, false)
  await confirm(f, 'payment')
  const read = await f.call('read')
  assert.deepEqual((read.execution as any).run_job_ids, ['video-02'])
  await f.call('run', { job_id: 'video-02' })
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.status, 'pending')
  assert.equal(f.requests.filter(request => request.kind === 'video').length, 1)
  assert.equal(f.requests.at(-1)!.mode, 'text_to_video')
  assert.equal((await f.call('read')).next_action, undefined, '本段落盘即停，不自动切换其他片段')
})

test('independent segment: unaccepted earlier footage and unrelated timing reviews do not block selected first and last frames', async t => {
  const f = await fixture(t); revisionCapabilities(f); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' })
  const previous = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  await acceptRevision(f, 'video-02', { first: { kind: 'image', nodeId: image.nodeId }, last: { kind: 'image', nodeId: image.nodeId }, settings: { mode: 'first_last_to_video' } })
  const production = f.current().production!
  delete production.jobs.find(job => job.id === 'shot-01')!.timingReview
  await f.canvas.apply('s', undefined, () => ({ type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } }))
  await sealRevision(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' })
  const sent = f.requests.at(-1)!
  assert.equal(sent.mode, 'first_last_to_video')
  assert.deepEqual(sent.references!.map(ref => ref.role), ['first_frame', 'last_frame'])
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-01'), previous, '前段不被自动采用、改动或重做')
  const later = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-02')!)
  await acceptRevision(f, 'video-01', { first: { kind: 'image', nodeId: image.nodeId } })
  await sealRevision(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-02'), later, '重做过去片段不级联改变后段请求、素材或验收')
})

test('revision proposal can be declined without replacing any task, and new inputs require real capabilities', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toFilm(f)
  const original = structuredClone(f.current().production!.jobs), counts = f.counts()
  await acceptRevision(f, 'video-01', { first: { kind: 'new_image', prompt: '在厨房的新机位冻结起点。' } }, false)
  assert.deepEqual(f.current().production!.jobs, original)
  assert.equal(f.current().production!.revisions, undefined)
  await assert.rejects(f.revise('prepare_revision', { job_id: 'video-01', revision_plan: { instructions: '改机位', first: { kind: 'new_image', prompt: '新首帧' }, last: { kind: 'new_image', prompt: '新尾帧' }, settings: { mode: 'image_to_video' } } }), /production_revision_end_control_unsupported/)
  assert.deepEqual(f.current().production!.jobs, original)
  assert.deepEqual(f.counts(), counts)
  await acceptRevision(f, 'video-01', { first: { kind: 'new_image', prompt: '在厨房的新机位冻结起点。' } })
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.status, 'pending')
  assert.notEqual(f.current().production!.jobs.find(job => job.id === 'video-01')!.nodeId, original.find(job => job.id === 'video-01')!.nodeId)
  assert.deepEqual(f.current().production!.revisions![0]!.baseJobs, original)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_dependencies_pending/)
  assert.deepEqual(f.counts(), counts, '确认新版本不授权新首帧或视频')
})

test('revision start reselection saves against the segment model rather than the global model', async t => {
  const f = await fixture(t); revisionCapabilities(f); f.videoModelIds.add('model-B')
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await acceptRevision(f, 'video-01', { settings: { modelId: 'model-B' } })
  const counts = f.counts(), global = structuredClone(f.current().production!.videoSettings)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  assert.equal(f.current().production!.confirmation!.video!.modelId, 'model-B')
  await confirm(f, 'segment_start')
  assert.equal(f.current().production!.confirmation, undefined)
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(video.revisionSettings!.modelId, 'model-B')
  assert.equal(video.startChoice!.method, 'new_image')
  assert.deepEqual(f.current().production!.videoSettings, global)
  assert.deepEqual(f.counts(), counts, '保存起始方式不提交媒体或恢复旧请求')
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => label === '暂不决定')!)
  assert.equal(f.current().production!.jobs.find(job => job.id === video.id)!.startChoice!.method, 'paused')
})

test('original revision frame remains bound to the retained segment request after its predecessor is replaced', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const oldTail = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!)
  if (productionExecution(f.current(), f.document()).next_video_job_id) await f.revise('continue_segment', { job_id: 'video-01' }, true)
  await confirm(f, 'segment_start')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review')
  const retained = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-02')!)
  await acceptRevision(f, 'video-01', {}); await sealRevision(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review', undefined, 'blue')
  const newTail = f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!
  assert.notEqual(newTail.source, oldTail.source)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-02'), retained)
  await acceptRevision(f, 'video-02', { first: { kind: 'original' } })
  const revised = f.current().production!.jobs.find(job => job.id === 'video-02')!
  assert.equal(revised.media?.kind === 'video' && revised.media.references[0]!.nodeId, oldTail.nodeId, '原首帧取该段已提交请求，不能跟随前段当前尾帧漂移')
  assert.deepEqual(f.current().production!.revisions!.at(-1)!.baseJobs.find(job => job.id === retained.id)!.submitted, retained.submitted)
})

test('an adopted legacy segment without global settings uses its confirmed revision settings without rewriting old requests', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const legacy = structuredClone(f.current().production!)
  delete legacy.videoSettings
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  const old = structuredClone(legacy.jobs.find(job => job.id === 'video-01')!)
  await acceptRevision(f, 'video-01', {})
  assert.equal(f.current().production!.videoSettings, undefined)
  assert.deepEqual(f.current().production!.revisions![0]!.baseJobs.find(job => job.id === old.id), old)
  await sealRevision(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await f.revise('preview_film', {}, true)
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.equal(f.current().production!.videoSettings, undefined)
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

test('an adopted segment can use a retained later actual in-point as its end frame and produce a new project without replacing history', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  const fields = revisionVideoFields(second)
  fields.members = [{ shotId: 'shot-02', sourceStartMs: 1000, sourceEndMs: 3000 }]
  await f.revise('plan', { sealed: true, jobs: [fields] })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review')
  await f.revise('preview_film', {}, true)
  const original = structuredClone(f.current().production!), kept = structuredClone(original.jobs.find(job => job.id === 'video-02')!), oldProject = structuredClone(f.document().nodes.find(node => node.id === original.jobs.find(job => job.id === 'project')!.nodeId)!), storyboards = structuredClone(f.document().nodes.filter(node => node.type === 'text' && node.textRole === 'storyboard'))
  const counts = f.counts()
  await f.revise('prepare_revision', { job_id: 'video-01', revision_plan: { instructions: '改成更低机位，完整动作不变。', first: { kind: 'current_start' }, last: { kind: 'next_start' }, settings: { mode: 'first_last_to_video' } } })
  const pending = structuredClone(f.current().production!.confirmation!)
  assert.deepEqual(pending.revisionFrames!.map(frame => [frame.side, frame.captureMs]), [['first', 0], ['last', 1000]], '用后段真实剪辑入点，不是假设文件零点或计划图')
  assert.match(pending.questions[0]!.question, /原工程及人工剪辑不覆盖、也不自动迁移/)
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })), revision_frames: [] }, true), /production_revision_frame_required/)
  assert.deepEqual(f.current().production!.jobs, original.jobs)
  await acceptRevision(f, 'video-01', { ...pending.revisionPlan! })
  const production = f.current().production!, changed = production.jobs.find(job => job.id === 'video-01')!
  assert.deepEqual(production.jobs.find(job => job.id === 'video-02'), kept)
  assert.deepEqual(production.revisions![0]!.baseJobs, original.jobs)
  assert.equal(changed.media?.kind === 'video' && changed.media.mode, 'first_last_to_video')
  assert.deepEqual(changed.members, [{ shotId: 'shot-01', sourceStartMs: 2000, sourceEndMs: 4000 }], '余量分配明确，锁定的素材末帧就是核心出点')
  assert.deepEqual(f.counts(), counts)
  await sealRevision(f)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required/)
  f.videoResult.durationMs = 4500
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-01')!.members, [{ shotId: 'shot-01', sourceStartMs: 2500, sourceEndMs: 4500 }], '真实输出长于请求时仍锁定真实文件末尾，不把请求的4秒当作实际尾帧')
  await confirm(f, 'segment_review')
  await f.revise('preview_film', {}, true)
  const current = f.current().production!, project = f.document().nodes.find(node => node.id === current.jobs.find(job => job.id === 'project')!.nodeId)!
  assert.notEqual(project.id, oldProject.id)
  assert.deepEqual(f.document().nodes.find(node => node.id === oldProject.id), oldProject)
  assert.deepEqual(f.document().nodes.find(node => node.id === original.jobs.find(job => job.id === 'video-01')!.nodeId)?.id, original.jobs.find(job => job.id === 'video-01')!.nodeId)
  assert.equal(project.type === 'media-project' && project.durationMs, 4000)
  assert.deepEqual(f.document().nodes.filter(node => node.type === 'text' && node.textRole === 'storyboard'), storyboards)
  assert.deepEqual(f.counts(), { ...counts, submissions: counts.submissions + 1 })
  assert.equal(current.revisions![0]!.status, 'completed')
  assert.equal(productionState(f.current(), f.document()).ready, true)
})

test('revision can regenerate a chosen suffix with new actual-tail continuity and separate approvals', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const old = structuredClone(f.current().production!.jobs)
  await acceptRevision(f, 'video-01', { continueFromJobId: 'video-02' })
  const jobs = f.current().production!.jobs
  for (const id of ['video-01', 'video-02']) assert.notEqual(jobs.find(job => job.id === id)!.nodeId, old.find(job => job.id === id)!.nodeId)
  const continuation = jobs.find(job => job.id === 'video-02')!.media
  assert.equal(continuation?.kind === 'video' && continuation.references[0]!.tailOfJobId, 'video-01')
  await sealRevision(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_dependencies_pending|production_segment_not_selected/)
  await confirm(f, 'segment_review')
  f.restart()
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review')
  await f.revise('preview_film', {}, true)
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.deepEqual(f.counts(), { images: 1, submissions: 3, resumes: 0 })
})

test('revising an unknown accepted task archives its exact request and only resumes the original after restart', async t => {
  const f = await fixture(t, true); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const old = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  await acceptRevision(f, 'video-01', {})
  const fresh = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  f.restart()
  const read = await f.call('read')
  assert.ok((read.recovery as any).video_revision.archived_tasks.some((item: any) => item.node_id === old.nodeId))
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 }, '重启只读不自动复查或提交')
  await f.call('resume_version', { node_id: old.nodeId })
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-01'), fresh)
  const restored = f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === old.nodeId)!
  assert.equal(restored.status, 'completed')
  assert.deepEqual(restored.submitted, old.submitted)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
  await assert.rejects(f.call('resume_version', { node_id: fresh.nodeId }), /production_revision_task_unavailable/)
})

test('archived recovery rejects a manually filled placeholder and never claims it as the provider result', async t => {
  const f = await fixture(t, true); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const old = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  await acceptRevision(f, 'video-01', {})
  const fresh = structuredClone(f.current().production!.jobs.find(job => job.id === old.id)!)
  const imported = await f.canvas.createVideo('s', { sourcePath: 'result.mp4', replaceNodeId: old.nodeId, durationMs: 4000, width: 400, height: 300 })
  const manual = structuredClone(imported.node)
  f.restart()
  await assert.rejects(f.call('resume_version', { node_id: old.nodeId }), /canvas_generation_target_changed/)
  const archived = f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === old.nodeId)!
  assert.equal(archived.status, 'failed')
  assert.equal(archived.outputSource, undefined)
  assert.deepEqual(archived.submitted, old.submitted)
  assert.deepEqual(f.document().nodes.find(node => node.id === manual.id), manual)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === old.id), fresh)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('archived recovery rejects source replacement between verified generation and production writeback', async t => {
  const f = await fixture(t, true); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const nodeId = f.current().production!.jobs.find(job => job.id === 'video-01')!.nodeId
  await acceptRevision(f, 'video-01', {})
  const run = f.canvas.activity.run.bind(f.canvas.activity)
  f.canvas.activity.run = async (...args: any[]) => {
    const result = await (run as any)(...args)
    if (args[1].includes(nodeId)) await f.canvas.apply('s', { type: 'node.update', nodeId, patch: { type: 'video', source: 'assets/videos/manual-replacement.mp4' } })
    return result
  }
  await assert.rejects(f.call('resume_version', { node_id: nodeId }), /production_output_conflict/)
  const archived = f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === nodeId)!
  assert.equal(archived.status, 'failed')
  assert.equal(archived.outputSource, undefined)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
})

test('archived recovery rejects a mismatched saved request before querying the provider', async t => {
  const f = await fixture(t, true); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const nodeId = f.current().production!.jobs.find(job => job.id === 'video-01')!.nodeId
  await acceptRevision(f, 'video-01', {})
  const production = structuredClone(f.current().production!)
  const archived = production.revisions![0]!.baseJobs.find(job => job.nodeId === nodeId)!
  archived.submitted!.prompt = '不同于供应商持久任务的请求正文'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  await assert.rejects(f.call('resume_version', { node_id: nodeId }), /canvas_generation_request_mismatch/)
  assert.equal(f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === nodeId)!.status, 'failed')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('archived recovery reuses only the verified saved result and does not repeat the provider query', async t => {
  const f = await fixture(t, true); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const old = f.current().production!.jobs.find(job => job.id === 'video-01')!.nodeId
  await acceptRevision(f, 'video-01', {})
  await f.call('resume_version', { node_id: old })
  const saved = structuredClone(f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === old)!)
  f.restart()
  await f.call('resume_version', { node_id: old })
  assert.deepEqual(f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === old), saved)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
})

test('a live provider result completes its archived version instead of overwriting a newly authorized revision', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  let release!: () => void, accepted!: () => void
  const waiting = new Promise<void>(resolve => { accepted = resolve })
  f.videoResult.wait = async () => { accepted(); await new Promise<void>(resolve => { release = resolve }) }
  const original = f.call('run', { job_id: 'video-01' }); void original.catch(() => {})
  await waiting
  const oldNodeId = f.current().production!.jobs.find(job => job.id === 'video-01')!.nodeId
  t.after(() => release?.())
  await acceptRevision(f, 'video-01', {})
  await sealRevision(f)
  f.videoResult.wait = undefined
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  const current = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  release(); await original
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-01'), current)
  assert.equal(f.current().production!.revisions![0]!.baseJobs.find(job => job.nodeId === oldNodeId)!.status, 'completed')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

for (const timeout of [false, true]) test(`native frontend answers drive script to two-segment assembly without repeated gates: timeout=${timeout}`, async t => {
  const f = await fixture(t, timeout)
  let recovered = false
  const { createSourceLoader } = await import('../../../web/test/helpers/load-source.ts')
  const savedKinds: string[] = []
  const loader = createSourceLoader({ '@/services/design': { DESIGN_MEDIA_TIMEOUT_MS: 600000, designCall: async (tool: string, args: Record<string, unknown>) => {
    assert.equal(args.sessionId, 's')
    if (tool === 'canvas_get') return { document: f.document() }
    assert.equal(tool, 'canvas_production')
    savedKinds.push(f.current().production!.confirmation?.kind ?? String(args.action))
    return f.call(String(args.action), args, true)
  } } })
  const { useDesignCanvas: ui } = loader.load(loader.source('entities/design-canvas/store.ts'))
  ui.getState().reset()
  t.after(() => ui.getState().reset())
  const frame = `data:image/png;base64,${(await sharp({ create: { width: 4, height: 3, channels: 3, background: 'orange' } }).png().toBuffer()).toString('base64')}`
  const answerNext = async (kind: string) => {
    let read = await f.call('read'), next = read.next_action as any
    assert.equal(next.arguments.confirmation_kind ?? f.current().production!.confirmation?.kind, kind)
    if (next.tool === 'canvas_production') { read = await f.call(next.arguments.action, next.arguments); next = read.next_action }
    assert.equal(next.tool, 'AskUserQuestion', '真正签发并展示后才能接受用户回答')
    const pending = f.current().production!.confirmation!
    ui.setState({ documents: { s: f.document() } })
    const before = savedKinds.length
    const prepared = await ui.getState().prepareProductionQuestion('s', next.arguments.questions)
    await prepared.saveAnswer(pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })))
    assert.equal(savedKinds.length, before + 1, '每个回答必须真正写入一次，不能只回给Agent')
    assert.equal(f.current().production!.confirmation, undefined)
  }
  await f.call('initialize')
  await f.revise('write', { job_id: 'script', content: '# 剧本\n猫咪发现丢失的鱼。' })
  await recommend(f, 4000, 4000)
  await answerNext('duration'); await answerNext('advance')
  assert.equal(f.current().production!.stage, 'storyboard')
  await f.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫，厨房，鱼。' })
  await f.revise('plan', { sealed: true, jobs: [1, 2].map(index => ({ id: `shot-0${index}`, kind: 'storyboard', title: `分镜 ${index}`, durationMs: 2000, order: index, dependsOn: ['plan'] })) })
  await f.revise('write', { job_id: 'plan', content: '# 制作计划\n厨房同机位连续观察蓝碗。' })
  for (const index of [1, 2]) {
    const content = `# 分镜 ${index}\n时长：2 秒\n橘猫观察蓝碗。`
    await f.revise('write', { job_id: `shot-0${index}`, content, timing: { events: [{ kind: 'action', startMs: 0, endMs: 2000, description: '橘猫视线落定蓝碗', basis: '文本估计：观察与反应' }] } })
    await f.revise('review_timing', { job_id: `shot-0${index}`, expected_content: content, passed: true, notes: '逐句复核观察与反应完整，保持同机位衔接。' })
  }
  await answerNext('advance'); await answerNext('video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'reference', kind: 'image', imageRole: 'keyframe', title: '厨房首帧', dependsOn: [], media: { kind: 'image', prompt: '橘猫在厨房观察蓝碗', model: 'image-model', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    ...[1, 2].map(index => ({ id: `video-0${index}`, kind: 'video', title: `片段 ${index}`, dependsOn: [], continuity: { ...continuity(index === 2 ? 'video-01' : undefined), ...(index === 2 ? { boundary: 'action' as const } : {}) }, members: [{ shotId: `shot-0${index}`, sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'video-model', prompt: '橘猫继续观察蓝碗', mode: 'image_to_video', parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' }, references: [{ role: 'first_frame', ...(index === 1 ? { jobId: 'reference' } : { tailOfJobId: 'video-01' }) }] } })),
    { id: 'project', kind: 'project', title: '两段成片', dependsOn: ['video-01', 'video-02'] },
  ] })
  for (let step = 0; step < 20; step++) {
    const read = await f.call('read'), next = read.next_action as any
    if (!next) {
      const card = (read.recovery as any).segment_card
      if (!card) break
      ui.setState({ documents: { s: f.document() } })
      if (card.review_job_id) {
        const job = f.current().production!.jobs.find(job => job.id === card.review_job_id)!
        await ui.getState().production('s', { root_id: f.root.id, action: 'accept_segment', job_id: job.id, expected_revision: f.current().production!.revision, review_frame: { input: productionVideoInput(f.current().production!, job, f.document().nodes)!, data_url: frame } })
      } else if (card.next_job_id) {
        const nextJob = f.current().production!.jobs.find(job => job.id === card.next_job_id)!
        await ui.getState().production('s', { root_id: f.root.id, action: 'continue_segment', job_id: nextJob.continuity!.previousVideoJobId, expected_revision: f.current().production!.revision })
      } else if (card.preview_ready) {
        await ui.getState().production('s', { root_id: f.root.id, action: 'preview_film', expected_revision: f.current().production!.revision })
        break
      }
      continue
    }
    if (next.tool === 'AskUserQuestion' || next.arguments.action === 'prepare_confirmation') await answerNext(next.arguments.confirmation_kind ?? f.current().production!.confirmation!.kind)
    else {
      assert.ok(['run', 'compose'].includes(next.arguments.action), `出现未预期阻断：${JSON.stringify(next)}`)
      try { await f.call(next.arguments.action, next.arguments) } catch (error) {
        if (!timeout || recovered || !(error instanceof Error) || !error.message.includes('media_video_generation_timeout')) throw error
        recovered = true
        f.restart()
        assert.equal(((await f.call('read')).next_action as any).arguments.action, 'run', '重开后恢复原任务，不重新授权或重提付费生成')
      }
    }
  }
  assert.equal(recovered, timeout)
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.deepEqual(savedKinds, ['duration', 'advance', 'advance', 'video_settings', 'segment_start', 'image_review', 'accept_segment', 'continue_segment', 'segment_start', 'accept_segment', 'preview_film'])
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: timeout ? 1 : 0 })
  assert.equal(f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.kind === 'project')!.nodeId)?.type, 'media-project')
})

test('a following action segment combines the supported start and its displayed generation authorization', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await continueNext(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const options = f.current().production!.confirmation!.questions[0]!.options
  assert.ok(options.some(option => /上一段实际尾帧/.test(option.label)))
  assert.ok(options.some(option => /生成新首帧/.test(option.label)))
  assert.ok(options.some(option => /不使用首帧/.test(option.label)))
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  assert.deepEqual(productionExecution(f.current(), f.document()).continuity_issues, [])
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-02')!.approved, true)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' })
  assert.equal(f.requests.at(-1)!.mode, 'text_to_video')
  assert.deepEqual(f.requests.at(-1)!.references, [])
  assert.doesNotMatch(f.requests.at(-1)!.prompt, /按挂载首帧开始/)
  assert.equal((await f.call('read')).next_action, undefined)
  assert.ok(((await f.call('read')).recovery as any).segment_card.review_job_id)
})

test('current segment group exists before start choice, and frame adoption can authorize the displayed video atomically', async t => {
  const f = await fixture(t); await toFilm(f, false)
  const read = await f.call('read')
  const groups = f.document().nodes.filter(node => node.type === 'group' && node.title?.includes('片段 01'))
  assert.equal(groups.length, 1)
  const groupId = groups[0]!.id
  assert.equal(f.document().nodes.filter(node => node.groupId === groupId).length, 0, '起始方式未选择时只建片段组，不伪造已生成素材')
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'segment_start')
  await confirm(f, 'segment_start'); await confirm(f, 'payment')
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.approved, true)
  assert.notEqual(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true, '生成首帧的确认不能同时授权视频')
  await f.call('run', { job_id: 'reference' })
  assert.equal(f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.id === 'reference')!.nodeId)!.groupId, groupId)
  await confirm(f, 'image_review')
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, [])
  assert.equal(((await f.call('read')).next_action as any).arguments.job_id, 'video-01')
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(f.document().nodes.find(node => node.id === video.nodeId)!.groupId, groupId)
  assert.equal((await f.call('read')).next_action, undefined)
  assert.ok(((await f.call('read')).recovery as any).segment_card.review_job_id)
  await assert.rejects(f.revise('fail', { job_id: 'video-01', error: 'Agent自检认为不合格' }), /production_job_frozen/)
  assert.equal(f.counts().submissions, 1)
})

test('image review issues only the current execution scope and remains actionable with preserved unrelated images', async t => {
  const f = await fixture(t); await toFilm(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' })
  const production = structuredClone(f.current().production!)
  const reference = production.jobs.find(job => job.id === 'reference')!
  const image = f.document().nodes.find(node => node.id === reference.nodeId)!
  production.jobs.push({ id: 'preserved-frame', nodeId: 'preserved-image', kind: 'image', imageRole: 'keyframe', title: '保留的后镜旧首帧', status: 'completed', dependsOn: [], media: structuredClone(reference.media) })
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.create', node: { ...image, id: 'preserved-image' } },
    { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } },
  ] })
  assert.deepEqual(productionExecution(f.current(), f.document()).review_image_job_ids, ['reference'])
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  assert.deepEqual(f.current().production!.confirmation!.jobIds, ['reference'])
  assert.equal((prepared.next_action as any).tool, 'AskUserQuestion', '签发后不能仍要求重新签发同一个确认')
  const confirmationId = f.current().production!.confirmation!.id
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  assert.equal(f.current().production!.confirmation!.id, confirmationId, '相同输入应复用待回答的问题')
  await confirm(f, 'image_review')
  const continued = await f.call('read')
  assert.equal((continued.next_action as any).arguments.action, 'run')
  await confirm(f, 'payment')
  assert.equal(((await f.call('read')).next_action as any).arguments.job_id, 'video-01')
  assert.equal(f.current().production!.jobs.find(job => job.id === 'preserved-frame')!.reviewedSource, undefined)
})

test('saving a script exposes its adoption gate and keeps the stage in progress until a real answer', async t => {
  const f = await fixture(t)
  await f.call('initialize', { target_duration_ms: 4000 }, true)
  const written = await f.revise('write', { job_id: 'script', content: '# 剧本\n猫咪发现丢失的鱼。' })
  assert.equal((written.next_action as any).arguments.confirmation_kind, 'advance')
  assert.deepEqual((written.agent_plan as any).entries.map((entry: any) => entry.status), ['in_progress', 'pending', 'pending'])
  assert.equal(f.current().production!.stage, 'script')
  await assert.rejects(f.revise('advance'), /production_user_confirmation_required/)
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'shot-01', kind: 'storyboard', title: '分镜 01', dependsOn: [] }] }), /production_wrong_stage/)
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'advance' })
  assert.equal((prepared.next_action as any).tool, 'AskUserQuestion')
  assert.match(f.current().production!.confirmation!.questions[0]!.question, /剧本已保存/)
  f.restart()
  assert.equal(((await f.call('read')).next_action as any).tool, 'AskUserQuestion')
  await confirm(f, 'advance', () => '需要修改')
  assert.equal(f.current().production!.stage, 'script')
  assert.equal(f.current().production!.jobs.length, 1)
  await confirm(f, 'advance')
  assert.equal(f.current().production!.stage, 'storyboard')
  assert.deepEqual(productionPlanEntries(f.current(), f.document()).map(entry => entry.status), ['completed', 'in_progress', 'pending'])
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

for (const blocker of ['missing-group', 'hidden-group', 'locked-group', 'locked-member', 'busy-member'] as const) test(`storyboard delivery must verify the real group entry before claiming it is clickable: ${blocker}`, async t => {
  const f = await fixture(t)
  await f.call('initialize', { stop_after: 'storyboard', target_duration_ms: 4000 }, true)
  await toStoryboards(f)
  const shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const member = f.document().nodes.find(node => node.id === shot.nodeId)!
  const groupId = member.groupId!
  assert.ok(groupId)
  if (blocker === 'missing-group') await f.canvas.apply('s', { type: 'node.update', nodeId: member.id, patch: { type: 'text', groupId: null } })
  if (blocker === 'hidden-group') await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', hidden: true } })
  if (blocker === 'locked-group') await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', locked: true } })
  if (blocker === 'locked-member') await f.canvas.apply('s', { type: 'node.update', nodeId: member.id, patch: { type: 'text', locked: true } })
  const before = f.document()
  const assertBlocked = async () => {
    const result = await f.call('read')
    assert.equal(productionState(f.current(), f.document()).ready, true, '制作完成不等于入口可用')
    assert.equal((result.recovery as any).storyboard_complete, undefined)
    assert.equal((result.recovery as any).storyboard_video_entry.ready, false)
    assert.match((result.recovery as any).storyboard_video_entry.blocked_reason, blocker.includes('locked') ? /已锁定/ : blocker === 'busy-member' ? /正在处理/ : /没有可用的分镜组入口/)
    assert.deepEqual((result.recovery as any).storyboard_video_entry.group_ids, [])
    assert.deepEqual(f.document(), before, 'read 不能自动解锁、重建或重排用户的分组')
    assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  }
  if (blocker === 'busy-member') {
    await f.canvas.activity.run('s', [member.id], 'processing', assertBlocked)
    assert.equal(((await f.call('read')).recovery as any).storyboard_video_entry.ready, true, '活动结束后入口立即恢复')
  } else await assertBlocked()
})

test('storyboard entry persists its stop boundary and only the group button adopts it into film', async t => {
  const f = await fixture(t)
  await f.call('initialize', { stop_after: 'storyboard', target_duration_ms: 4000 }, true)
  await toStoryboards(f)
  const before = f.document()
  for (let read = 0; read < 2; read++) {
    f.restart()
    const result = await f.call('read')
    assert.equal(result.next_action, undefined)
    assert.equal((result.recovery as any).storyboard_complete.root_id, f.root.id)
    assert.equal((result.recovery as any).storyboard_video_entry.ready, true)
    assert.deepEqual((result.recovery as any).storyboard_video_entry.group_ids, (result.recovery as any).storyboard_complete.group_ids)
    assert.match((result.recovery as any).storyboard_complete.note, /本轮执行结束后/)
    assert.deepEqual((result.agent_plan as any).entries.map((entry: any) => entry.status), ['completed', 'completed', 'pending'])
    assert.deepEqual(f.document(), before, '停止点和重读不能改变已生成的分镜及画布排布')
  }
  await f.call('initialize')
  assert.equal(f.current().production!.stopAfter, 'storyboard', 'Agent重新初始化不能解除停止点')
  await assert.rejects(f.revise('advance'), /production_user_confirmation_required/)
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'advance' }), /production_storyboard_button_required/)
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'image', kind: 'image', title: '不能提前准备图片', dependsOn: [] }] }), /production_wrong_stage/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  await f.revise('advance', {}, true)
  assert.equal(f.current().production!.stage, 'film')
  assert.equal(f.current().production!.stopAfter, undefined)
  assert.ok(f.current().production!.storyboardSnapshots!.length)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_settings')
  for (const node of before.nodes.filter(node => node.id !== f.root.id)) assert.deepEqual(f.document().nodes.find(item => item.id === node.id), node)
})

test('resuming storyboard generation replaces an old advance question without accepting its stale answer', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'advance' })
  const pending = f.current().production!.confirmation!
  await f.call('initialize', { stop_after: 'storyboard' }, true)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal((await f.call('read')).next_action, undefined)
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) }, true), /production_confirmation_changed/)
  assert.equal(f.current().production!.stage, 'storyboard')
})

test('storyboard metadata recovery follows Host write then review, never the film-only repair_timing action', async t => {
  const f = await fixture(t)
  await f.call('initialize', { stop_after: 'storyboard', target_duration_ms: 4000 }, true)
  await toStoryboards(f)
  const original = structuredClone(f.current().production!)
  const shot = original.jobs.find(job => job.kind === 'storyboard')!
  const content = (f.document().nodes.find(node => node.id === shot.nodeId) as TextCanvasNode).content
  const legacy = structuredClone(original)
  delete legacy.jobs.find(job => job.id === shot.id)!.timing
  delete legacy.jobs.find(job => job.id === shot.id)!.timingReview
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  f.restart()
  const read = await f.call('read')
  const recovery = (read.recovery as any).timing_repair
  const next = read.next_action as { arguments: Record<string, unknown>; required_arguments: string[] }
  assert.equal(recovery.action, 'write')
  assert.equal(next.arguments.action, 'write')
  assert.equal(next.arguments.job_id, shot.id)
  assert.deepEqual(next.required_arguments, ['content', 'expected_source_content', 'timing'])
  const before = f.document()
  await assert.rejects(f.revise('repair_timing', { job_id: shot.id, expected_content: content, timing: shot.timing }), /production_wrong_stage/)
  assert.deepEqual(f.document(), before, '被拒绝的 film 专用动作不能修改分镜记录')
  const repaired = await f.revise('write', { ...next.arguments, expected_content: content, content, timing: shot.timing })
  assert.equal((repaired.next_action as any).arguments.action, 'review_timing')
  const reviewed = await f.revise('review_timing', { job_id: shot.id, expected_content: content, passed: true, notes: '第二遍核对原文，完整转头与视线落定反应可在原四秒内完成；只恢复估时元数据，文本估计而非实测。' })
  assert.ok((reviewed.recovery as any).storyboard_complete)
  assert.equal(reviewed.next_action, undefined)
  assert.equal(f.current().production!.stage, 'storyboard')
  assert.equal(f.current().production!.stopAfter, 'storyboard')
  assert.equal(f.current().production!.targetDurationMs, original.targetDurationMs)
  assert.deepEqual(f.current().production!.jobs.map(job => [job.id, job.nodeId, job.status]), original.jobs.map(job => [job.id, job.nodeId, job.status]))
  for (const node of before.nodes.filter(node => node.id !== f.root.id)) assert.deepEqual(f.document().nodes.find(item => item.id === node.id), node)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('the video button cannot adopt incomplete, edited or concurrently revised storyboards', async t => {
  const f = await fixture(t)
  await f.call('initialize', { stop_after: 'storyboard', target_duration_ms: 4000 }, true)
  await toStoryboards(f)
  const revision = f.current().production!.revision
  const shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const node = f.document().nodes.find(node => node.id === shot.nodeId) as TextCanvasNode
  await f.canvas.apply('s', { type: 'node.update', nodeId: node.id, patch: { type: 'text', content: `${node.content}\n猫咪停下观察。` } })
  await assert.rejects(f.revise('advance', {}, true), /production_storyboard_not_ready/)
  const edited = await f.call('read')
  assert.equal((edited.recovery as any).storyboard_complete, undefined)
  await f.revise('review_timing', { job_id: shot.id, expected_content: `${node.content}\n猫咪停下观察。`, passed: true, notes: '重读新增观察反应后核对，完整动作仍在四秒内完成。' })
  await assert.rejects(f.call('advance', { expected_revision: revision }, true), /production_revision_conflict/)
  await f.revise('advance', {}, true)
  assert.equal(f.current().production!.stage, 'film')
})

test('reviewing all storyboards exposes a separate adoption gate before film preparation', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const node = f.document().nodes.find(node => node.id === shot.nodeId) as TextCanvasNode
  const reviewed = await f.revise('review_timing', { job_id: shot.id, expected_content: node.content, passed: true, notes: '重读完整动作，四秒内完成转头与反应，切点在视线落定后。' })
  assert.equal((reviewed.next_action as any).arguments.confirmation_kind, 'advance')
  assert.deepEqual((reviewed.agent_plan as any).entries.map((entry: any) => entry.status), ['completed', 'in_progress', 'pending'])
  await assert.rejects(f.revise('advance'), /production_user_confirmation_required/)
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'image', kind: 'image', title: '不能提前准备首帧', dependsOn: [] }] }), /production_wrong_stage/)
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'advance' })
  assert.equal((prepared.next_action as any).tool, 'AskUserQuestion')
  assert.match(f.current().production!.confirmation!.questions[0]!.question, /分镜及逐镜时长复核已保存/)
  await confirm(f, 'advance', () => '暂不确认')
  f.restart()
  assert.equal(f.current().production!.stage, 'storyboard')
  assert.equal(f.current().production!.storyboardSnapshots, undefined)
  await confirm(f, 'advance')
  assert.equal(f.current().production!.stage, 'film')
  assert.deepEqual(productionPlanEntries(f.current(), f.document()).map(entry => entry.status), ['completed', 'completed', 'in_progress'])
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('each segment requires a trusted start choice and can pause without generation or repeated questions', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await continueNext(f)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'segment_start')
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_segment_start_confirmation_required/)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  assert.equal(pending.questions[0]!.options.some(option => /上一段/.test(option.label)), false)
  assert.ok(pending.questions[0]!.options.some(option => /直接生成视频/.test(option.label)))
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) }), /production_user_confirmation_required/)
  await confirm(f, 'segment_start', () => '暂不决定')
  assert.equal((await f.call('read')).next_action, undefined)
  assert.equal((await f.call('read')).next_action, undefined)
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_segment_start_paused/)
  await confirm(f, 'segment_start', () => '我想先改猫的位置，再决定怎么生成')
  assert.equal((await f.call('read')).next_action, undefined, '自由输入修改要求也暂停，不默认选择或反复弹窗')
  await confirm(f, 'segment_start')
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.startChoice!.method, 'new_image')
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'run')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('explicit start reselection is displayed before authorized work and pending image review', async t => {
  const f = await fixture(t); await toFilm(f); await confirm(f, 'payment')
  const approved = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01'))
  const opened = await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  assert.equal((opened.next_action as any).tool, 'AskUserQuestion')
  assert.deepEqual((opened.execution as ReturnType<typeof productionExecution>).run_job_ids, [])
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_segment_start_confirmation_required/)
  await confirm(f, 'segment_start')
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-01'), approved, '相同方式不撤销尚未变化的授权')
  await f.call('run', { job_id: 'reference' })
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'image_review')
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.retired, true)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('a start question invalidated by a plan revision is refreshed instead of falling through to generation approval', async t => {
  const f = await fixture(t); await toFilm(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const old = f.current().production!.confirmation!, video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  await f.revise('plan', { sealed: true, jobs: [{ id: video.id, kind: video.kind, title: '修订后的镜头', dependsOn: video.dependsOn, media: video.media, members: video.members, continuity: video.continuity }] })
  const action = (await f.call('read')).next_action as any
  assert.equal(action.arguments.confirmation_kind, 'segment_start')
  const refreshed = await f.call(action.arguments.action, action.arguments)
  assert.equal((refreshed.next_action as any).tool, 'AskUserQuestion')
  assert.notEqual(f.current().production!.confirmation!.id, old.id)
  assert.match(f.current().production!.confirmation!.questions[0]!.question, /修订后的镜头/)
  await confirm(f, 'segment_start', () => '暂不决定')
  assert.equal((await f.call('read')).next_action, undefined)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a missing new-frame plan can be paused and reselected through the actual next action', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => label === '生成新首帧')!)
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'plan')
  await confirm(f, 'segment_start', () => '暂不决定')
  assert.equal((await f.call('read')).next_action, undefined)
  f.restart()
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /上一段实际尾帧/.test(label))!)
  const next = (await f.call('read')).next_action as any
  assert.equal(next.arguments.action, 'run', '恢复完整方案后，选项展示与实际授权使用同一封口规则')
  await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

for (const predecessor of ['missing', 'wrong'] as const) test(`second segment offers the actual previous tail despite ${predecessor} continuity linkage`, async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review'); await continueNext(f)
  const production = structuredClone(f.current().production!)
  const second = production.jobs.find(job => job.id === 'video-02')!
  if (predecessor === 'missing') delete second.continuity!.previousVideoJobId
  else second.continuity!.previousVideoJobId = second.id
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  assert.ok(pending.questions[0]!.options.some(option => /使用上一段实际尾帧/.test(option.label)))
  assert.doesNotMatch(pending.questions[0]!.question, /暂不可用/)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /使用上一段实际尾帧/.test(label))!)
  const selected = f.current().production!.jobs.find(job => job.id === second.id)!
  assert.equal(selected.continuity!.previousVideoJobId, 'video-01')
  assert.equal(selected.startChoice!.method, 'previous_tail')
  assert.deepEqual(selected.media?.kind === 'video' && selected.media.references, [{ role: 'first_frame', tailOfJobId: 'video-01' }])
  await f.call('run', { job_id: second.id })
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.ok(f.requests.filter(request => request.kind === 'video').at(-1)!.references![0]!.source_path.endsWith(first.videoReview!.tailFrame!.source))
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

for (const unavailable of ['unreviewed', 'changed_tail'] as const) test(`missing previous-tail options explain why without using a planned frame: ${unavailable}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' })
  if (unavailable === 'changed_tail') {
    await confirm(f, 'segment_review')
    const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
    await f.canvas.apply('s', { type: 'node.update', nodeId: first.videoReview!.tailFrame!.nodeId, patch: { type: 'image', source: 'assets/images/changed-tail.png' } })
  }
  await f.revise('select_segment', { job_id: 'video-02' }, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const question = f.current().production!.confirmation!.questions[0]!
  assert.match(question.question, /上一段「镜头1」的实际尾帧暂不可用/)
  assert.match(question.question, /先确认.*剪辑范围或尾帧素材/)
  assert.ok(question.options.every(option => !/使用上一段实际尾帧/.test(option.label)))
  assert.ok(question.options.some(option => /生成新首帧/.test(option.label)))
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('first-last start choices disclose the planned ending and keep missing end frames in planning', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review'); await continueNext(f)
  f.videoConfig.modes.push('first_last_to_video')
  const production = structuredClone(f.current().production!)
  production.videoSettings = { ...production.videoSettings!, mode: 'first_last_to_video', endFrameControl: true }
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  assert.match(pending.questions[0]!.options.find(option => /生成新首帧/.test(option.label))!.label, /和计划尾帧/)
  const tail = pending.questions[0]!.options.find(option => /使用上一段实际尾帧/.test(option.label))!
  assert.match(tail.description, /仍需准备并采用本段计划尾帧/)
  assert.doesNotMatch(tail.description, /不额外生图|选择即确认生成/)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /使用上一段实际尾帧/.test(label))!)
  assert.equal(productionExecution(f.current(), f.document()).start_plan_required, true)
  assert.deepEqual(productionExecution(f.current(), f.document()).run_job_ids, [])
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'plan')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  assert.equal(second.media?.kind, 'video')
  if (second.media?.kind !== 'video') throw new Error('fixture')
  await f.revise('plan', { sealed: false, jobs: [
    { id: 'second-last', kind: 'image', imageRole: 'keyframe', title: '片段二计划尾帧', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '保持厨房角色和蓝碗，猫视线落定', reference: { tailOfJobId: 'video-01' }, parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 } } },
    { id: second.id, kind: 'video', title: second.title, dependsOn: [], continuity: second.continuity, members: [{ shotId: 'shot-02', sourceStartMs: 2000, sourceEndMs: 4000 }], media: { ...second.media, references: [...second.media.references, { role: 'last_frame', jobId: 'second-last' }] } },
  ] })
  assert.equal(productionExecution(f.current(), f.document()).start_plan_required, false)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'second-last' })
  assert.deepEqual(f.counts(), { images: 2, submissions: 1, resumes: 0 }, '计划尾帧尚未采用时不能提交视频')
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: second.id })
  const request = f.requests.filter(request => request.kind === 'video').at(-1)!
  assert.equal(request.mode, 'first_last_to_video')
  assert.deepEqual(request.references!.map(ref => ref.role), ['first_frame', 'last_frame'])
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.ok(request.references![0]!.source_path.endsWith(first.videoReview!.tailFrame!.source))
  await confirm(f, 'segment_review')
  assert.equal(f.current().production!.jobs.find(job => job.id === second.id)!.videoReview!.tailFrame!.captureMs, 3999)
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

for (const derived of [false, true]) test(`a text-generated first segment supports actual-tail continuation: derived=${derived}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f, derived)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  assert.deepEqual(productionExecution(f.current(), f.document()).continuity_issues, [])
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  await assert.rejects(f.call('run', { job_id: derived ? 'next-frame' : 'video-02' }), /production_segment_not_selected/)
  await confirm(f, 'segment_review')
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!, tail = first.videoReview!.tailFrame!
  await confirm(f, 'segment_start'); await confirm(f, 'payment')
  if (derived) {
    await f.call('run', { job_id: 'next-frame' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
    assert.ok(f.requests.some(request => request.kind === 'image' && request.source_path?.endsWith(tail.source)))
  }
  await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review'); await f.revise('preview_film', {}, true)
  assert.deepEqual(f.requests.filter(request => request.kind === 'video').map(request => request.mode), ['text_to_video', 'image_to_video'])
  if (!derived) assert.ok(f.requests.filter(request => request.kind === 'video')[1]!.references![0]!.source_path.endsWith(tail.source))
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.deepEqual(f.counts(), { images: derived ? 2 : 1, submissions: 2, resumes: 0 })
})

test('replanning a terminal failed video permits start reselection while retaining its archived request', async t => {
  const f = await fixture(t, 'media_video_generation_failed:bad-video'); await toFilm(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_failed/)
  const original = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  await f.revise('plan', { sealed: true, jobs: [{ id: original.id, kind: original.kind, title: original.title, dependsOn: original.dependsOn, members: original.members, continuity: original.continuity, media: { ...original.media!, prompt: `${original.media!.prompt}，修正动作后重新生成` } }] })
  const revised = f.current().production!.jobs.find(job => job.id === original.id)!
  assert.equal(revised.nodeId, original.nodeId)
  assert.equal(revised.status, 'pending')
  assert.equal(revised.submitted, undefined)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  assert.equal(revised.approved, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === revised.id)!.approved, true)
  await confirm(f, 'payment'); await f.call('run', { job_id: revised.id })
  const history = join(f.workspace, '.monkeyai/design/canvas/generation-tasks/s/history', original.nodeId)
  const archived = JSON.parse(readFileSync(join(history, readdirSync(history)[0]!), 'utf8'))
  assert.deepEqual(archived.request, original.submitted)
  assert.equal(archived.task.id, 'video-task')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

test('text start removes unused image work and authorizes only the displayed text video without claiming a mounted frame', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(video.media?.kind === 'video' && video.media.mode, 'text_to_video')
  assert.equal(f.current().production!.jobs.some(job => job.id === 'reference'), false)
  assert.equal(video.approved, true)
  await confirm(f, 'payment'); await f.call('run', { job_id: video.id })
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 0 })
  assert.equal(f.requests.at(-1)!.mode, 'text_to_video')
  assert.deepEqual(f.requests.at(-1)!.references, [])
  assert.doesNotMatch(f.requests.at(-1)!.prompt, /按挂载首帧开始/)
  assert.equal((await f.call('read')).next_action, undefined)
  assert.ok(((await f.call('read')).recovery as any).segment_card.review_job_id)
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' }), /production_segment_start_unavailable/)
})

test('an unchanged start question survives restart and saves directly without re-signing or authorizing hidden work', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  f.restart()
  for (let index = 0; index < 2; index++) {
    const next = (await f.call('read')).next_action as any
    assert.equal(next.tool, 'AskUserQuestion')
    assert.deepEqual(next.arguments.questions, pending.questions)
    assert.equal(f.current().production!.confirmation!.id, pending.id)
  }
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.startChoice!.method, 'new_image')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('reopening a legacy tail-start question refreshes its wording instead of blaming unchanged model capabilities', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review'); await continueNext(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const production = structuredClone(f.current().production!), old = production.confirmation!
  old.questions[0]!.options.find(option => /使用上一段实际尾帧/.test(option.label))!.description = '接着上一段结束画面拍，不额外生图。'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  f.restart()
  const before = f.document(), counts = f.counts()
  const answers = old.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options.find(option => /使用上一段实际尾帧/.test(option.label))!.label] }))
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: old.id, answers }, true), /production_segment_start_changed/)
  assert.deepEqual(f.document(), before)
  const next = (await f.call('read')).next_action as any
  assert.equal(next.tool, 'canvas_production')
  assert.equal(next.arguments.action, 'prepare_confirmation')
  assert.equal(next.arguments.confirmation_kind, 'segment_start')
  await f.call(next.arguments.action, next.arguments)
  const pending = f.current().production!.confirmation!
  assert.notEqual(pending.id, old.id)
  assert.deepEqual(pending.video, old.video, '模型、可选模式和任务都没有变化，只有旧版文案需重签')
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options.find(option => /使用上一段实际尾帧/.test(option.label))!.label] })) }, true)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-02')!.startChoice!.method, 'previous_tail')
  assert.deepEqual(f.counts(), counts, '刷新和保存选项都不能重新生成或重复收费')
})

test('changed actual tails invalidate the displayed choice as changed media rather than changed model capabilities', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review'); await continueNext(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!, first = f.current().production!.jobs.find(job => job.id === 'video-01')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: first.videoReview!.tailFrame!.nodeId, patch: { type: 'image', source: 'assets/images/replaced-after-question.png' } })
  const before = f.document()
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('start choices revalidate current capabilities and cannot offer unavailable modes or a tail on the opening', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  f.videoConfig.modes = ['image_to_video']
  const next = (await f.call('read')).next_action as any
  assert.equal(next.tool, 'canvas_production')
  assert.equal(next.arguments.confirmation_kind, 'segment_start', '真实能力变化也应在展示前发现并重签')
  const before = f.document()
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) }, true), /production_video_capabilities_changed/)
  assert.deepEqual(f.document(), before)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  assert.equal(f.current().production!.confirmation!.questions[0]!.options.some(option => /直接生成视频|上一段/.test(option.label)), false)
})

test('start options intersect per-mode parameter limits and cannot be forged through plan', async t => {
  const f = await fixture(t); await toFilm(f, false)
  f.videoConfig.limits = { text_to_video: { resolution: { choices: ['1080p'] } } }
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  assert.equal(f.current().production!.confirmation!.questions[0]!.options.some(option => /直接生成视频/.test(option.label)), false, '模型支持文生但当前已确认的720p不支持，不能静默改分辨率')
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'video-01', kind: 'video', title: '绕过真实确认', dependsOn: [], startChoice: { method: 'text', mode: 'text_to_video' } }] }), /invalid_production_job/)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_segment_start_confirmation_required/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a text-only model can confirm its first segment without inventing an unsupported image mode', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['text_to_video']
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: false, jobs: [
    { id: 'video', kind: 'video', title: '无首帧片头', dependsOn: [], continuity: continuity(), members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', prompt: '猫看向蓝碗', mode: 'text_to_video', references: [], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' } } },
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['video'] },
  ] })
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  assert.match(f.current().production!.confirmation!.questions[0]!.options[0]!.label, /按推荐：不使用首帧/)
  await confirm(f, 'segment_start')
  assert.equal(f.current().production!.sealed, true)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video' })
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 0 })
})

test('a following segment confirms its real tail or loops through a newly planned and reviewed keyframe', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await continueNext(f)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'segment_start')
  await continueNext(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const options = f.current().production!.confirmation!.questions[0]!.options
  assert.match(options[0]!.label, /按推荐：使用上一段实际尾帧/)
  assert.equal(options.some(option => /直接生成视频/.test(option.label)), true, '模型支持时由用户决定是否放弃首帧图像约束')
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => label === '生成新首帧')!)
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'plan')
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_segment_start_plan_required/)
  const video = f.current().production!.jobs.find(job => job.id === 'video-02')!
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'reframed', kind: 'image', imageRole: 'keyframe', title: '本段换机位首帧', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '从实际尾帧调整机位，保持动作起点和角色身份', reference: { tailOfJobId: 'video-01' }, parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    { id: video.id, kind: video.kind, title: video.title, dependsOn: [], members: video.members, continuity: video.continuity, media: { ...video.media!, references: [{ role: 'first_frame', jobId: 'reframed' }] } },
  ] })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reframed' })
  await assert.rejects(f.call('run', { job_id: video.id }), /production_image_review_required|production_payment_confirmation_required/)
  await confirm(f, 'image_review', () => '需要修改')
  assert.equal((await f.call('read')).next_action, undefined)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /上一段实际尾帧/.test(label))!)
  assert.ok(f.document().nodes.some(node => node.id === f.current().production!.jobs.find(job => job.id === 'reframed')!.nodeId), '放弃修改图仍保留实际素材')
  await confirm(f, 'payment'); await f.call('run', { job_id: video.id })
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

test('first frame review can repeat revisions without reverting stages, overwriting old images or generating video early', async t => {
  const f = await fixture(t); await toFilm(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' })
  let previousId = 'reference'
  const preserved: any[] = []
  for (const id of ['frame-fix-1', 'frame-fix-2']) {
    const previous = f.current().production!.jobs.find(job => job.id === previousId)!
    preserved.push(structuredClone(f.document().nodes.find(node => node.id === previous.nodeId)))
    await confirm(f, 'image_review', () => '需要修改')
    assert.equal((await f.call('read')).next_action, undefined)
    const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
    await f.revise('plan', { sealed: true, jobs: [
      { id, kind: 'image', imageRole: 'keyframe', title: '按用户要求修改首帧', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '纠正猫的位置，只表现镜头起点', reference: { jobId: previousId }, parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
      { id: video.id, kind: video.kind, title: video.title, dependsOn: [], members: video.members, continuity: video.continuity, media: { ...video.media!, references: [{ role: 'first_frame', jobId: id }] } },
    ] })
    await assert.rejects(f.call('run', { job_id: id }), /production_payment_confirmation_required/)
    await confirm(f, 'payment'); await f.call('run', { job_id: id })
    await assert.rejects(f.call('run', { job_id: video.id }), /production_image_review_required|production_payment_confirmation_required/)
    assert.equal(f.counts().submissions, 0)
    assert.equal(f.current().production!.stage, 'film')
    previousId = id
  }
  for (const node of preserved) assert.deepEqual(f.document().nodes.find(item => item.id === node.id), node)
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.counts(), { images: 3, submissions: 1, resumes: 0 })
})

test('switching away from a failed first frame retains its paid record without blocking completion or asking to regenerate it', async t => {
  const f = await fixture(t, false, 'media_generation_failed:bad-image'); await toFilm(f)
  await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'reference' }), /media_generation_failed/)
  const original = structuredClone(f.current().production!.jobs.find(job => job.id === 'reference')!)
  f.setImageError(undefined)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  const retired = f.current().production!.jobs.find(job => job.id === original.id)!
  assert.equal(retired.retired, true)
  assert.deepEqual(retired.submitted, original.submitted)
  assert.equal(retired.nodeId, original.nodeId)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await f.revise('preview_film', {}, true)
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.equal((await f.call('read')).next_action, undefined)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('production read exposes fresh ready media capabilities through tool results without connection fields or generation', async t => {
  const f = await fixture(t)
  const imageConfig = { operations: ['generate', 'edit'], qualities: ['1K', '2K'], aspect_ratios: ['4:3'] }
  f.models.push(...[
    { id: 'image-model', display_name: '图片模型', ready: true, kind: 'image', image_config: imageConfig, api_key: 'private-key', base_url: 'https://private.test' },
    { id: 'video-model', display_name: '视频模型', ready: true, kind: 'video', video_config: f.videoConfig },
    { id: 'not-ready', display_name: '不可用', ready: false, kind: 'video' },
    { id: 'chat-model', display_name: '对话', ready: true, kind: 'chat' },
  ] as unknown as ModelListing[])
  await f.call('initialize')
  const read = await f.call('read')
  assert.deepEqual(read.media_models, [
    { id: 'image-model', name: '图片模型', kind: 'image', image_config: imageConfig, video_config: undefined },
    { id: 'video-model', name: '视频模型', kind: 'video', image_config: undefined, video_config: f.videoConfig },
  ])
  assert.doesNotMatch(JSON.stringify(read.media_models), /private-key|private\.test|api_key|base_url/)
  f.models[0]!.ready = false
  assert.deepEqual((await f.call('read')).media_models, (read.media_models as unknown[]).slice(1))
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

test('only current-segment content is confirmed or allocated; next media uses its own storyboard size and placement', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  const planned = f.current().production!, nextFrame = planned.jobs.find(job => job.id === 'next-frame')!, nextVideo = planned.jobs.find(job => job.id === 'video-02')!
  assert.equal(nextFrame.approved, undefined)
  assert.equal(nextVideo.approved, undefined)
  assert.equal(f.document().nodes.some(node => [nextFrame.nodeId, nextVideo.nodeId].includes(node.id)), false, '不能先铺出未来所有图片/视频占位')
  assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const shot = f.current().production!.jobs.find(job => job.id === 'shot-02')!, script = f.current().production!.jobs.find(job => job.kind === 'script')!
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', width: 120, height: 80 } },
    { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', x: 10000, width: 1200 } },
  ] })
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, [], '验收不自动准备下一段')
  await continueNext(f)
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, ['next-frame'])
  await confirm(f, 'payment')
  const placeholder = f.document().nodes.find(node => node.id === nextFrame.nodeId)!
  assert.equal(placeholder.width, 120, '首帧不应跟随远处大剧本尺寸放大')
  assert.equal(placeholder.height, 80)
  assert.ok(Math.abs(placeholder.x - 10000) > 1000, '媒体应就近放在对应分镜层级旁，而非新堆到远处剧本')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('current segment placeholders are grouped before any generation and legacy loose placeholders are repaired without generating', async t => {
  const f = await fixture(t); await toFilm(f)
  const first = f.current().production!.jobs.find(job => job.id === 'reference')!, video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  await confirm(f, 'payment')
  const groupId = f.document().nodes.find(node => node.id === first.nodeId)!.groupId!
  assert.ok(groupId)
  assert.equal(f.document().nodes.some(node => node.id === video.nodeId), false, '视频未单独确认前不创建其占位')
  for (const id of [first.nodeId]) {
    const node = f.document().nodes.find(node => node.id === id)!
    assert.ok('empty' in node && node.empty)
    assert.equal(node.groupId, groupId)
  }
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  for (const document of f.changes) for (const node of document.nodes) if ([first.nodeId, video.nodeId].includes(node.id)) assert.equal(node.groupId, groupId, '创建通知中占位容器就已在片段组，不能先散落再补收纳')
  const production = structuredClone(f.current().production)
  await f.canvas.apply('s', { type: 'node.update', nodeId: first.nodeId, patch: { type: 'image', groupId: null } })
  const unrelated = await f.canvas.createBlankImage('s', { x: -1000, y: -1000 })
  f.restart()
  const repaired = await f.call('read')
  assert.equal(repaired.grouping_errors, undefined)
  assert.equal(f.document().nodes.find(node => node.id === first.nodeId)!.groupId, groupId)
  assert.deepEqual(f.document().nodes.find(node => node.id === unrelated.node.id), unrelated.node, '不能扫入用户无关空容器')
  assert.deepEqual(f.current().production, production)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 }, '补收纳不触发生成或改变确认')
})

test('production groups each segment with its frames and video, reuses renamed groups and survives reopening', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  const reference = f.current().production!.jobs.find(job => job.id === 'reference')!
  const frameGroup = f.document().nodes.find(node => node.id === f.document().nodes.find(node => node.id === reference.nodeId)!.groupId)!
  assert.match(frameGroup.title!, /片段 01/)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
  const videoGroup = f.document().nodes.find(node => node.id === f.document().nodes.find(node => node.id === first.nodeId)!.groupId)!
  assert.equal(frameGroup.id, videoGroup.id, '首帧、视频与实际剪辑尾帧必须在同一片段组')
  assert.equal(f.document().nodes.find(node => node.id === first.videoReview!.tailFrame!.nodeId)!.groupId, frameGroup.id)
  await f.canvas.apply('s', { type: 'node.batch', operations: [frameGroup].map(group => ({ type: 'node.update', nodeId: group.id, patch: { type: 'group', title: `自定义-${group.id}` } })) })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review')
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  const secondGroupId = f.document().nodes.find(node => node.id === second.nodeId)!.groupId!
  assert.notEqual(secondGroupId, frameGroup.id, '不同视频片段不能混为一组')
  assert.equal(f.document().nodes.find(node => node.id === second.videoReview!.tailFrame!.nodeId)!.groupId, secondGroupId)
  const memberShots = (job: typeof first) => (job.members ?? []).map(member => f.current().production!.jobs.find(candidate => candidate.id === member.shotId)!.nodeId)
  assert.deepEqual(new Set(f.document().nodes.filter(node => node.groupId === frameGroup.id).map(node => node.id)), new Set([reference.nodeId, first.nodeId, first.videoReview!.tailFrame!.nodeId, ...memberShots(first)]), '片段组收齐本段分镜原文本、首帧、视频与实际剪辑尾帧')
  assert.deepEqual(new Set(f.document().nodes.filter(node => node.groupId === secondGroupId).map(node => node.id)), new Set([second.nodeId, second.videoReview!.tailFrame!.nodeId, ...memberShots(second)]), '下一片段组只收本段成员，不提前搬运其他分镜')
  assert.equal(f.document().nodes.find(node => node.id === frameGroup.id)!.title, `自定义-${frameGroup.id}`)
  const before = structuredClone(f.document())
  f.restart(); await f.call('read'); await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(f.document(), before, '重开与重复执行不写入、不建重复组或改动确认')
  await f.revise('preview_film', {}, true)
  const project = f.current().production!.jobs.find(job => job.kind === 'project')!
  assert.equal(f.document().nodes.find(node => node.id === project.nodeId)!.groupId, undefined, '成片工程保持独立入口')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

test('read backfills legacy loose outputs without changing production or moving manually grouped media', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  const production = structuredClone(f.current().production!), first = production.jobs.find(job => job.id === 'video-01')!, reference = production.jobs.find(job => job.id === 'reference')!
  const frameId = f.document().nodes.find(node => node.id === reference.nodeId)!.groupId!, videoId = f.document().nodes.find(node => node.id === first.nodeId)!.groupId!
  const ids = [reference.nodeId, first.nodeId, first.videoReview!.tailFrame!.nodeId]
  await f.canvas.apply('s', { type: 'node.batch', operations: ids.map(id => ({ type: 'node.update', nodeId: id, patch: { type: f.document().nodes.find(node => node.id === id)!.type, groupId: null } })) })
  const unrelated = await f.canvas.createImage('s', { sourcePath: 'reference.svg', title: '无关参考' })
  f.restart()
  const read = await f.call('read')
  assert.equal(read.grouping_errors, undefined)
  assert.deepEqual(f.current().production, production, '整理不修改授权、来源快照、供应商任务或已验收输入')
  assert.equal(f.document().nodes.find(node => node.id === reference.nodeId)!.groupId, frameId)
  assert.equal(f.document().nodes.find(node => node.id === first.videoReview!.tailFrame!.nodeId)!.groupId, frameId)
  assert.equal(f.document().nodes.find(node => node.id === first.nodeId)!.groupId, videoId)
  assert.deepEqual(f.document().nodes.find(node => node.id === unrelated.node.id), unrelated.node)
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.create', node: { id: 'manual', type: 'group', title: '我的收藏', x: -400, y: 200, width: 300, height: 220, zIndex: 99 } },
    { type: 'node.update', nodeId: first.nodeId, patch: { type: 'video', groupId: 'manual' } },
  ] })
  const manual = structuredClone(f.document().nodes.find(node => node.id === first.nodeId))
  await f.call('read')
  assert.deepEqual(f.document().nodes.find(node => node.id === first.nodeId), manual)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('locked collection reports a grouping error without failing or resubmitting successful video', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'next-frame' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  const frame = f.current().production!.jobs.find(job => job.id === 'next-frame')!
  const groupId = f.document().nodes.find(node => node.id === frame.nodeId)!.groupId!
  const looseVideo = f.current().production!.jobs.find(job => job.id === 'video-02')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: looseVideo.nodeId, patch: { type: 'video', groupId: null } })
  await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', locked: true } })
  const result = await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(result.grouping_errors, [{ kind: 'clips', segment_id: 'segment-2', error: 'canvas_node_locked' }])
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  assert.equal(second.status, 'completed')
  assert.equal(second.error, undefined)
  assert.equal(f.document().nodes.find(node => node.id === second.nodeId)!.groupId, undefined)
  await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 }, '整理失败不能触发重复生成')
  await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', locked: false } })
  assert.equal((await f.call('read')).grouping_errors, undefined)
  assert.equal(f.document().nodes.find(node => node.id === second.nodeId)!.groupId, groupId)
})

test('remaining seven timing reviews are actionable internal steps, followed by a real native storyboard question', async t => {
  const f = await fixture(t)
  await f.call('initialize', { target_duration_ms: 18000 }, true)
  await toStoryboards(f, Array.from({ length: 9 }, (_, index) => ({ id: `shot-0${index + 1}`, kind: 'storyboard', title: `分镜${index + 1}`, durationMs: 2000, order: index + 1, dependsOn: ['plan'] })))
  const production = structuredClone(f.current().production!)
  for (const job of production.jobs) if (job.kind === 'storyboard' && job.order! > 2) delete job.timingReview
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  for (let index = 3; index <= 9; index++) {
    const read = await f.call('read'), next = read.next_action as any
    assert.equal(next.tool, 'canvas_production')
    assert.equal(next.arguments.action, 'review_timing')
    assert.equal(next.arguments.job_id, `shot-0${index}`)
    assert.ok(next.required_arguments.includes('notes'))
    assert.match(next.note, /无理由碎镜/)
    assert.match(next.note, /完整起势/)
    assert.match(next.note, /两端合计默认2秒、有依据才增至4秒/)
    assert.match(next.note, /不自动改已有请求/)
    const job = f.current().production!.jobs.find(job => job.id === next.arguments.job_id)!, node = f.document().nodes.find(node => node.id === job.nodeId) as TextCanvasNode
    await f.revise('review_timing', { job_id: job.id, expected_content: node.content, passed: true, timing: job.timing, notes: '第二遍逐句核对完整动作、对白、停顿与交接；现有估时覆盖全文且不超镜长。' })
  }
  const done = await f.call('read'), next = done.next_action as any
  assert.equal(next.arguments.action, 'prepare_confirmation')
  assert.equal(next.arguments.confirmation_kind, 'advance')
  await f.revise('prepare_confirmation', { confirmation_kind: 'advance' })
  assert.equal(((await f.call('read')).next_action as any).tool, 'AskUserQuestion', '真正需要采用分镜时签发原生问答，而非正文问继续吗')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('each actual video pauses for card review; its confirmed cut tail feeds the next unchanged authorized request', async t => {
  const f = await fixture(t)
  f.videoConfig.modes = ['first_last_to_video', 'reference_image_to_video', 'image_to_video']
  await toSequentialFilm(f)
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video', '支持多种模式也默认只准备首帧，不额外生成计划尾帧')
  await assert.rejects(f.revise('approve', { job_ids: ['video-02'] }, true), /production_segment_not_selected/)
  const approved = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-02')!)
  await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
  assert.equal((await f.call('read')).next_action, undefined)
  assert.ok(((await f.call('read')).recovery as any).segment_card.review_job_id)
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_segment_not_selected/)
  await assert.rejects(f.revise('preview_film', {}, true), /production_dependencies_pending|production_video_review_required/)
  await assert.rejects(f.revise('accept_segment', { job_id: 'video-01' }), /production_user_confirmation_required/)
  await assert.rejects(f.revise('accept_segment', { job_id: 'video-01' }, true), /production_video_frame_required/)
  f.restart(); await confirm(f, 'segment_review')
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!, tail = video.videoReview!.tailFrame!
  assert.equal(tail.captureMs, 1999, '文件4秒，只使用2秒，必须截实际出点前')
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-02'), approved, '验收不偷换已批准的符号引用或撤销未变化的费用授权')
  await confirm(f, 'segment_start')
  await f.call('run', { job_id: 'video-02' })
  const secondRequest = f.requests.filter(request => request.kind === 'video')[1]!
  assert.ok(secondRequest.references![0]!.source_path.endsWith(tail.source))
  assert.equal(secondRequest.mode, 'image_to_video')
  assert.equal(secondRequest.references!.length, 1)
  assert.match(secondRequest.prompt, /前段交出：猫的视线落定在蓝碗/)
  assert.match(secondRequest.prompt, /前段已完成的动作和对白不在本段重演/)
  assert.match(secondRequest.prompt, /只执行本段脚本.*不提前执行后段剧情/)
  await assert.rejects(f.revise('preview_film', {}, true), /production_video_review_required/)
  await confirm(f, 'segment_review'); await f.revise('preview_film', {}, true)
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 }, '截帧不调用图片模型，原视频也不重复提交')
})

test('next camera keyframe edits the confirmed actual tail, and is not prepared before video acceptance', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  await f.call('run', { job_id: 'video-01' })
  await assert.rejects(f.call('run', { job_id: 'next-frame' }), /production_segment_not_selected/)
  await confirm(f, 'segment_review')
  const tail = f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!
  await confirm(f, 'payment')
  await f.call('run', { job_id: 'next-frame' })
  assert.ok(f.requests.filter(request => request.kind === 'image').at(-1)!.source_path?.endsWith(tail.source))
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_image_review_required|production_payment_confirmation_required/)
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review')
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

test('card rejection preserves the old attempt and reshoots require fresh approval', async t => {
  const f = await fixture(t)
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' })
  const original = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  const oldNode = f.document().nodes.find(node => node.id === original.nodeId)
  const { createSourceLoader } = await import('../../../web/test/helpers/load-source.ts')
  const loader = createSourceLoader({ '@/services/design': { DESIGN_MEDIA_TIMEOUT_MS: 600000, designCall: async (tool: string, args: Record<string, unknown>) => {
    if (tool === 'canvas_get') return { document: f.document() }
    assert.equal(tool, 'canvas_production')
    return f.call(String(args.action), args, true)
  } } })
  const { useDesignCanvas: ui } = loader.load(loader.source('entities/design-canvas/store.ts'))
  ui.getState().reset(); t.after(() => ui.getState().reset())
  const beforeReject = f.counts()
  await ui.getState().production('s', { root_id: f.root.id, action: 'reject_segment', job_id: original.id, expected_revision: f.current().production!.revision, review_frame: { input: productionVideoInput(f.current().production!, original, f.document().nodes) } })
  assert.deepEqual(f.counts(), beforeReject, '拒绝只保存真实验收结果，不触发媒体生成')
  assert.equal(f.current().production!.jobs.find(job => job.id === original.id)!.videoReview!.decision, 'rejected')
  assert.equal((await f.call('read')).next_action, undefined)
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_segment_not_selected/)
  await f.revise('plan', { sealed: true, jobs: [{ id: original.id, kind: 'video', title: original.title, dependsOn: original.dependsOn, media: original.media, members: original.members, continuity: original.continuity, retry_rejected: true }] })
  const replacement = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.notEqual(replacement.nodeId, original.nodeId)
  assert.equal(replacement.previousAttempts?.[0]?.nodeId, original.nodeId)
  assert.deepEqual(replacement.previousAttempts?.[0]?.submitted, original.submitted)
  assert.deepEqual(f.document().nodes.find(node => node.id === original.nodeId), oldNode)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required/)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  assert.equal(f.document().nodes.find(node => node.id === replacement.nodeId)!.groupId, oldNode!.groupId, '重拍版本追加原视频组，原片不搬动')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

for (const [modes, expected] of [
  [['first_last_to_video', 'reference_image_to_video', 'image_to_video'], 'image_to_video'],
  [['reference_image_to_video', 'image_to_video'], 'image_to_video'],
  [['image_to_video'], 'image_to_video'],
  [['first_last_to_video', 'reference_image_to_video'], 'reference_image_to_video'],
  [['first_last_to_video'], 'first_last_to_video'],
] as const) test(`video strategy prefers first-frame continuation with actual capabilities: ${modes.join(',')}`, async t => {
  const f = await fixture(t); f.videoConfig.modes = [...modes]
  await toStoryboards(f); await f.revise('advance', {}, true)
  const read = await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const pending = (read.production as NonNullable<TextCanvasNode['production']>).confirmation!
  assert.equal(pending.video!.mode, expected)
  if (modes.some(mode => mode === 'first_last_to_video') && modes.length > 1) {
    assert.deepEqual(pending.questions.map(question => question.header), ['生成策略'])
    assert.deepEqual(pending.video!.choices.mode, [expected, 'first_last_to_video'])
  } else assert.match(pending.questions[0]!.question, expected === 'first_last_to_video' ? /首帧和计划尾帧两张图片/ : /无需逐段另做计划尾帧图/)
  assert.ok(pending.questions.slice(1).every(question => !/续拍|首尾两张图片/.test(question.question)), '生成方式只说明一次，不在每道参数问题重复')
  await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.mode, expected)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('an explicit first-last strategy remains available and never silently falls back to another mode', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['first_last_to_video', 'image_to_video']
  await toStoryboards(f); await f.revise('advance', {}, true)
  const read = await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings', video_mode: 'first_last_to_video' })
  const pending = (read.production as NonNullable<TextCanvasNode['production']>).confirmation!
  assert.equal(pending.video!.mode, 'first_last_to_video')
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[q.header === '生成策略' ? 1 : 0]!.label] }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.videoSettings, undefined, '策略选择不等于参数确认')
  await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.mode, 'first_last_to_video')
  assert.equal(f.current().production!.videoSettings!.endFrameControl, true, '只有真实用户选择终点控制才写入例外标记')
  f.videoConfig.modes = ['image_to_video']
  const before = f.document()
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'video_settings', video_mode: 'first_last_to_video' }), /production_first_frame_mode_unsupported/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('Agent requesting first-last cannot bypass the default continuation strategy without a real user choice', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['first_last_to_video', 'image_to_video']
  await toStoryboards(f); await f.revise('advance', {}, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings', video_mode: 'first_last_to_video' })
  const pending = f.current().production!.confirmation!
  assert.equal(pending.questions[0]!.header, '生成策略')
  assert.match(pending.questions[0]!.options[0]!.label, /实际尾帧逐段续拍/)
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video')
  assert.equal(f.current().production!.videoSettings!.endFrameControl, undefined)
})

for (const mode of ['image_to_video', 'first_last_to_video'] as const) test(`strategy selection binds only the selected mode's parameter choices across restart: ${mode}`, async t => {
  const f = await fixture(t)
  f.videoConfig.modes = ['image_to_video', 'first_last_to_video']
  f.videoConfig.params = [{ name: 'aspect_ratio', type: 'string', choices: ['16:9', '9:16'] }, { name: 'resolution', type: 'string', choices: ['720p', '1080p'] }]
  f.videoConfig.limits = { image_to_video: { resolution: { choices: ['720p'] } }, first_last_to_video: { resolution: { choices: ['720p', '1080p'] } } }
  await toStoryboards(f); await f.revise('advance', {}, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const strategy = f.current().production!.confirmation!
  assert.deepEqual(strategy.questions.map(question => question.header), ['生成策略'])
  assert.deepEqual(strategy.video!.choices.mode, ['image_to_video', 'first_last_to_video'], '默认入口也必须让用户选择首尾帧策略')
  const answer = strategy.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[mode === 'image_to_video' ? 0 : 1]!.label] }))
  await f.revise('answer_confirmation', { confirmation_id: strategy.id, answers: answer }, true)
  assert.equal(f.current().production!.videoSettings, undefined)
  const parameters = f.current().production!.confirmation!
  assert.notEqual(parameters.id, strategy.id)
  assert.equal(parameters.video!.mode, mode)
  assert.deepEqual(parameters.video!.choices.resolution, mode === 'image_to_video' ? ['720p'] : ['720p', '1080p'])
  assert.ok(parameters.questions.every(question => question.header !== '生成策略'))
  f.restart()
  assert.deepEqual(((await f.call('read')).next_action as any).arguments.questions, parameters.questions)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  assert.equal(f.current().production!.confirmation!.id, parameters.id, '关闭重开参数页不得丢失已确认策略或重新提问')
  const before = f.document()
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: strategy.id, answers: answer }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  await confirm(f, 'video_settings', (header, labels) => header === '输出分辨率' ? labels[1]! : labels[0]!)
  assert.equal(f.current().production!.videoSettings!.mode, mode)
  assert.equal(f.current().production!.videoSettings!.resolution, mode === 'image_to_video' ? '720p' : '1080p')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a strategy with fixed parameters is saved only after the real strategy answer', async t => {
  const f = await fixture(t)
  f.videoConfig.modes = ['image_to_video', 'first_last_to_video']
  f.videoConfig.params = [{ name: 'aspect_ratio', type: 'string', choices: ['16:9'] }, { name: 'resolution', type: 'string', choices: ['720p'] }]
  await toStoryboards(f); await f.revise('advance', {}, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  assert.equal(f.current().production!.videoSettings, undefined)
  await confirm(f, 'video_settings', (_header, labels) => labels[1]!)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.videoSettings!.endFrameControl, true)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('first/last capable models receive the prepared and reviewed first and target last frames', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['first_last_to_video']
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    ...['first', 'last'].map(id => ({ id, kind: 'image', imageRole: 'keyframe', title: id, dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: id, ...(id === 'last' ? { reference: { jobId: 'first' } } : {}), parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 } } })),
    { id: 'v', kind: 'video', title: '首尾控制视频', dependsOn: [], continuity: continuity(), members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', prompt: '猫转头后停稳', mode: 'first_last_to_video', parameters: { duration_seconds: 4, aspect_ratio: '4:3', resolution: '720p' }, references: [{ role: 'first_frame', jobId: 'first' }, { role: 'last_frame', jobId: 'last' }] } },
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['v'] },
  ] })
  await confirm(f, 'payment')
  const placeholderIds = ['first', 'last'].map(id => f.current().production!.jobs.find(job => job.id === id)!.nodeId)
  const placeholderGroup = f.document().nodes.find(node => node.id === placeholderIds[0])!.groupId!
  assert.ok(placeholderGroup)
  for (const id of placeholderIds) {
    const node = f.document().nodes.find(node => node.id === id)!
    assert.ok('empty' in node && node.empty)
    assert.equal(node.groupId, placeholderGroup, '首帧、计划尾帧与视频在空占位阶段就必须同组')
  }
  for (const document of f.changes) for (const node of document.nodes) if (placeholderIds.includes(node.id)) assert.equal(node.groupId, placeholderGroup, '空尾帧与视频不能在任何创建通知中散落主画布')
  for (const id of ['first', 'last']) {
    await f.call('run', { job_id: id }); await confirm(f, 'image_review')
    if (id === 'first') {
      const looseIds = placeholderIds.slice(1)
      await f.canvas.apply('s', { type: 'node.batch', operations: looseIds.map(nodeId => ({ type: 'node.update', nodeId, patch: { type: f.document().nodes.find(node => node.id === nodeId)!.type, groupId: null } })) })
      f.restart(); await f.call('read')
      for (const nodeId of looseIds) {
        const node = f.document().nodes.find(node => node.id === nodeId)!
        assert.ok('empty' in node && node.empty)
        assert.equal(node.groupId, placeholderGroup, '截图中的已有首帧+散落空尾帧/视频应直接补收纳，不等尾帧或视频生成')
      }
      assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
    }
  }
  await confirm(f, 'payment'); await f.call('run', { job_id: 'v' })
  const request = f.requests.find(request => request.kind === 'video')!
  assert.deepEqual(request.references!.map(ref => ref.role), ['first_frame', 'last_frame'])
  for (const [index, id] of ['first', 'last'].entries()) {
    const node = f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.id === id)!.nodeId)!
    assert.ok('source' in node && request.references![index]!.source_path.endsWith(node.source))
  }
  assert.equal((await f.call('read')).next_action, undefined)
  assert.ok(((await f.call('read')).recovery as any).segment_card.review_job_id)
  await confirm(f, 'segment_review'); await f.revise('preview_film', {}, true)
  const video = f.current().production!.jobs.find(job => job.id === 'v')!
  const groupId = f.document().nodes.find(node => node.id === video.nodeId)!.groupId!
  assert.ok(groupId)
  const frameIds = ['first', 'last'].map(id => f.current().production!.jobs.find(job => job.id === id)!.nodeId)
  const shotNodeId = f.current().production!.jobs.find(job => job.id === video.members![0]!.shotId)!.nodeId
  assert.deepEqual(new Set(f.document().nodes.filter(node => node.groupId === groupId).map(node => node.id)), new Set([...frameIds, video.nodeId, video.videoReview!.tailFrame!.nodeId, shotNodeId]), '计划首尾帧、视频、实际剪辑尾帧与本段分镜原文本同组')
  assert.deepEqual(f.counts(), { images: 2, submissions: 1, resumes: 0 })
})

test('multi-image fallback really sends its primary, character and scene references without first/last roles', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['reference_image_to_video']
  await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    ...['first', 'character', 'scene'].map(id => ({ id, kind: 'image', imageRole: id === 'first' ? 'keyframe' : id, title: id, dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: id, parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 } } })),
    { id: 'v', kind: 'video', title: '参考图生视频', dependsOn: [], continuity: continuity(), members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', prompt: '猫转头', mode: 'reference_image_to_video', parameters: { duration_seconds: 4, aspect_ratio: '4:3', resolution: '720p' }, references: [{ role: 'reference_image', jobId: 'first', primary: true }, { role: 'reference_image', jobId: 'character' }, { role: 'reference_image', jobId: 'scene' }] } },
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['v'] },
  ] })
  await confirm(f, 'payment')
  for (const id of ['first', 'character', 'scene']) { await f.call('run', { job_id: id }); await confirm(f, 'image_review') }
  await confirm(f, 'payment'); await f.call('run', { job_id: 'v' })
  const request = f.requests.find(request => request.kind === 'video')!
  assert.equal(request.references!.length, 3)
  assert.ok(request.references!.every(ref => ref.role === 'reference_image' && ref.primary === undefined))
  assert.match(request.prompt, /第1张图片为主要起始画面/)
  assert.match(request.prompt, /不是严格首尾帧控制/)
  const groupIds = ['first', 'character', 'scene', 'v'].map(id => f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.id === id)!.nodeId)!.groupId)
  assert.ok(groupIds.every(Boolean))
  assert.equal(groupIds[0], groupIds[3], '主首帧随视频归入片段组')
  assert.equal(new Set(groupIds).size, 3, '角色与场景辅助图各自保留独立收纳组')
})

test('three-stage creation preserves independent source, script, settings and shot documents across reopening', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const current = f.current(), script = current.production!.jobs.find(job => job.kind === 'script')!
  assert.equal(current.content, '猫咪找到了丢失的鱼')
  assert.notEqual(script.nodeId, current.id)
  const scriptNode = f.document().nodes.find(node => node.id === script.nodeId) as TextCanvasNode
  assert.match(scriptNode.content, /剧本/)
  assert.equal(scriptNode.sourceNodeId, current.id)
  const shot = f.document().nodes.find(node => node.type === 'text' && node.textRole === 'storyboard') as TextCanvasNode
  assert.equal(shot.sourceNodeId, scriptNode.id)
  assert.equal(shot.sourceContent, scriptNode.content)
  assert.ok(shot.groupId)
  assert.equal(productionState(current, f.document()).ready, true)
  f.restart()
  const resumed = await f.call('read')
  assert.deepEqual(resumed.production, current.production)
  const before = f.document().nodes.length
  await f.revise('write', { job_id: 'shot-01', content: '不应覆盖原镜头' })
  assert.equal(f.document().nodes.length, before)
  assert.equal((f.document().nodes.find(node => node.id === shot.id) as TextCanvasNode).content, shot.content)
})

test('Host requires real user approval and complete exact shot coverage before any paid task', async t => {
  const f = await fixture(t)
  await toFilm(f, false)
  await assert.rejects(f.call('approve', { job_ids: ['reference'] }), /production_user_confirmation_required/)
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_payment_confirmation_required/)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_dependencies_pending/)
  await assert.rejects(f.revise('preview_film', {}, true), /production_dependencies_pending/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  assert.equal(productionState(f.current(), f.document()).payment, true)
  const before = f.document()
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [{ id: 'video-01', kind: 'video', title: '错误覆盖', dependsOn: [], members: [], media: f.current().production!.jobs.find(job => job.id === 'video-01')!.media }] }), /production_shot_coverage_mismatch/)
  assert.deepEqual(f.document(), before, '错误清单不能部分落盘')
  await assert.rejects(f.call('approve', { expected_revision: 0, job_ids: ['reference'] }, true), /production_revision_conflict/)
})

test('combined confirmations describe concrete outputs and parameters without credit estimates or payment consent', async t => {
  const f = await fixture(t)
  await toFilm(f, false)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  const question = pending.questions[0]!
  assert.equal(question.header, '本段起始方式')
  assert.match(question.options[0]!.description, /选择即确认生成.*图片/)
  assert.doesNotMatch(question.options[0]!.description, /秒视频/, '首帧授权不包含尚未验收的下游视频')
  assert.doesNotMatch(JSON.stringify(pending.questions), /积分|费用|报价|计费/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  await f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true)
  assert.deepEqual(productionExecution(f.current(), f.document()).approved_job_ids, ['reference'])
  await f.call('run', { job_id: 'reference' })
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  const video = f.current().production!.confirmation!
  assert.deepEqual(video.generationJobIds, ['video-01'])
  assert.equal(video.questions[0]!.options[0]!.label, '采用并生成本段视频')
  for (const detail of [/4秒视频/, /画面比例：4:3/, /输出分辨率：720p/]) assert.match(video.questions[0]!.question, detail)
})

test('native recovery seals the screenshot-style partial plan without guessing project or reusing the previous first frame', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['image_to_video', 'first_last_to_video']
  await toSequentialFilm(f)
  const legacy = structuredClone(f.current().production!)
  legacy.jobs = legacy.jobs.filter(job => job.kind !== 'project')
  legacy.sealed = false
  for (const [index, video] of legacy.jobs.filter(job => job.kind === 'video').entries()) {
    delete video.startChoice
    if (video.media?.kind !== 'video') throw new Error('fixture')
    const id = `obsolete-end-${index}`
    legacy.jobs.push({ id, nodeId: `${id}-node`, kind: 'image', status: 'pending', title: '尚未生成的尾帧', imageRole: 'keyframe', dependsOn: ['reference'], media: { kind: 'image', model: 'image-model', prompt: '旧计划尾帧', reference: { jobId: 'reference' }, parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 } } })
    video.media.mode = 'first_last_to_video'
    video.media.references = [{ role: 'first_frame', jobId: 'reference' }, { role: 'last_frame', jobId: id }]
    video.dependsOn = [...new Set([...video.dependsOn, 'reference', id])]
  }
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  f.restart()
  const before = f.document().nodes.filter(node => node.id !== f.root.id)
  const read = await f.call('read')
  assert.equal((read.recovery as any).plan_repair, undefined, '缺整片工程不再阻塞单段生成')
  assert.deepEqual((read.next_action as any).arguments, { root_id: f.root.id, action: 'prepare_confirmation', confirmation_kind: 'segment_start', expected_revision: f.current().production!.revision }, '优先让用户选本段素材，不先强制整片修复')
  await assert.rejects(f.call('repair_video_strategy', { expected_revision: f.current().production!.revision - 1 }), /production_revision_conflict/)
  const repaired = await f.revise('repair_video_strategy')
  assert.deepEqual((repaired.repair as any).issues, [])
  assert.equal(f.current().production!.sealed, true)
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'project').length, 1)
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  assert.deepEqual(second.media?.kind === 'video' && second.media.references, [{ role: 'first_frame', tailOfJobId: 'video-01' }])
  assert.ok(!f.current().production!.jobs.some(job => job.id.startsWith('obsolete-end-')))
  assert.deepEqual(f.document().nodes.filter(node => node.id !== f.root.id), before, '恢复仅改制作元数据，不删除或重写画布素材')
  const snapshot = structuredClone(f.document())
  await f.revise('repair_video_strategy')
  assert.deepEqual(f.document(), snapshot, '重复恢复不写版本、不换节点ID、不丢project')
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'segment_review')
  const project = f.current().production!.jobs.find(job => job.kind === 'project')!
  await f.revise('preview_film', {}, true)
  assert.equal(f.current().production!.jobs.find(job => job.id === project.id)!.status, 'completed')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 }, '只生成首段首帧，尾帧来自实片截取，不额外生图或重提')
})

test('sealing returns exact structural gaps atomically instead of guessing that project alone is missing', async t => {
  const f = await fixture(t); await toStoryboards(f); await f.revise('advance', {}, true); await confirm(f, 'video_settings')
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [] }), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /^production_plan_incomplete:/)
    const issues = JSON.parse(error.message.slice(error.message.indexOf(':') + 1))
    assert.ok(issues.some((issue: any) => issue.field === 'jobs.project'))
    assert.ok(issues.some((issue: any) => issue.field === 'jobs.video' && issue.missing_ids.includes('shot-01')))
    return true
  })
  assert.deepEqual(f.document(), before, '不能留下封口失败的半份清单或假工程')
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.action, 'plan')
  assert.ok((read.recovery as any).plan_repair.issues.some((issue: any) => issue.field === 'jobs.video'))
  const result = await f.revise('repair_video_strategy')
  assert.equal(f.current().production!.sealed, false)
  assert.ok((result.repair as any).issues.some((issue: any) => issue.field === 'jobs.video'))
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'video').length, 0, '不发明视频正文或假素材凑封口')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('changed image adoption questions are refreshed without mutating tasks or their approved inputs', async t => {
  const f = await fixture(t); await toFilm(f)
  await f.call('run', { job_id: 'reference' })
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  const legacy = structuredClone(f.current().production!), pending = legacy.confirmation!
  pending.questions[0]!.question = '将生成以下2项：图片 image-model，视频 video-model image_to_video，4秒。'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'image_review', '题干不一致必须重新签发')
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  assert.notEqual(f.current().production!.confirmation!.id, pending.id)
  assert.doesNotMatch(f.current().production!.confirmation!.questions[0]!.question, /image-model|video-model|image_to_video/)
  assert.deepEqual(f.current().production!.jobs, legacy.jobs)
  const before = f.document()
  await assert.rejects(f.call('answer_confirmation', { expected_revision: pending.revision, confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('read directs an already approved batch to execute after reopening, without another payment confirmation', async t => {
  const f = await fixture(t)
  await toFilm(f, false)
  const before = await f.call('read')
  assert.equal((before.state as Record<string, unknown>).payment_required, true)
  assert.equal('payment' in (before.state as Record<string, unknown>), false, 'Agent 不再接收易被误读为授权状态的 payment 字段')
  assert.deepEqual((before.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, ['reference'])
  assert.equal((before.next_action as any).arguments.confirmation_kind, 'segment_start')
  await confirm(f, 'segment_start')
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  f.restart()
  const approved = await f.call('read')
  const execution = approved.execution as ReturnType<typeof productionExecution>
  const plan = approved.agent_plan as { root_id: string; entries: ReturnType<typeof productionPlanEntries>; instruction: string }
  assert.equal(plan.root_id, f.root.id)
  assert.deepEqual(plan.entries.map(entry => entry.stage), ['script', 'storyboard', 'film'])
  assert.deepEqual(plan.entries.map(entry => entry.status), ['completed', 'completed', 'in_progress'])
  assert.ok(plan.entries.every(entry => entry.metadata.production_root_id === f.root.id))
  assert.match(plan.instruction, /TaskCreate/)
  assert.equal((approved.state as Record<string, unknown>).payment_required, false)
  assert.deepEqual(execution.approved_job_ids, ['reference', 'video-01'])
  assert.deepEqual(execution.pending_approval_job_ids, [])
  assert.deepEqual(execution.run_job_ids, ['reference'], '先执行已授权参考图，而不是把视频依赖未完成说成费用未授权')
  assert.deepEqual(approved.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'run', job_id: 'reference' } })
  assert.ok(Object.keys(approved).indexOf('execution') < Object.keys(approved).indexOf('document'), '长文稿不能把授权摘要挤到响应末尾')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 }, '读取与授权本身不提交任何付费生成')
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  const afterReference = await f.call('read')
  assert.deepEqual((afterReference.execution as ReturnType<typeof productionExecution>).run_job_ids, ['video-01'])
  assert.deepEqual((afterReference.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  const afterVideos = await f.call('read')
  assert.equal(afterVideos.next_action, undefined)
  assert.equal((afterVideos.recovery as any).segment_card.preview_ready, true)
  await f.revise('preview_film', {}, true)
  const completed = await f.call('read')
  assert.equal(completed.next_action, undefined)
  assert.deepEqual((completed.agent_plan as { entries: ReturnType<typeof productionPlanEntries> }).entries.map(entry => entry.status), ['completed', 'completed', 'completed'])
  assert.equal((completed.state as Record<string, unknown>).payment_required, false)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('unrelated new images wait behind the current video without revoking an already approved batch', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await f.revise('plan', { sealed: true, jobs: [{ id: 'new-reference', kind: 'image', title: '新增参考图', dependsOn: [], media: { kind: 'image', prompt: '厨房窗外的雨', model: 'image-model', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } }] })
  const latest = await f.call('read')
  const execution = latest.execution as ReturnType<typeof productionExecution>
  assert.deepEqual(execution.pending_approval_job_ids, [], '非当前视频所需图片不提前询问或准备')
  assert.deepEqual(execution.approved_job_ids, ['reference', 'video-01'])
  assert.deepEqual(execution.run_job_ids, ['reference'])
  assert.deepEqual(latest.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'run', job_id: 'reference' } })
  await assert.rejects(f.call('run', { job_id: 'new-reference' }), /production_segment_not_selected/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('accepted media resumes after a timeout and restart without another charge, then assembles real clips exactly once', async t => {
  const f = await fixture(t, true)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.status, 'failed')
  assert.equal(productionState(f.current(), f.document()).payment, false, '已有原任务的超时恢复不要求重买')
  f.restart()
  const recovering = await f.call('read')
  assert.deepEqual((recovering.execution as ReturnType<typeof productionExecution>).resume_job_ids, ['video-01'])
  assert.deepEqual((recovering.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
  assert.deepEqual(recovering.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'run', job_id: 'video-01' } })
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
  await f.revise('preview_film', {}, true)
  await f.revise('preview_film', {}, true)
  const projects = f.document().nodes.filter(node => node.type === 'media-project')
  assert.equal(projects.length, 1)
  assert.equal(projects[0]!.durationMs, 4000)
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.equal(f.document().nodes.filter(node => node.type === 'video').length, 1)
})

test('terminal failed media needs a fresh explicit approval and never regenerates successful dependencies', async t => {
  const f = await fixture(t, 'media_video_generation_failed')
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_failed/)
  assert.equal(productionState(f.current(), f.document()).payment, true)
  const failed = await f.call('read')
  assert.deepEqual((failed.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, ['video-01'])
  assert.deepEqual((failed.execution as ReturnType<typeof productionExecution>).resume_job_ids, [])
  assert.equal((failed.next_action as any).arguments.confirmation_kind, 'payment')
  const failedJob = f.current().production!.jobs.find(job => job.id === 'video-01')!
  const revision = f.current().production!.revision
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_failed/)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-01'), failedJob, '重复恢复保留供应商原始错误')
  assert.equal(f.current().production!.revision, revision)
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
  await f.revise('approve', { job_ids: ['video-01'] }, true)
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

for (const reason of ['media_generation_failed:provider_failed', 'unsupported_media_parameter:test']) test(`replanning a failed first frame reuses the original empty container and archives the old request: ${reason}`, async t => {
  const f = await fixture(t, false, reason); await toFilm(f); await confirm(f, 'payment')
  const original = f.current().production!.jobs.find(job => job.id === 'reference')!
  const placeholder = structuredClone(f.document().nodes.find(node => node.id === original.nodeId)!)
  await assert.rejects(f.call('run', { job_id: original.id }), new RegExp(reason))
  const failed = f.current().production!.jobs.find(job => job.id === original.id)!
  await f.revise('plan', { sealed: true, jobs: [{ id: failed.id, kind: failed.kind, title: failed.title, dependsOn: failed.dependsOn, media: { ...failed.media!, prompt: '修订为清晰、符合首帧状态的橘猫参考图' } }] })
  assert.equal(f.current().production!.jobs.find(job => job.id === original.id)!.nodeId, original.nodeId)
  assert.deepEqual(f.document().nodes.find(node => node.id === original.nodeId), placeholder)
  assert.equal(f.document().nodes.filter(node => node.type === 'image').length, 1, '修改失败计划不能丢旧空容器再制造新空壳')
  await assert.rejects(f.call('run', { job_id: original.id }), /production_payment_confirmation_required/)
  f.setImageError(); await confirm(f, 'payment'); await f.call('run', { job_id: original.id })
  const output = f.document().nodes.find(node => node.id === original.nodeId)!
  assert.ok(output.type === 'image' && !output.empty)
  assert.equal(output.groupId, placeholder.groupId)
  assert.equal(f.document().nodes.filter(node => node.type === 'image').length, 1, '成功写回原占位，不在旁边创建新图片')
  const history = join(f.workspace, '.monkeyai/design/canvas/generation-tasks/s/history', original.nodeId)
  const files = readdirSync(history)
  assert.equal(files.length, 1)
  const archived = JSON.parse(readFileSync(join(history, files[0]!), 'utf8'))
  assert.equal(archived.request.nodeId, original.nodeId)
  assert.match(archived.error, new RegExp(reason))
  if (reason.startsWith('media_generation_failed')) assert.equal(archived.task.id, 'image-task')
  assert.deepEqual(f.counts(), { images: reason.startsWith('media_generation_failed') ? 2 : 1, submissions: 0, resumes: 0 })
})

test('a user-filled former placeholder is preserved rather than overwritten when a failed plan is revised', async t => {
  const f = await fixture(t, false, 'media_generation_failed:provider_failed'); await toFilm(f); await confirm(f, 'payment')
  const original = f.current().production!.jobs.find(job => job.id === 'reference')!
  await assert.rejects(f.call('run', { job_id: original.id }), /media_generation_failed/)
  await f.canvas.createImage('s', { sourcePath: 'reference.svg', replaceNodeId: original.nodeId })
  const filled = structuredClone(f.document().nodes.find(node => node.id === original.nodeId)!)
  const failed = f.current().production!.jobs.find(job => job.id === original.id)!
  await f.revise('plan', { sealed: true, jobs: [{ id: failed.id, kind: failed.kind, title: failed.title, dependsOn: failed.dependsOn, media: { ...failed.media!, prompt: '明确重新制作首帧，不覆盖用户补入的图' } }] })
  const replacement = f.current().production!.jobs.find(job => job.id === original.id)!
  assert.notEqual(replacement.nodeId, original.nodeId)
  f.setImageError(); await confirm(f, 'payment'); await f.call('run', { job_id: original.id })
  assert.deepEqual(f.document().nodes.find(node => node.id === original.nodeId), filled)
  assert.equal(f.document().nodes.filter(node => node.type === 'image').length, 2)
  assert.ok(f.document().nodes.filter(node => node.type === 'image').every(node => !node.empty), '只有真实旧素材才保留另一个容器，不留下空壳')
})

for (const protection of ['free', 'locked', 'busy-group'] as const) test(`native recovery cleans only safe retired placeholders and preserves real assets: ${protection}`, async t => {
  const f = await fixture(t); f.videoConfig.modes = ['image_to_video', 'first_last_to_video']; await toSequentialFilm(f)
  const blank = await f.canvas.createBlankImage('s', { x: 100, y: 100 })
  const unrelated = await f.canvas.createBlankImage('s', { x: -1000, y: 100 })
  const bytes = readFileSync(join(f.workspace, '.monkeyai/design/canvas', blank.node.source))
  const legacy = structuredClone(f.current().production!), video = legacy.jobs.find(job => job.id === 'video-01')!
  delete video.startChoice
  legacy.jobs.push({ id: 'unused-tail', nodeId: blank.node.id, kind: 'image', status: 'pending', title: '旧计划尾帧占位', imageRole: 'keyframe', dependsOn: ['reference'], media: { kind: 'image', model: 'image-model', prompt: '未生成尾帧', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 }, reference: { jobId: 'reference' } } })
  if (video.media?.kind !== 'video') throw new Error('fixture')
  video.media.mode = 'first_last_to_video'; video.media.references.push({ role: 'last_frame', jobId: 'unused-tail' }); video.dependsOn.push('unused-tail')
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  if (protection === 'locked') await f.canvas.apply('s', { type: 'node.update', nodeId: blank.node.id, patch: { type: 'image', locked: true } })
  if (protection === 'busy-group') await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.create', node: { id: 'cleanup-group', type: 'group', title: '用户分组', x: 0, y: 0, width: 300, height: 220, zIndex: 99 } },
    { type: 'node.update', nodeId: blank.node.id, patch: { type: 'image', groupId: 'cleanup-group' } },
    { type: 'node.update', nodeId: unrelated.node.id, patch: { type: 'image', groupId: 'cleanup-group' } },
  ] })
  const preserved = structuredClone(f.document().nodes.find(node => node.id === unrelated.node.id))
  const result = protection === 'busy-group' ? await f.canvas.activity.run('s', [unrelated.node.id], 'processing', () => f.revise('repair_video_strategy')) : await f.revise('repair_video_strategy')
  assert.deepEqual((result.repair as any).cleared_placeholder_node_ids, protection === 'free' ? [blank.node.id] : [])
  assert.equal(f.document().nodes.some(node => node.id === blank.node.id), protection !== 'free')
  assert.deepEqual(f.document().nodes.find(node => node.id === unrelated.node.id), preserved)
  assert.deepEqual(readFileSync(join(f.workspace, '.monkeyai/design/canvas', blank.node.source)), bytes, '空壳退役不删除图片资源文件')
  const first = f.current().production!.jobs.find(job => job.id === 'reference')!
  assert.ok(f.document().nodes.some(node => node.id === first.nodeId && node.type === 'image' && !node.empty), '已生成的首帧素材保留')
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('unknown image task keeps its original diagnosis across reopening and repeated run without another charge', async t => {
  const reason = 'media_generation_unknown:task_id=image-task:model_id=image-model:upstream_error:上游结果不明'
  const f = await fixture(t, false, reason)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await assert.rejects(f.call('run', { job_id: 'reference' }), { message: reason })
  f.restart()
  const before = f.document()
  await assert.rejects(f.call('run', { job_id: 'reference' }), { message: reason })
  assert.deepEqual(f.document(), before)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.error, reason)
  const read = await f.call('read')
  assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).reconcile_job_ids, ['reference'])
  assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
  assert.equal(read.next_action, undefined, '未知状态不自动进入恢复循环')
  assert.equal(f.imageQueries(), 1, '用户再次继续只查询原任务，不新提交')
  await assert.rejects(f.revise('approve', { job_ids: ['reference'] }, true), /production_result_unknown_query_original_task/)
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [{ id: image.id, kind: image.kind, title: image.title, dependsOn: image.dependsOn, media: { ...image.media!, prompt: '换个提示词不能丢弃未知原任务' } }] }), /production_result_unknown_query_original_task/)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
  assert.equal(existsSync(join(f.workspace, '.monkeyai/design/canvas/generation-tasks/s/history', image.nodeId)), false, '未知请求不能被归档成终态后偷偷重新生成')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_dependencies_pending/)
  f.setImageError()
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.status, 'completed')
  assert.equal(f.imageQueries(), 2)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 }, '未知任务后来成功时取回原结果，没有重复计费')
})

test('a rejected request without a provider task is a concrete blocker, not an automatic run loop', async t => {
  const f = await fixture(t, false, 'unsupported_media_parameter:generate_audio')
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await assert.rejects(f.call('run', { job_id: 'reference' }), /unsupported_media_parameter/)
  const read = await f.call('read')
  assert.equal(read.next_action, undefined)
  assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).resume_job_ids, [])
  const recovery = read.recovery as { blocked_tasks: Array<{ job_id: string; error: string; provider_task?: unknown }> }
  assert.deepEqual(recovery.blocked_tasks, [{ job_id: 'reference', error: 'unsupported_media_parameter:generate_audio', provider_task: undefined }])
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('an earlier recovery precondition error is repaired from the persisted original image failure', async t => {
  const reason = 'media_generation_unknown:task_id=image-task:model_id=image-model:原任务结果不明'
  const f = await fixture(t, false, reason)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference'] }, true)
  await assert.rejects(f.call('run', { job_id: 'reference' }), { message: reason })
  const production = structuredClone(f.current().production!)
  production.jobs.find(job => job.id === 'reference')!.error = 'canvas_generation_not_resumable'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  f.restart()
  await assert.rejects(f.call('run', { job_id: 'reference' }), { message: reason })
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.error, reason)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('production state and paid authorizations are not inherited by a text duplicate', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const duplicated = await f.canvas.duplicate('s', [f.root.id])
  const copy = duplicated.document.nodes.find(node => node.type === 'text' && node.id !== f.root.id && node.content === f.root.content) as TextCanvasNode
  assert.ok(copy)
  assert.equal(copy.production, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
})

test('changed external reference assets invalidate a paid plan instead of silently generating from another image', async t => {
  const f = await fixture(t)
  await toFilm(f, false)
  const reference = await f.canvas.createImage('s', { sourcePath: 'reference.svg', x: 0, y: 0 })
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  await f.revise('plan', { sealed: true, jobs: [{ id: image.id, kind: image.kind, title: image.title, dependsOn: image.dependsOn, media: { ...image.media!, reference: { nodeId: reference.node.id } } }] })
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await f.canvas.apply('s', { type: 'node.update', nodeId: reference.node.id, patch: { type: 'image', source: 'assets/images/replaced.png' } })
  assert.equal(productionState(f.current(), f.document()).stale, 'storyboard')
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_inputs_changed/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('edited approved inputs stop paid execution, require replanning and retain earlier outputs', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const scriptId = f.current().production!.jobs.find(job => job.id === 'script')!.nodeId
  const nodesBefore = f.document().nodes.map(node => node.id)
  await f.canvas.apply('s', { type: 'node.update', nodeId: scriptId, patch: { type: 'text', content: '改成黑猫，找到一只铃铛' } })
  assert.equal(productionState(f.current(), f.document()).stale, 'script')
  const stale = await f.call('read')
  assert.equal((stale.execution as ReturnType<typeof productionExecution>).blocked_reason, 'inputs_changed')
  assert.equal((stale.next_action as any).arguments.confirmation_kind, 'advance')
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_inputs_changed/)
  await f.revise('advance', {}, true)
  assert.equal(f.current().production!.stage, 'storyboard')
  assert.deepEqual(f.document().nodes.map(node => node.id), nodesBefore, '更新计划保留旧文稿和已创建容器')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('assembly follows explicit shot order after out-of-order saves and renamed canvas cards', async t => {
  const f = await fixture(t)
  await toStoryboards(f, [
    { id: 'shot-02', kind: 'storyboard', title: '分镜 02', durationMs: 2000, order: 2, dependsOn: ['plan'] },
    { id: 'shot-01', kind: 'storyboard', title: '分镜 01', durationMs: 2000, order: 1, dependsOn: ['plan'] },
  ])
  await f.revise('advance', {}, true)
  await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'reference', kind: 'image', title: '参考图', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '橘猫', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    { id: 'video', kind: 'video', continuity: continuity(), title: '联合镜头', dependsOn: [], members: [{ shotId: 'shot-02', sourceStartMs: 0, sourceEndMs: 2000 }, { shotId: 'shot-01', sourceStartMs: 2000, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', mode: 'image_to_video', prompt: '橘猫发现鱼', references: [{ role: 'first_frame', jobId: 'reference' }], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' } } },
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['video'] },
  ] })
  await confirm(f, 'segment_start')
  await f.revise('approve', { job_ids: ['reference', 'video'] }, true)
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video' })
  await confirm(f, 'segment_review')
  const first = f.current().production!.jobs.find(job => job.id === 'shot-01')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: first.nodeId, patch: { type: 'text', title: 'ZZ 改名后仍应排第一' } })
  await f.revise('preview_film', {}, true)
  const project = f.document().nodes.find(node => node.type === 'media-project')!
  assert.equal(project.type, 'media-project')
  if (project.type === 'media-project') assert.deepEqual(project.tracks[0]!.clips.map(clip => ['title' in clip ? clip.title : undefined, 'sourceStartMs' in clip ? clip.sourceStartMs : undefined]), [['分镜 01', 2000], ['分镜 02', 0]])
})

test('production generates each video immediately after its own required frame instead of all frames first', async t => {
  const f = await fixture(t)
  await toStoryboards(f, [
    { id: 'shot-01', kind: 'storyboard', title: '分镜 01', durationMs: 2000, order: 1, dependsOn: ['plan'] },
    { id: 'shot-02', kind: 'storyboard', title: '分镜 02', durationMs: 2000, order: 2, dependsOn: ['plan'] },
  ])
  await f.revise('advance', {}, true)
  await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    ...['01', '02'].map(id => ({ id: `frame-${id}`, kind: 'image', imageRole: 'keyframe', title: `关键帧 ${id}`, dependsOn: [], media: { kind: 'image', ...(id === '02' ? { reference: { jobId: 'frame-01' } } : {}), prompt: '橘猫找鱼', model: 'image-model', parameters: { count: 1, quality: '1K', aspect_ratio: '4:3' } } })),
    ...['01', '02'].map(id => ({ id: `video-${id}`, kind: 'video', continuity: continuity(id === '02' ? 'video-01' : undefined), title: `视频 ${id}`,  dependsOn: [], members: [{ shotId: `shot-${id}`, sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', model: 'video-model', prompt: '橘猫找鱼', mode: 'image_to_video', references: [{ role: 'first_frame', jobId: `frame-${id}` }], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' } } })),
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['video-01', 'video-02'] },
  ] })
  await assert.rejects(f.revise('approve', { job_ids: ['frame-01', 'frame-02', 'video-01', 'video-02'] }, true), /production_segment_not_selected/)
  await confirm(f, 'payment')
  await assert.rejects(f.call('run', { job_id: 'frame-02' }), /production_dependencies_pending/)
  for (const jobId of ['frame-01', 'video-01', 'frame-02', 'video-02']) {
    await continueNext(f)
    await confirm(f, 'payment')
    if (productionExecution(f.current(), f.document()).start_choice_required) await confirm(f, 'segment_start')
    const read = await f.call('read')
    assert.deepEqual(read.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'run', job_id: jobId } })
    assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
    await f.call('run', { job_id: jobId })
    await confirm(f, 'segment_review')
    if (jobId.startsWith('frame-')) await confirm(f, 'image_review')
    if (jobId === 'frame-01') await assert.rejects(f.call('run', { job_id: 'frame-02' }), /production_segment_not_selected/)
  }
  const videos = f.requests.filter(request => request.kind === 'video')
  assert.equal(videos.length, 2)
  assert.ok(videos.every(request => /实际剪辑出点：素材第2秒/.test(request.prompt)))
  assert.ok(videos.every(request => /蓝碗里是黄豆/.test(request.prompt)))
  assert.ok(f.requests.some(request => request.kind === 'image' && request.source_path), '后镜首帧实际走图生图，而不是独立文生图')
  await f.revise('preview_film', {}, true)
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

test('production rejects text-only video before payment because every clip needs a real first frame', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  await f.revise('advance', {}, true)
  await confirm(f, 'video_settings')
  const before = f.document()
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [
    { id: 'video', kind: 'video', continuity: continuity(), title: '直接生成视频', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', mode: 'text_to_video', prompt: '橘猫在厨房找鱼', references: [], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' } } },
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['video'] },
  ] }), /production_first_frame_required/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('legacy approved but unsubmitted videos must repair continuity and renew only their own approval', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const legacy = structuredClone(f.current().production!)
  delete legacy.jobs.find(job => job.id === 'video-01')!.continuity
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  const blocked = await f.call('read')
  assert.equal((blocked.execution as ReturnType<typeof productionExecution>).blocked_reason, undefined)
  assert.deepEqual((blocked.execution as ReturnType<typeof productionExecution>).run_job_ids, ['reference'])
  assert.ok((blocked.execution as any).continuity_warnings.some((issue: any) => issue.code === 'production_continuity_required'), '导演信息缺失只提示，不拦截已明确输入')
  const video = legacy.jobs.find(job => job.id === 'video-01')!
  await f.revise('plan', { sealed: true, jobs: [{ id: video.id, kind: video.kind, title: video.title, dependsOn: [], members: video.members, media: video.media, continuity: continuity() }] })
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.approved, true)
  assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [], '先完成并验收已授权图片，之后才单独确认视频')
  await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, [])
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('media generation protects only its target, leaving source and other documents editable', async t => {
  let started!: () => void, release!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const f = await fixture(t, false, undefined, async () => { started(); await held })
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const running = f.call('run', { job_id: 'reference' })
  await ready
  try {
    const reference = f.current().production!.jobs.find(job => job.id === 'reference')!
    const script = f.current().production!.jobs.find(job => job.id === 'script')!
    assert.deepEqual(f.canvas.activity.tasks('s').map(task => task.nodeId), [reference.nodeId])
    f.canvas.activity.assertIdle('s', [f.root.id, script.nodeId])
    await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: '用户修改剧本，其余文稿不因媒体生成而被锁住' } })
  } finally { release(); await running }
  assert.equal(productionState(f.current(), f.document()).stale, 'script')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_inputs_changed/)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 }, '保留已接单产物，修改后的下游不继续计费')
})

test('plans reject dependency cycles and partial text writes are atomic', async t => {
  const f = await fixture(t)
  await f.call('initialize', { target_duration_ms: 4000 }, true)
  const before = f.document()
  await assert.rejects(f.revise('write', { job_id: 'script', content: 'x'.repeat(20001) }), /invalid_canvas_text_content/)
  assert.deepEqual(f.document(), before)
  await assert.rejects(f.revise('write', { job_id: 'script', content: '旧原文生成的剧本', expected_source_content: '过期来源' }), /production_source_content_conflict/)
  assert.deepEqual(f.document(), before, '手动改过来源后不能把旧输出标记为基于新原文')
  await f.revise('write', { job_id: 'script', content: '完整剧本' })
  await f.revise('advance', {}, true)
  const stageBefore = f.document()
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [{ id: 'loop', kind: 'storyboard', title: '分镜01', durationMs: 4000, order: 1, dependsOn: ['loop'] }] }), /invalid_canvas_production/)
  assert.deepEqual(f.document(), stageBefore)
})

test('target duration is explicitly user-owned and invalid totals cannot seal a plan', async t => {
  const f = await fixture(t)
  const before = f.document()
  await f.call('initialize')
  assert.equal(f.current().production!.targetDurationMs, undefined)
  assert.ok(f.document().nodes.length === before.nodes.length)
  await f.revise('set_duration', { target_duration_ms: 4000 }, true)
  await assert.rejects(f.revise('set_duration', { target_duration_ms: 5000 }), /production_user_confirmation_required/)
  await assert.rejects(f.revise('plan', { target_duration_ms: 5000, sealed: false, jobs: [] }), /production_target_duration_user_only/)
  await f.revise('write', { job_id: 'script', content: '猫咪看向鱼。' })
  await f.revise('advance', {}, true)
  const planned = f.document()
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [{ id: 'shot-01', kind: 'storyboard', title: '分镜 01', durationMs: 5000, order: 1, dependsOn: ['plan'] }] }), error => {
    assert.match(String(error), /production_total_duration_mismatch/)
    assert.match(String(error), /"expectedMs":4000,"actualMs":5000/)
    return true
  })
  assert.deepEqual(f.document(), planned, '错误预算不部分保存，也不偷偷修改目标')
  await f.revise('set_duration', { target_duration_ms: 5000 }, true)
  assert.equal(f.current().production!.targetDurationMs, 5000)
  assert.equal(f.current().production!.sealed, false)
})

test('shot writes reject contradictory metadata, missing budgets and overloaded performances atomically', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const job = f.current().production!.jobs.find(job => job.id === 'shot-01')!
  const node = f.document().nodes.find(node => node.id === job.nodeId) as TextCanvasNode
  const before = f.document()
  const write = (content: string, timing: unknown = job.timing) => f.revise('write', { job_id: job.id, expected_content: node.content, content, timing })
  await assert.rejects(write('时长：5 秒\n猫咪看向鱼。'), /production_shot_duration_mismatch/)
  await assert.rejects(write('猫咪看向鱼。'), /production_shot_duration_missing/)
  await assert.rejects(write('时长：4 秒\n时长：4 秒'), /production_shot_duration_missing/)
  await assert.rejects(write(node.content, { events: [] }), /production_timing_budget_required/)
  const unbudgeted = { events: [{ kind: 'action', startMs: 1000, endMs: 3000, description: '猫咪看向鱼', basis: '文本估计：完整转头；头尾尚未规划' }] }
  await assert.rejects(write(node.content, unbudgeted), /production_shot_unbudgeted_time/)
  await assert.rejects(f.revise('review_timing', { job_id: job.id, expected_content: node.content, timing: unbudgeted, passed: true, notes: '只增加镜长，没有安排起势和反应。' }), /production_shot_unbudgeted_time/)
  await assert.rejects(write(node.content, { events: [{ kind: 'dialogue', startMs: 0, endMs: 7000, description: '完整对白', basis: '文本估计：克制语气、正常换气需要七秒' }] }), /production_shot_overloaded/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a separate current-content timing review gates confirmation and expires after a direct edit', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const job = f.current().production!.jobs.find(job => job.id === 'shot-01')!
  const node = f.document().nodes.find(node => node.id === job.nodeId) as TextCanvasNode
  await f.revise('write', { job_id: job.id, expected_content: node.content, content: node.content, timing: job.timing })
  assert.equal(productionState(f.current(), f.document()).ready, false)
  await assert.rejects(f.revise('advance', {}, true), /production_timing_review_required/)
  await f.revise('review_timing', { job_id: job.id, expected_content: node.content, passed: false, notes: '反应时间不足，需要重新核算动作与视线停留。' })
  await assert.rejects(f.revise('advance', {}, true), /production_timing_review_failed/)
  await f.revise('review_timing', { job_id: job.id, expected_content: node.content, passed: true, notes: '重读原文，转头与抬眼并行，末尾反应包含在四秒内；无对白。' })
  assert.equal(productionState(f.current(), f.document()).ready, true)
  await f.canvas.apply('s', { type: 'node.update', nodeId: node.id, patch: { type: 'text', content: `${node.content}\n增加一段完整对白。` } })
  await assert.rejects(f.revise('advance', {}, true), /production_timing_review_required/)
  await assert.rejects(f.revise('review_timing', { job_id: job.id, expected_content: node.content, passed: true, notes: '旧正文复核不能覆盖新内容。' }), /production_timing_content_conflict/)
  f.restart()
  const read = await f.call('read')
  assert.match(JSON.stringify(read.state), /production_timing_review_required/)
})

test('independent generation ignores whole-film target mismatch but final assembly still rejects it', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await assert.rejects(f.revise('set_duration', { target_duration_ms: 5000 }, true), /production_target_duration_frozen/)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const production = structuredClone(f.current().production!)
  production.targetDurationMs = 5000
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  const read = await f.call('read')
  assert.equal((read.execution as { blocked_reason?: string }).blocked_reason, undefined)
  assert.equal((read.next_action as any).arguments.action, 'run', '整片预算不阻止已授权片段生成')
  await f.revise('approve', { job_ids: ['reference'] }, true)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  production.targetDurationMs = 4000
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  const changed = structuredClone(f.current().production!)
  changed.targetDurationMs = 5000
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: changed } })
  await assert.rejects(f.revise('preview_film', {}, true), /production_total_duration_mismatch/)
  assert.equal(f.document().nodes.some(node => node.type === 'media-project'), false)
})

test('a corrected storyboard reuses its document, requires the current body and must be reviewed again', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const original = f.current().production!.jobs.find(job => job.id === 'shot-01')!
  const node = f.document().nodes.find(node => node.id === original.nodeId) as TextCanvasNode
  await f.revise('set_duration', { target_duration_ms: 5000 }, true)
  await f.revise('plan', { sealed: true, jobs: [{ id: original.id, kind: original.kind, title: original.title, dependsOn: original.dependsOn, order: original.order, durationMs: 5000 }] })
  const updated = f.current().production!.jobs.find(job => job.id === original.id)!
  assert.equal(updated.nodeId, original.nodeId)
  assert.equal(updated.status, 'pending')
  assert.equal(updated.timingReview, undefined)
  assert.equal((f.document().nodes.find(node => node.id === original.nodeId) as TextCanvasNode).content, node.content)
  const content = '时长：5 秒\n猫咪发现鱼，保留末尾反应。'
  const timing = { events: [{ kind: 'action', startMs: 0, endMs: 5000, description: '转头，视线落在鱼上并停留', basis: '文本估计：增加一秒反应，不改变语速' }] }
  await assert.rejects(f.revise('write', { job_id: original.id, content, timing }), /production_timing_content_conflict/)
  await f.revise('write', { job_id: original.id, expected_content: node.content, content, timing })
  assert.equal(productionState(f.current(), f.document()).ready, false)
  await f.revise('review_timing', { job_id: original.id, expected_content: content, passed: true, notes: '重新读取五秒镜头，完整动作与停留容纳在时间线内。' })
  assert.equal(productionState(f.current(), f.document()).ready, true)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a missing timing gate never forces resubmission of an already accepted video', async t => {
  const f = await fixture(t, true)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
  const production = structuredClone(f.current().production!)
  delete production.targetDurationMs
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  f.restart()
  const read = await f.call('read')
  assert.deepEqual((read.execution as { resume_job_ids: string[] }).resume_job_ids, ['video-01'])
  assert.deepEqual(read.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'run', job_id: 'video-01' } })
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
  await assert.rejects(f.revise('preview_film', {}, true), /production_target_duration_required/)
})

for (const stage of ['approved', 'accepted', 'completed'] as const) {
  test(`legacy film timing is repaired without losing ${stage} media tasks or charging again`, async t => {
    const f = await fixture(t, stage === 'accepted')
    await toFilm(f)
    await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
    if (stage !== 'approved') {
      await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
      if (stage === 'accepted') await assert.rejects(f.call('run', { job_id: 'video-01' }), /media_video_generation_timeout/)
      else { await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review'); await f.revise('preview_film', {}, true) }
    }
    const legacy = await restoreLegacyTiming(f)
    assert.equal(productionState(f.current(), f.document()).stale, undefined)
    const filmJobs = structuredClone(f.current().production!.jobs.filter(job => ['image', 'video', 'project'].includes(job.kind)))
    const before = await f.call('read')
    const recovery = before.recovery as { user_action: { root_id: string; location: string }; timing_repair: { job_id: string; action: string; expected_content: string } }
    assert.equal(recovery.user_action.root_id, f.root.id)
    assert.match(recovery.user_action.location, /AskUserQuestion/)
    assert.equal(recovery.timing_repair, undefined, '单段执行不插入旧整片时长复核流程')
    const counts = f.counts()
    f.restart()
    await f.revise('set_duration', { target_duration_ms: 4000 }, true)
    await f.revise('repair_timing', { job_id: legacy.shot.id, expected_content: legacy.content, timing: legacy.timing })
    const repaired = f.document().nodes.find(node => node.id === legacy.shot.nodeId) as TextCanvasNode
    assert.equal(repaired.content, '# 分镜 01\n时长：4 秒\n猫咪发现鱼。')
    assert.equal(f.current().production!.stage, 'film')
    assert.equal(f.current().production!.sealed, true)
    assert.deepEqual(f.current().production!.jobs.filter(job => ['image', 'video', 'project'].includes(job.kind)), filmJobs)
    assert.deepEqual((await f.call('read')).generation_tasks, before.generation_tasks)
    assert.deepEqual(f.counts(), counts)
    assert.equal(productionState(f.current(), f.document()).stale, undefined)
    assert.match(JSON.stringify(productionState(f.current(), f.document()).timing), /production_timing_review_required/)
    await f.revise('review_timing', { job_id: legacy.shot.id, expected_content: repaired.content, passed: true, notes: '重新逐句核对旧稿；对白动作未改，转头与落定反应可在原四秒内完成。' })
    // 重试同一次元数据补录不能撤销已完成的复核或授权。
    await f.revise('repair_timing', { job_id: legacy.shot.id, expected_content: repaired.content, timing: legacy.timing })
    assert.equal(productionState(f.current(), f.document()).timing.issues.length, 0)
    f.restart()
    if (stage === 'approved') {
      assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).run_job_ids, ['reference'])
      await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
      await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
    } else if (stage === 'accepted') {
      assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).resume_job_ids, ['video-01'])
      await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
    }
    await f.revise('preview_film', {}, true)
    assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: stage === 'accepted' ? 1 : 0 })
    assert.equal(f.document().nodes.filter(node => node.type === 'media-project').length, 1)
  })
}

test('manual equivalent timing formatting directs repair rather than dropping approved jobs', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const legacy = await restoreLegacyTiming(f)
  const content = '# 分镜 01\n时长：4 秒\n猫咪发现鱼。'
  await f.canvas.apply('s', { type: 'node.update', nodeId: legacy.shot.nodeId, patch: { type: 'text', content } })
  const before = f.document()
  await assert.rejects(f.revise('advance', {}, true), /production_timing_repair_required/)
  assert.deepEqual(f.document(), before)
  await f.revise('repair_timing', { job_id: legacy.shot.id, expected_content: content, timing: legacy.timing })
  assert.equal(productionState(f.current(), f.document()).stale, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
  assert.equal(f.current().production!.stage, 'film')
})

test('film timing repair rejects stale revisions, narrative edits, conflicting seconds and over-budget estimates atomically', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const legacy = await restoreLegacyTiming(f)
  const before = f.document()
  const repair = (args: Record<string, unknown> = {}) => f.revise('repair_timing', { job_id: legacy.shot.id, expected_content: legacy.content, timing: legacy.timing, ...args })
  await assert.rejects(repair({ content: '把橘猫改成黑猫' }), /production_timing_repair_metadata_only/)
  await assert.rejects(repair({ expected_content: '过期正文' }), /production_timing_content_conflict/)
  await assert.rejects(repair({ expected_revision: 0 }), /production_revision_conflict/)
  await assert.rejects(repair({ timing: { events: [{ ...legacy.timing.events[0], endMs: 5000 }] } }), /production_shot_overloaded/)
  assert.deepEqual(f.document(), before)
  const conflicting = await restoreLegacyTiming(f, '时长5秒，猫咪发现鱼。')
  const conflictingBefore = f.document()
  await assert.rejects(repair({ expected_content: conflicting.content }), /production_timing_repair_not_equivalent/)
  assert.deepEqual(f.document(), conflictingBefore)
  await restoreLegacyTiming(f)
  await f.canvas.apply('s', { type: 'node.update', nodeId: legacy.shot.nodeId, patch: { type: 'text', content: '时长：4 秒\n黑猫追逐铃铛。' } })
  const edited = f.document()
  await assert.rejects(repair({ expected_content: '时长：4 秒\n黑猫追逐铃铛。' }), /production_inputs_changed/)
  assert.deepEqual(f.document(), edited)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('timing repair cannot invent a missing baseline or rebase a changed script', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const legacy = await restoreLegacyTiming(f)
  const original = structuredClone(f.current().production!)
  const missing = structuredClone(original)
  delete missing.storyboardSnapshots
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: missing } })
  const withoutBaseline = f.document()
  await assert.rejects(f.revise('repair_timing', { job_id: legacy.shot.id, expected_content: legacy.content, timing: legacy.timing }), /production_timing_repair_unavailable/)
  assert.deepEqual(f.document(), withoutBaseline)
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: original } })
  const script = original.jobs.find(job => job.kind === 'script')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: '改为黑猫寻找铃铛。' } })
  const changed = f.document()
  await assert.rejects(f.revise('repair_timing', { job_id: legacy.shot.id, expected_content: legacy.content, timing: legacy.timing }), /production_inputs_changed/)
  assert.deepEqual(f.document(), changed)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
})

test('Agent starts without inventing duration; only a native UI answer can save it, including after restart', async t => {
  const f = await fixture(t)
  await f.call('initialize')
  assert.equal(f.current().production!.targetDurationMs, undefined)
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'recommend_duration')
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'duration' }), /production_duration_recommendation_required/)
  await f.revise('write', { job_id: 'script', content: '# 剧本\n猫咪发现丢失的鱼。' })
  await recommend(f)
  assert.equal(f.current().production!.targetDurationMs, undefined, '推荐不是用户已确认的目标')
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
  const pending = (prepared.production as NonNullable<TextCanvasNode['production']>).confirmation!
  assert.equal((prepared.next_action as any).tool, 'AskUserQuestion')
  assert.deepEqual((await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })).production, prepared.production)
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: ['1分30秒'] }))
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }), /production_user_confirmation_required/)
  const before = f.document()
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: [{ ...answers[0], selected: ['跟分镜一样'] }] }, true), /production_duration_answer_invalid/)
  assert.deepEqual(f.document(), before)
  f.restart()
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.targetDurationMs, 90000)
  assert.equal(f.current().production!.confirmation, undefined)
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true), /production_confirmation_changed/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('confirmation binds actual source edits but ignores unrelated canvas notes', async t => {
  const f = await fixture(t)
  await f.call('initialize'); await f.revise('write', { job_id: 'script', content: '# 剧本\n猫咪发现丢失的鱼。' }); await recommend(f); await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
  const pending = f.current().production!.confirmation!
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: ['60 秒'] }))
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: '原文已变化' } })
  const before = f.document()
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'duration' }), /production_duration_recommendation_required/)
  await recommend(f)
  const next = await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
  const fresh = (next.production as NonNullable<TextCanvasNode['production']>).confirmation!
  assert.notEqual(fresh.id, pending.id)
  await f.canvas.createText('s', { content: '无关备忘录', x: 2000, y: 0 })
  await f.revise('answer_confirmation', { confirmation_id: fresh.id, answers: fresh.questions.map(q => ({ header: q.header, question: q.question, selected: ['60 秒'] })) }, true)
  assert.equal(f.current().production!.targetDurationMs, 60000)
})

test('content-driven duration suggestions are source-bound estimates, never automatic target changes', async t => {
  const f = await fixture(t)
  await f.call('initialize')
  const before = f.document()
  await assert.rejects(f.revise('recommend_duration', { expected_source_content: '旧内容', timing: { events: [] }, recommended_duration_ms: 1000, notes: '短片' }), /production_duration_recommendation_source_conflict/)
  assert.deepEqual(f.document(), before)
  await assert.rejects(recommend(f, 12000, 6000), /production_duration_recommendation_invalid/)
  assert.deepEqual(f.document(), before)
  await f.revise('write', { job_id: 'script', content: '# 剧本\n猫咪发现丢失的鱼。' })
  await recommend(f, 12000, 15000)
  assert.equal(f.current().production!.targetDurationMs, undefined)
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
  const question = (prepared.production as NonNullable<TextCanvasNode['production']>).confirmation!.questions[0]!
  assert.equal(question.options[0]!.label, '15 秒')
  assert.match(question.question, /建议整片15秒/)
  assert.ok(question.question.length < 100)
  assert.doesNotMatch(question.question, /完整动作之后|内容时间线|碎|实测|模型/)
  assert.ok(question.options.every(option => option.description.length < 30))
  assert.doesNotMatch(question.options[0]!.label, /60|120|180/)
  await confirm(f, 'duration', () => '暂不确认')
  assert.equal(f.current().production!.targetDurationMs, undefined)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('the finished script is reassessed independently and cannot enter storyboarding when content exceeds the target', async t => {
  const f = await fixture(t)
  await f.call('initialize', { target_duration_ms: 4000 }, true)
  await recommend(f, 4000, 6000)
  await f.revise('write', { job_id: 'script', content: '完整剧本：猫从门外走到白猫身后，观察蓝碗，伸爪后白猫回头。' })
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.action, 'recommend_duration')
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  assert.equal((read.next_action as any).source_node_id, script.nodeId)
  assert.ok((read.next_action as any).required_arguments.includes('expected_source_content'))
  await recommend(f, 12000, 15000)
  assert.equal(f.current().production!.targetDurationMs, 4000)
  assert.equal((await f.call('read')).next_action, undefined, '预算冲突不循环弹出片长问答')
  await assert.rejects(f.revise('advance', {}, true), /production_content_duration_overloaded/)
  assert.equal(f.current().production!.stage, 'script')
  await confirm(f, 'duration')
  assert.equal(f.current().production!.targetDurationMs, 15000)
  await f.revise('advance', {}, true)
  assert.equal(f.current().production!.stage, 'storyboard')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('a provisional estimate continues script writing without issuing a first duration question', async t => {
  const f = await fixture(t)
  await f.call('initialize'); await recommend(f)
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.action, 'write')
  assert.equal((read.next_action as any).arguments.job_id, 'script')
  assert.equal((read.recovery as any).user_action, undefined)
  const before = f.document()
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'duration' }), /production_duration_script_required/)
  assert.deepEqual(f.document(), before)
  await f.revise('write', { job_id: 'script', content: '# 剧本\n猫走近碗，观察后伸爪。' })
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'recommend_duration')
  await recommend(f)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'duration')
  await confirm(f, 'duration')
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'advance')
  await recommend(f, 4000, 7000)
  assert.equal(f.current().production!.targetDurationMs, 6000)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'advance', '推荐变化但内容放得下，不再确认片长')
})

test('confirming 109.3 seconds corrects the old 61.8-second script header without re-estimating', async t => {
  const f = await fixture(t)
  await f.call('initialize', { target_duration_ms: 61800 }, true)
  const original = '# 剧本\n目标时长：61.8 秒\n猫从门外走到白猫身后，观察蓝碗，伸爪后白猫回头。'
  await f.revise('write', { job_id: 'script', content: original })
  await recommend(f, 81600, 109300)
  await confirm(f, 'duration')
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  const content = (f.document().nodes.find(node => node.id === script.nodeId) as TextCanvasNode).content
  assert.equal(content, original.replace('61.8', '109.3'))
  assert.equal(f.current().production!.durationRecommendation!.sourceContent, content)
  f.restart()
  let read = await f.call('read')
  assert.deepEqual((read.state as any).timing.issues, [])
  assert.equal((read.recovery as any).duration_conflict, undefined)
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'advance')
  await confirm(f, 'advance')
  assert.equal(f.current().production!.scriptSnapshot, content)
  await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: content.replace('目标时长：109.3 秒', '**目标片长**：109.3秒') } })
  read = await f.call('read')
  assert.equal((read.state as any).stale, undefined)
  assert.deepEqual((read.state as any).timing.issues, [])
  await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: `${content}\n白猫又说了一段话。` } })
  read = await f.call('read')
  assert.equal((read.state as any).stale, 'script', '真实剧情改稿仍然阻断下游')
})

test('target metadata sync also supports an adopted source script, without rebasing narrative edits', async t => {
  const f = await fixture(t)
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', textRole: 'script', content: '# 剧本\n目标时长：61.8 秒\n猫走近蓝碗。' } })
  await f.call('initialize'); await recommend(f, 81600, 109300)
  await confirm(f, 'duration')
  assert.match(f.current().content, /目标时长：109.3 秒/)
  assert.equal(f.current().production!.targetDurationMs, 109300)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'advance')
  const changed = `${f.current().content}\n猫又说了一段话。`
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', content: changed.replace('109.3', '61.8') } })
  await f.revise('set_duration', { target_duration_ms: 109300 }, true)
  assert.equal(f.current().content, changed)
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.action, 'recommend_duration', '同步目标不能把新增对白伪装为已复核内容')
})

test('published video format choices persist explicit ratio and resolution without generating anything', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await f.revise('advance', {}, true)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_settings')
  await confirm(f, 'video_settings', header => header === '画面比例' ? '9:16' : '1080p')
  assert.deepEqual(f.current().production!.videoSettings, { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '9:16', resolution: '1080p' })
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('unsupported parameter combinations and silent ratio replacement are rejected before billing', async t => {
  const f = await fixture(t)
  f.videoConfig.param_rules = [{ name: 'resolution', choices: ['720p'], when: { param_equals: { aspect_ratio: '9:16' } } }]
  await toStoryboards(f); await f.revise('advance', {}, true)
  await assert.rejects(confirm(f, 'video_settings', header => header === '画面比例' ? '9:16' : '1080p'), /production_video_parameter_combination_unsupported/)
  assert.equal(f.current().production!.videoSettings, undefined)
  await confirm(f, 'video_settings', header => header === '画面比例' ? '9:16' : '720p')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'frame', kind: 'image', imageRole: 'keyframe', title: '首帧', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '猫咪在厨房', parameters: { count: 1, quality: '1K', aspect_ratio: '16:9' } } },
    { id: 'video', kind: 'video', continuity: continuity(), title: '镜头', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', mode: 'image_to_video', prompt: '猫咪', references: [{ role: 'first_frame', jobId: 'frame' }], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '16:9' } } },
    { id: 'project', kind: 'project', title: '成片', dependsOn: ['video'] },
  ] })
  await assert.rejects(f.revise('approve', { job_ids: ['video'] }, true), /production_video_settings_mismatch/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('character images stop downstream video until the user approves the exact generated source', async t => {
  const f = await fixture(t)
  await toFilm(f); await confirm(f, 'payment')
  await f.call('run', { job_id: 'reference' })
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  const actual = f.document().nodes.find(node => node.id === image.nodeId)!
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'image_review')
  assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).run_job_ids, [])
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_image_review_required|production_payment_confirmation_required/)
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' }); f.restart()
  await confirm(f, 'image_review')
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.reviewedSource, actual.type === 'image' ? actual.source : undefined)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('deferring a character review pauses without rejecting the asset or losing existing authorization', async t => {
  const f = await fixture(t)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review', () => '暂不确认')
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  assert.equal(image.reviewedSource, undefined)
  assert.equal(image.rejectedSource, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, undefined)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_image_review_required|production_payment_confirmation_required/)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'image_review')
  await confirm(f, 'image_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
})

test('a rejected character is repaired as a separately authorized image and only its newly approved version feeds video', async t => {
  const f = await fixture(t)
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' })
  const original = f.current().production!.jobs.find(job => job.id === 'reference')!
  const oldNode = f.document().nodes.find(node => node.id === original.nodeId)!
  await confirm(f, 'image_review', () => '需要修改')
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'fixed-character', kind: 'image', imageRole: 'character', title: '修正角色肢体', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '修正多余肢体，保持角色身份和正常关节连接', reference: { jobId: 'reference' }, parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    { id: 'fixed-keyframe', kind: 'image', imageRole: 'keyframe', title: '采用修正角色制作真实首帧', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '修正后的橘猫坐在厨房桌前，蓝碗里是黄豆，冻结镜头起点', reference: { jobId: 'fixed-character' }, parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    { id: video.id, kind: 'video', title: video.title, continuity: video.continuity, dependsOn: [], members: video.members, media: { ...video.media!, references: [{ role: 'first_frame', jobId: 'fixed-keyframe' }] } },
  ] })
  await assert.rejects(f.call('run', { job_id: 'fixed-character' }), /production_payment_confirmation_required/)
  assert.equal(f.counts().images, 1)
  await confirm(f, 'payment')
  await f.call('run', { job_id: 'fixed-character' })
  await assert.rejects(f.call('run', { job_id: 'fixed-keyframe' }), /production_image_review_required|production_payment_confirmation_required/)
  await confirm(f, 'image_review')
  assert.deepEqual(productionExecution(f.current(), f.document()).rejected_image_job_ids, [])
  await f.call('run', { job_id: 'fixed-keyframe' })
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_image_review_required|production_payment_confirmation_required/)
  await confirm(f, 'image_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'segment_review')
  assert.deepEqual(f.document().nodes.find(node => node.id === oldNode.id), oldNode)
  assert.deepEqual(f.counts(), { images: 3, submissions: 1, resumes: 0 })
})

for (const answer of [
  { selected: '需要修改啊，前面片段里都是中午的阳光了，你这个还是清晨', custom: true },
  { selected: '请保持前镜的午后光线' },
  { selected: '采用并生成本段视频', custom: true },
  { selected: '只采用，暂不生成', custom: true },
]) test(`custom image review preserves the source and blocks generation: ${JSON.stringify(answer)}`, async t => {
  const f = await fixture(t)
  await toFilm(f); await f.call('run', { job_id: 'reference' })
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  const pending = f.current().production!.confirmation!, image = f.current().production!.jobs.find(job => job.id === 'reference')!
  const before = f.document().nodes.find(node => node.id === image.nodeId)
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, ...answer, selected: [answer.selected] }))
  const ui = f.ui()
  const result = await ui('canvas_production', { sessionId: 's', root_id: f.root.id, action: 'answer_confirmation', confirmation_id: pending.id, expected_revision: pending.revision, answers }, {} as Parameters<typeof ui>[2])
  assert.notEqual(result.isError, true, JSON.stringify(result))
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.revision, pending.revision + 1)
  assert.deepEqual(f.document().nodes.find(node => node.id === image.nodeId), before)
  assert.equal(f.current().production!.jobs.find(job => job.id === image.id)!.reviewedSource, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === image.id)!.rejectedSource, before?.type === 'image' ? before.source : undefined)
  assert.notEqual(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
  f.restart()
  assert.equal((await f.call('read')).next_action, undefined)
  assert.deepEqual(productionExecution(f.current(), f.document()).rejected_image_job_ids, ['reference'])
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required|production_image_review_required/)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('empty or malformed custom image reviews cannot consume the pending confirmation', async t => {
  const f = await fixture(t)
  await toFilm(f); await f.call('run', { job_id: 'reference' })
  await f.revise('prepare_confirmation', { confirmation_kind: 'image_review' })
  const pending = f.current().production!.confirmation!, before = f.document()
  for (const selected of [[], [''], ['  \n '], [123], ['修改光线', '采用'], null]) {
    const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected, custom: true }))
    await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true), /invalid_production_answer/)
    assert.deepEqual(f.document(), before)
  }
})

for (const custom of [false, true]) test(`custom advance feedback never adopts the current storyboard: custom=${custom}`, async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'advance' })
  const pending = f.current().production!.confirmation!, before = structuredClone(f.current().production!.jobs)
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [custom ? question.options[0]!.label : '请先调整光线和场景连续性'], ...(custom ? { custom: true } : {}) }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.stage, 'storyboard')
  assert.deepEqual(f.current().production!.jobs, before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

for (const kind of ['segment_start', 'payment'] as const) test(`custom feedback matching an approval label cannot authorize ${kind}`, async t => {
  const f = await fixture(t)
  await toFilm(f, kind !== 'segment_start')
  if (kind === 'payment') {
    await f.call('run', { job_id: 'reference' })
    await confirm(f, 'image_review', () => '只采用，暂不生成')
    await f.revise('continue_segment', { job_id: 'video-01' }, true)
  }
  await f.revise('prepare_confirmation', { confirmation_kind: kind })
  const pending = f.current().production!.confirmation!, counts = f.counts()
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label], custom: true }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.notEqual(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, true)
  if (kind === 'segment_start') assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.startChoice!.method, 'paused')
  assert.deepEqual(productionExecution(f.current(), f.document()).run_job_ids, [])
  assert.deepEqual(f.counts(), counts)
})

test('custom revision feedback consumes only the question without creating a revision or capturing frames', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toFilm(f); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'segment_review')
  await f.revise('prepare_revision', { job_id: 'video-01', revision_plan: { instructions: '修改光线保持午后阳光', first: { kind: 'original' }, last: { kind: 'none' } } })
  const pending = f.current().production!.confirmation!, jobs = structuredClone(f.current().production!.jobs), counts = f.counts()
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label], custom: true }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.deepEqual(f.current().production!.jobs, jobs)
  assert.equal(f.current().production!.revisions, undefined)
  assert.deepEqual(f.counts(), counts)
})

test('rejecting an anatomically wrong character preserves the picture and does not advance or recharge', async t => {
  const f = await fixture(t)
  await toFilm(f); await confirm(f, 'payment')
  await f.call('run', { job_id: 'reference' })
  const nodeId = f.current().production!.jobs.find(job => job.id === 'reference')!.nodeId
  const before = f.document().nodes.find(node => node.id === nodeId)
  await confirm(f, 'image_review', () => '需要修改')
  const image = f.current().production!.jobs.find(job => job.id === 'reference')!
  assert.deepEqual(f.document().nodes.find(node => node.id === nodeId), before)
  assert.equal(image.reviewedSource, undefined)
  assert.equal(image.rejectedSource, before?.type === 'image' ? before.source : undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, undefined)
  const read = await f.call('read')
  assert.equal(read.next_action, undefined)
  assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).rejected_image_job_ids, ['reference'])
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required|production_image_review_required/)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})
