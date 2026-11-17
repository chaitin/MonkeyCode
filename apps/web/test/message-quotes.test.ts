/**
 * [INPUT]: 依赖真实引用协议、草稿和输入框行为夹具。
 * [OUTPUT]: 验证引用边界、替换、移除、失败恢复、队列编辑和重启草稿。
 * [POS]: 独立消息引用回归；不改已有测试和夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isMessageQuote, type MessageQuote, type ComposerDraft } from '@monkeyai/protocol'
import { fixture, tick } from './helpers/composer.ts'
import * as drafts from '../src/features/sessions/drafts.ts'

const quote: MessageQuote = { sessionId: 's', messageId: 'a-1', role: 'assistant', at: 1700000000000, text: '保留中文与 emoji 😀', selection: { start: 5, end: 22 } }
const other = { ...quote, messageId: 'a-2', text: '另一条正文' }

test('引用按码点限制文字与编号，并拒绝坏来源、空白和坏选段', () => {
  assert.ok(isMessageQuote(quote))
  assert.ok(isMessageQuote({ ...quote, text: '😀'.repeat(64000), messageId: '😀'.repeat(256) }))
  for (const patch of [
    { text: '😀'.repeat(64001) }, { text: ' \n\t' }, { at: -1 }, { at: Number.MAX_SAFE_INTEGER + 1 },
    { role: 'system' }, { messageId: '' }, { messageId: 'a\u0085b' }, { messageId: 'a\n' },
    { selection: null }, { selection: { start: 2, end: 2 } }, { selection: { start: -1, end: 2 } },
  ]) assert.equal(isMessageQuote({ ...quote, ...patch }), false)
})

test('只含引用的草稿会落盘，重载保留快照；队列编辑不覆盖被借用的原稿', t => {
  drafts.clearDrafts()
  const writes: (ComposerDraft | null)[] = []
  drafts.setDraftWriter((_target, draft) => writes.push(draft))
  t.after(() => { drafts.flushDrafts(); drafts.clearDrafts(); drafts.setDraftWriter(null) })
  const key = drafts.sessionDraftKey('account', 's')
  const original = { text: '', files: [], quote }
  drafts.saveDraft(key, original)
  drafts.flushDrafts()
  assert.deepEqual(writes[0], original)
  drafts.clearDrafts()
  drafts.hydrateDrafts('account', { sessions: { s: writes[0]! }, newSessions: {} })
  assert.deepEqual(drafts.getDraft(key), original)
  drafts.saveDraft(key, { text: '正在改排队消息', files: [], quote: other, editing: { id: 'q', attachments: [], original } })
  drafts.flushDrafts()
  assert.deepEqual(writes.at(-1), original)
})

test('引用独立于正文，替换需要确认，移除后保留新要求', async () => {
  const f = fixture()
  let accept = false, confirmations = 0
  let remove!: () => void
  const c = f.mount('quote:replace', {
    sessionId: 's', quotesAvailable: true,
    quoteControl: (_quote: MessageQuote, action: () => void) => { remove = action; return null },
    confirmQuoteReplacement: async () => { confirmations++; return accept },
  })
  c.text('请展开解释')
  await c.props.ref.current.quoteMessage(quote)
  c.input()
  assert.equal(c.input().props.value, '请展开解释')
  await c.props.ref.current.quoteMessage(other)
  assert.equal(drafts.getDraft('quote:replace').quote, quote)
  accept = true
  await c.props.ref.current.quoteMessage(other)
  assert.equal(confirmations, 2)
  c.input()
  remove()
  assert.equal(drafts.getDraft('quote:replace').quote, undefined)
  assert.equal(c.input().props.value, '请展开解释')
})

test('仅引用不能发送，断线或旧执行端不丢草稿，普通发送携带结构化快照', async () => {
  const f = fixture()
  const sent: unknown[][] = []
  const c = f.mount('quote:send', { sessionId: 's', quotesAvailable: true, onSubmit: async (...args: unknown[]) => { sent.push(args) } })
  c.input()
  await c.props.ref.current.quoteMessage(quote)
  assert.equal(c.mainButtons()[0].props.disabled, true)
  c.key()
  await tick()
  assert.deepEqual(sent, [])
  c.text('请解释这句话')
  c.props.quotesAvailable = false
  assert.equal(c.mainButtons()[0].props.disabled, true)
  assert.equal(drafts.getDraft('quote:send').quote, quote)
  c.props.quotesAvailable = true
  c.key()
  await tick()
  assert.deepEqual(sent, [['请解释这句话', [], { quote }]])
  assert.equal(drafts.getDraft('quote:send').quote, undefined)
})

test('引用不能被目标或压缩命令吞掉，也不会被方向键召回覆盖', async () => {
  const f = fixture()
  const c = f.mount('quote:command', { sessionId: 's', quotesAvailable: true, inputHistory: [{ text: '旧输入', files: [] }], onCompact: async () => assert.fail('不能执行压缩') })
  c.input()
  await c.props.ref.current.quoteMessage(quote)
  c.key({ key: 'ArrowUp' })
  assert.equal(c.input().props.value, '')
  c.text('/compact')
  c.key()
  await tick()
  assert.equal(c.error(), 'quote.noCommand')
  assert.equal(drafts.getDraft('quote:command').quote, quote)
  assert.equal(c.input().props.value, '/compact')
})

test('发送失败恢复引用，但不覆盖等待期间新写的要求', async () => {
  for (const newer of [false, true]) {
    const f = fixture()
    let reject!: (error: Error) => void
    const c = f.mount('quote:failure', { sessionId: 's', quotesAvailable: true, onSubmit: () => new Promise((_resolve, fail) => { reject = fail }) })
    c.text('原要求')
    await c.props.ref.current.quoteMessage(quote)
    c.key()
    if (newer) c.text('新要求')
    reject(new Error('offline'))
    await tick()
    assert.equal(c.input().props.value, newer ? '新要求' : '原要求')
    assert.equal(drafts.getDraft('quote:failure').quote, newer ? undefined : quote)
  }
})

test('排队编辑保留引用，显式移除传 null，结束后恢复原草稿', async () => {
  const f = fixture()
  const saved: unknown[][] = []
  let remove!: () => void
  const c = f.mount('quote:edit', {
    sessionId: 's', quotesAvailable: true,
    onSaveQueuedMessage: async (...args: unknown[]) => { saved.push(args) },
    quoteControl: (_quote: MessageQuote, action: () => void) => { remove = action; return null },
  })
  c.text('原草稿')
  const message = { id: 'q1', text: '排队要求', attachments: [], quote }
  await c.edit(message)
  c.input()
  remove()
  c.text('新排队要求')
  c.key()
  await tick()
  assert.equal(saved.length, 1)
  assert.equal(saved[0][5], null)
  assert.equal(c.input().props.value, '原草稿')
  assert.equal(drafts.getDraft('quote:edit').quote, undefined)
})
