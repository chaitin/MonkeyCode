/**
 * [INPUT]: 使用现行和历史制作记录、十语词表与画布状态替身。
 * [OUTPUT]: 验证片长估算来源、时间区间、语言切换及旧流程停用。
 * [POS]: 桌面制作问答交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { productionPacingWarnings } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

async function setup(t: { after(fn: () => Promise<void>): void }, kind: 'duration' | 'advance') {
  const locale = await initTestI18n('zh-CN', 'ar', 'ja-JP', 'de-DE')
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const questions = [{ header: kind === 'duration' ? '目标片长' : '稿件确认', question: '是否采用当前建议？', multiSelect: false, options: [{ label: '10 秒', description: '内容驱动推荐' }, { label: '暂不确认', description: '保留内容' }] }]
  const root: any = { id: 'root', type: 'text', title: '猫咪', content: '猫走到碗前，观察豆子再伸爪，白猫回头。', production: { version: 2, id: 'operation', source: { nodeId: 'origin', content: 'source' }, revision: 0, kind: 'storyboard', sealed: true, targetDurationMs: 4000, confirmation: { id: 'question', kind, questions }, jobs: [{ inputContent: 'source', id: 'script', nodeId: 'script-node', kind: 'script', title: '剧本', status: 'completed', dependsOn: [] }, ...[1, 2, 3].map(order => ({ id: `shot-${order}`, nodeId: `shot-node-${order}`, title: `分镜${order}`, kind: 'storyboard', order, durationMs: 1000, status: 'pending', dependsOn: [] }))] } }
  root.production.durationRecommendation = { sourceNodeId: root.id, sourceContent: root.content, recommendedDurationMs: 10000, notes: '完整动作、观察反应与切点留白，不削减原剧情。', timing: { events: [{ kind: 'action', startMs: 0, endMs: 8000, description: '走近、观察、伸爪及白猫回头', basis: '文本估计：先走近再观察，最后反应，不能全部并行' }] } }
  const state: any = { documents: { s: { nodes: [root] } } }
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas: (selector: (value: any) => any) => selector(state) }, './MediaProjectVisuals': { useWorkspaceMediaUrl: () => null } })
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  const render = () => React.act(async () => mount.render(React.createElement(ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions })))
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  return { container, root, render, locale }
}

test('duration confirmation exposes recommended film length and the complete content timeline, not a fixed length preset', async t => {
  const f = await setup(t, 'duration')
  assert.match(f.container.textContent!, /来源暂估.*推荐整片 10 秒.*内容估时 8 秒/)
  assert.match(f.container.textContent!, /0–8 秒：走近、观察、伸爪及白猫回头/)
  assert.match(f.container.textContent!, /不能全部并行/)
  assert.match(f.container.textContent!, /不是实测/)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /当前目标不足以容纳完整内容/)
  const details = f.container.querySelector('details')!
  assert.equal(details.open, false, '详细预算默认折叠，不堆在确认问题下')
  assert.match(details.textContent!, /完整动作、观察反应与切点留白/)
  assert.match(details.textContent!, /不能全部并行/)
  const visible = f.container.cloneNode(true) as HTMLElement
  visible.querySelectorAll('details').forEach(node => node.remove())
  assert.doesNotMatch(visible.textContent!, /完整动作、观察反应|0–8|不能全部并行/)
  assert.equal(f.root.production.targetDurationMs, 4000, '展示建议不修改用户目标')
  details.open = true
  const summary = details.querySelector('summary')!
  summary.focus()
  for (const lang of ['ar', 'ja-JP', 'de-DE']) {
    await React.act(async () => { await f.locale.changeLanguage(lang) })
    assert.equal(document.activeElement, summary)
    assert.equal(details.open, true)
    assert.equal(summary.textContent, f.locale.t('whiteboard.review.details'))
    assert.ok(details.textContent!.includes(f.locale.t('whiteboard.review.timeRange', { start: 0, end: 8 })))
    assert.ok(details.textContent!.includes(f.root.production.durationRecommendation.notes))
    assert.equal(details.querySelector('li bdi')?.textContent, f.root.production.durationRecommendation.timing.events[0].description)
    assert.equal(f.root.production.targetDurationMs, 4000)
  }
  await React.act(async () => { await f.locale.changeLanguage('zh-CN') })
  f.root.content += '新增一段对白。'
  await f.render()
  assert.equal(f.container.querySelector('[data-production-duration-recommendation]'), null)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /重新评估/)
})

test('legacy advance confirmation stays hidden while fragmented-pacing warnings remain advisory', async t => {
  const f = await setup(t, 'advance')
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /旧媒体编排确认已停用/)
  assert.equal(f.container.querySelector('button'), null, '已移除的统一推进不能继续执行')
  const warnings = productionPacingWarnings(f.root.production).map(warning => warning.message).join('\n')
  assert.match(warnings, /连续3镜均短于3秒/)
  assert.match(warnings, /刻意|有意快剪/)
  assert.match(warnings, /不是镜长下限/)
  assert.equal(f.root.production.jobs.filter((job: any) => job.kind === 'storyboard').length, 3)
})

test('production instructions stay concise without dropping per-video consent or adding fixed model limits', () => {
  const loader = createSourceLoader({})
  const { productionPrompt } = loader.load(loader.source('features/design-canvas/production-workflow.ts'))
  {
    const prompt = productionPrompt({ id: 'root' })
    assert.ok(prompt.length < 4500, '制作提示不应重新堆叠重复规则')
    assert.match(prompt, /先读取真实画布及制作记录/)
    assert.match(prompt, /Workflow\(status\)/)
    assert.match(prompt, /使用 short-drama-(storyboard|video)-workflow/)
    assert.doesNotMatch(prompt, /任务4[–-]15秒|不合格不能进入视频/)
  }
})

test('storyboard entry leaves internal estimation and review to the native workflow', () => {
  const loader = createSourceLoader({})
  const { productionPrompt } = loader.load(loader.source('features/design-canvas/production-workflow.ts'))
  const prompt = productionPrompt({ id: 'root' })
  assert.match(prompt, /本次只生成到分镜为止，不进入视频制作/)
  assert.match(prompt, /用户已明确的不重复问/)
  assert.doesNotMatch(prompt, /recommended_duration_ms|targetDurationMs|review_timing/)
  assert.match(prompt, /通过 Skill\/Workflow 管理本次执行/)
})
