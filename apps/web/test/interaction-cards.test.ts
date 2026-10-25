/**
 * [INPUT]: 依赖真实交互卡片、React 和隔离 DOM。
 * [OUTPUT]: 验证审批按钮尺寸与主次层级、选项回传、加载时不可回答、错误可重试、正文就绪入口及 Logo 四/六案的独立换批选项。
 * [POS]: 交互正文加载的界面回归；网络和仲裁分别由对应测试验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { PermissionAsk, QuestionAsk } from '../src/features/sessions/types'

test('Logo candidate questions show every design and submit a dedicated reroll without custom input', async t => {
  for (const count of [4, 6]) await t.test(`${count} candidates plus reroll`, async t => {
    const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
    Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
    const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'), '@hugeicons/react': await import('@hugeicons/react') })
    const { QuestionCard } = loader.load(loader.source('shared/ui/QuestionCard.tsx')) as typeof import('../src/shared/ui/QuestionCard')
    const container = document.createElement('div'); document.body.append(container)
    const root = createRoot(container)
    t.after(async () => { await act(async () => root.unmount()); container.remove(); dom.close() })
    const question = {
      header: '选案', question: '选择一个方案继续，还是换一批？', multiSelect: false,
      options: [
        ...Array.from({ length: count }, (_, i) => ({ label: `${String.fromCharCode(65 + i)} 方案`, description: '已展示的真实概念图' })),
        { label: '换一批', description: '保留当前概念板，再探索新方向' },
      ],
    }
    let submitted: unknown
    await act(async () => root.render(createElement(QuestionCard, { ask: { requestId: 'logo-selection', questions: [question], resolve() {} }, onSubmit: answers => { submitted = answers }, onSkip() {} })))
    const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    assert.equal(radios.length, count + 2, 'all designs plus reroll are distinct from the built-in Other option')
    assert.ok(radios.slice(0, count + 1).every((radio, i) => radio.closest('label')!.textContent!.includes(question.options[i]!.label)))
    await act(async () => radios[count]!.click())
    assert.equal(container.querySelector('input[type="text"]'), null, 'reroll never requires filling Other')
    const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
    await act(async () => submit.click())
    assert.deepEqual(submitted, [{ header: question.header, question: question.question, selected: ['换一批'] }])
  })
})

test('approval actions share comfortable sizing, emphasize only allow once, and preserve option IDs', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'), '@hugeicons/react': await import('@hugeicons/react'), '@/entities/tool-call/ToolDetails': { ToolDetails: () => null } })
  const { PermissionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx')) as typeof import('../src/features/sessions/InteractionCards')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); container.remove(); dom.close() })
  const options: PermissionAsk['options'] = [
    { optionId: 'once', kind: 'allow_once', name: 'Allow' },
    { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
    { optionId: 'deny', kind: 'reject_once', name: 'Reject' },
  ]
  const answers: string[] = []
  await act(async () => root.render(createElement(PermissionCard, { ask: { id: 'p', toolCall: { toolCallId: 't' }, options, resolve() {} }, cwd: '', onAnswer: id => { answers.push(id) } })))
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')]
  assert.deepEqual(buttons.map(button => button.textContent), ['session.allow', 'session.allowAlways', 'session.reject'])
  for (const button of buttons) {
    for (const token of ['h-9', 'min-w-20', 'rounded-[8px]', 'px-4']) assert.ok(button.classList.contains(token), token)
    await act(async () => button.click())
  }
  assert.ok(buttons[0]!.classList.contains('bg-primary'))
  assert.ok(buttons.slice(1).every(button => button.classList.contains('border-border') && !button.classList.contains('bg-primary')))
  assert.deepEqual(answers, ['once', 'always', 'deny'])
})

test('loading approval and question bodies expose no answer controls, and errors expose only retry', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'), '@hugeicons/react': await import('@hugeicons/react'), '@/entities/tool-call/ToolDetails': { ToolDetails: () => null } })
  const { PermissionCard, QuestionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx')) as typeof import('../src/features/sessions/InteractionCards')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  let retries = 0, answers = 0
  const permission: PermissionAsk = { id: 'p', toolCall: { toolCallId: 't' }, options: [], loading: true, resolve() {}, retry: () => { retries++ } }
  await act(async () => root.render(createElement(PermissionCard, { ask: permission, cwd: '', onAnswer: () => { answers++ } })))
  assert.ok(container.querySelector('[role=status]'))
  assert.equal(container.querySelectorAll('button').length, 0)
  await act(async () => root.render(createElement(PermissionCard, { ask: { ...permission, loading: false, error: 'interaction_read_failed' }, cwd: '', onAnswer: () => { answers++ } })))
  assert.equal(container.querySelectorAll('button').length, 1)
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
  assert.equal(retries, 1)
  const question: QuestionAsk = { requestId: 'q', questions: [], loading: true, resolve() {} }
  await act(async () => root.render(createElement(QuestionCard, { ask: question, onSubmit: () => { answers++ }, onSkip: () => { answers++ } })))
  assert.equal(container.querySelectorAll('button').length, 0)
  assert.equal(answers, 0)
  await act(async () => root.render(createElement(PermissionCard, { ask: { ...permission, loading: false, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }, cwd: '', onAnswer: () => { answers++ } })))
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
  assert.equal(answers, 1)
  await act(async () => root.render(createElement(QuestionCard, { ask: { ...question, loading: false, questions: [{ header: 'Q', question: 'Continue?', multiSelect: false, options: [{ label: 'Yes', description: '' }] }] }, onSubmit: () => { answers++ }, onSkip: () => { answers++ } })))
  const skip = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.skip')
  assert.ok(skip)
  await act(async () => skip.click())
  assert.equal(answers, 2)
})
