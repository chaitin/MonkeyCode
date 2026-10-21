import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, productionContentDuration, productionDurationRecommendationState, productionPacingWarnings, productionTimingState, validDurationRecommendation, normalizeScriptTargetDuration, type CanvasProduction, type ProductionDurationRecommendation, type TextCanvasNode } from '@monkeyai/protocol'

const content = '虎斑猫进门，白猫看守黄豆；虎斑猫观察后伸爪，白猫回头。'
const root: TextCanvasNode = { id: 'root', type: 'text', title: '猫咪', content, x: 0, y: 0, width: 400, height: 300, zIndex: 0, fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
const recommendation: ProductionDurationRecommendation = { sourceNodeId: root.id, sourceContent: content, recommendedDurationMs: 15000, notes: '文本估计，完成自然动作和视线反应后留出衔接余量，不是实测。', timing: { events: [
  { kind: 'action', startMs: 0, endMs: 5000, description: '虎斑猫进门走到白猫身后', basis: '完整行走过程和停步，顺序动作' },
  { kind: 'dialogue', startMs: 0, endMs: 3000, description: '白猫边守碗边说话', basis: '可与来猫行走并行，估计完整说完，不按字数固定相除' },
  { kind: 'reaction', startMs: 5000, endMs: 7000, description: '虎斑猫观察豆子并决定伸爪', basis: '观察反应在停步后，不能提前' },
  { kind: 'action', startMs: 7000, endMs: 10000, description: '伸爪靠近碗', basis: '完整动作，未碰到碗不能提前反应' },
  { kind: 'reaction', startMs: 10000, endMs: 12000, description: '白猫回头，视线落定并交出下一镜', basis: '动作后的顺序反应与交接' },
] } }
const production = (): CanvasProduction => ({ version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'storyboard', sealed: false, durationRecommendation: structuredClone(recommendation), jobs: [{ id: 'script', nodeId: 'script-node', title: '剧本', kind: 'script', status: 'completed', dependsOn: [] }] })

test('duration recommendation counts the actual timeline rather than summing parallel events or reading a chosen target', () => {
  assert.equal(productionContentDuration(recommendation.timing), 12000)
  assert.equal(validDurationRecommendation(recommendation), true)
  const p = production(), before = structuredClone(p)
  const estimate = productionDurationRecommendationState(p, [root], root)
  assert.equal(estimate.contentDurationMs, 12000)
  assert.equal(estimate.recommendation?.recommendedDurationMs, 15000)
  assert.equal(estimate.required, false)
  assert.equal(estimate.provisional, true)
  assert.equal(p.targetDurationMs, undefined)
  assert.deepEqual(parseProduction(p), before)
})

test('content estimate rejects compressed recommendations, missing evidence, unknown fields and invalid times', () => {
  for (const invalid of [null, {}, { ...recommendation, recommendedDurationMs: 11000 }, { ...recommendation, recommendedDurationMs: 86400001 }, { ...recommendation, sourceContent: '' }, { ...recommendation, sourceNodeId: '../wrong' }, { ...recommendation, timing: { events: [] } }, { ...recommendation, notes: '' }, { ...recommendation, invented: true }]) {
    assert.equal(validDurationRecommendation(invalid), false)
    assert.throws(() => parseProduction({ ...production(), durationRecommendation: invalid }), /invalid_canvas_production/)
  }
})

test('too short a target blocks progression even when the fragmented shot durations add up exactly', () => {
  const p = production(); p.kind = 'storyboard'; p.targetDurationMs = 9000
  p.jobs.push(...[1, 2, 3, 4, 5, 6].map(order => ({ id: `shot-${order}`, nodeId: `shot-node-${order}`, title: `镜头${order}`, kind: 'storyboard' as const, status: 'pending' as const, dependsOn: [], order, durationMs: 1500 })))
  const state = productionTimingState(p, [root], root)
  assert.equal(state.shotsDurationMs, p.targetDurationMs)
  const conflict = state.issues.find(issue => issue.code === 'production_content_duration_overloaded')!
  assert.equal(conflict.actualMs, 12000)
  assert.equal(conflict.expectedMs, 9000)
  assert.equal(state.pacingWarnings.length, 1)
  assert.match(state.pacingWarnings[0]!.message, /不靠增加切镜容纳超载内容/)
  assert.equal(p.targetDurationMs, 9000)
})

test('a target below the comfortable recommendation but not below the content estimate remains a user choice', () => {
  const p = production(); p.targetDurationMs = 12000
  const state = productionTimingState(p, [root], root)
  assert.equal(state.recommendation.belowRecommended, true)
  assert.equal(state.recommendation.targetTooShort, false)
  assert.deepEqual(state.issues, [])
})

test('editing the source or completing the actual script invalidates the provisional content estimate', () => {
  const p = production()
  assert.equal(productionDurationRecommendationState(p, [{ ...root, content: '新增对白和动作' }], { ...root, content: '新增对白和动作' }).required, true)
  p.jobs[0]!.status = 'completed'
  const script = { ...root, id: 'script-node', content: '新的完整可拍剧本' }
  const state = productionDurationRecommendationState(p, [root, script], root)
  assert.equal(state.required, true)
  assert.equal(state.sourceNodeId, script.id)
  assert.equal('sourceContent' in state, false, '摘要不重复输出整篇来源正文；按sourceNodeId读取实际文稿')
  assert.equal(state.recommendation, undefined)
  assert.ok(productionTimingState(p, [root, script], root).issues.some(issue => issue.code === 'production_duration_recommendation_stale'))
})

test('only unambiguous standalone target metadata is normalized; narrative and per-shot timings stay intact', () => {
  const original = '# 剧本\n- **目标片长：61.8 秒**\n猫说：“目标时长：61.8 秒。”\n段落时长：12 秒\n时长：4 秒'
  assert.equal(normalizeScriptTargetDuration(original, 109300), original.replace('- **目标片长：61.8 秒**', '目标时长：109.3 秒'))
  for (const text of ['目标时长：61.8 秒，猫继续走', '目标时长：61.8 秒\n目标片长：61.8 秒', '目标时长：约61.8 秒', '猫说：目标时长：61.8 秒']) assert.equal(normalizeScriptTargetDuration(text, 109300), text)
  assert.equal(normalizeScriptTargetDuration(original, undefined), original)
  const p = production(); p.targetDurationMs = 109300; p.jobs[0]!.status = 'completed'
  const script = { ...root, id: 'script-node', content: `目标时长：61.8 秒\n${content}` }
  p.durationRecommendation = { ...recommendation, sourceNodeId: script.id, sourceContent: script.content }
  const corrected = { ...script, content: script.content.replace('61.8', '109.3') }
  assert.equal(productionDurationRecommendationState(p, [corrected], root).required, false)
  assert.equal(productionDurationRecommendationState(p, [{ ...corrected, content: `${corrected.content}\n新增对白` }], root).required, true)
})

test('short-cut warnings identify consecutive runs only, without imposing a shot minimum or altering the film', () => {
  const p = production(); p.kind = 'storyboard'
  const lengths = [1000, 1500, 2000, 6000, 1000, 2000]
  p.jobs.push(...lengths.map((durationMs, index) => ({ id: `shot-${index}`, nodeId: `node-${index}`, title: `分镜${index}`, kind: 'storyboard' as const, status: 'pending' as const, dependsOn: [], order: index + 1, durationMs })))
  const before = structuredClone(p), warnings = productionPacingWarnings(p)
  assert.equal(warnings.length, 1)
  assert.deepEqual(warnings[0]!.jobIds, ['shot-0', 'shot-1', 'shot-2'])
  assert.match(warnings[0]!.message, /3秒仅为提示阈值，不是镜长下限/)
  assert.deepEqual(p, before)
})

test('legacy records with a user target are not given a fake estimate or forced to submit accepted tasks again', () => {
  const p = production(); delete p.durationRecommendation; p.targetDurationMs = 4000
  assert.equal(productionDurationRecommendationState(p, [root], root).required, false)
  assert.deepEqual(productionTimingState(p, [root], root).issues, [])
  delete p.targetDurationMs
  assert.equal(productionDurationRecommendationState(p, [root], root).required, true)
  p.kind = 'video'
  assert.equal(productionDurationRecommendationState(p, [root], root).required, false)
})
