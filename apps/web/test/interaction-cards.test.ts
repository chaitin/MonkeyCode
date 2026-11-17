/**
 * [INPUT]: 依赖真实交互卡片、React 和隔离 DOM。
 * [OUTPUT]: 验证逐题问答导航与答案保留、输入法结束后 500ms 一次性回车保护、纯输入和多行输入、完整提交、等待与失败重试、确认失效保护，以及审批和 Logo 选项回传。
 * [POS]: 交互正文加载的界面回归；网络和仲裁分别由对应测试验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { PermissionAsk, QuestionAsk } from '../src/features/sessions/types'
import type { QuestionCardProps } from '../src/shared/ui/QuestionCard'

test('Logo candidate questions show every design and submit a dedicated reroll without requiring custom input', async t => {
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
    assert.equal(radios.length, count + 1, 'only actual designs and the dedicated reroll are choice rows')
    assert.ok(radios.slice(0, count + 1).every((radio, i) => radio.closest('label')!.textContent!.includes(question.options[i]!.label)))
    await act(async () => radios[count]!.click())
    assert.equal(container.querySelector<HTMLTextAreaElement>('textarea.question-custom')!.value, '', 'reroll never requires filling a custom answer')
    const submit = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'question.submit')!
    await act(async () => submit.click())
    assert.deepEqual(submitted, [{ header: question.header, question: question.question, selected: ['换一批'] }])
  })
})

test('approval offers single-use decisions and hides ambiguous always-allow rules', async t => {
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
  assert.deepEqual(buttons.map(button => button.textContent), ['session.allow', 'session.reject'])
  for (const button of buttons) {
    for (const token of ['h-9', 'min-w-20', 'rounded-[8px]', 'px-4']) assert.ok(button.classList.contains(token), token)
    await act(async () => button.click())
  }
  assert.ok(buttons[0]!.classList.contains('bg-primary'))
  assert.ok(buttons.slice(1).every(button => button.classList.contains('border-border') && !button.classList.contains('bg-primary')))
  assert.deepEqual(answers, ['once', 'deny'])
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

test('approval uses the supplied purpose, keeps details folded, and waits for its answer receipt', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'), '@hugeicons/react': await import('@hugeicons/react'), '@/entities/tool-call/ToolDetails': { ToolDetails: () => createElement('pre', {}, '原始命令') } })
  const { PermissionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx')) as typeof import('../src/features/sessions/InteractionCards')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); container.remove(); dom.close() })
  let finish!: () => void, fail!: (error: Error) => void
  const answers: string[] = []
  const ask: PermissionAsk = { id: 'p', toolCall: { toolCallId: 'tool', name: 'Bash', rawInput: { command: 'cd /work && python3 -m http.server', description: '启动本地静态服务器' } }, options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Reject' }], resolve() {} }
  await act(async () => root.render(createElement(PermissionCard, { ask, cwd: '/work', onAnswer: id => { answers.push(id); return new Promise<void>((resolve, reject) => { finish = resolve; fail = reject }) } })))
  assert.equal(container.querySelector('[data-permission-purpose]')!.textContent, '启动本地静态服务器')
  assert.equal(container.querySelector('details')!.open, false)
  const allow = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'session.allow')!
  await act(async () => { allow.click(); allow.click() })
  assert.deepEqual(answers, ['once'])
  assert.ok([...container.querySelectorAll<HTMLButtonElement>('button')].every(button => button.disabled))
  assert.equal(container.querySelector('[role=status]')!.textContent, 'session.permissionSubmitting')
  await act(async () => fail(new Error('Approval failed')))
  assert.match(container.querySelector('[role=alert]')!.textContent!, /Approval failed/)
  assert.equal(allow.disabled, false)
  await act(async () => allow.click())
  await act(async () => finish())
  assert.deepEqual(answers, ['once', 'once'])
  assert.equal(container.querySelector('[role=alert]'), null)
})

test('unknown tools do not turn an arbitrary description argument into an approval purpose', async t => {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'), '@hugeicons/react': await import('@hugeicons/react'), '@/entities/tool-call/ToolDetails': { ToolDetails: () => null } })
  const { PermissionCard } = loader.load(loader.source('features/sessions/InteractionCards.tsx')) as typeof import('../src/features/sessions/InteractionCards')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); container.remove(); dom.close() })
  await act(async () => root.render(createElement(PermissionCard, { ask: { id: 'p', toolCall: { toolCallId: 'tool', name: 'custom_tool', rawInput: { description: 'This is a document field, not the operation' } }, options: [], resolve() {} }, cwd: '/work', onAnswer() {} })))
  assert.equal(container.querySelector('[data-permission-purpose]')!.textContent, 'custom_tool')
})

async function questionHarness(t: { after(fn: () => Promise<void>): void }, props: Omit<QuestionCardProps, 'ask'> & { questions: QuestionAsk['questions'] }) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends window.MouseEvent { pointerType = 'mouse'; pointerId = 1; isPrimary = true } })
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { QuestionCard } = loader.load(loader.source('shared/ui/QuestionCard.tsx')) as typeof import('../src/shared/ui/QuestionCard')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); container.remove(); dom.close() })
  const { questions, ...callbacks } = props
  await act(async () => root.render(createElement(QuestionCard, { ...callbacks, ask: { requestId: 'steps', questions, resolve() {} } })))
  const click = async (selector: string) => {
    const button = container.querySelector<HTMLButtonElement>(selector)
    assert.ok(button, selector)
    await act(async () => button.click())
  }
  const input = async (value: string) => {
    const element = container.querySelector<HTMLTextAreaElement>('textarea.question-custom')!
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value)
    await act(async () => element.dispatchEvent(new window.Event('input', { bubbles: true })))
    return element
  }
  const compose = async (type: 'compositionstart' | 'compositionend') => {
    const element = container.querySelector<HTMLTextAreaElement>('textarea.question-custom')!
    await act(async () => element.dispatchEvent(new window.CompositionEvent(type, { bubbles: true })))
  }
  const keydown = async (init: KeyboardEventInit = {}) => {
    const element = container.querySelector<HTMLTextAreaElement>('textarea.question-custom')!
    const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
    await act(async () => element.dispatchEvent(event))
    return event
  }
  return { container, click, input, compose, keydown }
}

test('question steps gate navigation and preserve single, multi and custom answers when going back', async t => {
  const questions = [
    { header: '用途', question: '「花豹」\n用在什么场合？', multiSelect: false, options: [{ label: '课堂', description: '面向学生' }, { label: '公众分享', description: '' }] },
    { header: '内容', question: '包括哪些内容？', multiSelect: true, options: [{ label: '栖息地', description: '' }, { label: '保护行动', description: '' }] },
    { header: '时长', question: '还想补充什么？', multiSelect: false, options: [{ label: '无', description: '' }] },
  ]
  let submitted: unknown, skips = 0
  const { container, click, input } = await questionHarness(t, { questions, onSubmit: answers => { submitted = answers }, onSkip: () => { skips++ } })
  const next = () => container.querySelector<HTMLButtonElement>('[aria-label="question.next"]')!
  assert.equal(next().disabled, true)
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="question.previous"]')!.disabled, true)
  assert.equal(container.querySelectorAll('.question-step').length, 1)
  await click('[role="radio"]')
  await click('[aria-label="question.next"]')
  assert.equal(document.activeElement, container.querySelector('.question-title'), '切题后键盘焦点移至新题干')
  assert.equal(container.querySelector('[role="radiogroup"]'), null)
  await click('[role="checkbox"]')
  await click('[role="checkbox"]')
  assert.equal(next().disabled, true)
  const checkboxes = container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')
  await act(async () => { checkboxes[0]!.click(); checkboxes[1]!.click() })
  await input('   ')
  assert.equal(next().disabled, true, '输入空白回答时不能继续')
  await input('  迁徙路线  ')
  await click('[aria-label="question.previous"]')
  assert.equal(container.querySelector('[role="radio"]')!.getAttribute('aria-checked'), 'true')
  await click('[aria-label="question.next"]')
  assert.equal(container.querySelectorAll('[role="checkbox"][aria-checked="true"]').length, 2)
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea.question-custom')!.value, '  迁徙路线  ')
  await click('[aria-label="question.next"]')
  assert.equal(submitted, undefined, '切题不会提前提交')
  await click('[role="radio"]')
  await click('.question-submit')
  assert.deepEqual(submitted, [
    { header: questions[0]!.header, question: questions[0]!.question, selected: ['课堂'] },
    { header: '内容', question: '包括哪些内容？', selected: ['栖息地', '保护行动', '迁徙路线'], custom: true },
    { header: '时长', question: '还想补充什么？', selected: ['无'] },
  ])
  await click('.question-skip')
  assert.equal(skips, 1)
})

test('question custom input ignores composing Enter, advances without submitting and keeps the original answer', async t => {
  let submitted: unknown
  const questions = [0, 1].map(i => ({ header: String(i), question: `问题 ${i}`, multiSelect: false, options: [{ label: '默认', description: '' }] }))
  const { container, click, input } = await questionHarness(t, { questions, onSubmit: answers => { submitted = answers }, onSkip() {} })
  const element = await input('   ')
  assert.equal(container.querySelector<HTMLButtonElement>('.question-submit')!.disabled, true)
  await input(' 自定义 ')
  await act(async () => element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  assert.equal(container.querySelector('.question-counter')!.textContent, '1/2')
  await act(async () => element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  assert.equal(container.querySelector('.question-counter')!.textContent, '2/2')
  assert.equal(submitted, undefined)
  await click('[role="radio"]')
  await click('.question-submit')
  assert.deepEqual(submitted, [
    { header: '0', question: '问题 0', selected: ['自定义'], custom: true },
    { header: '1', question: '问题 1', selected: ['默认'] },
  ])
})

test('question input blocks composing Enter and only the first Enter within 500ms of composition end', async t => {
  for (const delay of [0, 100, 499]) await t.test(`${delay}ms after composition end`, async t => {
    let now = 1000, submitted: unknown
    t.mock.method(Date, 'now', () => now)
    const questions = [0, 1].map(i => ({ header: String(i), question: `问题 ${i}`, multiSelect: false, options: [] }))
    const { container, input, compose, keydown } = await questionHarness(t, { questions, onSubmit: answers => { submitted = answers }, onSkip() {} })
    await input(' 第一题 ')
    await compose('compositionstart')
    now += 800
    await keydown()
    assert.equal(container.querySelector('.question-counter')!.textContent, '1/2', '组合期间即使键盘事件不带输入法标记也不能切题')
    await compose('compositionend')
    now += delay
    assert.equal((await keydown({ shiftKey: true })).defaultPrevented, false, 'Shift+Enter 保留换行且不消耗保护')
    assert.equal((await keydown()).defaultPrevented, true)
    assert.equal(container.querySelector('.question-counter')!.textContent, '1/2')
    assert.equal(submitted, undefined)
    await keydown()
    assert.equal(container.querySelector('.question-counter')!.textContent, '2/2', '同一窗口内再次回车立即继续')

    await input(' 第二题\n补充说明 ')
    await compose('compositionstart')
    await keydown()
    assert.equal(submitted, undefined, '组合期间不能提交最后一题')
    await compose('compositionend')
    now += delay
    assert.equal((await keydown()).defaultPrevented, true)
    assert.equal(submitted, undefined, '最后一题同样只拦第一次回车')
    await keydown()
    assert.deepEqual(submitted, [
      { header: '0', question: '问题 0', selected: ['第一题'], custom: true },
      { header: '1', question: '问题 1', selected: ['第二题\n补充说明'], custom: true },
    ])
  })
})

test('question input accepts the first Enter once the composition protection window expires', async t => {
  for (const delay of [500, 750]) await t.test(`${delay}ms after composition end`, async t => {
    let now = 1000, submissions = 0
    t.mock.method(Date, 'now', () => now)
    const { input, compose, keydown } = await questionHarness(t, {
      questions: [{ header: 'Q', question: '补充说明', multiSelect: false, options: [] }],
      onSubmit: () => { submissions++ }, onSkip() {},
    })
    await input('完整回答')
    await compose('compositionstart')
    await compose('compositionend')
    now += delay
    await keydown()
    assert.equal(submissions, 1)
  })
})

test('question option and next buttons bypass composition protection without leaking it into the next question', async t => {
  for (const phase of ['composing', 'ended']) await t.test(phase, async t => {
    t.mock.method(Date, 'now', () => 1000)
    let submitted: unknown
    const questions = [0, 1].map(i => ({ header: String(i), question: `问题 ${i}`, multiSelect: false, options: [{ label: '默认', description: '' }] }))
    const { container, click, input, compose, keydown } = await questionHarness(t, { questions, onSubmit: answers => { submitted = answers }, onSkip() {} })
    await input('草稿')
    await compose('compositionstart')
    if (phase === 'ended') await compose('compositionend')
    await click('[role="radio"]')
    assert.equal(container.querySelector('[role="radio"]')!.getAttribute('aria-checked'), 'true')
    await click('[aria-label="question.next"]')
    assert.equal(container.querySelector('.question-counter')!.textContent, '2/2')
    await input('第二题')
    await keydown()
    assert.deepEqual(submitted, [
      { header: '0', question: '问题 0', selected: ['默认'] },
      { header: '1', question: '问题 1', selected: ['第二题'], custom: true },
    ], '上一题的组合状态和保护窗口不会误拦新题的正常回车')
  })
})

test('question skip and submit buttons bypass composition protection', async t => {
  t.mock.method(Date, 'now', () => 1000)
  let skips = 0, submitted: unknown
  const { click, input, compose } = await questionHarness(t, {
    questions: [{ header: 'Q', question: '补充说明', multiSelect: false, options: [] }],
    onSubmit: answers => { submitted = answers }, onSkip: () => { skips++ },
  })
  await input('完整回答')
  await compose('compositionstart')
  await click('.question-skip')
  assert.equal(skips, 1)
  await compose('compositionend')
  await click('.question-submit')
  assert.deepEqual(submitted, [{ header: 'Q', question: '补充说明', selected: ['完整回答'], custom: true }])
})

test('free-text-only questions show an input immediately and preserve mixed question drafts and multiline answers', async t => {
  const questions = [
    { header: '网址', question: '请输入网址', multiSelect: false, options: [] },
    { header: '范围', question: '选择范围', multiSelect: false, options: [{ label: '全部', description: '' }, { label: '部分', description: '' }] },
    { header: '说明', question: '请补充说明', multiSelect: false, options: [] },
  ]
  let submitted: unknown
  const { container, click, input } = await questionHarness(t, { questions, onSubmit: answers => { submitted = answers }, onSkip() {} })
  assert.equal(container.querySelector('[role="radiogroup"], [role="checkbox"]'), null)
  assert.equal(document.activeElement, container.querySelector('textarea'))
  const next = () => container.querySelector<HTMLButtonElement>('[aria-label="question.next"]')!
  await input('   ')
  assert.equal(next().disabled, true)
  await input('  https://example.com  ')
  await click('[aria-label="question.next"]')
  await click('[role="radio"]')
  await input('自定义范围')
  assert.equal(container.querySelectorAll('[role="radio"][aria-checked="true"]').length, 0, '单选的直接输入替换选项，不偷偷提交旧选项')
  await input('')
  assert.equal(next().disabled, true)
  await click('[role="radio"]')
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea')!.value, '')
  await click('[aria-label="question.previous"]')
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea')!.value, '  https://example.com  ')
  await click('[aria-label="question.next"]')
  assert.equal(container.querySelector('[role="radio"]')!.getAttribute('aria-checked'), 'true')
  await click('[aria-label="question.next"]')
  assert.equal(document.activeElement, container.querySelector('textarea'))
  const element = await input(' 第一行\n第二行 ')
  for (const init of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
    await act(async () => element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })))
    assert.equal(submitted, undefined)
  }
  await act(async () => element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  assert.deepEqual(submitted, [
    { header: '网址', question: '请输入网址', selected: ['https://example.com'], custom: true },
    { header: '范围', question: '选择范围', selected: ['全部'] },
    { header: '说明', question: '请补充说明', selected: ['第一行\n第二行'], custom: true },
  ])
})

test('question submission locks every control and retries a failed save with the same choices', async t => {
  let reject!: (error: Error) => void
  const answers: unknown[] = []
  const { container, click } = await questionHarness(t, {
    questions: [{ header: 'Q', question: '继续？', multiSelect: false, options: [{ label: '继续', description: '' }] }],
    onSubmit: response => { answers.push(response); return new Promise<void>((_, fail) => { reject = fail }) }, onSkip() {},
  })
  await click('[role="radio"]')
  const submit = container.querySelector<HTMLButtonElement>('.question-submit')!
  await act(async () => { submit.click(); submit.click() })
  assert.equal(answers.length, 1)
  assert.equal(container.querySelector('[data-interaction]')!.getAttribute('aria-busy'), 'true')
  assert.ok([...container.querySelectorAll('button, textarea, [role="radio"]')].every(control => control.matches(':disabled, [aria-disabled="true"], [data-disabled]')))
  await act(async () => reject(new Error('保存失败')))
  assert.equal(container.querySelector('[role="alert"]')!.textContent, '保存失败')
  assert.equal(submit.disabled, false)
  await click('.question-submit')
  assert.deepEqual(answers[1], answers[0])
  await act(async () => reject(Object.assign(new Error('确认已失效'), { code: 'production_confirmation_changed' })))
  assert.equal(submit.disabled, true)
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea')!.disabled, true)
  assert.ok([...container.querySelectorAll('[role="radio"]')].every(radio => radio.matches(':disabled, [aria-disabled="true"], [data-disabled]')))
})

test('question option renderers receive the active index and review readiness still blocks approval', async t => {
  const { useEffect } = await import('react')
  function Review({ ready }: { ready: (value: boolean) => void }) {
    useEffect(() => ready(false), [ready])
    return createElement('p', { 'data-review': true }, '需要先阅读')
  }
  const questions = [
    { header: '说明', question: '选择范围', multiSelect: false, options: [{ label: '全部', description: '' }] },
    { header: '剧本采用', question: '采用剧本？', multiSelect: false, options: [{ label: '采用', description: '' }] },
  ]
  const seen: number[] = []
  const { container, click } = await questionHarness(t, {
    questions, onSubmit() {}, onSkip() {},
    renderQuestionDetails: ready => createElement(Review, { ready }),
    renderOptions: ({ questionIndex, options, selected, onSelect, disabled }) => {
      seen.push(questionIndex)
      return createElement('button', { 'data-custom-option': true, disabled, onClick: () => onSelect(options[0]!.value), 'aria-pressed': selected.includes(options[0]!.value) }, options[0]!.label)
    },
  })
  await click('[data-custom-option]')
  await click('[aria-label="question.next"]')
  await click('[data-custom-option]')
  assert.equal(container.querySelector<HTMLButtonElement>('.question-submit')!.disabled, true)
  assert.equal(container.querySelectorAll('[data-review]').length, 1)
  assert.ok(seen.includes(0) && seen.includes(1))
  await click('[aria-label="question.previous"]')
  assert.equal(container.querySelector('[data-custom-option]')!.getAttribute('aria-pressed'), 'true')
})
