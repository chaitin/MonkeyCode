/**
 * [INPUT]: 依赖真实队列组件、草稿状态、DOM 与可控提交回调。
 * [OUTPUT]: 验证排队操作、手柄/键盘排序隔离正文、重连编辑占用、原文与设计偏好分行及统一附件条展示。
 * [POS]: 队列界面回归；宿主替身明确使用本机目标。
 * 在同一条消息上切换十语，验证未确认重发及上传数字、单位和保留原文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import type { i18n } from 'i18next'
import { useTranslation } from 'react-i18next'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import type { QueuedMessage, SessionQueueSnapshot, SessionQueueRequest } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import type { LocalSubmission } from '../src/features/sessions/types.ts'
import * as drafts from '../src/features/sessions/drafts.ts'

async function fixture(t: any, locale?: i18n) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const errors: unknown[] = []
  const calls: SessionQueueRequest[] = []
  const edits: QueuedMessage[] = []
  const loader = createSourceLoader({
    'react-i18next': locale ? { useTranslation: () => useTranslation(undefined, { i18n: locale }) } : fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/services/host': { host: { kind: 'web' }, windowTarget: () => undefined },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    // 缩略图组件替身：记下来源，真实读取在 image-preview 自己的测试里
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: ({ name, source, variant }: { name: string; source: { path: string; sessionId: string }; variant: string }) => createElement('span', { className: 'pending-image', 'data-path': source.path, 'data-session': source.sessionId, 'data-variant': variant }, name) },
  })
  const { PendingMessages } = loader.load(loader.source('features/sessions/PendingMessages.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let queue: SessionQueueSnapshot = { paused: false, messages: ['A', 'B', 'C'].map(text => ({ id: text.toLowerCase(), text, attachments: [] })) }
  let responder = async (_request: SessionQueueRequest) => {}
  let running = false
  let local: LocalSubmission | undefined
  const render = () => act(async () => root.render(createElement(PendingMessages, { sessionId: 's', queue, local, disabled: false, running, onEdit: (message: QueuedMessage) => edits.push(message), onAction: async (request: SessionQueueRequest) => { calls.push(request); await responder(request) } })))
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await render()
  const click = async (element: Element | null) => { assert.ok(element); await act(async () => { (element as HTMLElement).click() }) }
  return { container, calls, edits, errors, click, render, setLocal: async (value: LocalSubmission) => { local = value; await render() }, setQueue: async (value: SessionQueueSnapshot) => { queue = value; await render() }, setRunning: async (value: boolean) => { running = value; await render() }, respond: (fn: typeof responder) => { responder = fn }, rows: () => Array.from(container.querySelectorAll('.pending-item')) }
}

test('compact queue supports keyboard movement, native dragging, sending and collapsing', async t => {
  const f = await fixture(t)
  await act(async () => { f.rows()[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })) })
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'move', id: 'a', beforeId: 'c' })
  const transfer = { setData() {}, effectAllowed: '', dropEffect: '' }
  await act(async () => { f.rows()[2].querySelector('.pending-text')!.dispatchEvent(Object.assign(new window.Event('dragstart', { bubbles: true }), { dataTransfer: transfer })) })
  await act(async () => { f.rows()[0].dispatchEvent(Object.assign(new window.Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: transfer })) })
  assert.deepEqual(f.calls, [], '拖动选中的正文不触发队列排序')
  assert.equal(f.rows()[2].getAttribute('draggable'), 'false', '整行不抢走正文选区')
  const grip = f.rows()[2].querySelector('.pending-grip')!
  assert.equal(grip.getAttribute('draggable'), 'true', '已有手柄仍支持原生排序')
  await act(async () => { grip.dispatchEvent(Object.assign(new window.Event('dragstart', { bubbles: true }), { dataTransfer: transfer })) })
  await act(async () => { f.rows()[0].dispatchEvent(Object.assign(new window.Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: transfer })) })
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'move', id: 'c', beforeId: 'a' })
  await f.click(f.rows()[1].querySelector('[aria-label="session.queue.sendNow"]'))
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'sendNow', id: 'b' })
  await f.click(f.container.querySelector('.pending-title'))
  assert.equal(f.rows().length, 0)
  assert.equal(f.container.querySelector('.pending-title')?.getAttribute('aria-expanded'), 'false')
  await f.setQueue({ paused: true, messages: [] })
  assert.equal(f.container.querySelector('.pending-messages'), null, 'an empty paused queue has no header or resume controls')
  await f.setQueue({ paused: true, messages: [{ id: 'next', text: 'Still waiting', attachments: [] }] })
  assert.ok(f.container.querySelector('.pending-resume'), 'a queue with remaining messages still offers manual resume')
})

test('drag feedback follows row halves and moving to the start or end uses the marked position', async t => {
  const f = await fixture(t)
  f.rows().forEach((row, index) => { row.getBoundingClientRect = () => ({ top: index * 28, height: 28 }) as DOMRect })
  const transfer = { setData() {}, effectAllowed: '', dropEffect: '' }
  const drag = async (target: Element, type: string, clientY: number) => act(async () => {
    target.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }), { dataTransfer: transfer }))
  })
  const indicator = () => f.container.querySelector('.list-drop-indicator')
  await drag(f.rows()[0].querySelector('.pending-grip')!, 'dragstart', 10)
  assert.equal(f.rows()[0].getAttribute('data-dragging'), 'true')
  await drag(f.rows()[1], 'dragover', 30)
  assert.equal(indicator(), null, 'dropping before the next item would leave the order unchanged')
  await drag(f.rows()[1], 'dragover', 50)
  assert.equal(indicator()?.parentElement, f.rows()[2], 'the lower half inserts after the hovered row')
  assert.equal(indicator()?.getAttribute('data-placement'), 'before')
  assert.deepEqual(f.calls, [], 'hovering only shows feedback and never changes the queue')
  await drag(f.rows()[1], 'drop', 50)
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'move', id: 'a', beforeId: 'c' })
  assert.equal(indicator(), null)
  assert.equal(f.rows()[0].hasAttribute('data-dragging'), false)

  await drag(f.rows()[0].querySelector('.pending-grip')!, 'dragstart', 10)
  await drag(f.rows()[2], 'dragover', 80)
  assert.equal(indicator()?.parentElement, f.rows()[2])
  assert.equal(indicator()?.getAttribute('data-placement'), 'after')
  await drag(f.rows()[2], 'drop', 80)
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'move', id: 'a', beforeId: null })

  await drag(f.rows()[2].querySelector('.pending-grip')!, 'dragstart', 70)
  await drag(f.rows()[0], 'dragover', 4)
  assert.equal(indicator()?.parentElement, f.rows()[0])
  assert.equal(indicator()?.getAttribute('data-placement'), 'before')
  await drag(f.rows()[0], 'drop', 4)
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'move', id: 'c', beforeId: 'a' })
})

test('leaving or cancelling a drag clears its indicator, and a newly locked source cannot move', async t => {
  const f = await fixture(t)
  f.rows().forEach((row, index) => { row.getBoundingClientRect = () => ({ top: index * 28, height: 28 }) as DOMRect })
  const transfer = { setData() {}, effectAllowed: '', dropEffect: '' }
  const drag = async (target: Element, type: string, clientY = 0, relatedTarget: EventTarget | null = null) => act(async () => {
    target.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY, relatedTarget }), { dataTransfer: transfer }))
  })
  const indicator = () => f.container.querySelector('.list-drop-indicator')
  await drag(f.rows()[2], 'dragover', 60)
  await drag(f.rows()[2], 'drop', 60)
  assert.deepEqual(f.calls, [], 'external drags are ignored')
  await drag(f.rows()[0].querySelector('.pending-grip')!, 'dragstart')
  await drag(f.rows()[2], 'dragover', 60)
  assert.ok(indicator())
  await drag(f.container.querySelector('.pending-list')!, 'dragleave', 60, document.body)
  assert.equal(indicator(), null)
  await drag(f.rows()[2], 'dragover', 60)
  await drag(f.rows()[0], 'dragend')
  assert.equal(indicator(), null)

  await drag(f.rows()[0].querySelector('.pending-grip')!, 'dragstart')
  await drag(f.rows()[2], 'dragover', 60)
  await f.setQueue({ paused: false, editingIds: ['a'], messages: ['A', 'B', 'C'].map(text => ({ id: text.toLowerCase(), text, attachments: [] })) })
  assert.equal(indicator(), null)
  await drag(f.rows()[2], 'drop', 60)
  assert.deepEqual(f.calls, [], 'a row locked during the gesture must not be reordered')
})

test('edit delegates to the main composer without creating another input', async t => {
  const f = await fixture(t)
  await f.click(f.rows()[0].querySelector('[aria-label="session.queue.edit"]'))
  assert.deepEqual(f.edits, [{ id: 'a', text: 'A', attachments: [] }])
  assert.equal(f.container.querySelectorAll('textarea').length, 0)
  assert.deepEqual(f.calls, [])
})

test('the submitting message is excluded from the queue and failures remain recoverable', async t => {
  const f = await fixture(t)
  const first = { id: 'first', text: 'First message', attachments: [] }
  await f.setQueue({ paused: false, submittingMessageId: 'recorded-first', submittingId: first.id, messages: [first] })
  assert.equal(f.container.querySelector('.pending-messages'), null)

  const waiting = ['second', 'third'].map(id => ({ id, text: id, attachments: [] }))
  await f.setQueue({ paused: false, submittingMessageId: 'recorded-first', submittingId: first.id, dispatchingId: first.id, messages: [first, ...waiting] })
  assert.equal(f.container.querySelector('.pending-count')?.textContent, '2')
  assert.deepEqual(f.rows().map(row => row.querySelector('.pending-text')?.textContent), ['second', 'third'])
  await act(async () => { f.rows()[1].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })) })
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'move', id: 'third', beforeId: 'second' })

  await f.setQueue({ paused: true, dispatchingId: first.id, messages: [first] })
  assert.match(f.rows()[0].textContent!, /First message/)
  assert.ok(f.rows()[0].querySelector('[aria-label="session.queue.resend"]'))
  await f.setQueue({ paused: true, messages: [first] })
  assert.ok(f.rows()[0].querySelector('[aria-label="session.queue.edit"]'))
  assert.ok(f.container.querySelector('.pending-resume'))
})

test('unconfirmed delivery disables resume and edit while retaining explicit resend and removal', async t => {
  const f = await fixture(t)
  await f.setQueue({ paused: true, dispatchingId: 'a', messages: [{ id: 'a', text: 'A', attachments: [] }] })
  assert.match(f.container.textContent!, /session.queue.uncertainHint/)
  const resume = Array.from(f.container.querySelectorAll('button')).find(button => button.textContent === 'session.queue.resume')!
  assert.equal(resume.disabled, true)
  assert.equal((f.rows()[0].querySelector('[aria-label="session.queue.edit"]') as HTMLButtonElement).disabled, true)
  await f.click(f.rows()[0].querySelector('[aria-label="session.queue.resend"]'))
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'sendNow', id: 'a' })
  await f.click(f.rows()[0].querySelector('[aria-label="session.queue.remove"]'))
  assert.deepEqual(f.calls.pop(), { sessionId: 's', action: 'remove', id: 'a' })
})

test('an editing row indicates why the queue waits and does not offer actions that send its old content', async t => {
  const f = await fixture(t)
  await f.setQueue({ paused: false, editingIds: ['a'], messages: [{ id: 'a', text: 'A', attachments: [] }, { id: 'b', text: 'B', attachments: [] }] })
  assert.match(f.rows()[0].textContent!, /session.queue.editing/)
  assert.equal(f.rows()[0].querySelectorAll('button').length, 0)
  await act(async () => { f.rows()[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })) })
  assert.deepEqual(f.calls, [])
  assert.ok(f.rows()[1].querySelector('[aria-label="session.queue.sendNow"]'))
})

test('restored edits reacquire their hold before saving, and cancellation waits for reconnect confirmation', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  drafts.clearDrafts()
  const errors: unknown[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/input-group': { InputGroup: 'div', InputGroupAddon: 'div', InputGroupTextarea: 'textarea' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/tooltip': { Tooltip: ({ children }: any) => children, TooltipTrigger: ({ render }: any) => render, TooltipContent: () => null },
    './ComposerMenu': { ComposerMenu: () => null },
    './SkillCommandMenu': { SkillCommandMenu: () => null },
    './drafts': drafts,
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: () => null },
    '@/services/host': { host: { kind: 'web' }, windowTarget: () => undefined },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
  })
  const { ConversationComposer } = loader.load(loader.source('features/sessions/ConversationComposer.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); drafts.clearDrafts(); dom.close() })
  drafts.saveDraft('restored-edit', { text: 'Unsaved edits', files: [], editing: { id: 'q', editId: 'edit-q', original: { text: 'Original draft', files: [] }, attachments: [] } })
  const message = { id: 'q', text: 'Stored content', attachments: [] }
  let disabled = false, confirmed = false
  let version = 0
  let held: string[] = []
  let accept!: (message: QueuedMessage) => void
  let rejectBegin!: (error: Error) => void
  const begins: string[][] = [], ends: string[][] = []
  const props = {
    draftKey: 'restored-edit', mode: 'auto', workspace: '', modelControl: null, onModeChange() {}, onSubmit: async () => {}, onSaveQueuedMessage: async () => {},
    onBeginQueuedEdit: async (id: string, editId: string) => { begins.push([id, editId]); return confirmed ? message : new Promise<QueuedMessage>((resolve, reject) => { accept = resolve; rejectBegin = reject }) },
    onCancelQueuedEdit: async (id: string, editId: string) => { ends.push([id, editId]) },
  }
  const render = () => root.render(createElement(ConversationComposer, { ...props, disabled, queueEditingIds: held, queueEventSeq: version }))
  const save = () => container.querySelector<HTMLButtonElement>('[aria-label="common.save"]')!
  await act(async () => { render() })
  assert.equal(save().disabled, true)
  assert.deepEqual(begins[0], ['q', 'edit-q'])
  await act(async () => { confirmed = true; held = ['q']; accept(message); render() })
  assert.equal(save().disabled, false)
  assert.equal(container.querySelector('textarea')!.value, 'Unsaved edits')
  await act(async () => { disabled = true; confirmed = false; held = []; render() })
  await act(async () => { disabled = false; render() })
  assert.equal(save().disabled, true)
  await act(async () => { rejectBegin(new Error('previous save is still finishing')) })
  const beforeRetry = begins.length
  await act(async () => { version++; render() })
  assert.ok(begins.length > beforeRetry, 'a new queue state retries confirmation even when editingIds stays empty')
  await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="session.queue.cancelEdit"]')!.click() })
  assert.deepEqual(ends, [], 'release must follow the in-flight acquisition')
  await act(async () => { confirmed = true; accept(message) })
  assert.deepEqual(ends, [['q', 'edit-q']])
  assert.equal(container.querySelector('textarea')!.value, 'Original draft')
  assert.equal(errors.length, 1)
})

test('an accepted steer leaves the list for the transcript while in-flight and unconfirmed ones stay recoverable', async t => {
  const f = await fixture(t)
  const steer = { id: 'a', text: 'Apply this change', attachments: [], steer: { state: 'pending' as const, order: 12 } }
  await f.setQueue({ paused: false, messages: [steer, { id: 'b', text: 'Later', attachments: [] }] })
  assert.doesNotMatch(f.container.textContent!, /Apply this change/)
  assert.equal(f.rows().length, 1)
  assert.equal(f.container.querySelector('.pending-count')!.textContent, '1')
  await f.setQueue({ paused: false, messages: [steer] })
  assert.equal(f.container.querySelector('.pending-messages'), null, 'a queue holding only accepted steers is empty')
  await f.setQueue({ paused: false, submittingId: 'a', dispatchingId: 'a', messages: [steer] })
  assert.match(f.container.textContent!, /session.queue.submitting/, 'the row stays until the engine acknowledges the steer')
  await f.setQueue({ paused: true, messages: [{ ...steer, steer: { state: 'unconfirmed', order: 12 } }] })
  assert.match(f.container.textContent!, /session.queue.uncertain/)
  assert.ok(f.rows()[0].querySelector('[aria-label="session.queue.resend"]'))
})

test('send now reads as inserting into the running turn', async t => {
  const f = await fixture(t)
  assert.ok(f.rows()[0].querySelector('[aria-label="session.queue.sendNow"]'))
  await f.setRunning(true)
  assert.equal(f.rows()[0].querySelector('[aria-label="session.queue.steerNow"]')?.getAttribute('title'), 'session.queue.steerNowHint')
})

test('queued image attachments are clickable chips read through the session while other files stay as names', async t => {
  const f = await fixture(t)
  await f.setQueue({ paused: false, messages: [{ id: 'a', text: 'With files', attachments: [{ name: 'shot.png', path: '.monkeyai/uploads/attachment-1/1-shot.png', isImage: true }, { name: 'doc.pdf', path: '.monkeyai/uploads/attachment-1/2-doc.pdf', isImage: false }] }] })
  const image = f.container.querySelector<HTMLElement>('.pending-image')!
  assert.equal(image.textContent, 'shot.png')
  assert.equal(image.dataset.path, '.monkeyai/uploads/attachment-1/1-shot.png')
  assert.equal(image.dataset.session, 's')
  assert.equal(image.dataset.variant, 'chip', 'the queue keeps a plain chip that opens the viewer on click')
  assert.deepEqual([...f.container.querySelectorAll('.pending-files .attachment-card-title')].map(node => node.textContent), ['shot.png', 'doc.pdf'])
  assert.ok(f.container.querySelector('.pending-files.composer-attachments.attachment-grid'))
  assert.equal(f.container.querySelectorAll('.pending-files > .attachment-card').length, 2)
  assert.equal(f.container.querySelectorAll('.pending-image').length, 1, 'non-image files get no thumbnail')
})


test('队列把发送时的设计偏好显示在正文外，编辑动作保留消息原值', async t => {
  const f = await fixture(t)
  const tag = 'Design-System „Nord“.'
  const message = { id: 'q', text: 'Keep the buttons\n\nDesignauswahl:\n' + tag, attachments: [] }
  await f.setQueue({ paused: false, messages: [message] })
  const row = f.rows()[0]
  assert.equal(row.querySelector('.pending-text')?.textContent, 'Keep the buttons')
  assert.equal(row.querySelector('small[dir="auto"]')?.textContent, tag)
  await f.click(row.querySelector('[aria-label="session.queue.edit"]'))
  assert.deepEqual(f.edits, [message])
})

test('all desktop locales retain the queued message and format upload progress in the active language', async t => {
  const languages = DESKTOP_LOCALES.map(option => option.value)
  const locale = await initTestI18n(...languages)
  const f = await fixture(t, locale)
  const text = 'ملف résultat-2026.pdf'
  const message = { id: 'same-message', text, attachments: [] }
  await f.setQueue({ messages: [message], paused: true, dispatchingId: message.id })
  await f.setLocal({ id: 'upload', text: 'Brouillon', attachments: [], upload: { index: 2, count: 3, sent: 1536, total: 4096 } })
  const row = f.container.querySelector('li.pending-item')!
  const resend = row.querySelector('button.pending-send-now')!
  for (const language of languages) {
    await act(async () => { await locale.changeLanguage(language) })
    assert.equal(f.container.querySelector('li.pending-item'), row)
    assert.equal(row.querySelector('.pending-text')?.textContent, text)
    assert.equal(row.querySelector('.pending-text')?.getAttribute('dir'), 'auto')
    assert.equal(resend.getAttribute('aria-label'), locale.t('session.queue.resend'))
    assert.equal(f.container.querySelector<HTMLButtonElement>('.pending-resume')?.disabled, true)
    const size = new Intl.NumberFormat(language, { style: 'unit', unit: 'kilobyte', minimumFractionDigits: 1, maximumFractionDigits: 1 })
    assert.equal(f.container.querySelector('.pending-item[role=status] .pending-state')?.textContent,
      locale.t('session.queue.uploadingMany', { index: 2, count: 3, sent: size.format(1.5), total: size.format(4) }))
  }
  assert.deepEqual(f.calls, [])
  await f.click(resend)
  assert.deepEqual(f.calls, [{ sessionId: 's', action: 'sendNow', id: message.id }])
})
