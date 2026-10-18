/**
 * [INPUT]: 依赖实际交互读取器、投递契约与可信宿主。
 * [OUTPUT]: 验证完整正文、身份错配、取消和缺少协商时拒绝读取。
 * [POS]: 交互数据通道的客户端边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { checkedInteractionBody, parseInteractionReference, type InteractionReference } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

test('large interaction bodies retain their version and full content on the data channel', async t => {
  const target = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const reference: InteractionReference = { sessionId: 's', requestId: 'r', interactionVersion: randomUUID(), deliveryId: randomUUID(), kind: 'permission' }
  const endpoint = { httpBase: 'https://relay.test/proxy/', token: 'ticket', target: { ...target, name: 'Win', transport: 'relay' as const } }
  const loader = createSourceLoader({ '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint } } })
  const { ClientInteractionReads } = loader.load(loader.source('services/acp/interaction-reads.ts')) as typeof import('../src/services/acp/interaction-reads')
  const reader = new ClientInteractionReads(), abort = new AbortController()
  t.after(() => reader.detach())
  await assert.rejects(reader.read(reference, abort.signal), /interaction_reads_unavailable/)
  reader.attach(endpoint, { version: 1, maxBytes: 256 * 1024 * 1024 })
  const content = '审批👋'.repeat(300_000)
  const result = { ...reference, params: { sessionId: 's', toolCall: { toolCallId: 'tool', rawInput: { content } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }], _meta: { requestId: 'r', interactionVersion: reference.interactionVersion, answerMethod: '_monkeyai/session/interaction/answer' } } }
  let response = result
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://relay.test/proxy/read/interaction')
    assert.deepEqual(JSON.parse(String(init?.body)), { method: '_monkeyai/session/interaction/get', params: reference })
    return Response.json({ target, result: response })
  })
  assert.deepEqual(await reader.read(reference, abort.signal), result)
  response = { ...result, deliveryId: randomUUID() }
  await assert.rejects(reader.read(reference, abort.signal), /interaction_read_failed/)
  abort.abort()
  await assert.rejects(reader.read(reference, abort.signal), { name: 'AbortError' })
})

test('interaction references and answer metadata cannot be replaced by the body', () => {
  const ref: InteractionReference = { sessionId: 's', requestId: 'r', interactionVersion: randomUUID(), deliveryId: randomUUID(), kind: 'question' }
  assert.deepEqual(parseInteractionReference(ref), ref)
  assert.throws(() => parseInteractionReference({ ...ref, deliveryId: 'not-a-delivery' }), /interaction_read_failed/)
  assert.throws(() => checkedInteractionBody(ref, { ...ref, params: { sessionId: 's', requestId: 'r', questions: [], _meta: { requestId: 'other', interactionVersion: ref.interactionVersion, answerMethod: '_monkeyai/session/interaction/answer' } } }), /interaction_read_failed/)
})
