/**
 * [INPUT]: 依赖真实输入框夹具、草稿缓存和消息投影纯函数。
 * [OUTPUT]: 验证多条输入历史、首尾边界、固定浏览列表、草稿与点击定位保护、附件身份、候选优先级、最新区间与读取失败边界，以及发送失败后的草稿保护。
 * [POS]: 输入召回行为回归；真实浏览器演示由 composer-recall.browser.mjs 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as drafts from '../src/features/sessions/drafts.ts'
import { emptyView, userInputHistory, userMessageDraft } from '../src/features/sessions/transcript.ts'
import { fixture, settle, tick } from './helpers/composer.ts'

const fileRef = { serverId: 'server', userId: 'user', machineId: 'machine', sessionId: 's', path: 'requirements.md' }
const previousMessage = { text: '改成两行\n保留附件入口', files: [{ name: 'requirements.md', uri: 'file:///workspace/requirements.md', fileRef }] }
const inputHistory = [previousMessage, { text: '附件放在左上角', files: [] }, { text: '加一个任务输入框', files: [] }]

test('up recalls text and device attachments without sending, down returns to an empty draft', async () => {
  const env = fixture()
  const sent: unknown[] = []
  const composer = env.mount('recall', { inputHistory, onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  assert.equal(composer.key({ key: 'ArrowUp' }), true)
  assert.equal(composer.input().props.value, previousMessage.text)
  assert.deepEqual(drafts.getDraft('recall').files, previousMessage.files)
  assert.deepEqual(sent, [])
  assert.equal(composer.key({ key: 'ArrowDown' }), true)
  assert.equal(composer.input().props.value, '')
  assert.deepEqual(composer.filenames(), [])
  assert.deepEqual(env.discarded, [], '复用的是历史附件，返回空草稿不能删除它')
  assert.equal(composer.key({ key: 'ArrowUp' }), true)
  assert.equal(composer.key(), true)
  await tick()
  assert.deepEqual(sent, [[previousMessage.text, previousMessage.files]])
  assert.equal(composer.input().props.value, '')
  assert.equal(previousMessage.text, '改成两行\n保留附件入口')
})

test('recall never replaces existing text, whitespace, attachments, or a queued edit', async () => {
  const env = fixture()
  for (const text of ['已有草稿', ' ', '\n']) {
    const composer = env.mount(`existing-${text}`, { inputHistory })
    composer.text(text)
    assert.equal(composer.key({ key: 'ArrowUp' }), false)
    assert.equal(composer.key({ key: 'ArrowDown' }), false)
    assert.equal(composer.input().props.value, text)
  }
  drafts.saveDraft('attached', { text: '', files: previousMessage.files })
  const attached = env.mount('attached', { inputHistory })
  assert.equal(attached.key({ key: 'ArrowUp' }), false)
  assert.deepEqual(drafts.getDraft('attached').files, previousMessage.files)
  const editing = env.mount('editing', { inputHistory, onSaveQueuedMessage: async () => {} })
  await editing.edit({ id: 'q', text: '', attachments: [] })
  assert.equal(editing.key({ key: 'ArrowUp' }), false)
  assert.equal(drafts.getDraft('editing').editing?.id, 'q')
})

test('text edits and attachment removal end the shortcut for returning to an empty draft', () => {
  const env = fixture()
  const composer = env.mount('modified', { inputHistory })
  composer.key({ key: 'ArrowUp' })
  composer.text('修改后的输入')
  assert.equal(composer.key({ key: 'ArrowDown' }), false)
  assert.equal(composer.input().props.value, '修改后的输入')
  composer.text(previousMessage.text)
  assert.equal(composer.key({ key: 'ArrowDown' }), false, '手动改回原文也不能重新启用清空')
  const removed = env.mount('removed', { inputHistory })
  removed.key({ key: 'ArrowUp' })
  removed.button('composer.removeAttachment').props.onClick()
  assert.equal(removed.key({ key: 'ArrowDown' }), false)
  assert.equal(removed.input().props.value, previousMessage.text)
})

test('modified keys, held keys, IME and previously handled events keep their native behavior', () => {
  const env = fixture()
  const composer = env.mount('native', { inputHistory })
  for (const options of [
    { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true },
    { nativeEvent: { isComposing: true } }, { keyCode: 229 }, { defaultPrevented: true },
  ]) {
    assert.equal(composer.key({ key: 'ArrowUp', ...options }), false)
    assert.equal(composer.input().props.value, '')
  }
  composer.key({ key: 'ArrowUp' })
  assert.equal(composer.key({ key: 'ArrowDown', currentTarget: { selectionStart: 0, selectionEnd: 0 } }), false)
  assert.equal(composer.key({ key: 'ArrowDown', currentTarget: { selectionStart: 0, selectionEnd: previousMessage.text.length } }), false)
  assert.equal(composer.key({ key: 'ArrowDown', nativeEvent: { isComposing: true } }), false)
  assert.equal(composer.input().props.value, previousMessage.text)
})

test('home, disabled inputs, configuration changes and missing history do not recall', () => {
  for (const options of [{ newSession: true }, { disabled: true }, { configuring: true }, { inputHistory: undefined }, { inputHistory: [] }, { inputHistory: [{ text: '', files: [] }] }]) {
    const composer = fixture().mount('unavailable', { inputHistory, ...options })
    assert.equal(composer.key({ key: 'ArrowUp' }), false)
    assert.equal(composer.input().props.value, '')
  }
})

test('slash and file candidates keep priority over restoring a recalled message', async () => {
  const env = fixture()
  const commands = [{ name: 'review', description: '审阅' }, { name: 'rewrite', description: '改写' }]
  const skills = env.mount('skills', { inputHistory: [{ text: '/re', files: [] }], skillCommands: commands })
  skills.focus()
  skills.key({ key: 'ArrowUp' })
  assert.ok(skills.suggestions())
  assert.equal(skills.key({ key: 'ArrowDown' }), true)
  assert.equal(skills.input().props.value, '/re')
  assert.equal(skills.suggestions().props.activeIndex, 1)
  const mentions = env.mount('mentions', {
    inputHistory: [{ text: '@src', files: [] }],
    searchFiles: async () => ({ entries: [{ path: 'src/a.ts', name: 'a.ts', kind: 'file' }, { path: 'src/b.ts', name: 'b.ts', kind: 'file' }] }),
  })
  mentions.focus()
  mentions.key({ key: 'ArrowUp' })
  // 实际浏览器聚焦会发起查询；夹具显式触发同一入口。
  mentions.focus()
  await settle()
  assert.equal(mentions.key({ key: 'ArrowDown' }), true)
  assert.equal(mentions.input().props.value, '@src')
  assert.equal(mentions.mentions().props.activeIndex, 1)
})

test('drafts and recall state stay within their session', () => {
  const env = fixture()
  const first = env.mount('account:s:first', { inputHistory })
  first.key({ key: 'ArrowUp' })
  const second = env.mount('account:s:second', { inputHistory: [{ text: '第二个会话', files: [] }] })
  assert.equal(second.key({ key: 'ArrowDown' }), false)
  second.key({ key: 'ArrowUp' })
  assert.equal(second.input().props.value, '第二个会话')
  const reopened = env.mount('account:s:first', { inputHistory })
  assert.equal(reopened.input().props.value, previousMessage.text)
  assert.equal(reopened.key({ key: 'ArrowDown' }), false, '重新打开的持久草稿不能被方向键清空')
})

test('message reuse preserves device identity while excluding design preferences and canvas attachments', () => {
  const message = { id: 'u', role: 'user' as const, at: 1, parts: [
    { type: 'text' as const, text: '改成两行\n\n本次设计偏好：极简' },
    { type: 'file' as const, ...previousMessage.files[0] },
    { type: 'file' as const, name: 'canvas.png', uri: 'file:///canvas.png', canvasNodeId: 'canvas' },
  ] }
  assert.deepEqual(userMessageDraft(message), { text: '改成两行', files: previousMessage.files })
})

test('the newest loaded session interval supplies input history from newest to oldest', () => {
  const view = emptyView('s', '/workspace')
  view.messages = [
    { id: 'u1', role: 'user', at: 1, parts: [{ type: 'text', text: '较早输入' }] },
    { id: 'u2', role: 'user', at: 2, parts: [{ type: 'text', text: '最新输入' }] },
    { id: 'a', role: 'assistant', at: 3, parts: [{ type: 'text', text: '助手回复' }] },
    { id: 'style', role: 'user', at: 4, parts: [{ type: 'text', text: '已选择设计风格：极简' }] },
  ]
  assert.deepEqual(userInputHistory(view), [{ text: '最新输入', files: [] }, { text: '较早输入', files: [] }])
  assert.equal(userInputHistory({ ...view, newerCursor: 'newer-page' }), undefined)
  assert.equal(userInputHistory({ ...view, loading: 'jump' }), undefined)
  assert.equal(userInputHistory({ ...view, newMessages: true }), undefined)
  for (const key of ['historyError', 'stateError', 'queueError']) {
    assert.equal(userInputHistory({ ...view, [key]: '读取失败' }), undefined)
  }
  assert.equal(userInputHistory({ ...view, sending: true }), undefined)
  assert.equal(userInputHistory({ ...view, submission: { id: 'sending', text: '发送中', attachments: [] } }), undefined)
  assert.equal(userInputHistory({ ...view, queue: { paused: false, messages: [{ id: 'q', text: '待发送', attachments: [] }] } }), undefined)
  assert.equal(userInputHistory(emptyView('empty', '/workspace')), undefined)
})

test('failed sends restore recalled text as an editable draft and never replace subsequent typing', async () => {
  for (const newerDraft of ['', '发送时新写的内容']) {
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_resolve, fail) => { reject = fail })
    const composer = fixture().mount('failed-recall', { inputHistory, onSubmit: () => pending })
    composer.key({ key: 'ArrowUp' })
    composer.key()
    assert.equal(composer.input().props.value, '')
    assert.equal(composer.key({ key: 'ArrowUp' }), false, '等待发送回执时不能召回旧输入')
    if (newerDraft) composer.text(newerDraft)
    reject(new Error('发送失败'))
    await tick()
    assert.equal(composer.input().props.value, newerDraft || previousMessage.text)
    assert.deepEqual(drafts.getDraft('failed-recall').files, newerDraft ? [] : previousMessage.files)
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowDown']) assert.equal(composer.key({ key }), false)
    assert.equal(composer.input().props.value, newerDraft || previousMessage.text)
  }
})

test('up and down browse three messages without wrapping, shifting on new arrivals or losing attachments', () => {
  const composer = fixture().mount('multiple', { inputHistory })
  for (const entry of inputHistory) {
    assert.equal(composer.key({ key: 'ArrowUp' }), true)
    assert.equal(composer.input().props.value, entry.text)
    assert.deepEqual(drafts.getDraft('multiple').files, entry.files)
  }
  assert.equal(composer.key({ key: 'ArrowUp' }), true)
  assert.equal(composer.input().props.value, inputHistory[2].text, '最旧一条不循环到最新')
  composer.props.inputHistory = [{ text: '其他窗口刚发的输入', files: [] }, ...inputHistory]
  for (const entry of inputHistory.slice(0, 2).reverse()) {
    assert.equal(composer.key({ key: 'ArrowDown' }), true)
    assert.equal(composer.input().props.value, entry.text)
    assert.deepEqual(drafts.getDraft('multiple').files, entry.files)
  }
  assert.equal(composer.key({ key: 'ArrowDown' }), true)
  assert.equal(composer.input().props.value, '')
  assert.deepEqual(composer.filenames(), [])
  assert.equal(composer.key({ key: 'ArrowDown' }), false)
  composer.key({ key: 'ArrowUp' })
  assert.equal(composer.input().props.value, '其他窗口刚发的输入', '再次浏览时才采用新列表')
})

test('typing in an older entry permanently exits browsing and repeated arrows preserve the edited draft', () => {
  const composer = fixture().mount('older-edit', { inputHistory })
  composer.key({ key: 'ArrowUp' })
  composer.key({ key: 'ArrowUp' })
  composer.text('附件放在右上角，我还没写完')
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown']) assert.equal(composer.key({ key }), false)
  assert.equal(composer.input().props.value, '附件放在右上角，我还没写完')
})

test('pointer positioning, native cursor navigation and blur exit history without clearing the recalled text', () => {
  const env = fixture()
  for (const action of ['pointer', 'blur', 'ArrowLeft', 'Home', 'select']) {
    const composer = env.mount(`position-${action}`, { inputHistory })
    composer.key({ key: 'ArrowUp' })
    if (action === 'pointer') composer.input().props.onPointerDown()
    else if (action === 'blur') composer.input().props.onBlur()
    else if (action === 'select') composer.key({ key: 'ArrowUp', shiftKey: true })
    else composer.key({ key: action })
    // 即使光标回到末尾也已经退出历史，不再清空或切换。
    assert.equal(composer.key({ key: 'ArrowDown' }), false)
    assert.equal(composer.key({ key: 'ArrowUp' }), false)
    assert.equal(composer.input().props.value, previousMessage.text)
    assert.deepEqual(drafts.getDraft(`position-${action}`).files, previousMessage.files)
  }
})
