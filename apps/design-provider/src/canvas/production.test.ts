import assert from 'node:assert/strict'
import sharp from 'sharp'
import test from 'node:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { productionVideoInput, productionDurationSource, productionState, productionExecution, productionPlanEntries, type ProductionContinuity, type CanvasDocument, type ModelListing, type TextCanvasNode } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import type { MediaService } from '../media/media-service.ts'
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
  const requests: Array<{ kind: string; prompt: string; mode?: string; source_path?: string; references?: any[] }> = []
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
      return { source_path: 'result.mp4', duration_ms: 4000, width: 400, height: 300, model: 'video-model' }
    },
  } as unknown as MediaService
  const changes: CanvasDocument[] = []
  const changed = (_sessionId: string, result: { document: CanvasDocument }) => { changes.push(result.document) }
  const generations = new CanvasGenerationService(canvas, media, sessions, changed)
  const videoConfig: import('./production-questions.ts').ProductionVideoConfig = { modes: ['image_to_video', 'text_to_video'], params: [{ name: 'aspect_ratio', type: 'string', choices: ['4:3', '16:9', '9:16', '1:1'] }, { name: 'resolution', type: 'string', choices: ['720p', '1080p'] }], defaults: {} }
  const videoModel = async () => ({ model: 'video-model', video_config: videoConfig })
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
  return { workspace, root, canvas, document, current, call, revise, restart, models, videoConfig, imageSelection, imageModelCalls, requests, changes, imageQueries: () => imageQueries, setImageError: (value?: string) => { imageError = value }, counts: () => ({ submissions, resumes, images }) }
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

async function confirm(f: Awaited<ReturnType<typeof fixture>>, kind: 'duration' | 'advance' | 'video_settings' | 'segment_start' | 'image_review' | 'video_review' | 'payment', choose?: (header: string, labels: string[]) => string) {
  if (kind === 'image_review' && !productionExecution(f.current(), f.document()).review_image_job_ids.length || kind === 'video_review' && !productionExecution(f.current(), f.document()).review_video_job_ids.length) return
  if (kind === 'payment' && productionExecution(f.current(), f.document()).start_choice_required) await confirm(f, 'segment_start')
  const read = await f.revise('prepare_confirmation', { confirmation_kind: kind })
  const pending = (read.production as NonNullable<TextCanvasNode['production']>).confirmation!
  if (kind === 'segment_start') assert.deepEqual(read.next_action && { tool: (read.next_action as any).tool, arguments: (read.next_action as any).arguments }, { tool: 'AskUserQuestion', arguments: { questions: pending.questions } }, '本段起始方式必须通过next_action实际展示，不能直接提交未展示的答案')
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: [choose?.(q.header, q.options.map(o => o.label)) ?? q.options[0]!.label] }))
  let review_frame: unknown
  if (kind === 'video_review' && answers[0]!.selected[0] === pending.questions[0]!.options[0]!.label) {
    const job = f.current().production!.jobs.find(job => job.id === pending.jobIds?.[0])!
    const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: 'orange' } }).png().toBuffer()
    review_frame = { input: productionVideoInput(f.current().production!, job, f.document().nodes), data_url: `data:image/png;base64,${bytes.toString('base64')}` }
  }
  return f.revise('answer_confirmation', { confirmation_id: pending.id, answers, ...(review_frame ? { review_frame } : {}) }, true)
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

for (const timeout of [false, true]) test(`native frontend answers drive script to two-segment assembly without repeated gates: timeout=${timeout}`, async t => {
  const f = await fixture(t, timeout)
  let recovered = false
  const { createSourceLoader } = await import('../../../web/test/helpers/load-source.ts')
  const savedKinds: string[] = []
  const loader = createSourceLoader({ '@/services/design': { DESIGN_MEDIA_TIMEOUT_MS: 600000, designCall: async (tool: string, args: Record<string, unknown>) => {
    assert.equal(args.sessionId, 's')
    if (tool === 'canvas_get') return { document: f.document() }
    assert.equal(tool, 'canvas_production')
    savedKinds.push(f.current().production!.confirmation!.kind)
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
    if (kind === 'video_review') {
      const job = f.current().production!.jobs.find(job => job.id === pending.jobIds![0])!
      ui.getState().cacheProductionVideoFrame('s', { rootId: f.root.id, confirmationId: pending.id, jobId: job.id, input: productionVideoInput(f.current().production!, job, f.document().nodes)!, dataUrl: frame })
    }
    const before = savedKinds.length
    await ui.getState().prepareProductionQuestion('s', next.arguments.questions)(pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })))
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
    if (!next) break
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
  assert.deepEqual(savedKinds, ['duration', 'advance', 'advance', 'video_settings', 'segment_start', 'payment', 'image_review', 'payment', 'video_review', 'segment_start', 'payment', 'video_review'])
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: timeout ? 1 : 0 })
  assert.equal(f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.kind === 'project')!.nodeId)?.type, 'media-project')
})

test('a following action segment offers all supported starts and direct text video still needs its own confirmation', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const options = f.current().production!.confirmation!.questions[0]!.options
  assert.ok(options.some(option => /上一段实际尾帧/.test(option.label)))
  assert.ok(options.some(option => /生成新首帧/.test(option.label)))
  assert.ok(options.some(option => /不使用首帧/.test(option.label)))
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  assert.deepEqual(productionExecution(f.current(), f.document()).continuity_issues, [])
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_payment_confirmation_required/)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' })
  assert.equal(f.requests.at(-1)!.mode, 'text_to_video')
  assert.deepEqual(f.requests.at(-1)!.references, [])
  assert.doesNotMatch(f.requests.at(-1)!.prompt, /按挂载首帧开始/)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_review')
})

test('current segment group exists before start choice, and video generation needs its own confirmation after frame review', async t => {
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
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, ['video-01'])
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'payment')
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required/)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(f.document().nodes.find(node => node.id === video.nodeId)!.groupId, groupId)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_review')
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
  assert.equal((continued.next_action as any).arguments.action, 'prepare_confirmation')
  assert.equal((continued.next_action as any).arguments.confirmation_kind, 'payment')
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
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'payment')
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
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required/)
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
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => label === '生成新首帧')!)
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'plan')
  await confirm(f, 'segment_start', () => '暂不决定')
  assert.equal((await f.call('read')).next_action, undefined)
  f.restart()
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /上一段实际尾帧/.test(label))!)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'payment')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

for (const derived of [false, true]) test(`a text-generated first segment supports actual-tail continuation: derived=${derived}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f, derived)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  assert.deepEqual(productionExecution(f.current(), f.document()).continuity_issues, [])
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  await assert.rejects(f.call('run', { job_id: derived ? 'next-frame' : 'video-02' }), /production_video_review_required/)
  await confirm(f, 'video_review')
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!, tail = first.videoReview!.tailFrame!
  await confirm(f, 'segment_start'); await confirm(f, 'payment')
  if (derived) {
    await f.call('run', { job_id: 'next-frame' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
    assert.ok(f.requests.some(request => request.kind === 'image' && request.source_path?.endsWith(tail.source)))
  }
  await f.call('run', { job_id: 'video-02' }); await confirm(f, 'video_review'); await f.call('compose', { job_id: 'project' })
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
  await assert.rejects(f.call('run', { job_id: revised.id }), /production_payment_confirmation_required/)
  await confirm(f, 'payment'); await f.call('run', { job_id: revised.id })
  const history = join(f.workspace, '.monkeyai/design/canvas/generation-tasks/s/history', original.nodeId)
  const archived = JSON.parse(readFileSync(join(history, readdirSync(history)[0]!), 'utf8'))
  assert.deepEqual(archived.request, original.submitted)
  assert.equal(archived.task.id, 'video-task')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

test('text start removes unused image work and uses a separately authorized text video without claiming a mounted frame', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(video.media?.kind === 'video' && video.media.mode, 'text_to_video')
  assert.equal(f.current().production!.jobs.some(job => job.id === 'reference'), false)
  await assert.rejects(f.call('run', { job_id: video.id }), /production_payment_confirmation_required/)
  await confirm(f, 'payment'); await f.call('run', { job_id: video.id })
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 0 })
  assert.equal(f.requests.at(-1)!.mode, 'text_to_video')
  assert.deepEqual(f.requests.at(-1)!.references, [])
  assert.doesNotMatch(f.requests.at(-1)!.prompt, /按挂载首帧开始/)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_review')
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' }), /production_segment_start_unavailable/)
})

test('start choices revalidate current capabilities and cannot offer unavailable modes or a tail on the opening', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  f.videoConfig.modes = ['image_to_video']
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
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'segment_start')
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
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  await f.call('compose', { job_id: 'project' })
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
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  const shot = f.current().production!.jobs.find(job => job.id === 'shot-02')!, script = f.current().production!.jobs.find(job => job.kind === 'script')!
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', width: 120, height: 80 } },
    { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', x: 10000, width: 1200 } },
  ] })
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
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
  const videoGroup = f.document().nodes.find(node => node.id === f.document().nodes.find(node => node.id === first.nodeId)!.groupId)!
  assert.equal(frameGroup.id, videoGroup.id, '首帧、视频与实际剪辑尾帧必须在同一片段组')
  assert.equal(f.document().nodes.find(node => node.id === first.videoReview!.tailFrame!.nodeId)!.groupId, frameGroup.id)
  await f.canvas.apply('s', { type: 'node.batch', operations: [frameGroup].map(group => ({ type: 'node.update', nodeId: group.id, patch: { type: 'group', title: `自定义-${group.id}` } })) })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'video_review')
  const second = f.current().production!.jobs.find(job => job.id === 'video-02')!
  const secondGroupId = f.document().nodes.find(node => node.id === second.nodeId)!.groupId!
  assert.notEqual(secondGroupId, frameGroup.id, '不同视频片段不能混为一组')
  assert.equal(f.document().nodes.find(node => node.id === second.videoReview!.tailFrame!.nodeId)!.groupId, secondGroupId)
  assert.equal(f.document().nodes.filter(node => node.groupId === frameGroup.id).length, 3)
  assert.equal(f.document().nodes.filter(node => node.groupId === secondGroupId).length, 2)
  assert.equal(f.document().nodes.find(node => node.id === frameGroup.id)!.title, `自定义-${frameGroup.id}`)
  const before = structuredClone(f.document())
  f.restart(); await f.call('read'); await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(f.document(), before, '重开与重复执行不写入、不建重复组或改动确认')
  await f.call('compose', { job_id: 'project' })
  const project = f.current().production!.jobs.find(job => job.kind === 'project')!
  assert.equal(f.document().nodes.find(node => node.id === project.nodeId)!.groupId, undefined, '成片工程保持独立入口')
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 })
})

test('read backfills legacy loose outputs without changing production or moving manually grouped media', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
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
  await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'next-frame' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  const frame = f.current().production!.jobs.find(job => job.id === 'next-frame')!
  const groupId = f.document().nodes.find(node => node.id === frame.nodeId)!.groupId!
  const looseVideo = f.current().production!.jobs.find(job => job.id === 'video-02')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: looseVideo.nodeId, patch: { type: 'video', groupId: null } })
  await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', locked: true } })
  const result = await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(result.grouping_errors, [{ kind: 'clips', segment_id: 'video-02', error: 'canvas_node_locked' }])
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

test('each actual video pauses for native review; its confirmed cut tail feeds the next unchanged authorized request', async t => {
  const f = await fixture(t)
  f.videoConfig.modes = ['first_last_to_video', 'reference_image_to_video', 'image_to_video']
  await toSequentialFilm(f)
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video', '支持多种模式也默认只准备首帧，不额外生成计划尾帧')
  await f.revise('approve', { job_ids: ['video-02'] }, true)
  const approved = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-02')!)
  await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_review')
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_video_review_required/)
  await assert.rejects(f.call('compose', { job_id: 'project' }), /production_dependencies_pending|production_video_review_required/)
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'video_review' })
  const pending = (prepared.production as NonNullable<TextCanvasNode['production']>).confirmation!
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] }))
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }), /production_user_confirmation_required/)
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true), /production_video_frame_required/)
  f.restart(); await confirm(f, 'video_review')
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
  await assert.rejects(f.call('compose', { job_id: 'project' }), /production_video_review_required/)
  await confirm(f, 'video_review'); await f.call('compose', { job_id: 'project' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 2, resumes: 0 }, '截帧不调用图片模型，原视频也不重复提交')
})

test('next camera keyframe edits the confirmed actual tail, and is not prepared before video acceptance', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  await f.call('run', { job_id: 'video-01' })
  await assert.rejects(f.call('run', { job_id: 'next-frame' }), /production_video_review_required/)
  await confirm(f, 'video_review')
  const tail = f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!
  await confirm(f, 'payment')
  await f.call('run', { job_id: 'next-frame' })
  assert.ok(f.requests.filter(request => request.kind === 'image').at(-1)!.source_path?.endsWith(tail.source))
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_image_review_required|production_payment_confirmation_required/)
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'video_review')
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

test('rejecting a generated video archives the old attempt and requires fresh approval for an explicit reshoot', async t => {
  const f = await fixture(t)
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' })
  const original = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  const oldNode = f.document().nodes.find(node => node.id === original.nodeId)
  await confirm(f, 'video_review', () => '需要修改')
  assert.equal((await f.call('read')).next_action, undefined)
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_video_review_required/)
  await f.revise('plan', { sealed: true, jobs: [{ id: original.id, kind: 'video', title: original.title, dependsOn: original.dependsOn, media: original.media, members: original.members, continuity: original.continuity, retry_rejected: true }] })
  const replacement = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.notEqual(replacement.nodeId, original.nodeId)
  assert.equal(replacement.previousAttempts?.[0]?.nodeId, original.nodeId)
  assert.deepEqual(replacement.previousAttempts?.[0]?.submitted, original.submitted)
  assert.deepEqual(f.document().nodes.find(node => node.id === original.nodeId), oldNode)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_payment_confirmation_required/)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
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
  assert.match(pending.questions[0]!.question, expected === 'first_last_to_video' ? /需准备并确认计划首尾帧.*仍截取实际剪辑尾帧/ : /不逐段预先生图制作尾帧/)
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
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video')
  assert.equal(f.current().production!.videoSettings!.endFrameControl, undefined)
})

test('old pending strategy questions cannot grant an end-frame exception merely by confirming aspect ratio', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['first_last_to_video', 'image_to_video']
  await toStoryboards(f); await f.revise('advance', {}, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings', video_mode: 'first_last_to_video' })
  const legacy = structuredClone(f.current().production!), pending = legacy.confirmation!
  delete pending.video!.strategyVersion
  delete pending.video!.choices.mode
  pending.questions = pending.questions.filter(q => q.header !== '生成策略')
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  f.restart()
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'video_settings')
  const before = f.document()
  await assert.rejects(f.call('answer_confirmation', { expected_revision: pending.revision, confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  assert.notEqual(f.current().production!.confirmation!.id, pending.id)
  assert.equal(f.current().production!.confirmation!.video!.mode, 'image_to_video')
  await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.endFrameControl, undefined)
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
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_review')
  await confirm(f, 'video_review'); await f.call('compose', { job_id: 'project' })
  const video = f.current().production!.jobs.find(job => job.id === 'v')!
  const groupId = f.document().nodes.find(node => node.id === video.nodeId)!.groupId!
  assert.ok(groupId)
  const frameIds = ['first', 'last'].map(id => f.current().production!.jobs.find(job => job.id === id)!.nodeId)
  assert.deepEqual(new Set(f.document().nodes.filter(node => node.groupId === groupId).map(node => node.id)), new Set([...frameIds, video.nodeId, video.videoReview!.tailFrame!.nodeId]), '计划首尾帧、视频与实际剪辑尾帧四项同组')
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
  await toFilm(f)
  await assert.rejects(f.call('approve', { job_ids: ['reference'] }), /production_user_confirmation_required/)
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_payment_confirmation_required/)
  await assert.rejects(f.call('run', { job_id: 'video-01' }), /production_dependencies_pending/)
  await assert.rejects(f.call('compose', { job_id: 'project' }), /production_dependencies_pending/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  assert.equal(productionState(f.current(), f.document()).payment, true)
  const before = f.document()
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [{ id: 'video-01', kind: 'video', title: '错误覆盖', dependsOn: [], members: [], media: f.current().production!.jobs.find(job => job.id === 'video-01')!.media }] }), /production_shot_coverage_mismatch/)
  assert.deepEqual(f.document(), before, '错误清单不能部分落盘')
  await assert.rejects(f.call('approve', { expected_revision: 0, job_ids: ['reference'] }, true), /production_revision_conflict/)
})

test('generation confirmation describes concrete outputs without credit estimates or payment consent', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'payment' })
  const pending = f.current().production!.confirmation!
  assert.deepEqual(pending.jobIds, ['reference'])
  const question = pending.questions[0]!
  assert.equal(question.header, '生成内容')
  assert.equal(question.options[0]!.label, '确认生成并继续')
  assert.equal(question.options[1]!.label, '暂不生成')
  assert.match(question.question, /将生成1张图片/)
  assert.doesNotMatch(question.question, /1段视频/, '首帧授权不包含尚未展示并验收的下游视频')
  assert.ok(question.question.length < 120)
  assert.doesNotMatch(question.question, /image-model|video-model|image_to_video|first_last_to_video/)
  assert.doesNotMatch(JSON.stringify(pending.questions), /积分|费用|报价|计费/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  await f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, true)
  assert.deepEqual(productionExecution(f.current(), f.document()).approved_job_ids, ['reference'])
  await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await f.revise('prepare_confirmation', { confirmation_kind: 'payment' })
  const video = f.current().production!.confirmation!
  assert.deepEqual(video.jobIds, ['video-01'])
  assert.match(video.questions[0]!.question, /将生成1段视频/)
  assert.match(video.questions[0]!.question, /视频验收后截取实际尾帧续拍/)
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
  assert.ok((read.recovery as any).plan_repair.issues.some((issue: any) => issue.field === 'jobs.project'))
  assert.deepEqual((read.next_action as any).arguments, { root_id: f.root.id, action: 'repair_video_strategy', expected_revision: f.current().production!.revision })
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
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review')
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await confirm(f, 'video_review')
  const project = f.current().production!.jobs.find(job => job.kind === 'project')!
  await f.call('compose', { job_id: project.id })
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

test('legacy first-last plans recover strategy before reissuing generation questions and retire only unused unsubmitted tails', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['first_last_to_video', 'image_to_video']
  await toFilm(f)
  const legacy = structuredClone(f.current().production!)
  legacy.videoSettings = { ...legacy.videoSettings!, mode: 'first_last_to_video', endFrameControl: true }
  delete legacy.jobs.find(job => job.id === 'video-01')!.startChoice
  const video = legacy.jobs.find(job => job.id === 'video-01')!
  if (video.media?.kind !== 'video') throw new Error('fixture')
  const ending = { id: 'legacy-tail', nodeId: 'legacy-tail-node', kind: 'image' as const, status: 'pending' as const, imageRole: 'keyframe' as const, title: '旧计划尾帧', dependsOn: ['reference'], media: { kind: 'image' as const, prompt: '计划结尾', model: 'image-model', reference: { jobId: 'reference' }, parameters: { quality: '1K' as const, aspect_ratio: '4:3', count: 1 as const } } }
  legacy.jobs.push(ending)
  video.media.mode = 'first_last_to_video'; video.media.references.push({ role: 'last_frame', jobId: ending.id }); video.dependsOn.push(ending.id)
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  await confirm(f, 'segment_start')
  await f.revise('prepare_confirmation', { confirmation_kind: 'payment' })
  const old = structuredClone(f.current().production!)
  delete old.jobs.find(job => job.id === 'video-01')!.startChoice
  old.confirmation!.questions[0]!.question = '将生成以下3项内容：图片 image-model，图片 image-model，视频 first_last_to_video。'
  delete old.videoSettings!.endFrameControl
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: old } })
  f.restart()
  let read = await f.call('read')
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'video_settings', '旧首尾帧默认值不能直接复用旧生成问题')
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_video_strategy_confirmation_required/)
  await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video')
  read = await f.call('read')
  assert.ok((read.recovery as any).video_strategy_repair)
  assert.equal((read.next_action as any).arguments.action, 'repair_video_strategy', '策略未修复之前由Host原子恢复，不让Agent手动猜补整个清单')
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_video_mode_mismatch/)
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [], remove_job_ids: [ending.id] }), /production_job_still_referenced/)
  const current = f.current().production!.jobs.find(job => job.id === video.id)!
  const { nodeId: _node, status: _status, approved: _approved, ...definition } = current
  if (definition.media?.kind !== 'video') throw new Error('fixture')
  definition.media.mode = 'image_to_video'; definition.media.references = definition.media.references.filter(ref => ref.role !== 'last_frame')
  definition.dependsOn = definition.dependsOn.filter(id => id !== ending.id)
  await f.revise('plan', { sealed: true, jobs: [definition], remove_job_ids: [ending.id] })
  assert.ok(!f.current().production!.jobs.some(job => job.id === ending.id))
  await confirm(f, 'segment_start')
  await f.revise('prepare_confirmation', { confirmation_kind: 'payment' })
  const question = f.current().production!.confirmation!.questions[0]!.question
  assert.match(question, /将生成1张图片/)
  assert.doesNotMatch(question, /first_last_to_video|image-model|旧计划尾帧/)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  assert.equal(f.requests.find(request => request.kind === 'video')!.mode, 'image_to_video')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 0 })
  await assert.rejects(f.revise('plan', { sealed: false, jobs: [], remove_job_ids: ['reference'] }), /production_job_removal_not_allowed/)
})

test('legacy strategy recovery after an image submission preserves that paid request and cannot change its basic format', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['first_last_to_video', 'image_to_video']
  await toFilm(f); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  const reference = structuredClone(f.current().production!.jobs.find(job => job.id === 'reference')!)
  const legacy = structuredClone(f.current().production!)
  legacy.videoSettings = { ...legacy.videoSettings!, mode: 'first_last_to_video' }
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  f.restart()
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_settings')
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const pending = f.current().production!.confirmation!
  const answers = pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] }))
  const changed = answers.map(answer => answer.header === '画面比例' ? { ...answer, selected: ['16:9'] } : answer)
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers: changed }, true), /production_video_settings_frozen/)
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video')
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === reference.id), reference)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('cached verbose generation questions are refreshed without mutating tasks or their approved inputs', async t => {
  const f = await fixture(t); await toFilm(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'payment' })
  const legacy = structuredClone(f.current().production!), pending = legacy.confirmation!
  pending.questions[0]!.question = '将生成以下2项：图片 image-model，视频 video-model image_to_video，4秒。'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: legacy } })
  const read = await f.call('read')
  assert.equal((read.next_action as any).arguments.confirmation_kind, 'payment', '旧长题干不直接复用，必须重新签发')
  await f.revise('prepare_confirmation', { confirmation_kind: 'payment' })
  assert.notEqual(f.current().production!.confirmation!.id, pending.id)
  assert.doesNotMatch(f.current().production!.confirmation!.questions[0]!.question, /image-model|video-model|image_to_video/)
  assert.deepEqual(f.current().production!.jobs, legacy.jobs)
  const before = f.document()
  await assert.rejects(f.call('answer_confirmation', { expected_revision: pending.revision, confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [q.options[0]!.label] })) }, true), /production_confirmation_changed/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('read directs an already approved batch to execute after reopening, without another payment confirmation', async t => {
  const f = await fixture(t)
  await toFilm(f)
  const before = await f.call('read')
  assert.equal((before.state as Record<string, unknown>).payment_required, true)
  assert.equal('payment' in (before.state as Record<string, unknown>), false, 'Agent 不再接收易被误读为授权状态的 payment 字段')
  assert.deepEqual((before.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, ['reference'])
  assert.equal((before.next_action as any).arguments.confirmation_kind, 'payment')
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
  await confirm(f, 'video_review')
  const afterVideos = await f.call('read')
  assert.deepEqual(afterVideos.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'compose', job_id: 'project' } })
  await f.call('compose', { job_id: 'project' })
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
  await assert.rejects(f.call('run', { job_id: 'new-reference' }), /production_current_video_first/)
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
  await confirm(f, 'video_review')
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'video_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
  await f.call('compose', { job_id: 'project' })
  await f.call('compose', { job_id: 'project' })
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
  await confirm(f, 'video_review')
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
  await toFilm(f)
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
  await confirm(f, 'video_review')
  const first = f.current().production!.jobs.find(job => job.id === 'shot-01')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: first.nodeId, patch: { type: 'text', title: 'ZZ 改名后仍应排第一' } })
  await f.call('compose', { job_id: 'project' })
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
  await f.revise('approve', { job_ids: ['frame-01', 'frame-02', 'video-01', 'video-02'] }, true)
  await assert.rejects(f.call('run', { job_id: 'frame-02' }), /production_dependencies_pending/)
  for (const jobId of ['frame-01', 'video-01', 'frame-02', 'video-02']) {
    if (productionExecution(f.current(), f.document()).start_choice_required) await confirm(f, 'segment_start')
    const read = await f.call('read')
    assert.deepEqual(read.next_action, { tool: 'canvas_production', arguments: { root_id: f.root.id, action: 'run', job_id: jobId } })
    assert.deepEqual((read.execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
    await f.call('run', { job_id: jobId })
    await confirm(f, 'video_review')
    if (jobId.startsWith('frame-')) await confirm(f, 'image_review')
    if (jobId === 'frame-01') await assert.rejects(f.call('run', { job_id: 'frame-02' }), /production_current_video_first/)
  }
  const videos = f.requests.filter(request => request.kind === 'video')
  assert.equal(videos.length, 2)
  assert.ok(videos.every(request => /实际剪辑出点：素材第2秒/.test(request.prompt)))
  assert.ok(videos.every(request => /蓝碗里是黄豆/.test(request.prompt)))
  assert.ok(f.requests.some(request => request.kind === 'image' && request.source_path), '后镜首帧实际走图生图，而不是独立文生图')
  await f.call('compose', { job_id: 'project' })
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
  assert.equal((blocked.execution as ReturnType<typeof productionExecution>).blocked_reason, 'continuity_conflict')
  assert.deepEqual((blocked.execution as ReturnType<typeof productionExecution>).run_job_ids, [])
  assert.equal((blocked.next_action as any).arguments.action, 'plan', '缺失导演连续性需给出定向内部修订，不停在无动作状态')
  assert.deepEqual((blocked.next_action as any).required_arguments, ['jobs', 'sealed'])
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_continuity_required/)
  const video = legacy.jobs.find(job => job.id === 'video-01')!
  await f.revise('plan', { sealed: true, jobs: [{ id: video.id, kind: video.kind, title: video.title, dependsOn: [], members: video.members, media: video.media, continuity: continuity() }] })
  assert.equal(f.current().production!.jobs.find(job => job.id === 'video-01')!.approved, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === 'reference')!.approved, true)
  assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [], '先完成并验收已授权图片，之后才单独确认视频')
  await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, ['video-01'])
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

test('film cannot charge or assemble against a different target even if all shot mappings agree', async t => {
  const f = await fixture(t)
  await toFilm(f)
  await assert.rejects(f.revise('set_duration', { target_duration_ms: 5000 }, true), /production_target_duration_frozen/)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const production = structuredClone(f.current().production!)
  production.targetDurationMs = 5000
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  assert.equal(productionState(f.current(), f.document()).payment, false)
  const read = await f.call('read')
  assert.equal((read.execution as { blocked_reason: string }).blocked_reason, 'timing_conflict')
  assert.equal(read.next_action, undefined)
  await assert.rejects(f.revise('approve', { job_ids: ['reference'] }, true), /production_total_duration_mismatch/)
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_total_duration_mismatch/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  production.targetDurationMs = 4000
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'video_review')
  const changed = structuredClone(f.current().production!)
  changed.targetDurationMs = 5000
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: changed } })
  await assert.rejects(f.call('compose', { job_id: 'project' }), /production_total_duration_mismatch/)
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
  await confirm(f, 'video_review')
  assert.deepEqual(f.counts(), { images: 1, submissions: 1, resumes: 1 })
  await assert.rejects(f.call('compose', { job_id: 'project' }), /production_target_duration_required/)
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
      else { await f.call('run', { job_id: 'video-01' }); await confirm(f, 'video_review'); await f.call('compose', { job_id: 'project' }) }
    }
    const legacy = await restoreLegacyTiming(f)
    assert.equal(productionState(f.current(), f.document()).stale, undefined)
    const filmJobs = structuredClone(f.current().production!.jobs.filter(job => ['image', 'video', 'project'].includes(job.kind)))
    const before = await f.call('read')
    const recovery = before.recovery as { user_action: { root_id: string; location: string }; timing_repair: { job_id: string; action: string; expected_content: string } }
    assert.equal(recovery.user_action.root_id, f.root.id)
    assert.match(recovery.user_action.location, /AskUserQuestion/)
    assert.deepEqual([recovery.timing_repair.job_id, recovery.timing_repair.action, recovery.timing_repair.expected_content], [legacy.shot.id, 'repair_timing', legacy.content])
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
  await confirm(f, 'video_review')
    } else if (stage === 'accepted') {
      assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).resume_job_ids, ['video-01'])
      await f.call('run', { job_id: 'video-01' })
  await confirm(f, 'video_review')
    }
    await f.call('compose', { job_id: 'project' })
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
  await confirm(f, 'video_review')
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
  await confirm(f, 'video_review')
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
  await confirm(f, 'video_review')
  assert.deepEqual(f.document().nodes.find(node => node.id === oldNode.id), oldNode)
  assert.deepEqual(f.counts(), { images: 3, submissions: 1, resumes: 0 })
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
