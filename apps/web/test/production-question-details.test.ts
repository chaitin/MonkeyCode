/**
 * [INPUT]: 桌面问答卡、中阿词表、分镜模板、历史问题和选项。
 * [OUTPUT]: 验证仅翻译完整匹配的内置问题，核对通用选项原文提交和历史制作确认的只读状态。
 * [POS]: 桌面制作问答交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createInteractions } from '../src/features/sessions/interactions.ts'
import { storyboardQuestion } from '@monkeyai/protocol'
import type { SessionView } from '../src/features/sessions/types'

before(async () => { await initTestI18n('zh-CN') })

test('only a unique unchanged storyboard template receives a localized presentation', async t => {
  const i18n = await initTestI18n('ar')
  t.after(async () => { await initTestI18n('zh-CN') })
  const loader = createSourceLoader({})
  const { storyboardQuestionDisplay } = loader.load(loader.source('features/design-canvas/production-question-view.ts'))
  const subject = 'لوحة Kyoto · α'
  const q = storyboardQuestion(subject, { kind: 'script_review' })
  const node = (question: typeof q) => ({
    id: 'root', type: 'text', title: subject, production: { kind: 'storyboard', confirmation: { kind: 'script_review', questions: [question] } },
  })
  const project = (question: typeof q, nodes = [node(question)]) => storyboardQuestionDisplay({ nodes }, question, i18n.t)
  const shown = project(q)
  assert.equal(shown.subject, subject)
  assert.equal(shown.options[0].label, i18n.t('whiteboard.decision.accept'))
  assert.notEqual(shown.options[0].label, q.options[0]!.label)
  assert.equal(project(q, []), undefined)
  assert.equal(project(q, [node(q), { ...node(q), id: 'another' }]), undefined)
  for (const altered of [
    { ...q, question: q.question + ' Please check the numbers.' },
    { ...q, options: [...q.options].reverse() },
    { ...q, options: q.options.map((o, i) => i === 0 ? { ...o, description: 'Proceed to generate images.' } : o) },
  ]) assert.equal(project(altered), undefined)
})

test('question cards separate headings, preserve line breaks and show only meaningful option descriptions', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const loader = createSourceLoader({ '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const questions = [
    { header: '本段起始方式', question: '「片段一」\n如何开始？\n生成前还会单独确认。', multiSelect: false, options: [{ label: '生成新首帧', description: '先看开场图片，再生成视频。' }, { label: '暂不决定', description: '' }] },
    { header: '输出', question: '需要哪些输出？', multiSelect: true, options: [{ label: '视频', description: '   ' }, { label: '图片', description: '' }] },
  ]
  let submitted: unknown
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await React.act(async () => mount.render(React.createElement(QuestionCard, { ask: { requestId: 'readable', questions, resolve() {} }, onSubmit: (answers: unknown) => { submitted = answers }, onSkip() {} })))
  const body = [...container.querySelectorAll('p')].find(node => node.textContent === '如何开始？\n生成前还会单独确认。')!
  assert.equal([...container.querySelectorAll('p')].some(node => node.textContent === '本段起始方式 · 片段一'), true, '独立成行的对象名并入说明，不与主问题抢层级')
  assert.ok(body.classList.contains('whitespace-pre-wrap'), '题干的换行不能被浏览器合并成一团')
  assert.ok(body.classList.contains('break-words'), '窄栏允许长题干换行')
  assert.ok(body.parentElement!.classList.contains('flex-col'), '标题和题干不能挤在同一行')
  const labels = [...container.querySelectorAll('label')]
  assert.ok(labels.every(label => label.classList.contains('question-option') && !label.classList.contains('border')), '选项使用整行点击区域，不再逐行套边框')
  assert.equal(container.querySelectorAll('label .text-muted-foreground').length, 1, '空白说明不占行，只展示真正有用的差异说明')
  assert.equal(container.querySelector('[role="checkbox"]'), null, '一次只展示当前问题')
  await React.act(async () => (container.querySelectorAll('[role="radio"]')[0] as HTMLButtonElement).click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="下一题"]')!.click())
  await React.act(async () => (container.querySelectorAll('[role="checkbox"]')[0] as HTMLButtonElement).click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认选择')!
  await React.act(async () => submit.click())
  assert.deepEqual(submitted, questions.map((question, i) => ({ header: question.header, question: question.question, selected: [question.options[0]!.label] })), '展示优化不能改写可信回答')
})

test('video ratio question renders every model option and submits a choice beyond the fourth unchanged', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const loader = createSourceLoader({ '@/entities/tool-call/ToolDetails': { ToolDetails: () => null }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx'))
  const ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive', '5:4']
  const question = { header: '画面比例', question: '视频采用哪种画面比例？', multiSelect: false, options: ratios.map(label => ({ label, description: '' })) }
  let submitted: unknown
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container)
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await React.act(async () => mount.render(React.createElement(QuestionCard, { ask: { requestId: 'video-ratios', questions: [question], resolve() {} }, onSubmit: (answers: unknown) => { submitted = answers }, onSkip() {} })))
  const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  assert.deepEqual(radios.slice(0, ratios.length).map(radio => radio.closest('label')!.textContent!.trim()), ratios)
  assert.equal(radios.length, ratios.length, '只展示真实选项，输入框不再伪装成选项')
  assert.ok(container.querySelector('textarea.question-custom'), '自定义输入始终可用')
  await React.act(async () => radios[5]!.click())
  const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '确认选择')!
  await React.act(async () => submit.click())
  assert.deepEqual(submitted, [{ header: question.header, question: question.question, selected: ['9:16'] }])
})

async function setup(t: { after(fn: () => Promise<void>): void }, kind: 'image_review' | 'payment' = 'image_review') {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const questions = [{ header: kind === 'image_review' ? '角色图确认' : '生成内容', question: '确认当前具体素材？', multiSelect: false, options: [{ label: '确认采用并继续', description: '明确确认' }, { label: '需要修改', description: '保留原图' }] }]
  const image: any = { id: 'image', type: 'image', title: '阿橘角色图', source: 'assets/images/actual-role.png', x: 0, y: 0, width: 225, height: 400, zIndex: 0 }
  const root: any = { id: 'root', type: 'text', production: { confirmation: { id: 'q', kind, questions, jobIds: ['character'] }, jobs: [{ id: 'character', nodeId: 'image', title: '阿橘角色图', media: { kind: 'image', model: 'image-model', prompt: '四肢连接正常，保持角色身份', parameters: { aspect_ratio: '9:16', quality: '2K', count: 1 } } }] } }
  const state: any = { documents: { s: { nodes: [root, image] } } }, paths: string[] = [], readiness: boolean[] = []
  const loader = createSourceLoader({ '@/entities/design-canvas/store': { useDesignCanvas: (select: (value: any) => any) => select(state) }, './MediaProjectVisuals': { useWorkspaceMediaUrl: (_session: string, path: string) => { paths.push(path); return `http://localhost.test/${path}` } } })
  const { ProductionQuestionDetails } = loader.load(loader.source('features/design-canvas/ProductionQuestionDetails.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const mount = createRoot(container), onReviewReady = (ready: boolean) => readiness.push(ready)
  const render = async () => { await React.act(async () => mount.render(React.createElement(ProductionQuestionDetails, { sessionId: 's', designPath: '.monkeyai/design/canvas', questions, onReviewReady }))) }
  t.after(async () => { await React.act(async () => mount.unmount()); container.remove(); dom.close() })
  await render()
  return { container, root, image, render, paths, readiness }
}

for (const kind of ['image_review', 'payment'] as const) test(`retired ${kind} details cannot approve, preview, or unlock generation`, async t => {
  const f = await setup(t, kind)
  assert.match(f.container.querySelector('[role="alert"]')!.textContent!, /旧媒体编排确认已停用/)
  assert.equal(f.container.querySelector('img, video, button'), null)
  assert.deepEqual(f.paths, [])
  assert.ok(f.readiness.length > 0)
  assert.ok(f.readiness.every(ready => !ready))
})
