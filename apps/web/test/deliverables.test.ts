/**
 * [INPUT]: 显式交付事实、真实轮次、历史页与实时通知。
 * [OUTPUT]: 验证同轮唯一成果区、去重、竞态、旧端兼容与首次展示领取。
 * [POS]: 独立交付回归；不修改现有消息或工具测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionDelivery, SessionDeliveryNotification, SessionHistoryPage, StoredMessage } from '@monkeyai/protocol'
import { deliveredItems, messageDeliveries, mergeDeliveries, deliverableMode } from '../src/features/sessions/deliverables.ts'
import { DeliveryPresentations } from '../src/features/sessions/delivery-presentation.ts'
import { applyDelivery, applyPage, applyUpdate, emptyView } from '../src/features/sessions/transcript.ts'

export function delivery(overrides: Partial<SessionDelivery> = {}): SessionDelivery {
  return { id: 'call', turnId: 'turn-1', messageId: 'a1', toolCallId: 'call', inputId: 'input', at: 1, revision: 4,
    items: [{ id: 'file', target: '/report.pdf', title: '报告', kind: 'file', index: 0, preview: 'pdf', verifiedAt: 1 }],
    failed: [], first: true, presentation: { status: 'pending' }, ...overrides }
}
const notice = (overrides: Partial<SessionDeliveryNotification> = {}): SessionDeliveryNotification => ({ sessionId: 's', delivery: delivery(), eventSeq: 4, present: true, ...overrides })
const message = (id: string, role: StoredMessage['role'] = 'assistant', turnId = 'turn-1'): StoredMessage => ({ id, role, turnId, at: 1, parts: [{ type: 'text', text: id }] })

test('只有明确交付进入成果区，插话不重复，后续轮次不覆盖旧轮次', () => {
  const messages = [message('u1', 'user'), message('a1'), message('steer', 'user'), message('a-steer'), message('u2', 'user', 'turn-2'), message('a2', 'assistant', 'turn-2')]
  const records = [delivery(), delivery({ id: 'update', messageId: 'a-steer', at: 2, revision: 5, first: false, items: [{ ...delivery().items[0]!, title: '修订报告' }] })]
  assert.equal(messageDeliveries(messages, records, 'a1').length, 0)
  assert.equal(messageDeliveries(messages, records, 'a2').length, 0)
  const grouped = messageDeliveries(messages, records, 'a-steer')
  assert.equal(grouped.length, 2)
  assert.equal(deliveredItems(grouped).length, 1)
  assert.equal(deliveredItems(grouped)[0]!.title, '修订报告')
  assert.equal(messageDeliveries([message('old')], undefined, 'old').length, 0)
  assert.equal(deliverableMode({ ...delivery().items[0]!, target: '/main.py', preview: undefined }), 'content')
})

test('新通知覆盖旧历史，八页裁剪不丢加载期间尚未落消息的新交付', () => {
  let view = applyDelivery(emptyView('s', '/w'), notice())
  view = applyDelivery(view, notice({ delivery: delivery({ revision: 6, presentation: { status: 'dispatched' } }) }))
  const page: SessionHistoryPage = { session: { id: 's', cwd: '/w', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' }, messages: [message('a1')], toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 4, deliveries: [delivery()] }
  view = applyPage(view, page, 'latest', [])
  assert.equal(view.deliveries?.[0]?.presentation.status, 'dispatched')
  const next = delivery({ id: 'next', turnId: 'turn-2', messageId: 'a2', revision: 8 })
  view = applyDelivery(view, notice({ delivery: next, eventSeq: 8 }))
  view = applyPage(view, page, 'refresh', [])
  assert.equal(view.deliveries?.length, 2)
  view = applyPage(view, { ...page, eventSeq: 10, messages: [message('a3', 'assistant', 'turn-3')], deliveries: undefined }, 'jump', [])
  assert.equal(view.deliveries?.length, 0)
  assert.equal(mergeDeliveries([delivery({ revision: 7 })], [delivery()])[0]!.revision, 7)
})

test('实时元数据保留真实轮次，交付可先于工具消息归属到达', () => {
  let view = applyUpdate(emptyView('s', '/w'), { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已完成' } }, _meta: { messageId: 'a1', turnId: 'turn-1' } })
  assert.equal(view.messages[0]!.turnId, 'turn-1')
  view = applyDelivery(view, notice())
  assert.equal(messageDeliveries(view.messages, view.deliveries, 'a1').length, 1)
})

test('首次展示只领取一次，历史和其他窗口不领取，错过挂载不补开', async () => {
  const presentations = new DeliveryPresentations()
  assert.equal(await presentations.present(notice({ present: false })), undefined)
  assert.equal(await presentations.present(notice({ delivery: delivery({ first: false }) })), undefined)
  assert.equal((await presentations.present(notice()))?.status, 'skipped')
  let opened = 0
  presentations.register('s', async () => { opened++; return { status: 'dispatched' } })
  assert.equal(await presentations.present(notice()), undefined)
  const fresh = notice({ delivery: delivery({ id: 'next', turnId: 'turn-2' }) })
  assert.equal((await presentations.present(fresh))?.status, 'dispatched')
  assert.equal(await presentations.present(fresh), undefined)
  assert.equal(opened, 1)
})

test('断线和卸载使在途预览失效', async () => {
  for (const action of ['disconnect', 'unmount']) {
    const presentations = new DeliveryPresentations()
    let ready!: () => void
    const preparation = new Promise<void>(resolve => { ready = resolve })
    let opened = false
    const unmount = presentations.register('s', async (_notification, current) => {
      await preparation
      if (!current()) return { status: 'skipped' }
      opened = true
      return { status: 'dispatched' }
    })
    const pending = presentations.present(notice())
    if (action === 'disconnect') presentations.clear()
    else unmount()
    ready()
    assert.equal((await pending)?.status, 'skipped')
    assert.equal(opened, false)
  }
})
