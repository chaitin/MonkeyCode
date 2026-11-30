/**
 * [INPUT]: 依赖真实输入框夹具、协议队列快照与可控的立即发送回调。
 * [OUTPUT]: 验证运行中空输入回车按顺序逐条插队、同一条不重发、按住不连发、暂停队列与 Shift+Enter 不插队。
 * [POS]: 输入框“空输入插队”行为回归；不挂载会话页，由页面注入的发送动作记录顺序。
 * 有输入历史时仍提示 Enter 补充当前回复；没有补充入口时只提供可执行动作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionQueueSnapshot } from '@monkeyai/protocol'
import { fixture, tick } from './helpers/composer.ts'

const queueOf = (ids: string[], extra: Partial<SessionQueueSnapshot> = {}): SessionQueueSnapshot => ({
  paused: false,
  messages: ids.map(id => ({ id, text: id, attachments: [] })),
  ...extra,
})

test('Enter with an empty composer hands over queued messages in order while running', async () => {
  const sentIds: string[] = []
  let submitted = 0
  // 快照不随点击更新：本地记下已交出的 id，第二下必须落到下一条。
  const composer = fixture().mount('queue-enter', {
    running: true,
    queue: queueOf(['a', 'b']),
    onSendQueued: (id: string) => { sentIds.push(id) },
    onSubmit: async () => { submitted++ },
  })
  assert.equal(composer.key(), true)
  assert.equal(composer.key({ repeat: true }), true, 'holding Enter still belongs to the same shortcut')
  assert.deepEqual(sentIds, ['a'], 'one complete press sends exactly one message')
  assert.equal(composer.key(), true)
  assert.deepEqual(sentIds, ['a', 'b'], 'the next press takes the next message instead of resending the first')
  assert.equal(composer.key(), true)
  assert.deepEqual(sentIds, ['a', 'b'], 'an empty queue after the last message falls back to the normal send path')
  assert.equal(submitted, 0)
  composer.text('next message')
  assert.equal(composer.key(), true)
  await tick()
  assert.equal(sentIds.length, 2, 'text still enters the queue through the normal submit path')
  assert.equal(submitted, 1)
})

test('empty Enter stays a normal no-op without a running turn or sendable queue', async () => {
  const sentIds: string[] = []
  let submitted = 0
  const cases: Record<string, unknown>[] = [
    { running: false, queue: queueOf(['a']) },
    { running: true, queue: queueOf([]) },
    { running: true, queue: queueOf(['a'], { paused: true }) },
    { running: true, queue: queueOf(['a'], { submittingId: 'a' }) },
    { running: true, queue: queueOf(['a']), disabled: true },
  ]
  for (const [index, extra] of cases.entries()) {
    const composer = fixture().mount('queue-enter-idle-' + index, {
      ...extra,
      onSendQueued: (id: string) => { sentIds.push(id) },
      onSubmit: async () => { submitted++ },
    })
    composer.key()
  }
  await tick()
  assert.deepEqual(sentIds, [])
  assert.equal(submitted, 0)
})

test('Shift+Enter never takes over the queue', () => {
  const sentIds: string[] = []
  const composer = fixture().mount('queue-enter-shift', {
    running: true,
    queue: queueOf(['a']),
    onSendQueued: (id: string) => { sentIds.push(id) },
  })
  assert.equal(composer.key({ shiftKey: true }), false)
  assert.deepEqual(sentIds, [])
})

test('a rejected hand-off keeps the message available for the next press', async () => {
  const sentIds: string[] = []
  let attempts = 0
  const composer = fixture().mount('queue-enter-failure', {
    running: true,
    queue: queueOf(['a']),
    onSendQueued: (id: string) => { attempts++; sentIds.push(id); if (attempts === 1) throw new Error('send failed') },
  })
  assert.equal(composer.key(), true)
  await tick()
  assert.equal(composer.error(), 'send failed')
  assert.equal(composer.key(), true)
  assert.deepEqual(sentIds, ['a', 'a'])
})

test('empty input describes its actual Enter action when both history and queued messages exist', () => {
  const options = { running: true, queue: queueOf(['a']), inputHistory: [{ text: 'previous', files: [] }] }
  const available = fixture().mount('queue-has-action', { ...options, onSendQueued: () => {} })
  const historyOnly = fixture().mount('queue-no-action', options)
  const hint = (composer: typeof available) => composer.find('span').find(node => node.props.className === 'composer-key-hint')?.props.children
  assert.equal(hint(available), 'session.queue.sendNextHint')
  assert.equal(hint(historyOnly), 'composer.recallHint')
  assert.equal(available.key({ nativeEvent: { isComposing: true } }), false)
  assert.equal(hint(available), 'session.queue.sendNextHint')
})
