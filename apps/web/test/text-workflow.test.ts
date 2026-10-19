import { test } from 'node:test'
import assert from 'node:assert/strict'
import { productionNeedsApproval, productionRoot, productionState, productionPlanEntries, parseProduction, productionDurationAnswer, type CanvasDocument, type ModelListing, type TextCanvasNode } from '@monkeyai/protocol'
import { fitTextOverview, textSourceChanged } from '../src/features/design-canvas/text-workflow.ts'
import { productionEstimate, productionPrompt, productionSource } from '../src/features/design-canvas/production-workflow.ts'
import { blankContainerPlacement } from '../src/features/design-canvas/container-placement.ts'
import { fitView } from '../src/features/design-canvas/navigation-geometry.ts'

const note: TextCanvasNode = { id: 'text-1', type: 'text', x: 0, y: 0, width: 280, height: 180, zIndex: 0, content: '猫咪侦探', contentFormat: 'markdown', textRole: 'note', fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
const documentOf = (nodes: CanvasDocument['nodes']): CanvasDocument => ({ schemaVersion: 1, id: 'canvas', title: '短剧', nodes, createdAt: 1, updatedAt: 1 })
const root: TextCanvasNode = { ...note, production: { version: 1, revision: 1, stage: 'script', sealed: true, targetDurationMs: 4000, jobs: [{ id: 'script', kind: 'script', title: '剧本', nodeId: 'script-node', status: 'pending', dependsOn: [] }] } }

test('new whiteboards match image dimensions at every zoom without magnifying notebook text', () => {
  const viewport = { width: 1200, height: 900 }
  for (const scale of [0.01, 0.05, 0.29, 0.5, 1, 2, 3.61, 4]) {
    const input = { origin: { x: 500, y: 300 }, viewport, offset: { x: 0, y: 0 }, scale }
    assert.deepEqual(blankContainerPlacement({ ...input, kind: 'text' }), blankContainerPlacement({ ...input, kind: 'image' }))
  }
  assert.equal(fitTextOverview([note], [note], viewport, {}, fitView([note], viewport)).scale, 1)
  const old = { ...note, fontSize: 32, width: 360, height: 120 }
  assert.equal(fitTextOverview([old], [old], viewport, {}, fitView([old], viewport)).scale * old.fontSize, 14)
})

test('real outputs, not Plan checkmarks, determine readiness and source ownership', () => {
  const saved = structuredClone(root)
  saved.production!.jobs[0]!.status = 'completed'
  assert.equal(productionState(saved, documentOf([saved])).ready, false)
  const script = { ...note, id: 'script-node', textRole: 'script' as const }
  assert.equal(productionState(saved, documentOf([saved, script])).ready, true)
  assert.equal(productionSource(documentOf([saved, script]), script.id).id, saved.id)
  const group = { id: 'shots', type: 'group' as const, x: 0, y: 0, width: 300, height: 200, zIndex: 0 }
  assert.equal(productionRoot(documentOf([saved, { ...script, groupId: group.id }, group]), group.id)?.id, saved.id)
})

test('a new ordinary note never resumes the only unrelated production, and downstream documents follow their actual source', () => {
  const other = { ...root, id: 'other' }, script = { ...note, id: 'script-node', textRole: 'script' as const }
  assert.equal(productionSource(documentOf([other, note]), note.id).id, note.id)
  assert.equal(productionRoot(documentOf([root, other])), undefined)
  const boards = { ...note, id: 'boards', textRole: 'storyboard' as const, sourceNodeId: script.id }
  assert.equal(productionSource(documentOf([root, script, boards]), boards.id).id, root.id)
  assert.throws(() => productionSource(documentOf([{ ...boards, sourceNodeId: boards.id }]), boards.id), /恢复.*来源/)
})

test('storyboard generation creates the native Plan but stops before media; film uses a separate continuation', () => {
  const prompt = productionPrompt(note)
  for (const pattern of [/现在开始执行/, /initialize不传目标时长/, /TaskList/, /TaskGet/, /TaskCreate/, /TaskUpdate/, /read.agent_plan.entries/, /AskUserQuestion原样传questions/, /界面先保存真实回答再返回/, /取消、拒绝/, /不循环重问/, /short-drama-develop/, /short-drama-assets/, /short-drama-storyboard/, /short-drama-video-prompts/, /targetDurationMs/, /timing.events/, /第二遍核算/, /review_timing/, /文本估计/, /repair_timing只修等价镜长元数据/, /保留剧情、授权和任务ID，不回退重建/, /计划完成不等于媒体完成/]) assert.match(prompt, pattern)
  assert.doesNotMatch(prompt, /本轮只完成|然后等待用户确认剧本|由界面推进|点击制作面板|确认目标时长.*正式弹窗/)
  assert.match(prompt, /用户已点击“生成分镜”/)
  assert.match(prompt, /storyboard_complete.*结束本轮/)
  assert.match(prompt, /不签发advance问答、不进入film或准备媒体/)
  const film = productionPrompt(note, 'film')
  assert.match(film, /用户已点击“生成视频”/)
  assert.match(film, /按镜序生成全部片段.*分镜组下方另起一行/)
})

test('production defaults to host-bound configuration and only queries capabilities when needed', () => {
  for (const target of ['storyboard', 'film'] as const) {
    const prompt = productionPrompt(note, target)
    assert.match(prompt, /Host(?:补齐|绑定)已选图片模型\/默认参数及已确认视频设置/)
    assert.match(prompt, /只在.*显式换型号或.*核对能力时读取media_models/)
    assert.match(prompt, /media_get_video_model/)
    assert.match(prompt, /不扫描本地配置或重复选型号/)
    assert.doesNotMatch(prompt, /媒体模型ID与能力从|视频首次使用或换型号时再用|当前可用媒体目录|image_config|JSON\.stringify|"kind":"(?:image|video)"/)
  }
})

test('production plans real first frames, explicit boundary states and transition cut points instead of independent video guesses', () => {
  const prompt = productionPrompt(root)
  for (const pattern of [/image_to_video只用first_frame/, /reference_image_to_video唯一主图primary=true/, /first_last_to_video仅用于确认的精确结束画面或模型必要能力/, /tailOfJobId/, /image\.reference.tailOfJobId/, /video_review→下一段/, /未采用不准备下一段或compose/, /previousVideoJobId/, /startState.*endState/, /transitionIn.*transitionOut/, /实际剪辑出点/, /不能凭计划断言合格/]) assert.match(prompt, pattern)
  assert.doesNotMatch(prompt, /仅当前视频模式确有需要才生成参考图\/关键帧/)
  assert.doesNotMatch(prompt, /优先first_last_to_video|先准备并验收本段首帧和目标尾帧/)
  for (const pattern of [/Host先建独立片段组→segment_start/, /同场图生连续动作接前段实际剪辑尾帧/, /计划尾帧仍不能冒充实片尾帧/, /前段完成到哪一步/, /本段只演后续剧情/, /不重演前段或抢演后段/]) assert.match(prompt, pattern)
})

test('duration recommendations precede target confirmation and avoid forcing overloaded content into fragmented shots', () => {
  const prompt = productionPrompt(root)
  for (const pattern of [/recommend_duration/, /recommended_duration_ms/, /顺序事件累加、真实并行才重叠/, /推荐不小于内容时间线/, /先写完整剧本/, /已有可容纳完整内容的用户目标就沿用，不因推荐变化重问/, /不要为同步标题调用正文编辑工具/, /不自动加速、删词或拆更多碎镜硬塞/, /不逐动作\/逐句机械拆镜/, /不是3秒硬下限/, /不猜默认或额外施加统一时长上限/, /required_arguments/]) assert.match(prompt, pattern)
})

test('generation confirmation describes outputs rather than asking for payment consent', () => {
  const prompt = productionPrompt(root)
  assert.match(prompt, /生成确认只讲内容和参数/)
  assert.match(prompt, /不询问积分或未知费用/)
  assert.doesNotMatch(prompt, /重新确认费用|原生费用问答|计入费用/)
  assert.match(prompt, /当前段startChoice.mode优先/)
  assert.match(prompt, /按read.recovery定向恢复：repair_video_strategy保留project、members及已接单请求/)
  assert.match(prompt, /同场图生连续动作接前段实际剪辑尾帧/)
  assert.match(prompt, /remove_job_ids不删除真实素材/)
  assert.match(prompt, /依据放折叠详情/)
})

test('basic video settings and character anatomy review are explicit user decisions before dependent media', () => {
  const prompt = productionPrompt(root)
  for (const pattern of [/video_settings确认基本参数/, /modelId\/aspectRatio\/resolution\/generateAudio/, /当前段startChoice.mode优先，不静默换配置/, /图片声明imageRole/, /image_review验收首帧/, /未验收或素材被替换时不执行下游/, /保留原图/, /新建修订任务并重新确认/]) assert.match(prompt, pattern)
})

test('already authorized work and unknown tasks are never turned into another payment loop', () => {
  const prompt = productionPrompt(root)
  assert.match(prompt, /只执行execution.run_job_ids\/resume_job_ids/)
  assert.match(prompt, /不预建未来素材或重复确认已有许可/)
  assert.match(prompt, /未采用不准备下一段或compose/)
  assert.match(prompt, /payment_required=false表示无需新授权/)
  assert.match(prompt, /每次用户继续仅查询原任务一次/)
  assert.match(prompt, /不sleep、换模型或新POST/)
})

test('the Agent Plan is stable across reopening and completes manuscript stages only after adoption', () => {
  const pending = productionPlanEntries(root, documentOf([root]))
  assert.deepEqual(pending.map(entry => entry.stage), ['script', 'storyboard', 'film'])
  assert.deepEqual(pending.map(entry => entry.status), ['in_progress', 'pending', 'pending'])
  const saved = structuredClone(root); saved.production!.jobs[0]!.status = 'completed'
  assert.equal(productionPlanEntries(saved, documentOf([saved]))[0]!.status, 'in_progress')
  const document = documentOf([saved, { ...note, id: 'script-node', content: '完整剧本' }])
  assert.deepEqual(productionPlanEntries(saved, document).map(entry => entry.status), ['in_progress', 'pending', 'pending'])
  assert.deepEqual(productionPlanEntries(JSON.parse(JSON.stringify(saved)), JSON.parse(JSON.stringify(document))), productionPlanEntries(saved, document))
})

test('duration answers accept explicit seconds and minutes, never estimates or malformed values', () => {
  for (const [answer, expected] of [['90 秒', 90000], ['1分30秒', 90000], ['1.5分钟', 90000], ['0.125 s', 125], ['120', 120000]] as const) assert.equal(productionDurationAnswer(answer), expected)
  for (const answer of ['大概差不多', '0', '-10秒', '86401秒', '0.0001秒', '跟分镜一样']) assert.equal(productionDurationAnswer(answer), undefined)
})

test('recoverable media resumes without renewed approval; terminal failure needs a new authorization', () => {
  const media = { kind: 'image' as const, prompt: '橘猫', model: 'image', parameters: { quality: '1K' as const, count: 1 as const, aspect_ratio: '1:1' } }
  const job = { id: 'image', kind: 'image' as const, nodeId: 'output', title: '橘猫', dependsOn: [], status: 'failed' as const, media, error: 'media_generation_timeout' }
  assert.equal(productionNeedsApproval(job, []), false)
  assert.equal(productionNeedsApproval({ ...job, error: 'media_generation_failed' }, []), true)
  assert.equal(productionNeedsApproval({ ...job, error: 'media_generation_unknown' }, []), false)
})

test('cost estimates use catalog rates and multipliers without inventing missing prices', () => {
  const job = { id: 'video', kind: 'video' as const, nodeId: 'out', title: '镜头', dependsOn: [], status: 'pending' as const, media: { kind: 'video' as const, prompt: '发现鱼', model: 'v', mode: 'text_to_video' as const, parameters: { duration_seconds: 6, resolution: '720p' }, references: [] } }
  const models = [{ id: 'v', credit_multiplier: 2, video_pricing: { rates: [{ resolution: '720p', credits_per_second: '1.5' }] } }] as ModelListing[]
  assert.equal(productionEstimate(job, models), 18)
  assert.equal(productionEstimate(job, []), undefined)
})

test('production persistence rejects invalid dependency graphs and oversized snapshots', () => {
  assert.deepEqual(parseProduction(root.production), root.production)
  assert.equal(parseProduction({ ...root.production, stopAfter: 'storyboard' }).stopAfter, 'storyboard')
  assert.throws(() => parseProduction({ ...root.production, stopAfter: 'script' }), /invalid_canvas_production/)
  assert.throws(() => parseProduction({ ...root.production, stage: 'film', stopAfter: 'storyboard' }), /invalid_canvas_production/)
  assert.throws(() => parseProduction({ ...root.production, jobs: [{ ...root.production!.jobs[0], dependsOn: ['script'] }] }), /invalid_canvas_production/)
  assert.throws(() => parseProduction({ ...root.production, scriptSnapshot: 'x'.repeat(20001) }), /invalid_canvas_production/)
})

test('upstream changes remain detectable without mutating downstream drafts', () => {
  const board = { ...note, id: 'boards', textRole: 'storyboard' as const, content: '镜头1', sourceNodeId: note.id, sourceContent: note.content }
  assert.equal(textSourceChanged(board, [note, board]), false)
  assert.equal(textSourceChanged(board, [{ ...note, content: '新剧本' }, board]), true)
  assert.equal(textSourceChanged(board, [board]), true)
  assert.equal(board.content, '镜头1')
})
