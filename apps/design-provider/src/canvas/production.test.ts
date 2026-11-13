/**
 * [INPUT]: 依赖真实画布和可控媒体任务替身。
 * [OUTPUT]: 验证历史制作任务按原 ID 恢复及目标变更边界。
 * [POS]: 制作协调器回归；图片能力检查由替身显式实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isProductionRecord, productionDurationSource, productionState, type CanvasDocument, type TextCanvasNode } from '@monkeyai/protocol'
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
    ensureImageProcessing: async () => {},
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
  let production = new CanvasProductionService(canvas, generations, changed)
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
  const restart = () => { production = new CanvasProductionService(new DesignCanvasService(sessions, new CanvasStore()), new CanvasGenerationService(canvas, media, sessions, changed), changed) }
  const ui = () => uiTools({ catalog: designCatalogSource(createFixtureResources()), resources: createFixtureResources(), source: async () => 'respub', canvas, media, sessions, generations, production, request: async () => { throw new Error('unexpected_runtime_request') }, notify: () => {}, mcpServers: async () => [], resolveStyleChoice: () => {} })
  return { setVideoError: (value: boolean | string) => { timeout = value }, generations, ui, workspace, manuscript, useSavedRoot: (node: TextCanvasNode) => { root = node }, get root() { return root }, canvas, document, current, call, revise, restart, videoResult, requests, changes, imageQueries: () => imageQueries, setImageError: (value?: string) => { imageError = value }, counts: () => ({ submissions, resumes, images }) }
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

async function confirm(f: Awaited<ReturnType<typeof fixture>>, kind: 'duration' | 'script_review', choose?: (header: string, labels: string[]) => string) {
  await f.revise('prepare_confirmation', { confirmation_kind: kind })
  const pending = f.current().production!.confirmation!
  return f.revise('answer_confirmation', { confirmation_id: pending.id, answers: pending.questions.map(q => ({ header: q.header, question: q.question, selected: [choose?.(q.header, q.options.map(option => option.label)) ?? q.options[0]!.label] })) }, true)
}

async function recommend(f: Awaited<ReturnType<typeof fixture>>, contentMs = 4000, recommendedMs = 6000) {
  const source = productionDurationSource(f.current().production!, f.document().nodes, f.current())!
  return f.revise('recommend_duration', { expected_source_content: source.content, timing: { events: [{ kind: 'action', startMs: 0, endMs: contentMs, description: '猫寻找并发现物品，完成注意与反应', basis: '测试夹具的文本估时，顺序动作与反应，不是实测' }] }, recommended_duration_ms: recommendedMs, notes: '文本估计：完整动作之后留出观察和镜头交接空间。' })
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

async function seedSubmitted(f: Awaited<ReturnType<typeof fixture>>, archived = false, submit = true) {
  await toStoryboards(f)
  const nodeId = 'legacy-video'
  await f.canvas.apply('s', { type: 'node.create', node: { id: nodeId, type: 'video', empty: true, x: 1500, y: 100, width: 400, height: 300, zIndex: 10 } })
  const request = { kind: 'video' as const, nodeId, model: 'video-model', mode: 'text_to_video' as const, prompt: '不可变原请求：橘猫发现鱼', parameters: { duration_seconds: 4, aspect_ratio: '4:3', resolution: '720p' }, references: [] }
  if (submit) await assert.rejects(f.generations.generate('s', request, () => {}), /media_video_generation_unknown/)
  const production = structuredClone(f.current().production!)
  production.kind = 'video'
  for (const job of production.jobs) {
    const output = f.document().nodes.find(node => node.id === job.nodeId) as TextCanvasNode
    job.inputContent = job.adoptedContent ?? output.content
    delete job.adoptedContent
  }
  const { nodeId: _nodeId, ...media } = request
  production.jobs.push({ id: 'video-01', kind: 'video', title: '原视频', nodeId, status: 'failed', dependsOn: ['shot-01'], members: [{ shotId: 'shot-01', sourceStartMs: 0, sourceEndMs: 4000 }], media, approved: true, ...(submit ? { submitted: request } : {}), error: 'media_video_generation_unknown:task_id=video-task' })
  if (archived) {
    production.revisions = [{ id: 'revision-one', createdAt: 1, status: 'planning', replacedJobIds: ['video-01'], frameInputs: [], baseJobs: structuredClone(production.jobs), plan: { targetJobId: 'video-01', instructions: '保留旧任务，另有尚未提交版本', first: { kind: 'none' }, last: { kind: 'none' }, durationSeconds: 4, settings: { modelId: 'video-model', mode: 'text_to_video', aspectRatio: '4:3', resolution: '720p' } } }]
    const current = production.jobs.at(-1)!
    current.nodeId = 'new-video'; current.status = 'pending'; delete current.submitted; delete current.error
    current.revisionId = 'revision-one'
  }
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  return { request, nodeId }
}

test('retired orchestration actions and generation confirmations cannot submit or mutate historical requests', async t => {
  const f = await fixture(t)
  await seedSubmitted(f, false, false)
  const before = f.document(), counts = f.counts()
  const removed = ['run', 'resume_version', 'approve', 'select_segment', 'prepare_revision', 'repair_video_strategy', 'accept_segment', 'reject_segment', 'continue_segment']
  for (const action of removed) for (const user of [false, true]) await assert.rejects(f.revise(action, { job_id: 'video-01' }, user), /invalid_production_action/)
  for (const kind of ['video_settings', 'segment_start', 'image_review', 'payment', 'segment_revision']) await assert.rejects(f.revise('prepare_confirmation', { confirmation_kind: kind }), /invalid_production_confirmation_kind/)
  await assert.rejects(f.revise('plan', { jobs: [], sealed: false }), /production_wrong_stage/)
  for (const tools of [CANVAS_TOOLS, UI_TOOLS]) {
    const schema = tools.find(tool => tool.name === 'canvas_production')!.inputSchema as any
    assert.ok(removed.every(action => !schema.properties.action.enum.includes(action)))
    assert.deepEqual(schema.properties.confirmation_kind.enum, ['duration', 'script_review'])
    for (const key of ['revision_plan', 'revision_frames', 'video_mode', 'job_ids']) assert.equal(key in schema.properties, false)
  }
  assert.deepEqual(f.document(), before)
  assert.deepEqual(f.counts(), counts)
})

for (const archived of [false, true]) test(`historical recovery queries only the immutable original task across restart: archived=${archived}`, async t => {
  const f = await fixture(t, 'media_video_generation_unknown:task_id=video-task')
  const { request, nodeId } = await seedSubmitted(f, archived)
  const current = structuredClone(f.current().production!.jobs)
  f.restart()
  const read = await f.call('read') as any
  assert.equal(read.next_action, undefined)
  assert.equal(read.execution, undefined)
  assert.equal(read.recovery.submitted_tasks.length, 1)
  assert.equal(read.recovery.submitted_tasks[0].node_id, nodeId)
  assert.equal(read.recovery.submitted_tasks[0].archived, archived)
  assert.equal(read.recovery.submitted_tasks[0].provider_task.id, 'video-task')
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 0 })
  await f.call('resume_task', { node_id: nodeId })
  const recovered = archived ? f.current().production!.revisions![0]!.baseJobs.at(-1)! : f.current().production!.jobs.at(-1)!
  assert.equal(recovered.status, 'completed')
  assert.deepEqual(recovered.submitted, request)
  if (archived) assert.deepEqual(f.current().production!.jobs, current, '旧任务回调不能改变新版计划或输入')
  assert.equal(f.document().nodes.find(node => node.id === nodeId)?.type, 'video')
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 1 })
  await f.call('resume_task', { node_id: nodeId })
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 1 }, '成功产物重复查询不访问供应商')
})

for (const archived of [false, true]) test(`historical image recovery also queries only its original task: archived=${archived}`, async t => {
  const f = await fixture(t, false, 'media_generation_unknown:task_id=image-task')
  await seedSubmitted(f, archived, false)
  const { node } = await f.canvas.createBlankImage('s', { x: 1500, y: 500, width: 400, height: 300 })
  const nodeId = node.id
  const request = { kind: 'image' as const, nodeId, model: 'image-model', prompt: '不可变原图片请求：厨房里的橘猫', parameters: { quality: '1K' as const, count: 1 as const, aspect_ratio: '4:3' } }
  await assert.rejects(f.generations.generate('s', request, () => {}), /media_generation_unknown/)
  const production = structuredClone(f.current().production!)
  const job = (archived ? production.revisions![0]!.baseJobs : production.jobs).at(-1)!
  const { nodeId: _nodeId, ...media } = request
  Object.assign(job, { kind: 'image', nodeId, media, submitted: request, error: 'media_generation_unknown:task_id=image-task' })
  delete job.members
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  const current = structuredClone(f.current().production!.jobs)
  f.setImageError()
  f.restart()
  const read = await f.call('read') as any
  assert.equal(read.recovery.submitted_tasks[0].archived, archived)
  assert.equal(read.recovery.submitted_tasks[0].provider_task.id, 'image-task')
  await f.call('resume_task', { node_id: nodeId })
  const recovered = (archived ? f.current().production!.revisions![0]!.baseJobs : f.current().production!.jobs).at(-1)!
  assert.equal(recovered.status, 'completed')
  assert.deepEqual(recovered.submitted, request)
  if (archived) assert.deepEqual(f.current().production!.jobs, current)
  assert.equal(f.document().nodes.find(node => node.id === nodeId)?.type, 'image')
  await f.call('resume_task', { node_id: nodeId })
  assert.deepEqual(f.counts(), { images: 1, submissions: 0, resumes: 0 })
  assert.equal(f.imageQueries(), 1)
})

test('recovery without a saved provider request cannot fall back to generation', async t => {
  const f = await fixture(t)
  const { nodeId } = await seedSubmitted(f, false, false)
  await assert.rejects(f.call('resume_task', { node_id: nodeId }), /production_task_unavailable/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

test('repeated unknown recovery preserves the provider ID and never submits or continues another task', async t => {
  const f = await fixture(t, 'media_video_generation_unknown:task_id=video-task')
  const { nodeId, request } = await seedSubmitted(f, true)
  const current = structuredClone(f.current().production!.jobs)
  for (let query = 1; query <= 2; query++) {
    f.setVideoError('media_video_generation_unknown:task_id=video-task:model_id=video-model:pending')
    await assert.rejects(f.call('resume_task', { node_id: nodeId }), /media_video_generation_unknown/)
    const read = await f.call('read') as any
    assert.equal(read.recovery.submitted_tasks[0].provider_task.id, 'video-task')
    assert.equal(read.recovery.submitted_tasks[0].resumable, true)
    assert.match(read.recovery.submitted_tasks[0].error, /pending/)
    assert.deepEqual(f.current().production!.revisions![0]!.baseJobs.at(-1)!.submitted, request)
    assert.deepEqual(f.current().production!.jobs, current)
    assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: query })
    f.restart()
  }
})

test('a missing output remains discoverable even if its historical job was marked complete', async t => {
  const f = await fixture(t, 'media_video_generation_unknown:task_id=video-task')
  const { nodeId } = await seedSubmitted(f)
  const production = structuredClone(f.current().production!)
  production.jobs.at(-1)!.status = 'completed'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  const read = await f.call('read') as any
  assert.equal(read.recovery.submitted_tasks[0].node_id, nodeId)
  await f.call('resume_task', { node_id: nodeId })
  assert.equal(f.current().production!.jobs.at(-1)!.status, 'completed')
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 1 })
})

test('historical generation questions remain readable but cannot be answered through the trusted route', async t => {
  const f = await fixture(t)
  await seedSubmitted(f, false, false)
  const production = structuredClone(f.current().production!)
  production.confirmation = { id: 'old-question', kind: 'payment', revision: production.revision, fingerprint: 'a'.repeat(64), jobIds: ['video-01'], questions: [{ header: '生成内容', question: '生成原片段？', multiSelect: false, options: [{ label: '生成', description: '' }, { label: '暂停', description: '' }] }] }
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  const read = await f.call('read') as any
  assert.equal(read.next_action, undefined)
  assert.deepEqual(read.production.confirmation, production.confirmation)
  await assert.rejects(f.revise('answer_confirmation', { confirmation_id: 'old-question', answers: [{ header: '生成内容', question: '生成原片段？', selected: ['生成'] }] }, true), /production_confirmation_changed/)
  assert.deepEqual(f.current().production!.confirmation, production.confirmation)
  assert.deepEqual(f.counts(), { images: 0, submissions: 0, resumes: 0 })
})

for (const changed of ['request', 'target'] as const) test(`historical recovery rejects changed ${changed} without new submissions`, async t => {
  const f = await fixture(t, 'media_video_generation_unknown:task_id=video-task')
  const { nodeId } = await seedSubmitted(f, true)
  if (changed === 'request') {
    const path = join(f.workspace, '.monkeyai/design/canvas/generation-tasks/s', `${nodeId}.json`)
    const saved = JSON.parse(readFileSync(path, 'utf8')); saved.request.prompt = '偷换的请求'
    writeFileSync(path, JSON.stringify(saved))
  } else await f.canvas.apply('s', { type: 'node.update', nodeId, patch: { type: 'video', empty: false, source: 'assets/videos/manual.mp4', durationMs: 4000 } })
  f.restart()
  await assert.rejects(f.call('resume_task', { node_id: nodeId }), changed === 'request' ? /canvas_generation_request_mismatch/ : /canvas_generation_(?:not_resumable|target_changed)/)
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 0 })
  assert.notEqual(f.current().production!.revisions![0]!.baseJobs.at(-1)!.status, 'completed')
  assert.equal(f.current().production!.revisions![0]!.baseJobs.at(-1)!.error, 'media_video_generation_unknown:task_id=video-task', '本地冲突不能抹掉供应商原诊断')
})

test('a recovery callback cannot update a historical record whose original request changed while waiting', async t => {
  const f = await fixture(t, 'media_video_generation_unknown:task_id=video-task')
  const { nodeId } = await seedSubmitted(f, true)
  let ready!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { ready = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  f.videoResult.wait = async () => { ready(); await held }
  const recovering = f.call('resume_task', { node_id: nodeId })
  const rejected = assert.rejects(recovering, /production_task_changed/)
  await started
  const production = structuredClone(f.current().production!)
  production.revisions![0]!.baseJobs.at(-1)!.submitted!.prompt = '恢复期间被修改的历史记录'
  await f.canvas.apply('s', { type: 'node.update', nodeId: f.root.id, patch: { type: 'text', production } })
  release()
  await rejected
  assert.deepEqual(f.current().production, production, '迟到回调不能标完成、覆盖诊断或改其他版本')
  assert.deepEqual(f.counts(), { images: 0, submissions: 1, resumes: 1 })
})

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
  assert.match((tool.inputSchema.properties!.sealed as { description: string }).description, /plan必填/)
  assert.match((tool.inputSchema.properties!.jobs as { description: string }).description, /同时传sealed/)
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
  await f.revise('prepare_video_plan', { group_id: group.id })
  const plan = f.current().production!.jobs.find(job => job.kind === 'plan')!
  await f.revise('write', { job_id: plan.id, content: '# 视频制作方案\n按当前已复核分镜保存六十秒方案，不生成媒体。' })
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
