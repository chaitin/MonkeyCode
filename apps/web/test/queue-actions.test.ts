/**
 * [INPUT]: 依赖真实待发送队列选择规则和协议类型。
 * [OUTPUT]: 验证按顺序选择队首、跳过暂停与在途条目，补充指令和编辑中的条目不参与插队。
 * [POS]: 空输入回车插队的纯规则回归；不发请求、不挂载页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { QueuedMessage, SessionQueueSnapshot } from '@monkeyai/protocol'
import { sendableQueuedMessages } from '../src/features/sessions/queue-actions.ts'

const message = (id: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, text: id, attachments: [], ...extra })
const queue = (extra: Partial<SessionQueueSnapshot> = {}): SessionQueueSnapshot => ({ paused: false, messages: [], ...extra })

test('the queue is consumed from its first sendable message', () => {
  const value = queue({ messages: [message('a'), message('b')] })
  assert.deepEqual(sendableQueuedMessages(value).map(item => item.id), ['a', 'b'])
})

test('paused queues leave Enter to the explicit queue actions', () => {
  assert.deepEqual(sendableQueuedMessages(queue({ paused: true, messages: [message('a')] })), [])
})

test('in-flight and steered messages are not sent twice by Enter', () => {
  const value = queue({
    messages: [message('a'), message('b'), message('c'), message('d'), message('e')],
    submittingId: 'a',
    dispatchingId: 'b',
    editingIds: ['c'],
  })
  value.messages[3]!.steer = { state: 'pending', order: 1 }
  value.messages[4]!.steer = { state: 'unconfirmed', order: 2 }
  assert.deepEqual(sendableQueuedMessages(value), [])
})
