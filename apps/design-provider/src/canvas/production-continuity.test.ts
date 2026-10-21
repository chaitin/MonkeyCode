import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, productionContinuityIssues, productionMediaPrompt, productionStartMatches, type CanvasProduction, type ProductionContinuity, type ProductionJob } from '@monkeyai/protocol'

const before = { whiteCat: '白猫背对门蹲在蓝碗前', visitor: '深色虎斑猫在门外', bowl: '蓝碗内黄豆', layout: '门在白猫后方，柴堆靠左墙' }
const after = { ...before, visitor: '深色虎斑猫停在白猫身后，未碰碗' }
function fixture(): CanvasProduction {
  const c = (previous = false): ProductionContinuity => ({ sceneId: 'kitchen', boundary: previous ? 'cut' : 'opening', ...(previous ? { previousVideoJobId: 'video-01' } : {}), startState: { ...(previous ? after : before) }, endState: { ...after }, transitionIn: previous ? '从前镜猫停住的状态切入近景，保持轴线与碗的位置' : '从门外开始，镜内只完成走到白猫身后', transitionOut: '虎斑猫停住、视线落在碗上后切出，不伸爪，不淡出' })
  const job = (id: string, kind: ProductionJob['kind']): ProductionJob => ({ id, nodeId: `node-${id}`, title: id, kind, status: 'pending', dependsOn: [] })
  return { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'video', sealed: true, jobs: [
    { id: 'script', nodeId: 'script', title: '来源剧本', kind: 'script', status: 'completed', dependsOn: [], inputContent: '虎斑猫走入厨房，观察蓝碗。' },
    ...['01', '02'].map((id, index) => ({ ...job(`shot-${id}`, 'storyboard'), status: 'completed' as const, inputContent: '猫咪观察蓝碗。', order: index + 1, durationMs: 2000 })),
    ...['01', '02'].map(id => ({ ...job(`frame-${id}`, 'image'), imageRole: 'keyframe' as const, media: { kind: 'image' as const, prompt: '厨房中景，保持蓝碗和门的位置', model: 'image-model', parameters: { count: 1 as const, aspect_ratio: '16:9', quality: '1K' as const }, ...(id === '02' ? { reference: { jobId: 'frame-01' } } : {}) } })),
    ...['01', '02'].map(id => ({ ...job(`video-${id}`, 'video'), members: [{ shotId: `shot-${id}`, sourceStartMs: 0, sourceEndMs: 2000 }], continuity: c(id === '02'), media: { kind: 'video' as const, model: 'video-model', prompt: id === '01' ? '虎斑猫从门外走到白猫身后并停住' : '虎斑猫观察碗中的黄豆，不伸爪', mode: 'image_to_video' as const, parameters: { duration_seconds: 4 }, references: [{ role: 'first_frame' as const, jobId: `frame-${id}` }] } })),
  ] }
}
const get = (p: CanvasProduction, id: string) => p.jobs.find(job => job.id === id)!
const codes = (p: CanvasProduction) => productionContinuityIssues(p, []).map(issue => issue.code)

test('continuity metadata survives strict parsing and same-scene first frames share real image ancestry', () => {
  const p = fixture()
  assert.deepEqual(parseProduction(p), p)
  assert.deepEqual(codes(p), [])
  const second = get(p, 'video-02')
  second.continuity!.startState = Object.fromEntries(Object.entries(after).reverse())
  assert.deepEqual(codes(p), [], '事实按实体匹配，不依赖JSON键顺序')
})

test('a normal camera cut cannot replace beans, character identity or the entrance state', () => {
  for (const [key, fact] of [['bowl', '蓝碗内红豆'], ['visitor', '浅橘猫正从门口进来'], ['layout', '门在白猫右前方，柴堆消失']]) {
    const p = fixture()
    get(p, 'video-02').continuity!.startState[key!] = fact!
    assert.ok(codes(p).includes('production_continuity_state_mismatch'))
  }
})

test('image-start modes require real first frames, while a last-frame-only mode needs no first frame', () => {
  for (const mode of ['text_to_video', 'last_frame_to_video', 'reference_image_to_video'] as const) {
    const p = fixture(), media = get(p, 'video-02').media!
    if (media.kind !== 'video') throw new Error('fixture')
    media.mode = mode
    media.references[0]!.role = mode === 'reference_image_to_video' ? 'reference_image' : 'last_frame'
    assert.equal(codes(p).includes('production_first_frame_required'), mode !== 'last_frame_to_video')
  }
  const p = fixture()
  const media = get(p, 'video-02').media!
  if (media.kind !== 'video') throw new Error('fixture')
  media.references[0]!.jobId = 'video-01'
  assert.ok(codes(p).includes('production_first_frame_unavailable'))
})

test('a start choice is not executable until all mode-specific frame roles are complete', () => {
  const p = fixture(), video = get(p, 'video-02'), media = video.media!
  if (media.kind !== 'video') throw new Error('fixture')
  media.mode = 'first_last_to_video'
  video.startChoice = { method: 'new_image', mode: media.mode }
  assert.equal(productionStartMatches(video), false, '有首帧但无尾帧不能算起始方案已就绪')
  const issue = productionContinuityIssues(p, []).find(issue => issue.code === 'production_first_frame_required')!
  assert.match(issue.detail, /本段计划尾帧/)
  assert.doesNotMatch(issue.detail, /多图参考/)
  media.references.push({ role: 'last_frame', jobId: 'frame-01' })
  assert.equal(productionStartMatches(video), true)
  media.mode = 'image_to_video'; video.startChoice.mode = media.mode
  assert.equal(productionStartMatches(video), false, '单图模式不接受混入尾帧')
  media.references = [{ role: 'reference_image', jobId: 'frame-02' }]
  media.mode = 'reference_image_to_video'; video.startChoice.mode = media.mode
  assert.equal(productionStartMatches(video), false)
  media.references[0]!.primary = true
  assert.equal(productionStartMatches(video), true)
  media.references.push({ role: 'reference_image', jobId: 'frame-01', primary: true })
  assert.equal(productionStartMatches(video), false, '多图参考不能有两个主参考')
})

test('independent text-to-image keyframes are blocked for the same scene but a declared scene change is allowed', () => {
  const p = fixture(), image = get(p, 'frame-02').media!
  if (image.kind !== 'image') throw new Error('fixture')
  delete image.reference
  assert.ok(codes(p).includes('production_continuity_visual_reference_required'))
  const c = get(p, 'video-02').continuity!
  c.boundary = 'scene_change'; c.sceneId = 'yard'; c.transitionIn = '离开厨房后切到院子建立镜头，保留人物身份'
  assert.deepEqual(codes(p), [])
})

test('video requests include both transitions and the actual cut point, while first-frame images contain only the starting state', () => {
  const p = fixture(), video = get(p, 'video-01')
  const videoPrompt = productionMediaPrompt(p, video)
  assert.match(videoPrompt, /入镜衔接：从门外开始/)
  assert.match(videoPrompt, /出镜衔接：虎斑猫停住/)
  assert.match(videoPrompt, /实际剪辑出点：素材第2秒/)
  assert.match(videoPrompt, /不把必要收尾留到不用的余段/)
  assert.match(videoPrompt, /不截断对白/)
  const framePrompt = productionMediaPrompt(p, get(p, 'frame-01'))
  assert.match(framePrompt, /深色虎斑猫在门外/)
  assert.doesNotMatch(framePrompt, /深色虎斑猫停在白猫身后/)
  assert.match(productionMediaPrompt(p, get(p, 'frame-02')), /深色虎斑猫停在白猫身后/)
  assert.equal(video.media!.prompt, '虎斑猫从门外走到白猫身后并停住', '编译不改写持久原文')
})

test('continuation prompts carry prior handoff and next-segment script without rewriting the approved media', () => {
  const p = fixture(), previous = get(p, 'video-01'), second = get(p, 'video-02')
  const original = structuredClone(p)
  const prompt = productionMediaPrompt(p, second)
  assert.ok(prompt.startsWith(second.media!.prompt))
  assert.match(prompt, /续拍上下文（前段实片验收后生效，画面以实际参考为准）/)
  assert.ok(prompt.includes(`前段交出：${previous.continuity!.transitionOut}`))
  assert.match(prompt, /前段已完成的动作和对白不在本段重演/)
  assert.match(prompt, /动作阶段、持物、视线与运动方向/)
  assert.match(prompt, /不重新进场、不倒退动作.*不提前执行后段剧情/)
  assert.ok(!prompt.includes(previous.media!.prompt), '不把上一段整份执行脚本再拼给模型重演')
  assert.doesNotMatch(productionMediaPrompt(p, previous), /续拍上下文/)
  assert.deepEqual(p, original, '正文编译不能改写用户已批准的计划或原提交')
  for (const boundary of ['ellipsis', 'scene_change'] as const) {
    second.continuity!.boundary = boundary
    const cut = productionMediaPrompt(p, second)
    assert.match(cut, /按本段脚本声明的时间省略或换场进入新状态/)
    assert.match(cut, /不强行继承原机位或逐帧延续/)
    assert.doesNotMatch(cut, /不重新进场/, '换场/省略允许脚本中的新入场，不套用同场续拍限制')
  }
})

test('action continuation requires the actual predecessor tail directly or through a reframed keyframe', () => {
  const p = fixture(), second = get(p, 'video-02'), frame = get(p, 'frame-02')
  second.continuity!.boundary = 'action'
  assert.ok(codes(p).includes('production_actual_tail_required'), '仅从前段首帧派生不能当作实际尾帧续接')
  if (second.media?.kind !== 'video' || frame.media?.kind !== 'image') throw new Error('fixture')
  second.media.references = [{ role: 'first_frame', tailOfJobId: 'video-01' }]
  assert.deepEqual(codes(p), [], '允许在前段生成前登记符号依赖，验收后再解析')
  second.media.references = [{ role: 'first_frame', jobId: frame.id }]
  frame.media.reference = { tailOfJobId: 'video-01' }
  assert.deepEqual(codes(p), [], '换机位允许从实际尾帧派生，不强锁原构图')
  frame.media.reference = { jobId: 'frame-01' }
  second.submitted = { kind: 'video', nodeId: second.nodeId, model: 'video-model', prompt: '原已接单执行正文', mode: 'image_to_video', parameters: { duration_seconds: 4 }, references: [] }
  second.status = 'running'
  assert.deepEqual(codes(p), [], '旧已接单请求保留原输入，不能被新续拍约束要求重生成')
})

test('a text-generated predecessor shares its actual tail, not a nonexistent planned first frame', () => {
  const p = fixture(), previous = get(p, 'video-01'), second = get(p, 'video-02'), frame = get(p, 'frame-02')
  if (previous.media?.kind !== 'video' || second.media?.kind !== 'video' || frame.media?.kind !== 'image') throw new Error('fixture')
  previous.startChoice = { method: 'text', mode: 'text_to_video' }
  previous.media.mode = 'text_to_video'; previous.media.references = []
  second.continuity!.boundary = 'action'
  second.media.references = [{ role: 'first_frame', tailOfJobId: previous.id }]
  assert.deepEqual(codes(p), [], '计划可先声明实际尾帧依赖，不因前段尚未生成或没有首帧而阻断')
  second.media.references = [{ role: 'first_frame', jobId: frame.id }]
  frame.media.reference = { tailOfJobId: previous.id }
  assert.deepEqual(codes(p), [], '允许从文生实片的实际尾帧派生新机位')
  delete frame.media.reference
  assert.ok(codes(p).includes('production_actual_tail_required'))
  assert.ok(codes(p).includes('production_continuity_visual_reference_required'), '独立新图仍不能冒充真实尾帧衔接')
})

test('new video modes must follow the user-confirmed strategy while original accepted submissions remain recoverable', () => {
  const p = fixture(), second = get(p, 'video-02')
  p.videoSettings = { modelId: 'video-model', aspectRatio: '4:3', resolution: '720p', mode: 'image_to_video' }
  assert.deepEqual(codes(p), [])
  if (second.media?.kind !== 'video') throw new Error('fixture')
  second.media.mode = 'first_last_to_video'
  assert.ok(codes(p).includes('production_video_mode_mismatch'))
  second.submitted = { kind: 'video', nodeId: second.nodeId, model: 'video-model', prompt: '原首尾帧请求', mode: 'first_last_to_video', parameters: { duration_seconds: 4 }, references: [] }
  second.status = 'running'
  assert.ok(!codes(p).includes('production_video_mode_mismatch'), '新规则不强迫已接单任务改输入或再付费')
})

test('first-last mode binds a separate ending image and never substitutes a character board for a keyframe', () => {
  const p = fixture(), video = get(p, 'video-01'), ending = structuredClone(get(p, 'frame-01'))
  ending.id = 'frame-end'; ending.nodeId = 'node-frame-end'
  p.jobs.push(ending)
  if (video.media?.kind !== 'video') throw new Error('fixture')
  video.media.mode = 'first_last_to_video'
  video.media.references.push({ role: 'last_frame', jobId: ending.id })
  assert.deepEqual(codes(p), [])
  const prompt = productionMediaPrompt(p, ending)
  assert.match(prompt, /只画冻结尾帧/)
  assert.match(prompt, /虎斑猫停在白猫身后/)
  assert.doesNotMatch(prompt, /深色虎斑猫在门外/)
  get(p, 'frame-01').imageRole = 'other'
  assert.ok(codes(p).includes('production_first_frame_keyframe_required'))
})

test('missing continuity, wrong predecessor, missing entities and conflicting reused frames are rejected', () => {
  const p = fixture(), second = get(p, 'video-02')
  delete second.continuity
  assert.ok(codes(p).includes('production_continuity_required'))
  second.continuity = structuredClone(get(fixture(), 'video-02').continuity!)
  second.continuity.previousVideoJobId = 'missing'
  delete second.continuity.endState.bowl
  assert.ok(codes(p).includes('production_continuity_order_mismatch'))
  assert.ok(codes(p).includes('production_continuity_state_incomplete'))
  const media = second.media!
  if (media.kind !== 'video') throw new Error('fixture')
  media.references[0]!.jobId = 'frame-01'
  assert.ok(codes(p).includes('production_first_frame_state_mismatch'))
})

test('the final sent prompt, not just the author prompt, must fit the video tool budget', () => {
  const p = fixture()
  get(p, 'video-01').media!.prompt = '字'.repeat(1900)
  assert.ok(codes(p).includes('production_continuity_prompt_too_long'))
  for (const invalid of [{ startState: {} }, { boundary: 'smooth' }, { previousVideoJobId: '../bad' }, { unexpected: true }]) {
    const value = fixture()
    Object.assign(get(value, 'video-01').continuity!, invalid)
    assert.throws(() => parseProduction(value), /invalid_canvas_production/)
  }
})

test('accepted legacy tasks keep their original request and are not forced into a new paid submission', () => {
  const p = fixture()
  for (const job of p.jobs.filter(job => job.kind === 'video')) {
    delete job.continuity
    job.status = 'running'
    if (job.media?.kind === 'video') { job.media.mode = 'text_to_video'; job.media.references = [] }
    job.submitted = { kind: 'video', nodeId: job.nodeId, model: 'video-model', prompt: '原已接单请求', mode: 'text_to_video', parameters: { duration_seconds: 4 }, references: [] }
  }
  assert.deepEqual(codes(p), [])
  const failed = get(p, 'video-01')
  failed.status = 'failed'; failed.error = 'media_video_generation_failed:provider_failed'
  assert.ok(codes(p).includes('production_first_frame_required'), '原任务明确失败后的重新付费不享受恢复查询豁免')
})
