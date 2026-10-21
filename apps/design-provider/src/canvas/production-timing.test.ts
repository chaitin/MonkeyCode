import assert from 'node:assert/strict'
import test from 'node:test'
import { parseProduction, productionDurationIssues, shotTimingIssues, storyboardDuration, normalizeStoryboardDuration, validTimingBudget, type CanvasProduction, type ProductionJob } from '@monkeyai/protocol'

const timing = { events: [
  { kind: 'dialogue' as const, startMs: 0, endMs: 3000, description: '你终于回来了。', basis: '文本估计：平静语气，含换气' },
  { kind: 'action' as const, startMs: 0, endMs: 2000, description: '边说边抬眼', basis: '动作可与对白并行' },
  { kind: 'reaction' as const, startMs: 3000, endMs: 4000, description: '听者回应', basis: '对白结束后的顺序反应' },
] }
const shot: ProductionJob = { id: 'shot-01', kind: 'storyboard', title: '分镜 01', nodeId: 'shot-node', status: 'completed', dependsOn: [], durationMs: 4000, order: 1, timing }

test('shot duration uses a single explicit field, not dialogue or source ranges', () => {
  assert.equal(storyboardDuration('## 分镜\n- **时长**：4 秒\n对白：再等5秒。'), 4000)
  assert.equal(storyboardDuration('时长: 1.125 s'), 1125)
  for (const content of ['时长：四秒', '时长：4-6 秒', '生成时长：6 秒', '时长：4 秒\n时长：4 秒', '时长：4.0001 秒', '时长：0 秒']) assert.equal(storyboardDuration(content), undefined, content)
})

test('legacy normalization preserves narrative and rejects contradictory or ambiguous duration fields', () => {
  const normalized = '# 分镜 01\n时长：4 秒\n猫咪发现鱼。'
  assert.equal(normalizeStoryboardDuration('# 分镜 01\n时长4秒，猫咪发现鱼。', 4000), normalized)
  assert.equal(normalizeStoryboardDuration(normalized, 4000), normalized)
  assert.equal(normalizeStoryboardDuration('猫咪发现鱼。', 4000), '时长：4 秒\n猫咪发现鱼。')
  assert.equal(normalizeStoryboardDuration('- **镜头时长**：1.001 秒\n对白：再等五秒。', 1001), '时长：1.001 秒\n对白：再等五秒。')
  assert.equal(normalizeStoryboardDuration('时长4秒，猫咪说：“时长不等于内容。”', 4000), '时长：4 秒\n猫咪说：“时长不等于内容。”')
  for (const content of ['时长5秒，猫咪发现鱼。', '时长：4-6 秒', '时长四秒', '时长：4 秒\n镜长：4 秒', '时长：4.0001 秒', '时长：约4秒']) assert.equal(normalizeStoryboardDuration(content, 4000), undefined, content)
})

test('parallel actions do not double-count duration, but sequential overrun blocks a shot', () => {
  assert.deepEqual(shotTimingIssues(shot, '时长：4 秒', false), [])
  const overloaded = { ...shot, timing: { events: [...timing.events, { kind: 'pause' as const, startMs: 4000, endMs: 5000, description: '反应后的停顿', basis: '顺序发生，不能与对白并行' }] } }
  assert.equal(shotTimingIssues(overloaded, '时长：4 秒', false)[0]!.code, 'production_shot_overloaded')
  for (const invalid of [null, {}, { events: [] }, { events: [{ ...timing.events[0], startMs: -1 }] }, { events: [{ ...timing.events[0], endMs: Infinity }] }, { events: [{ ...timing.events[0], basis: '' }] }, { events: [{ ...timing.events[0], endMs: 0 }] }]) assert.equal(validTimingBudget(invalid), false)
})

test('longer shot budgets require planned performance, not unallocated head, middle or tail padding', () => {
  const event = timing.events[0]!
  for (const [events, gap] of [
    [[{ ...event, startMs: 1000, endMs: 6000 }], '0–1000ms'],
    [[{ ...event, endMs: 2000 }, { ...event, startMs: 3000, endMs: 6000 }], '2000–3000ms'],
    [[{ ...event, endMs: 5000 }], '5000–6000ms'],
  ] as const) {
    const issues = shotTimingIssues({ ...shot, durationMs: 6000, timing: { events: [...events] } }, '时长：6 秒', false)
    assert.equal(issues.length, 1)
    assert.equal(issues[0]!.code, 'production_shot_unbudgeted_time')
    assert.equal(issues[0]!.expectedMs, 6000)
    assert.equal(issues[0]!.actualMs, 5000)
    assert.ok(issues[0]!.message.includes(gap))
  }
  const extended = { ...shot, durationMs: 6000, timing: { events: [
    { kind: 'action' as const, startMs: 0, endMs: 1000, description: '说话前抬眼看向对方', basis: '原动作起势，需要先确认对方位置' },
    { ...event, startMs: 1000, endMs: 4000 },
    { kind: 'reaction' as const, startMs: 4000, endMs: 6000, description: '对方听完后眼神回应并自然落定', basis: '完整对白后的已有情绪反应，不增加剧情或静止填充' },
  ] } }
  assert.deepEqual(shotTimingIssues(extended, '时长：6 秒', false), [])
})

test('coverage uses the interval union even for unsorted, nested or parallel events', () => {
  const event = timing.events[0]!
  const overlapping = { ...shot, timing: { events: [
    { ...event, startMs: 3000, endMs: 4000 },
    { ...event, startMs: 0, endMs: 3500 },
    { ...event, startMs: 1000, endMs: 2000 },
  ] } }
  const before = structuredClone(overlapping)
  assert.deepEqual(shotTimingIssues(overlapping, '时长：4 秒', false), [])
  assert.deepEqual(overlapping, before)
  const falseTotal = { ...shot, timing: { events: [event, { ...event, endMs: 1000 }] } }
  const issue = shotTimingIssues(falseTotal, '时长：4 秒', false)[0]!
  assert.equal(issue.code, 'production_shot_unbudgeted_time')
  assert.equal(issue.actualMs, 3000, '并行时长相加等于镜长也不能掩盖镜尾空档')
})

test('timing review is tied to the exact body, timeline and registered duration', () => {
  const content = '时长：4 秒\n你好。'
  const reviewed = { ...shot, timingReview: { content, timing, durationMs: 4000, passed: true, notes: '逐句复核语气、动作并行关系与末尾反应。' } }
  assert.deepEqual(shotTimingIssues(reviewed, content), [])
  assert.equal(shotTimingIssues(reviewed, `${content}\n增加台词`)[0]!.code, 'production_timing_review_required')
  assert.ok(shotTimingIssues({ ...reviewed, timing: { events: [{ ...timing.events[0]!, endMs: 3500 }] } }, content).some(issue => issue.code === 'production_timing_review_required'))
  assert.equal(shotTimingIssues({ ...reviewed, timingReview: { ...reviewed.timingReview, passed: false } }, content)[0]!.code, 'production_timing_review_failed')
})

test('production persistence validates timing data but can still read old drafts without inventing targets', () => {
  const production: CanvasProduction = { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'storyboard', sealed: true, targetDurationMs: 4000, jobs: [{ id: 'script', nodeId: 'script', kind: 'script', title: '来源剧本', status: 'completed', dependsOn: [], inputContent: '剧本来源' }, shot] }
  assert.deepEqual(parseProduction(production), production)
  assert.deepEqual(productionDurationIssues(production), [])
  assert.equal(productionDurationIssues({ ...production, targetDurationMs: 5000 })[0]!.actualMs, 4000)
  const legacy = { ...production, targetDurationMs: undefined }
  assert.deepEqual(parseProduction(legacy), legacy)
  assert.equal(productionDurationIssues(legacy)[0]!.code, 'production_target_duration_required')
  for (const targetDurationMs of [0, -1, NaN, Infinity, 1.5, 86400001]) assert.throws(() => parseProduction({ ...production, targetDurationMs }), /invalid_canvas_production/)
  assert.throws(() => parseProduction({ ...production, jobs: [{ ...shot, timing: { events: [] } }] }), /invalid_canvas_production/)
})
