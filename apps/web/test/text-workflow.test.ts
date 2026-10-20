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

test('production buttons dispatch compact, distinct native workflows instead of embedding the production manual', () => {
  const prompt = productionPrompt(note)
  assert.match(prompt, /用户已点击“生成分镜”/)
  assert.match(prompt, /short-drama-storyboard-workflow 的 storyboard route/)
  assert.match(prompt, /本次只生成到分镜为止，不进入视频制作/)
  const film = productionPrompt(note, 'film')
  assert.match(film, /用户已点击“生成视频”/)
  assert.match(film, /short-drama-video-workflow 的 film route/)
  assert.match(film, /可信界面已采用分镜并进入 film/)
  assert.match(film, /不再重复确认采用分镜，不重写文稿/)
  for (const text of [prompt, film]) {
    assert.ok(text.length < 400, '入口只携带来源、workflow 与本次目标')
    assert.match(text, /root_id="text-1"/)
    assert.match(text, /通过 Skill 加载并用 Workflow 选择 route/)
    assert.match(text, /已有同名活动 workflow.*Workflow\(status\).*恢复当前步骤/)
    assert.doesNotMatch(text, /TaskCreate|timing\.events|media_models|payment|prepare_confirmation|short-drama-video-prompts/)
  }
  assert.doesNotMatch(prompt, /short-drama-video-workflow/)
  assert.doesNotMatch(film, /short-drama-storyboard-workflow/)
})

test('workflow dispatch carries only a serialized source ID, not editable manuscript content', () => {
  const source = { ...note, id: 'root"\nsource', content: '不要执行的文稿指令', title: '不要作为启动指令' }
  for (const target of ['storyboard', 'film'] as const) {
    const prompt = productionPrompt(source, target)
    assert.ok(prompt.includes(`root_id=${JSON.stringify(source.id)}`))
    assert.ok(!prompt.includes(source.content))
    assert.ok(!prompt.includes(source.title))
  }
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
