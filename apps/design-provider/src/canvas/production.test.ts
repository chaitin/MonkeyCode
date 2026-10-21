import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import test from 'node:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isProductionRecord, productionVideoInput, productionVideoDecision, productionVideoOrder, productionTailCaptureMs, productionDurationSource, productionState, productionExecution, type ProductionContinuity, type CanvasDocument, type ModelListing, type TextCanvasNode } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import type { MediaService } from '../media/media-service.ts'
import { uiTools, UI_TOOLS } from '../ui.ts'
import { CANVAS_TOOLS } from './tools.ts'
import { planStoryGroup } from './story-groups.ts'
import { designCatalogSource } from '../catalog/catalog.ts'
import { createFixtureResources } from '../../test/resource-fixtures.ts'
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
  let { node: root } = await canvas.createText('s', { x: 100, y: 200, content: '猫咪找到了丢失的鱼', title: '故事想法' })
  const manuscript = structuredClone(root)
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
  const call = async (action: string, args: Record<string, unknown> = {}, user = false) => {
    const result = await production.call('s', { root_id: root.id, action, ...args }, user).catch(error => { throw new Error(error.data?.reason ?? error.message) })
    if (action === 'create_storyboards' && typeof result.root_id === 'string') root = (result.document as CanvasDocument).nodes.find(node => node.id === result.root_id) as TextCanvasNode
    return result
  }
  const revise = (action: string, args: Record<string, unknown> = {}, user = false) => {
    const parentId = args.job_id === 'script' ? root.id : current().production!.jobs.find(job => job.kind === 'script')?.nodeId
    const parent = document().nodes.find(node => node.id === parentId) as TextCanvasNode | undefined
    return call(action, { expected_revision: current().production!.revision, ...(action === 'write' ? { expected_source_content: parent?.content } : {}), ...args }, user)
  }
  const restart = () => { production = new CanvasProductionService(new DesignCanvasService(sessions, new CanvasStore()), new CanvasGenerationService(canvas, media, sessions, changed), sessions, changed, async () => models, videoModel, imageModel) }
  const ui = () => uiTools({ catalog: designCatalogSource(createFixtureResources()), resources: createFixtureResources(), source: async () => 'respub', canvas, media, sessions, generations, production, request: async () => { throw new Error('unexpected_runtime_request') }, notify: () => {}, mcpServers: async () => [], resolveStyleChoice: () => {} })
  return { ui, workspace, manuscript, useSavedRoot: (node: TextCanvasNode) => { root = node }, get root() { return root }, canvas, document, current, call, revise, restart, models, videoConfig, videoModelIds, videoResult, imageSelection, imageModelCalls, requests, changes, imageQueries: () => imageQueries, setImageError: (value?: string) => { imageError = value }, counts: () => ({ submissions, resumes, images }) }
}

async function toStoryboards(f: Awaited<ReturnType<typeof fixture>>, shots = [{ id: 'shot-01', kind: 'storyboard', title: '分镜 01', durationMs: 4000, order: 1, dependsOn: ['assets'] }]) {
  await createStoryboards(f, shots.reduce((sum, shot) => sum + shot.durationMs, 0))
  await f.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫，厨房，鱼。' })
  await f.revise('plan', { sealed: true, jobs: shots })
  for (const shot of shots) {
    const content = `# ${shot.title}\n时长：${shot.durationMs / 1000} 秒\n猫咪发现鱼。`
    const timing = { events: [{ kind: 'action', startMs: 0, endMs: shot.durationMs, description: '橘猫看向鱼', basis: '文本估计：转头与视线落定，完整动作在镜内完成' }] }
    await f.revise('write', { job_id: shot.id, content, timing })
    await f.revise('review_timing', { job_id: shot.id, expected_content: content, passed: true, notes: '第二遍核对原文，无对白，转头后保留视线落定反应；未将估时当实测。' })
  }
}

// Persisted review fixtures exercise historical data without the removed review API.
async function seedLegacyReview(f: Awaited<ReturnType<typeof fixture>>, decision: 'accepted' | 'rejected' = 'accepted', frameColor = 'orange', jobId = productionExecution(f.current(), f.document()).active_video_job_id) {
  const production = structuredClone(f.current().production!), job = production.jobs.find(job => job.id === jobId)!
  if (!job || job.status !== 'completed' || productionVideoDecision(production, job, f.document().nodes) === decision) return
  const input = productionVideoInput(production, job, f.document().nodes)!
  if (decision === 'rejected') {
    job.videoReview = { input, decision }
    await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
    return
  }
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: frameColor } }).png().toBuffer()
  const image = await f.canvas.saveProductionFrame('s', `data:image/png;base64,${bytes.toString('base64')}`)
  const nodeId = randomUUID(), video = f.document().nodes.find(node => node.id === job.nodeId)!
  job.videoReview = { input, decision, tailFrame: { nodeId, source: image.source, captureMs: productionTailCaptureMs(input) } }
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } },
    { type: 'node.create', node: { id: nodeId, type: 'image', title: `${job.title} · 已保存实际尾帧`, source: image.source, x: video.x, y: video.y, width: 320, height: 240, zIndex: f.document().nodes.length, ...(video.groupId ? { groupId: video.groupId } : {}) } },
  ] })
}

async function selectPendingVideo(f: Awaited<ReturnType<typeof fixture>>) {
  const production = f.current().production!, videos = productionVideoOrder(production)
  const currentId = productionExecution(f.current(), f.document()).active_video_job_id
  const current = videos.findIndex(job => job.id === currentId), next = videos[current + 1]
  if (current < 0 || !next || productionVideoDecision(production, videos[current]!, f.document().nodes) !== 'accepted') return
  await f.revise('select_segment', { job_id: next.id }, true)
}

async function confirm(f: Awaited<ReturnType<typeof fixture>>, kind: 'duration' | 'script_review' | 'video_settings' | 'segment_start' | 'image_review' | 'payment', choose?: (header: string, labels: string[]) => string): Promise<Record<string, unknown> | undefined> {
  if (kind === 'image_review' && !productionExecution(f.current(), f.document()).review_image_job_ids.length) return
  if (kind === 'payment' || kind === 'segment_start') await selectPendingVideo(f)
  if ((kind === 'payment' || kind === 'segment_start') && productionExecution(f.current(), f.document()).settings_required_job_id) await confirm(f, 'video_settings')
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
  await seedSavedVideo(f)
  await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'reference', kind: 'image', title: '橘猫与厨房', dependsOn: [], media: { kind: 'image', prompt: '橘猫在厨房寻找鱼', model: 'image-model', parameters: { quality: '1K', aspect_ratio: '4:3', count: 1 } } },
    { id: 'video-01', kind: 'video', continuity: continuity(), title: '镜头任务 01', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', prompt: '橘猫发现鱼', model: 'video-model', mode: 'image_to_video', parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' }, references: [{ role: 'first_frame', jobId: 'reference' }] } },
  ] })
  if (chooseStart) { await confirm(f, 'segment_start'); await confirm(f, 'payment') }
}

function defaultFilmJobs() {
  return [
    { id: 'reference', kind: 'image', title: '橘猫与厨房', dependsOn: [], media: { kind: 'image', prompt: '橘猫在厨房寻找鱼' } },
    { id: 'video-01', kind: 'video', continuity: continuity(), title: '镜头任务 01', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', prompt: '橘猫发现鱼', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: 'reference' }] } },
  ]
}

async function createStoryboards(f: Awaited<ReturnType<typeof fixture>>, durationMs?: number) {
  const result = await f.call('create_storyboards', { operation_id: randomUUID(), expected_source_content: f.root.content })
  if (durationMs !== undefined) await f.revise('set_duration', { target_duration_ms: durationMs }, true)
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  if (script.inputContent === undefined) {
    await f.revise('write', { job_id: 'script', content: `# 剧本\n${f.root.content}` })
    await confirm(f, 'script_review')
  }
  return result
}
// Seed saved state directly; the production API no longer creates video operations.
async function seedSavedVideo(f: Awaited<ReturnType<typeof fixture>>, nodeIds?: string[]) {
  const original = f.current(), operationId = randomUUID(), document = f.document()
  const selected = nodeIds ?? original.production!.jobs.filter(job => job.kind === 'storyboard').sort((a, b) => a.order! - b.order!).map(job => job.nodeId)
  const jobs = original.production!.jobs.filter(job => ['script', 'assets'].includes(job.kind) || job.kind === 'storyboard' && selected.includes(job.nodeId)).map(job => {
    const node = document.nodes.find(node => node.id === job.nodeId) as TextCanvasNode
    const input = { ...structuredClone(job), inputContent: job.adoptedContent ?? node.content }
    delete input.adoptedContent
    return input
  })
  jobs.push({ id: 'plan', kind: 'plan', title: '视频制作方案', nodeId: randomUUID(), status: 'pending', dependsOn: jobs.filter(job => job.kind === 'storyboard').map(job => job.id) } as typeof jobs[number])
  const saved: TextCanvasNode = { ...structuredClone(original), id: operationId, sourceNodeId: original.id, sourceContent: original.content, production: { version: 2, id: operationId, kind: 'video', source: { nodeId: original.id, content: original.content }, revision: 0, sealed: false, targetDurationMs: original.production!.targetDurationMs, jobs } }
  const group = planStoryGroup({ ...document, nodes: [...document.nodes, saved] }, { source_node_id: jobs[0]!.nodeId, kind: 'clips', segment_id: `${operationId}-segment-1`, segment_title: '片段 01', placement_node_id: jobs.find(job => job.kind === 'storyboard')!.nodeId, node_ids: [] }).operation
  await f.canvas.apply('s', { type: 'node.batch', operations: [{ type: 'node.create', node: saved }, ...(group ? group.type === 'node.batch' ? group.operations : [group] : [])] })
  f.useSavedRoot(saved)
  const result = await f.call('read')
  await f.revise('write', { job_id: 'plan', content: '# 视频制作方案\n按已采用分镜顺序制作橘猫厨房片段；成员核心镜长保持原值。各段参考来源、合法生成参数与剪辑余量以逐段确认后的真实视频任务为准，不改剧情或授权生成。' })
  return result
}

function revisionCapabilities(f: Awaited<ReturnType<typeof fixture>>) {
  f.videoConfig.modes = ['image_to_video', 'text_to_video', 'first_last_to_video', 'reference_image_to_video']
  f.videoConfig.params.push({ name: 'duration_seconds', type: 'integer', choices: [4, 6, 8, 10, 12] })
}
function revisionVideoFields(job: NonNullable<TextCanvasNode['production']>['jobs'][number], prompt: string) {
  return { id: job.id, kind: job.kind, title: job.title, dependsOn: job.dependsOn, members: job.members, continuity: job.continuity, media: { ...structuredClone(job.media!), prompt } }
}
async function acceptRevision(f: Awaited<ReturnType<typeof fixture>>, jobId: string, plan: Record<string, unknown>, approve = true) {
  await f.revise('prepare_revision', { job_id: jobId, revision_plan: { instructions: '调整本段机位，保留全部分镜动作、原文对白和镜长。', first: { kind: 'original' }, last: { kind: 'none' }, ...plan } })
  const pending = f.current().production!.confirmation!
  const png = await (await import('sharp')).default({ create: { width: 4, height: 3, channels: 3, background: '#789' } }).png().toBuffer()
  return f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[approve ? 0 : 1]!.label] })), ...(approve ? { revision_frames: (pending.revisionFrames ?? []).map(frame => ({ side: frame.side, frame, data_url: `data:image/png;base64,${png.toString('base64')}` })) } : {}) }, true)
}
async function sealRevision(f: Awaited<ReturnType<typeof fixture>>) {
  const revision = f.current().production!.revisions!.at(-1)!
  return f.revise('plan', { sealed: true, jobs: f.current().production!.jobs.filter(job => revision.replacedJobIds.includes(job.id)).map(job => revisionVideoFields(job, '橘猫在厨房发现鱼，按本段分镜完整表演，保持角色和道具状态。')) })
}
async function toSequentialFilm(f: Awaited<ReturnType<typeof fixture>>, nextKeyframe = false) {
  await toStoryboards(f, [1, 2].map(index => ({ id: `shot-0${index}`, kind: 'storyboard', title: `镜头${index}`, durationMs: 2000, order: index, dependsOn: ['assets'] })))
  await seedSavedVideo(f); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [defaultFilmJobs()[0], ...(nextKeyframe ? [{ id: 'next-frame', kind: 'image', title: '下一镜起点', dependsOn: ['video-01'], media: { kind: 'image', prompt: '保持已验收前段实际尾帧的人物与道具状态，调整到下一镜机位。', reference: { tailOfJobId: 'video-01' } } }] : []), ...[1, 2].map(index => ({ id: `video-0${index}`, kind: 'video', title: `镜头${index}`, dependsOn: [], continuity: continuity(index === 1 ? undefined : 'video-01'), members: [{ shotId: `shot-0${index}`, sourceStartMs: 0, sourceEndMs: 2000 }], media: { kind: 'video', mode: 'image_to_video', prompt: '橘猫发现鱼，演完本段动作后停在可剪切点。', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', ...(index === 1 ? { jobId: 'reference' } : nextKeyframe ? { jobId: 'next-frame' } : { tailOfJobId: 'video-01' }) }] } }))] })
  if (nextKeyframe) {
    const planned = structuredClone(f.current().production!)
    planned.jobs.find(job => job.id === 'video-02')!.startChoice = { method: 'new_image', mode: 'image_to_video' }
    await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production: planned } })
  }
  await confirm(f, 'segment_start'); await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
}

test('a 132s recommendation accepts 60s and reports the missing sealed field before registering ten shots', async t => {
  const f = await fixture(t)
  await createStoryboards(f, 132000)
  await recommend(f, 131500, 132000)
  await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
  const pending = f.current().production!.confirmation!
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: ['60s'], custom: true })) }, true)
  await f.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫，厨房，鱼。' })
  const jobs = [5000, 6000, 7000, 4000, 6000, 6000, 6000, 7000, 6000, 7000].map((durationMs, index) => ({ id: `SHT-${String(index + 1).padStart(2, '0')}`, kind: 'storyboard', title: `分镜 ${index + 1}`, durationMs, order: index + 1, dependsOn: ['assets'] }))
  const before = f.document()
  for (const sealed of [undefined, null, 'true', 1]) {
    await assert.rejects(f.revise('plan', { jobs, ...(sealed === undefined ? {} : { sealed }) }), /invalid_production_plan:sealed is required and must be a boolean/)
    assert.deepEqual(f.document(), before)
  }
  await f.revise('plan', { jobs, sealed: true })
  const saved = f.current().production!
  assert.equal(saved.targetDurationMs, 60000)
  assert.equal(saved.sealed, true)
  assert.equal(saved.jobs.filter(job => job.kind === 'storyboard').length, 10)
  assert.equal(saved.jobs.filter(job => job.kind === 'storyboard').reduce((sum, job) => sum + job.durationMs!, 0), 60000)
  for (const input of before.nodes.filter(node => node.type === 'text' && ['script', 'assets'].includes(node.textRole ?? ''))) assert.deepEqual(f.document().nodes.find(node => node.id === input.id), input)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('plan errors distinguish missing jobs, excessive jobs and sealed without changing the canvas', async t => {
  const f = await fixture(t)
  await createStoryboards(f, 60000)
  const before = f.document()
  await assert.rejects(f.revise('plan', { sealed: false }), /invalid_production_plan:jobs must be an array/)
  await assert.rejects(f.revise('plan', { jobs: Array(501).fill({}), sealed: false }), /invalid_production_plan:jobs must contain at most 500 entries/)
  assert.deepEqual(f.document(), before)
  await f.revise('plan', { jobs: [], sealed: false })
  assert.equal(f.current().production!.sealed, false)
  const tool = CANVAS_TOOLS.find(tool => tool.name === 'canvas_production')!
  assert.match((tool.inputSchema.properties!.sealed as { description: string }).description, /action=plan必填/)
  assert.match((tool.inputSchema.properties!.jobs as { description: string }).description, /必须同时传sealed/)
})

test('storyboards precede video plans and a reviewed 120s cut can be edited down to 60s', async t => {
  const f = await fixture(t)
  await toStoryboards(f, [1, 2, 3, 4].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜 ${index}`, durationMs: 30000, order: index, dependsOn: ['assets'] })))
  assert.equal(f.current().production!.jobs.some(job => job.kind === 'plan'), false)
  assert.equal(f.document().nodes.some(node => node.title === '视频制作方案' || node.title === '分镜规划'), false)
  const script = f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.kind === 'script')!.nodeId)!
  const group = f.document().nodes.find(node => node.type === 'group' && f.document().nodes.some(member => member.id === f.current().production!.jobs.find(job => job.kind === 'storyboard')!.nodeId && member.groupId === node.id))!
  assert.equal(group.x, script.x)
  assert.equal(group.y, script.y + script.height + 48)
  await recommend(f, 120000, 120000)
  await f.revise('set_duration', { target_duration_ms: 60000 }, true)
  await f.revise('plan', { jobs: [], remove_job_ids: ['shot-2', 'shot-3'], sealed: true })
  const read = await f.call('read')
  assert.equal((read.state as any).timing.shotsDurationMs, 60000)
  assert.equal((read.state as any).ready, true)
  assert.equal((read.state as any).timing.issues.some((issue: any) => issue.code === 'production_content_duration_overloaded'), false)
  assert.deepEqual(f.current().production!.jobs.filter(job => job.kind === 'storyboard').map(job => [job.id, job.order, job.status]), [['shot-1', 1, 'completed'], ['shot-4', 2, 'completed']])
  assert.equal(f.document().nodes.some(node => node.type === 'text' && node.textRole === 'storyboard' && ['分镜 2', '分镜 3'].includes(node.title ?? '')), false)
  await seedSavedVideo(f)
  const plan = f.current().production!.jobs.find(job => job.kind === 'plan')!
  const planNode = f.document().nodes.find(node => node.id === plan.nodeId)!
  assert.equal(plan.title, '视频制作方案')
  assert.equal(planNode.x, group.x + group.width + 48)
  assert.equal(planNode.y, group.y)
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'storyboard').reduce((sum, job) => sum + job.durationMs!, 0), 60000)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('reordering completed storyboards preserves text and timing reviews; locked removal is atomic', async t => {
  const f = await fixture(t)
  await toStoryboards(f, [1, 2].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜 ${index}`, durationMs: 2000, order: index, dependsOn: ['assets'] })))
  const before = structuredClone(f.current().production!)
  await f.revise('plan', { sealed: true, jobs: before.jobs.filter(job => job.kind === 'storyboard').map(job => ({ id: job.id, kind: job.kind, title: job.title, durationMs: job.durationMs, order: 3 - job.order!, dependsOn: job.dependsOn })) })
  for (const shot of f.current().production!.jobs.filter(job => job.kind === 'storyboard')) {
    assert.equal(shot.status, 'completed')
    assert.deepEqual(shot.timingReview, before.jobs.find(job => job.id === shot.id)!.timingReview)
  }
  const shot = f.current().production!.jobs.find(job => job.id === 'shot-1')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', locked: true } })
  const locked = f.document()
  await assert.rejects(f.revise('plan', { jobs: [], sealed: false, remove_job_ids: ['shot-2', 'shot-1'] }), /canvas_node_locked/)
  assert.deepEqual(f.document(), locked)
})

test('idea entry restores script creation and adoption before automatic visual-setting and storyboard work', async t => {
  const f = await fixture(t)
  const original = structuredClone(f.manuscript)
  const created = await f.call('create_storyboards', { operation_id: randomUUID(), expected_source_content: original.content })
  assert.equal(f.current().production!.kind, 'storyboard')
  assert.equal(isProductionRecord(f.current()), true)
  assert.deepEqual(f.document().nodes.filter(node => !isProductionRecord(node)), [original], '启动只保存内部任务，不产生可见正文副本')
  const next = created.next_action as { arguments: { action: string; job_id: string } }
  assert.equal(next.arguments.action, 'write')
  assert.equal(next.arguments.job_id, 'script')
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  assert.equal(script.status, 'pending')
  assert.notEqual(script.nodeId, original.id)
  assert.notEqual(script.nodeId, f.root.id)
  await assert.rejects(f.revise('write', { job_id: 'assets', content: '橘猫、厨房与鱼' }), /production_dependencies_pending|production_script_review_required/)
  const content = '# 剧本\n橘猫进入厨房，发现丢失的鱼，停下观察并露出惊喜。'
  await f.revise('write', { job_id: 'script', content })
  const output = f.document().nodes.find(node => node.id === script.nodeId) as TextCanvasNode
  assert.equal(output.textRole, 'script')
  assert.equal(output.content, content)
  assert.equal(output.sourceNodeId, f.root.id)
  await assert.rejects(f.revise('write', { job_id: 'assets', content: '橘猫、厨房与鱼' }), /production_script_review_required/)
  await confirm(f, 'script_review')
  assert.equal(f.current().production!.jobs.find(job => job.kind === 'script')!.adoptedContent, content)
  await f.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫、厨房、鱼，各资产身份与本集可见状态。' })
  const assets = f.current().production!.jobs.find(job => job.kind === 'assets')!
  assert.equal((f.document().nodes.find(node => node.id === assets.nodeId) as TextCanvasNode).textRole, 'assets')
  assert.deepEqual(f.document().nodes.find(node => node.id === original.id), original)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  f.restart()
  assert.equal(f.current().production!.jobs.find(job => job.kind === 'script')!.adoptedContent, content)
})

test('production tool schemas omit removed video creation', () => {
  for (const tools of [CANVAS_TOOLS, UI_TOOLS]) {
    const tool = tools.find(tool => tool.name === 'canvas_production')!
    assert.equal((tool.inputSchema.properties!.action as { enum: string[] }).enum.includes('create_video'), false)
  }
})

test('removed segment actions cannot mutate a saved operation or submit media', async t => {
  const f = await fixture(t)
  await toFilm(f)
  const before = f.document(), counts = f.counts()
  for (const action of ['accept_segment', 'reject_segment', 'continue_segment']) {
    for (const user of [false, true]) await assert.rejects(f.revise(action, { job_id: 'video-01' }, user), /invalid_production_action/)
  }
  for (const tools of [CANVAS_TOOLS, UI_TOOLS]) {
    const schema = tools.find(tool => tool.name === 'canvas_production')!.inputSchema
    assert.equal('review_frame' in schema.properties!, false)
    assert.equal((schema.properties!.action as { enum: string[] }).enum.some(action => ['accept_segment', 'reject_segment', 'continue_segment'].includes(action)), false)
  }
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), counts)
})

test('video-plan action passes the real UI whitelist and saves only a document to the group right', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const shot = f.document().nodes.find(node => node.type === 'text' && node.textRole === 'storyboard')!
  const group = f.document().nodes.find(node => node.id === shot.groupId)!
  const before = structuredClone(f.document())
  for (const tools of [CANVAS_TOOLS, UI_TOOLS]) {
    const schema = tools.find(tool => tool.name === 'canvas_production')!.inputSchema as any
    assert.ok(schema.properties.action.enum.includes('prepare_video_plan'))
    assert.ok(schema.properties.group_id)
  }
  const ui = f.ui()
  const response = await ui('canvas_production', { sessionId: 's', root_id: f.root.id, group_id: group.id, action: 'prepare_video_plan', expected_revision: f.current().production!.revision }, {} as Parameters<typeof ui>[2])
  assert.notEqual(response.isError, true, JSON.stringify(response))
  const result = response.structuredContent!.result as any
  assert.equal(result.next_action.arguments.action, 'write', '界面白名单必须真正接通Host，不能报invalid_production_action')
  assert.deepEqual(result.recovery.video_plan.node_ids, [shot.id])
  const plan = f.current().production!.jobs.find(job => job.kind === 'plan')!
  assert.equal(plan.storyboardGroupId, group.id)
  assert.equal(f.document().nodes.length, before.nodes.length, '登记请求不预建空文稿、片段或工程')
  assert.equal(f.current().production!.kind, 'storyboard')
  await f.revise('write', { job_id: plan.id, content: '# 视频制作方案\n## 片段一\n0–4秒：橘猫发现鱼。核心4秒；生成档位待确认；动作衔接保持朝向；保留环境声。' })
  const saved = f.document().nodes.find(node => node.id === plan.nodeId) as TextCanvasNode
  assert.equal(saved.textRole, 'note')
  assert.equal(saved.title, '视频制作方案')
  assert.ok(saved.x >= group.x + group.width)
  assert.deepEqual(f.document().nodes.filter(node => before.nodes.some(original => original.id === node.id && node.id !== f.root.id)), before.nodes.filter(node => node.id !== f.root.id))
  assert.equal(f.current().production!.jobs.find(job => job.id === plan.id)!.status, 'completed')
  assert.equal(f.current().production!.jobs.some(job => job.media || job.approved || job.submitted), false)
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
  assert.equal((await f.call('read', { job_id: plan.id })).next_action, undefined)
  f.restart()
  assert.equal(f.current().production!.jobs.find(job => job.id === plan.id)!.storyboardGroupId, group.id)
})

for (const blocked of [false, true]) test(`video-plan reads stay scoped to the requested group with an older pending plan: blocked=${blocked}`, async t => {
  const f = await fixture(t)
  await toStoryboards(f, [
    { id: 'shot-a', kind: 'storyboard', title: '分镜 A', durationMs: 2000, order: 1, dependsOn: ['assets'] },
    { id: 'shot-b', kind: 'storyboard', title: '分镜 B', durationMs: 2000, order: 2, dependsOn: ['assets'] },
  ])
  const shots = f.current().production!.jobs.filter(job => job.kind === 'storyboard')
  const firstShot = f.document().nodes.find(node => node.id === shots[0]!.nodeId)!
  const firstGroup = f.document().nodes.find(node => node.id === firstShot.groupId && node.type === 'group')!
  const secondGroup = { ...firstGroup, id: 'second-storyboard-group', x: firstGroup.x + firstGroup.width + 100 }
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.create', node: secondGroup },
    { type: 'node.update', nodeId: shots[1]!.nodeId, patch: { type: 'text', groupId: secondGroup.id } },
  ] })
  await f.revise('prepare_video_plan', { group_id: firstGroup.id })
  await f.revise('prepare_video_plan', { group_id: secondGroup.id })
  if (blocked) await f.canvas.apply('s', { type: 'node.update', nodeId: firstGroup.id, patch: { type: 'group', locked: true } })
  const firstPlan = f.current().production!.jobs.find(job => job.storyboardGroupId === firstGroup.id)!
  const secondPlan = f.current().production!.jobs.find(job => job.storyboardGroupId === secondGroup.id)!
  f.restart()
  const unscoped = await f.call('read') as any
  assert.equal(unscoped.recovery.video_plan, undefined, '未指定计划任务时不能自行选择其他组的待办')
  assert.equal(unscoped.next_action, undefined)
  const scoped = await f.call('read', { job_id: secondPlan.id }) as any
  assert.equal(scoped.recovery.video_plan.group_id, secondGroup.id)
  assert.deepEqual(scoped.recovery.video_plan.node_ids, [shots[1]!.nodeId])
  assert.equal(scoped.recovery.video_plan.blocked_reason, undefined)
  assert.equal(scoped.next_action.arguments.job_id, secondPlan.id)
  await f.revise('write', { job_id: secondPlan.id, content: '# B 组视频制作方案' })
  const completed = await f.call('read', { job_id: secondPlan.id }) as any
  assert.equal(completed.recovery.video_plan, undefined, 'B 保存后不能接着处理 A')
  assert.equal(completed.next_action, undefined)
  assert.equal(f.current().production!.jobs.find(job => job.id === firstPlan.id)!.status, 'pending')
  assert.equal(f.document().nodes.some(node => node.id === firstPlan.nodeId), false)
  assert.equal((f.document().nodes.find(node => node.id === secondPlan.nodeId) as TextCanvasNode).content, '# B 组视频制作方案')
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

test('video-plan retries reuse their job and protect existing content and the latest revision', async t => {
  const f = await fixture(t); await toStoryboards(f)
  const shot = f.document().nodes.find(node => node.type === 'text' && node.textRole === 'storyboard')!
  const group_id = shot.groupId!
  await f.revise('prepare_video_plan', { group_id })
  const plan = structuredClone(f.current().production!.jobs.find(job => job.kind === 'plan')!)
  await f.revise('prepare_video_plan', { group_id })
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'plan').length, 1)
  assert.equal(f.current().production!.jobs.find(job => job.kind === 'plan')!.nodeId, plan.nodeId)
  await f.revise('write', { job_id: plan.id, content: '# 用户保留的原方案' })
  const revision = f.current().production!.revision
  await f.revise('prepare_video_plan', { group_id })
  await assert.rejects(f.call('prepare_video_plan', { group_id, expected_revision: revision }), /production_revision_conflict/)
  await assert.rejects(f.revise('write', { job_id: plan.id, content: '# 不应覆盖' }), /production_timing_content_conflict/)
  await assert.rejects(f.revise('write', { job_id: plan.id, content: '# 不应覆盖', expected_content: '# 已过期的正文' }), /production_timing_content_conflict/)
  assert.equal((f.document().nodes.find(node => node.id === plan.nodeId) as TextCanvasNode).content, '# 用户保留的原方案')
  await f.revise('write', { job_id: plan.id, content: '# 已明确更新的方案', expected_content: '# 用户保留的原方案' })
  assert.equal((f.document().nodes.find(node => node.id === plan.nodeId) as TextCanvasNode).content, '# 已明确更新的方案')
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'plan').length, 1)
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

test('video-plan reads and writes stay on their requested group despite other pending or changed groups', async t => {
  const f = await fixture(t)
  await toStoryboards(f, [1, 2].map(order => ({ id: `shot-0${order}`, kind: 'storyboard', title: `分镜 0${order}`, durationMs: 4000, order, dependsOn: ['assets'] })))
  const shots = f.current().production!.jobs.filter(job => job.kind === 'storyboard')
  const first = f.document().nodes.find(node => node.id === shots[0]!.nodeId)!
  const groupA = f.document().nodes.find(node => node.id === first.groupId)!
  await f.canvas.apply('s', { type: 'node.create', node: { id: 'other-storyboards', type: 'group', title: '另一分镜组', x: 2200, y: 2000, width: 800, height: 400, zIndex: 10 } })
  await f.canvas.apply('s', { type: 'node.update', nodeId: shots[1]!.nodeId, patch: { type: 'text', groupId: 'other-storyboards' } })
  await f.revise('prepare_video_plan', { group_id: groupA.id })
  await f.revise('prepare_video_plan', { group_id: 'other-storyboards' })
  const planA = f.current().production!.jobs.find(job => job.storyboardGroupId === groupA.id)!
  const planB = f.current().production!.jobs.find(job => job.storyboardGroupId === 'other-storyboards')!
  const readB = await f.call('read', { job_id: planB.id }) as any
  assert.equal(readB.recovery.video_plan.job_id, planB.id)
  assert.deepEqual(readB.recovery.video_plan.node_ids, [shots[1]!.nodeId])
  assert.equal(readB.next_action.arguments.job_id, planB.id)
  await f.revise('write', { job_id: planB.id, content: '# 第二组视频制作方案' })
  const savedB = f.document().nodes.find(node => node.id === planB.nodeId)!
  const groupB = f.document().nodes.find(node => node.id === 'other-storyboards')!
  assert.ok(savedB.x >= groupB.x + groupB.width, '方案必须放本组右侧，而不是全局第一组右侧')
  await f.revise('prepare_video_plan', { group_id: groupB.id })
  const second = f.document().nodes.find(node => node.id === shots[1]!.nodeId) as TextCanvasNode
  await f.canvas.apply('s', { type: 'node.update', nodeId: second.id, patch: { type: 'text', content: second.content + '\n增加一个反应。' } })
  const readA = await f.call('read', { job_id: planA.id }) as any
  assert.equal(readA.next_action.arguments.job_id, planA.id, '其他组失去复核不应让方案请求改写其他分镜')
  await f.revise('write', { job_id: planA.id, content: '# 第一组视频制作方案' })
  assert.equal((await f.call('read', { job_id: planA.id })).next_action, undefined, '交付完本组后不切到另一方案或修复其他分镜')
  const blockedB = await f.call('read', { job_id: planB.id }) as any
  assert.ok(blockedB.recovery.video_plan.blocked_reason)
  assert.equal(blockedB.next_action, undefined)
  assert.equal(blockedB.recovery.storyboard_complete, undefined)
  await assert.rejects(f.revise('write', { job_id: planB.id, expected_content: '# 第二组视频制作方案', content: '# 不应更新' }), /production_video_plan_source_unavailable/)
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

for (const unavailable of ['locked', 'unreviewed', 'busy'] as const) test(`video-plan preparation rejects ${unavailable} groups without media`, async t => {
  const f = await fixture(t); await toStoryboards(f)
  const shot = f.document().nodes.find(node => node.type === 'text' && node.textRole === 'storyboard')!
  if (unavailable === 'locked') await f.canvas.apply('s', { type: 'node.update', nodeId: shot.groupId!, patch: { type: 'group', locked: true } })
  if (unavailable === 'unreviewed') await f.canvas.apply('s', { type: 'node.update', nodeId: shot.id, patch: { type: 'text', content: (shot as TextCanvasNode).content + '\n新增动作，需要重新复核。' } })
  const check = () => assert.rejects(f.revise('prepare_video_plan', { group_id: shot.groupId }), /production_video_plan_source_unavailable|canvas_node_busy/)
  if (unavailable === 'busy') await f.canvas.activity.run('s', [shot.groupId!], 'generating', check)
  else await check()
  assert.equal(f.current().production!.jobs.some(job => job.kind === 'plan'), false)
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

test('removed video creation rejects both scheme and shot roots without submitting media', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const before = f.document()
  const shot = before.nodes.find((node): node is TextCanvasNode => node.type === 'text' && node.textRole === 'storyboard')!
  await assert.rejects(f.call('create_video', { operation_id: randomUUID(), expected_source_content: shot.content, node_ids: [shot.id] }), /invalid_production_action/)
  await assert.rejects(f.call('create_video', { root_id: shot.id, operation_id: randomUUID(), expected_source_content: shot.content, node_ids: [shot.id] }), /invalid_production_action/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

for (const archived of [false, true]) test(`standalone storyboard reads do not create or suggest video operations: archived=${archived}`, async t => {
  const f = await fixture(t)
  const original = f.current()
  await f.canvas.apply('s', { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: original.id }, { type: 'node.create', node: { ...original, textRole: 'storyboard', ...(archived ? { archivedProduction: { version: 1, id: 'old-film', stage: 'film', sealed: false, targetDurationMs: 4000, jobs: [] } } : {}) } }] })
  const before = f.document()
  await assert.rejects(f.call('read'), /production_not_initialized/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { submissions: 0, resumes: 0, images: 0 })
})

test('storyboard completion no longer depends on a video entry', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const result = await f.call('read')
  const recovery = result.recovery as Record<string, unknown>
  assert.ok(recovery.storyboard_complete)
  assert.equal(recovery.storyboard_video_entry, undefined)
  assert.equal(result.next_action, undefined)
  assert.doesNotMatch(JSON.stringify(recovery.storyboard_complete), /点击.*生成视频|create_video/)
})

test('an existing script is reused without compulsory rewriting or inheriting media authorization', async t => {
  const f = await fixture(t)
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', textRole: 'script' } })
  await f.call('create_storyboards', { operation_id: randomUUID(), expected_source_content: f.root.content })
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  assert.equal(script.status, 'completed')
  assert.equal(script.inputContent, f.manuscript.content)
  await f.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫，厨房，鱼。' })
  assert.equal(f.current().production!.jobs.find(job => job.kind === 'assets')!.status, 'completed')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('editing an adopted script does not silently replace downstream inputs', async t => {
  const f = await fixture(t); await createStoryboards(f, 4000)
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  const adopted = script.adoptedContent!
  await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: '手工修改的新剧本，原分镜不被覆盖。' } })
  await f.revise('write', { job_id: 'assets', expected_source_content: adopted, content: '# 视觉设定\n基于本次已采用的剧本版本。' })
  const assets = f.current().production!.jobs.find(job => job.kind === 'assets')!
  assert.equal((f.document().nodes.find(node => node.id === assets.nodeId) as TextCanvasNode).sourceContent, adopted)
  const state = (await f.call('read')).state as { sourceUpdates: Array<{ node_id: string }> }
  assert.ok(state.sourceUpdates.some(change => change.node_id === script.nodeId))
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('starting video creates its first segment group atomically before asking settings and reuses it after planning', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  const before = f.document()
  const started = await seedSavedVideo(f)
  const visible = (document: CanvasDocument) => document.nodes.filter(node => !isProductionRecord(node))
  const groups = visible(started.document as CanvasDocument).filter(node => node.type === 'group' && !before.nodes.some(old => old.id === node.id))
  assert.equal(groups.length, 1, '先显示首个视频分组，再询问生成设置')
  assert.deepEqual(visible(started.document as CanvasDocument).filter(node => !groups.some(group => group.id === node.id)), visible(before), '不得新增可见正文副本')
  assert.equal(isProductionRecord(f.current()), true)
  assert.equal(f.current().production!.jobs.find(job => job.kind === 'script')!.nodeId, before.nodes.find((node): node is TextCanvasNode => node.type === 'text' && node.production?.kind === 'storyboard')!.production!.jobs.find(job => job.kind === 'script')!.nodeId)
  assert.ok(before.nodes.every(node => (started.document as CanvasDocument).nodes.some(saved => saved.id === node.id)))
  assert.equal(f.current().production!.videoSettings, undefined)
  assert.equal(f.current().production!.jobs.some(job => job.kind === 'video'), false)
  await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: defaultFilmJobs() })
  const groupId = f.current().production!.jobs.find(job => job.kind === 'video')!.segmentGroupId
  assert.equal(groupId, groups[0]!.id, '规划必须沿用提问前已创建的首个视频分组')
  assert.equal(f.document().nodes.filter(node => node.id === groupId && node.type === 'group').length, 1)
  f.restart(); await f.call('read')
  assert.equal(isProductionRecord(f.current()), true)
  assert.equal(f.document().nodes.filter(node => node.id === groupId && node.type === 'group').length, 1)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('video parameters are confirmed once for the operation and reused by later segments', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  const settings = structuredClone(f.current().production!.videoSettings)!
  const first = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  await f.revise('select_segment', { job_id: 'video-02' }, true)
  const execution = productionExecution(f.current(), f.document())
  assert.equal(execution.settings_required_job_id, undefined, '已有整片参数时不重复询问比例和分辨率')
  assert.equal(execution.start_choice_required, true, '新的片段仍需确认本段首尾帧来源')
  assert.deepEqual(f.current().production!.videoSettings, settings)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === first.id), first)
  await confirm(f, 'segment_start')
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('changing shared parameters before submission clears approvals without generating and submitted videos freeze settings', async t => {
  const f = await fixture(t); await toFilm(f)
  const originalSettings = structuredClone(f.current().production!.videoSettings)!
  const first = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  const pending = f.current().production!.confirmation!
  assert.equal(pending.video!.choices.aspect_ratio?.length, f.videoConfig.params.find(param => param.name === 'aspect_ratio')!.choices!.length)
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[1]?.label ?? question.options[0]!.label] }))
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  assert.notEqual(f.current().production!.videoSettings!.aspectRatio, originalSettings.aspectRatio)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === first.id), first, '参数确认不改写已登记的视频正文或镜头映射')
  assert.ok(f.current().production!.jobs.filter(job => job.media).every(job => !job.approved))
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  const settings = f.current().production!.videoSettings!
  const original = defaultFilmJobs()[1]!
  const video = { ...original, media: { ...original.media, parameters: { ...original.media.parameters, aspect_ratio: settings.aspectRatio, resolution: settings.resolution } } }
  await f.revise('plan', { sealed: true, jobs: [video] })
  await confirm(f, 'payment'); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await f.call('run', { job_id: first.id })
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' }), /production_video_settings_frozen/)
})

test('first and last frame sources are asked separately and use the exact existing images selected for this segment', async t => {
  const f = await fixture(t); await toFilm(f); await f.call('run', { job_id: 'reference' })
  await confirm(f, 'image_review', (_header, labels) => labels.find(label => label === '只采用，暂不生成')!)
  const image = f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.id === 'reference')!.nodeId)!
  assert.equal(image.type, 'image')
  await f.canvas.apply('s', { type: 'node.batch', operations: ['first-choice', 'last-choice'].map(id => ({ type: 'node.create', node: { ...structuredClone(image), id, title: id, groupId: undefined } })) })
  f.videoConfig.modes.push('first_last_to_video')
  await confirm(f, 'video_settings', (header, labels) => header === '生成策略' ? '指定本段首帧和尾帧' : labels[0]!)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  assert.deepEqual(pending.questions.map(question => question.header), ['本段首帧来源', '本段尾帧来源'])
  const answers = pending.questions.map((question, index) => ({ header: question.header, question: question.question, selected: [question.options.find(option => option.label.includes(index ? 'last-choice' : 'first-choice'))!.label] }))
  const counts = f.counts()
  await f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true)
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.deepEqual(video.media?.kind === 'video' && video.media.references.map(ref => [ref.role, ref.nodeId]), [['first_frame', 'first-choice'], ['last_frame', 'last-choice']])
  assert.equal(video.approved, undefined)
  assert.deepEqual(f.counts(), counts, '选择来源不提交图片、视频或原任务查询')
  f.restart(); assert.deepEqual(f.current().production!.jobs.find(job => job.id === video.id)!.startChoice, video.startChoice)
})

test('changing a displayed frame candidate prevents submitting the stale frame-source answer', async t => {
  const f = await fixture(t); await toFilm(f); await f.call('run', { job_id: 'reference' })
  const image = f.document().nodes.find(node => node.id === f.current().production!.jobs.find(job => job.id === 'reference')!.nodeId)!
  await f.canvas.apply('s', { type: 'node.create', node: { ...structuredClone(image), id: 'candidate', title: '候选首帧', groupId: undefined } })
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const pending = f.current().production!.confirmation!
  const answers = pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options.find(option => option.label.includes('candidate'))!.label] }))
  await f.canvas.apply('s', { type: 'node.update', nodeId: 'candidate', patch: { type: 'image', source: 'assets/images/changed.png' } })
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: pending.id, answers }, true), /production_segment_start_changed/)
  assert.equal(f.current().production!.confirmation!.id, pending.id)
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
})

test('duration confirmation accepts natural-language shortening requests without format errors or guessing a new target', async t => {
  for (const answer of ['180秒太长了，我想缩短到60秒，保留反转和关键对白。', '60秒，开头再精简一些，不要删掉结尾。', '控制在一分钟左右，先告诉我哪些情节需要调整。', '0秒', '86401秒']) {
    const f = await fixture(t)
    await createStoryboards(f, 180000); await recommend(f, 150000, 180000)
    await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
    const pending = structuredClone(f.current().production!.confirmation!)
    const before = structuredClone(f.document())
    await f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [answer], custom: true })) }, true)
    assert.equal(f.current().production!.confirmation, undefined, answer)
    assert.equal(f.current().production!.targetDurationMs, 180000, '自由反馈正常提交，但不从多数字、附加条件或无效时长中猜目标')
    assert.deepEqual(f.current().production!.jobs, (before.nodes.find(node => node.id === f.root.id) as TextCanvasNode).production!.jobs)
    assert.deepEqual(f.document().nodes.map(node => node.id), before.nodes.map(node => node.id))
    assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
    await assert.rejects(f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: [] }, true), /production_confirmation_changed/)
  }
})

test('a clear custom duration can shorten an existing 180-second target to 60 seconds without accepting media generation', async t => {
  for (const answer of ['60秒', '60s', '1分钟']) {
    const f = await fixture(t)
    await createStoryboards(f, 180000); await recommend(f, 150000, 180000)
    await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
    const pending = f.current().production!.confirmation!
    await f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [answer], custom: true })) }, true)
    assert.equal(f.current().production!.targetDurationMs, 60000)
    assert.equal(f.current().production!.confirmation, undefined)
    assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
  }
})

test('changing 68 seconds to 60 then accepting 68 uses one bound conflict question and survives restart', async t => {
  const f = await fixture(t)
  await createStoryboards(f); await recommend(f, 68000, 68000)
  await confirm(f, 'duration', () => '60s')
  assert.equal(f.current().production!.targetDurationMs, 60000)
  assert.ok(((await f.call('read')).recovery as any).duration_conflict)
  const prepared = await f.revise('prepare_confirmation', { confirmation_kind: 'duration' })
  const pending = f.current().production!.confirmation!
  assert.deepEqual((prepared.next_action as any).arguments.questions, pending.questions)
  assert.equal((prepared.next_action as any).tool, 'AskUserQuestion')
  assert.ok(pending.questions[0]!.options.some(option => option.label === '保留 60 秒，讨论取舍'))
  f.restart()
  assert.deepEqual(((await f.call('read')).next_action as any).arguments.questions, pending.questions)
  await f.call('answer_confirmation', { confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: ['68 秒'] })) }, true)
  f.restart()
  const read = await f.call('read')
  assert.equal(f.current().production!.targetDurationMs, 68000)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal((read.recovery as any).duration_conflict, undefined)
  assert.notEqual((read.next_action as any)?.tool, 'AskUserQuestion')
  assert.notEqual((read.next_action as any)?.arguments.confirmation_kind, 'duration')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('keeping the shorter duration for discussion consumes the question without deleting content or immediately asking again', async t => {
  const f = await fixture(t)
  await createStoryboards(f, 60000); await recommend(f, 68000, 68000)
  const jobs = structuredClone(f.current().production!.jobs)
  await confirm(f, 'duration', () => '保留 60 秒，讨论取舍')
  const read = await f.call('read')
  assert.equal(f.current().production!.targetDurationMs, 60000)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.deepEqual(f.current().production!.jobs, jobs)
  assert.notEqual((read.next_action as any)?.tool, 'AskUserQuestion')
  assert.notEqual((read.next_action as any)?.arguments.confirmation_kind, 'duration')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('storyboard UI can prepare and save all real ratio choices without authorizing generation or other confirmation kinds', async t => {
  const f = await fixture(t)
  f.videoConfig.params = [{ name: 'aspect_ratio', type: 'string', choices: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] }, { name: 'resolution', type: 'string', choices: ['720P'] }]
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await f.revise('select_segment', { job_id: video.id }, true)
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
  await toStoryboards(f); await seedSavedVideo(f)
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

test('accepted legacy overlap and changed duration defaults still resume only the original task after restart', async t => {
  const f = await fixture(t, true)
  await toStoryboards(f, [1, 2].map(index => ({ id: `shot-${index}`, kind: 'storyboard', title: `分镜${index}`, durationMs: 2000, order: index, dependsOn: ['assets'] })))
  await seedSavedVideo(f); await confirm(f, 'video_settings')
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
  await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
  const jobs = defaultFilmJobs()
  jobs[1]!.media.parameters!.duration_seconds = 8
  await f.revise('plan', { sealed: true, jobs })
  const before = f.document()
  await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: 'payment' }), /production_video_duration_unsupported/)
  assert.deepEqual(f.document(), before)
  assert.ok(f.current().production!.jobs.filter(job => job.media).every(job => !job.approved))
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('reading a generated video preserves original storyboard grouping and independent input ownership', async t => {
  const f = await fixture(t)
  await toFilm(f); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review'); await f.call('run', { job_id: 'video-01' })
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!, shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const script = f.current().production!.jobs.find(job => job.kind === 'script')!
  const boards = f.document().nodes.find(node => node.type === 'group' && node.title?.endsWith(' · 分镜'))!
  await f.canvas.apply('s', { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', groupId: boards.id } })
  const before = structuredClone(f.current().production), counts = f.counts(), original = structuredClone(f.document().nodes.find(node => node.id === shot.nodeId))
  assert.equal(original?.type === 'text' && original.sourceNodeId, script.nodeId, '视频操作冻结剧本内容，但复用来源节点，不复制或修改原分镜')
  await f.canvas.apply('s', { type: 'node.update', nodeId: video.segmentGroupId!, patch: { type: 'group', title: '我命名的片段' } })
  f.restart()
  const result = await f.call('read')
  assert.equal(result.grouping_errors, undefined)
  assert.equal(f.document().nodes.find(node => node.id === shot.nodeId)!.groupId, boards.id)
  assert.equal(f.document().nodes.find(node => node.id === video.segmentGroupId)!.title, '我命名的片段')
  assert.deepEqual(f.current().production, before)
  assert.deepEqual(f.counts(), counts)
  const saved = f.document()
  await f.call('read')
  assert.deepEqual(f.document(), saved, '重复读取不重排、不重复创建分镜或片段组')
})

test('locking the source storyboard group does not block independently snapshotted video generation', async t => {
  const f = await fixture(t)
  await toFilm(f); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  const shot = f.current().production!.jobs.find(job => job.kind === 'storyboard')!
  const boardId = f.document().nodes.find(node => node.id === shot.nodeId)!.groupId!
  await f.canvas.apply('s', { type: 'node.update', nodeId: boardId, patch: { type: 'group', locked: true } })
  const result = await f.call('run', { job_id: 'video-01' })
  assert.equal(result.grouping_errors, undefined)
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.equal(video.status, 'completed')
  assert.equal(f.document().nodes.find(node => node.id === shot.nodeId)!.groupId, boardId)
  const counts = f.counts(), before = structuredClone(video)
  await f.canvas.apply('s', { type: 'node.update', nodeId: boardId, patch: { type: 'group', locked: false } })
  await f.call('read')
  assert.equal(f.document().nodes.find(node => node.id === shot.nodeId)!.groupId, boardId)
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
  assert.match(tool.description!, /不读本地文件猜模型/)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
  f.imageSelection.configured = configured
  f.imageSelection.image_config = null
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: true, jobs: defaultFilmJobs() }), configured ? /production_image_defaults_required/ : /media_model_not_configured/)
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('automatic video defaults require user-confirmed settings and never invent generation duration', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
  assert.equal(f.current().production!.videoSettings!.generateAudio, false)
  await f.revise('plan', { sealed: true, jobs: defaultFilmJobs() })
  const video = f.current().production!.jobs.find(job => job.id === 'video-01')!
  assert.ok(video.media?.kind === 'video')
  assert.equal(video.media.parameters.generate_audio, false)
  await f.revise('plan', { sealed: false, jobs: [{ id: video.id, kind: video.kind, title: video.title, dependsOn: video.dependsOn, members: video.members, continuity: video.continuity, media: { kind: 'video', prompt: video.media!.prompt, references: [{ role: 'first_frame', jobId: 'reference' }], parameters: { duration_seconds: 8, aspect_ratio: '9:16', generate_audio: true, seed: 0 } } }] })
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === video.id)!.media!.parameters, { duration_seconds: 8, aspect_ratio: '9:16', resolution: '720p', generate_audio: true, seed: 0 })
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('saved segment groups remain stable until selecting another existing task', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  const videos = f.current().production!.jobs.filter(job => job.kind === 'video')
  const first = videos.find(job => job.id === 'video-01')!, second = videos.find(job => job.id === 'video-02')!
  const exists = (job: typeof first) => f.document().nodes.some(node => node.id === job.segmentGroupId)
  assert.equal(exists(first), true)
  assert.equal(exists(second), false, '登记全片任务不预建后段组')
  f.restart(); await f.call('read')
  await f.revise('plan', { sealed: true, jobs: [] })
  assert.equal(exists(second), false, '重开、read、重规划都不能铺开空片段组')
  await confirm(f, 'payment'); await f.call('run', { job_id: first.id }); await seedLegacyReview(f)
  assert.equal(exists(second), false, '采用本段不等于请求下一段')
  const counts = f.counts()
  await selectPendingVideo(f)
  assert.equal(exists(second), true, '点击下一段后才出现第二段组')
  assert.equal(f.current().production!.selectedVideoJobId, second.id)
  assert.deepEqual(f.counts(), counts, '建组不提交任何生成任务')
})

test('segment group binding: preparing an ungenerated fifth segment keeps its selected group through frames, replanning and restart', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toStoryboards(f, Array.from({ length: 5 }, (_, index) => ({ id: `shot-0${index + 1}`, kind: 'storyboard', title: `分镜 ${index + 1}`, durationMs: 800, order: index + 1, dependsOn: ['assets'] })))
  await seedSavedVideo(f); await confirm(f, 'video_settings')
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
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
  const oldTail = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!)
  await selectPendingVideo(f)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /使用上一段实际尾帧/.test(label))!)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await seedLegacyReview(f)
  const retained = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-02')!)
  await acceptRevision(f, 'video-01', {}); await sealRevision(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f, 'accepted', 'blue')
  const newTail = f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!
  assert.notEqual(newTail.source, oldTail.source)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'video-02'), retained)
  await acceptRevision(f, 'video-02', { first: { kind: 'original' } })
  const revised = f.current().production!.jobs.find(job => job.id === 'video-02')!
  assert.equal(revised.media?.kind === 'video' && revised.media.references[0]!.nodeId, oldTail.nodeId, '原首帧取该段已提交请求，不能跟随前段当前尾帧漂移')
  assert.deepEqual(f.current().production!.revisions!.at(-1)!.baseJobs.find(job => job.id === retained.id)!.submitted, retained.submitted)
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

test('a following action segment combines the supported start and its displayed generation authorization', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
  await selectPendingVideo(f)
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
  assert.equal(((await f.call('read')).recovery as any).segment_card, undefined)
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
  assert.equal(((await f.call('read')).recovery as any).segment_card, undefined)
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

test('each segment requires a trusted start choice and can pause without generation or repeated questions', async t => {
  const f = await fixture(t); await toFilm(f, false)
  await selectPendingVideo(f)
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
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /生成新首帧/.test(label))!)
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
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f); await selectPendingVideo(f)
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

for (const boundary of ['action', 'cut', 'eyeline', 'ellipsis', 'scene_change', 'different_scene'] as const) test(`previous-tail recommendation follows action continuity rather than frame availability: ${boundary}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f); await selectPendingVideo(f)
  const production = structuredClone(f.current().production!)
  const second = production.jobs.find(job => job.id === 'video-02')!
  delete second.startChoice
  second.continuity!.boundary = boundary === 'different_scene' ? 'action' : boundary
  if (boundary === 'different_scene') second.continuity!.sceneId = 'garden'
  assert.deepEqual(second.media?.kind === 'video' && second.media.references, [{ role: 'first_frame', jobId: 'next-frame' }])
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  const counts = f.counts()
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const question = f.current().production!.confirmation!.questions[0]!
  assert.equal(question.options[0]!.label, boundary === 'action' ? '按推荐：使用上一段实际尾帧' : '按推荐：生成新首帧')
  const tailOption = question.options.find(option => /使用上一段实际尾帧/.test(option.label))!
  assert.match(tailOption.description, /上一段「镜头1」.*验收.*实际剪辑尾帧.*无需手动取帧.*不是计划尾帧/)
  assert.match(question.question, boundary === 'action' ? /本段标记为同场动作续接/ : /不因上一段尾帧可用而默认续拍/)
  assert.ok(question.options.some(option => /生成新首帧/.test(option.label)))
  assert.ok(question.options.some(option => /不使用首帧/.test(option.label)))
  assert.equal(f.current().production!.jobs.find(job => job.id === second.id)!.startChoice, undefined, '推荐不自动绑定或代表用户已选择')
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === second.id)!.media, second.media)
  assert.deepEqual(f.counts(), counts)
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /生成新首帧/.test(label))!)
  const chosen = f.current().production!.jobs.find(job => job.id === second.id)!
  assert.equal(chosen.startChoice!.method, 'new_image', '用户可放弃推荐，继续使用自己的首帧方案')
  assert.deepEqual(chosen.media?.kind === 'video' && chosen.media.references, [{ role: 'first_frame', jobId: 'next-frame' }])
  assert.deepEqual(f.counts(), counts, '推荐和改选都不提交媒体任务或手动取帧')
})

for (const unavailable of ['missing_video', 'unreviewed', 'changed_tail'] as const) test(`missing previous-tail options explain why without using a planned frame: ${unavailable}`, async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  if (unavailable !== 'missing_video') await f.call('run', { job_id: 'video-01' })
  if (unavailable === 'changed_tail') {
    await seedLegacyReview(f)
    const first = f.current().production!.jobs.find(job => job.id === 'video-01')!
    await f.canvas.apply('s', { type: 'node.update', nodeId: first.videoReview!.tailFrame!.nodeId, patch: { type: 'image', source: 'assets/images/changed-tail.png' } })
  }
  await f.revise('select_segment', { job_id: 'video-02' }, true)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const question = f.current().production!.confirmation!.questions[0]!
  assert.match(question.question, /上一段「镜头1」的实际尾帧暂不可用/)
  assert.match(question.question, /尚未生成或验收.*剪辑范围或尾帧素材/)
  assert.match(question.question, /无需等待上一段/)
  assert.ok(question.options.every(option => !/使用上一段实际尾帧/.test(option.label)))
  assert.ok(question.options.some(option => /生成新首帧/.test(option.label)))
  assert.ok(question.options.some(option => /不使用首帧/.test(option.label)))
  assert.deepEqual(f.counts(), { images: 1, submissions: unavailable === 'missing_video' ? 0 : 1, resumes: 0 })
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /不使用首帧/.test(label))!)
  await f.call('run', { job_id: 'video-02' })
  assert.equal(f.requests.at(-1)!.mode, 'text_to_video', '尾帧不可用不阻止用户改选兼容方式独立生成本段')
  assert.deepEqual(f.requests.at(-1)!.references, [])
  assert.deepEqual(f.counts(), { images: 1, submissions: unavailable === 'missing_video' ? 1 : 2, resumes: 0 })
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
  assert.equal(((await f.call('read')).recovery as any).segment_card, undefined)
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
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f); await selectPendingVideo(f)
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
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f); await selectPendingVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: false, jobs: [
    { id: 'video', kind: 'video', title: '无首帧片头', dependsOn: [], continuity: continuity(), members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', prompt: '猫看向蓝碗', mode: 'text_to_video', references: [], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' } } },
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
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
  await selectPendingVideo(f)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'segment_start')
  await selectPendingVideo(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'segment_start' })
  const options = f.current().production!.confirmation!.questions[0]!.options
  assert.match(options[0]!.label, /按推荐：生成新首帧/)
  assert.ok(options.some(option => option.label === '使用上一段实际尾帧'), '切镜时尾帧仍可选，但不优先推荐')
  assert.equal(options.some(option => /直接生成视频/.test(option.label)), true, '模型支持时由用户决定是否放弃首帧图像约束')
  await confirm(f, 'segment_start', (_header, labels) => labels.find(label => /生成新首帧/.test(label))!)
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
    assert.equal(f.current().production!.kind, 'video')
    previousId = id
  }
  for (const node of preserved) assert.deepEqual(f.document().nodes.find(item => item.id === node.id), node)
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' })
  assert.deepEqual(f.counts(), { images: 3, submissions: 1, resumes: 0 })
})

test('only current-segment content is confirmed or allocated; next media uses its own storyboard size and placement', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  const planned = f.current().production!, nextFrame = planned.jobs.find(job => job.id === 'next-frame')!, nextVideo = planned.jobs.find(job => job.id === 'video-02')!
  assert.equal(nextFrame.approved, undefined)
  assert.equal(nextVideo.approved, undefined)
  assert.equal(f.document().nodes.some(node => [nextFrame.nodeId, nextVideo.nodeId].includes(node.id)), false, '不能先铺出未来所有图片/视频占位')
  assert.deepEqual(((await f.call('read')).execution as ReturnType<typeof productionExecution>).pending_approval_job_ids, [])
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
  const shot = f.current().production!.jobs.find(job => job.id === 'shot-02')!, script = f.current().production!.jobs.find(job => job.kind === 'script')!
  await f.canvas.apply('s', { type: 'node.batch', operations: [
    { type: 'node.update', nodeId: shot.nodeId, patch: { type: 'text', width: 120, height: 80 } },
    { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', x: 10000, width: 1200 } },
  ] })
  assert.deepEqual(productionExecution(f.current(), f.document()).pending_approval_job_ids, [], '验收不自动准备下一段')
  await selectPendingVideo(f)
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

test('read backfills legacy loose outputs without changing production or moving manually grouped media', async t => {
  const f = await fixture(t); await toSequentialFilm(f)
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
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
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
  await confirm(f, 'payment'); await f.call('run', { job_id: 'next-frame' }); await confirm(f, 'image_review'); await confirm(f, 'payment')
  const frame = f.current().production!.jobs.find(job => job.id === 'next-frame')!
  const groupId = f.document().nodes.find(node => node.id === frame.nodeId)!.groupId!
  const looseVideo = f.current().production!.jobs.find(job => job.id === 'video-02')!
  await f.canvas.apply('s', { type: 'node.update', nodeId: looseVideo.nodeId, patch: { type: 'video', groupId: null } })
  await f.canvas.apply('s', { type: 'node.update', nodeId: groupId, patch: { type: 'group', locked: true } })
  const result = await f.call('run', { job_id: 'video-02' })
  assert.deepEqual(result.grouping_errors, [{ kind: 'clips', segment_id: looseVideo.nodeId, error: 'canvas_node_locked' }])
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

test('next camera keyframe edits the confirmed actual tail, and is not prepared before video acceptance', async t => {
  const f = await fixture(t); await toSequentialFilm(f, true)
  await f.call('run', { job_id: 'video-01' })
  await assert.rejects(f.call('run', { job_id: 'next-frame' }), /production_segment_not_selected/)
  await seedLegacyReview(f)
  const tail = f.current().production!.jobs.find(job => job.id === 'video-01')!.videoReview!.tailFrame!
  await confirm(f, 'payment')
  await f.call('run', { job_id: 'next-frame' })
  assert.ok(f.requests.filter(request => request.kind === 'image').at(-1)!.source_path?.endsWith(tail.source))
  await assert.rejects(f.call('run', { job_id: 'video-02' }), /production_image_review_required|production_payment_confirmation_required/)
  await confirm(f, 'image_review'); await confirm(f, 'payment'); await f.call('run', { job_id: 'video-02' }); await seedLegacyReview(f)
  assert.deepEqual(f.counts(), { images: 2, submissions: 2, resumes: 0 })
})

test('card rejection preserves the old attempt and reshoots require fresh approval', async t => {
  const f = await fixture(t)
  await toSequentialFilm(f); await f.call('run', { job_id: 'video-01' })
  const original = structuredClone(f.current().production!.jobs.find(job => job.id === 'video-01')!)
  const oldNode = f.document().nodes.find(node => node.id === original.nodeId)
  const beforeReject = f.counts()
  await seedLegacyReview(f, 'rejected', 'orange', original.id)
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
  await confirm(f, 'payment'); await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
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
  await toStoryboards(f); await seedSavedVideo(f)
  await f.revise('prepare_confirmation', { confirmation_kind: 'video_settings' })
  assert.equal(f.current().production!.videoSettings, undefined)
  await confirm(f, 'video_settings', (_header, labels) => labels[1]!)
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.videoSettings!.endFrameControl, true)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('pending strategy survives rejected nine-segment planning and UI answers unblock registration after restart', async t => {
  const f = await fixture(t)
  f.videoConfig.modes = ['image_to_video', 'first_last_to_video']
  const shots = Array.from({ length: 9 }, (_, index) => ({ id: `shot-${index + 1}`, kind: 'storyboard', title: `分镜 ${index + 1}`, durationMs: 2000, order: index + 1, dependsOn: ['assets'] }))
  await toStoryboards(f, shots); await seedSavedVideo(f)
  const first = (await f.call('read')).next_action as any
  assert.equal(first.arguments.confirmation_kind, 'video_settings')
  await f.call(first.arguments.action, first.arguments)
  const strategy = structuredClone(f.current().production!.confirmation!)
  const jobs = [defaultFilmJobs()[0], ...shots.map((shot, index) => ({
    id: `video-${index + 1}`, kind: 'video', title: `片段 ${index + 1}`, dependsOn: [], continuity: continuity(index ? `video-${index}` : undefined),
    members: [{ shotId: shot.id, sourceStartMs: 0, sourceEndMs: 2000 }],
    media: { kind: 'video', prompt: '橘猫看向蓝碗，完成转头与观察后自然切出。', parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame', jobId: 'reference' }] },
  }))]
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: true, jobs }), /production_video_settings_required/)
  assert.deepEqual(f.document(), before, '失败不能消费确认或写入半份计划')
  f.restart()
  assert.deepEqual(((await f.call('read')).next_action as any).arguments.questions, strategy.questions)
  const ui = f.ui(), context = {} as Parameters<typeof ui>[2]
  for (let step = 0; step < 2; step++) {
    const pending = f.current().production!.confirmation!
    const result = await ui('canvas_production', { sessionId: 's', root_id: f.root.id, action: 'answer_confirmation', confirmation_id: pending.id, expected_revision: pending.revision, answers: pending.questions.map(question => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })) }, context)
    assert.notEqual(result.isError, true)
  }
  assert.equal(f.current().production!.confirmation, undefined)
  assert.equal(f.current().production!.videoSettings!.mode, 'image_to_video')
  f.restart()
  assert.equal(((await f.call('read')).next_action as any).arguments.action, 'plan')
  await f.revise('plan', { sealed: true, jobs })
  assert.equal(f.current().production!.jobs.filter(job => job.kind === 'video').length, 9)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'segment_start')
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('multi-image fallback really sends its primary, character and scene references without first/last roles', async t => {
  const f = await fixture(t); f.videoConfig.modes = ['reference_image_to_video']
  await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
  await f.revise('plan', { sealed: true, jobs: [
    ...['first', 'character', 'scene'].map(id => ({ id, kind: 'image', imageRole: id === 'first' ? 'keyframe' : id, title: id, dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: id, parameters: { aspect_ratio: '4:3', quality: '1K', count: 1 } } })),
    { id: 'v', kind: 'video', title: '参考图生视频', dependsOn: [], continuity: continuity(), members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', prompt: '猫转头', mode: 'reference_image_to_video', parameters: { duration_seconds: 4, aspect_ratio: '4:3', resolution: '720p' }, references: [{ role: 'reference_image', jobId: 'first', primary: true }, { role: 'reference_image', jobId: 'character' }, { role: 'reference_image', jobId: 'scene' }] } },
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

test('sealing returns exact structural gaps atomically instead of guessing that project alone is missing', async t => {
  const f = await fixture(t); await toStoryboards(f); await seedSavedVideo(f); await confirm(f, 'video_settings')
  const before = structuredClone(f.document())
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [] }), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /^production_plan_incomplete:/)
    const issues = JSON.parse(error.message.slice(error.message.indexOf(':') + 1))
    assert.ok(!issues.some((issue: any) => issue.field === 'jobs.project'), '独立工程不是视频操作封口的前置条件')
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
  await seedLegacyReview(f)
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
  assert.equal(productionState(f.current(), f.document()).stale, 'references')
  await assert.rejects(f.call('run', { job_id: 'reference' }), /production_inputs_changed/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('editing source text warns without replacing the immutable inputs of already authorized work', async t => {
  const f = await fixture(t); await toFilm(f)
  await f.revise('approve', { job_ids: ['reference', 'video-01'] }, true)
  const script = f.current().production!.jobs.find(job => job.id === 'script')!
  const pinned = script.inputContent!
  const request = structuredClone(f.current().production!.jobs.find(job => job.id === 'reference')!.media)
  await f.canvas.apply('s', { type: 'node.update', nodeId: script.nodeId, patch: { type: 'text', content: '改成黑猫，找到一只铃铛' } })
  const state = productionState(f.current(), f.document())
  assert.equal(state.stale, undefined)
  assert.ok(state.sourceUpdates.some(change => change.node_id === script.nodeId))
  assert.equal(f.current().production!.jobs.find(job => job.id === 'script')!.inputContent, pinned)
  assert.deepEqual(f.current().production!.jobs.find(job => job.id === 'reference')!.media, request)
  await f.call('run', { job_id: 'reference' })
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
  assert.equal(f.requests[0]!.prompt.includes('黑猫'), false, '旧授权绝不能被用于修改后的新内容')
  assert.equal(f.current().production!.kind, 'video')
})

test('production rejects text-only video before payment because every clip needs a real first frame', async t => {
  const f = await fixture(t)
  await toStoryboards(f)
  await seedSavedVideo(f)
  await confirm(f, 'video_settings')
  const before = f.document()
  await assert.rejects(f.revise('plan', { sealed: true, jobs: [
    { id: 'video', kind: 'video', continuity: continuity(), title: '直接生成视频', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', mode: 'text_to_video', prompt: '橘猫在厨房找鱼', references: [], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '4:3' } } },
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
  const state = productionState(f.current(), f.document())
  assert.equal(state.stale, undefined)
  assert.ok(state.sourceUpdates.length > 0)
  const execution = productionExecution(f.current(), f.document())
  assert.deepEqual(execution.review_image_job_ids, ['reference'], '实际图片仍须真实采用，改稿不会跳过验收')
  assert.ok(!execution.run_job_ids.includes('video-01'))
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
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

test('published video format choices persist explicit ratio and resolution without generating anything', async t => {
  const f = await fixture(t)
  await toStoryboards(f); await seedSavedVideo(f)
  assert.equal(((await f.call('read')).next_action as any).arguments.confirmation_kind, 'video_settings')
  await confirm(f, 'video_settings', header => header === '画面比例' ? '9:16' : '1080p')
  assert.deepEqual(f.current().production!.videoSettings, { modelId: 'video-model', mode: 'image_to_video', aspectRatio: '9:16', resolution: '1080p' })
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('unsupported parameter combinations and silent ratio replacement are rejected before billing', async t => {
  const f = await fixture(t)
  f.videoConfig.param_rules = [{ name: 'resolution', choices: ['720p'], when: { param_equals: { aspect_ratio: '9:16' } } }]
  await toStoryboards(f); await seedSavedVideo(f)
  await assert.rejects(confirm(f, 'video_settings', header => header === '画面比例' ? '9:16' : '1080p'), /production_video_parameter_combination_unsupported/)
  assert.equal(f.current().production!.videoSettings, undefined)
  await confirm(f, 'video_settings', header => header === '画面比例' ? '9:16' : '720p')
  await f.revise('plan', { sealed: true, jobs: [
    { id: 'frame', kind: 'image', imageRole: 'keyframe', title: '首帧', dependsOn: [], media: { kind: 'image', model: 'image-model', prompt: '猫咪在厨房', parameters: { count: 1, quality: '1K', aspect_ratio: '16:9' } } },
    { id: 'video', kind: 'video', continuity: continuity(), title: '镜头', dependsOn: [], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media: { kind: 'video', model: 'video-model', mode: 'image_to_video', prompt: '猫咪', references: [{ role: 'first_frame', jobId: 'frame' }], parameters: { duration_seconds: 4, resolution: '720p', aspect_ratio: '16:9' } } },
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
  await seedLegacyReview(f)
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
  await seedLegacyReview(f)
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
  await seedLegacyReview(f)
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

test('custom revision feedback consumes only the question without creating a revision or capturing frames', async t => {
  const f = await fixture(t); revisionCapabilities(f)
  await toFilm(f); await f.call('run', { job_id: 'reference' }); await confirm(f, 'image_review')
  await f.call('run', { job_id: 'video-01' }); await seedLegacyReview(f)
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
