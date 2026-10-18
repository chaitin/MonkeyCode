/**
 * [INPUT]: 依赖共享队列校验器、真实 runtime 与旧服务端场景。
 * [OUTPUT]: 验证操作信封、三种附件来源互斥与跨语言参数拒绝一致。
 * [POS]: 操作协议的跨语言输入回归；完整受理与引擎行为由 Go 集成测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MONKEYAI_METHODS, InvalidParams } from '@monkeyai/protocol'
import { client, newSession, scenario } from '../src/harness.ts'

test('queue operation metadata is validated and an unsupported device never falls back to an untracked write', { timeout: 30_000 }, async t => {
  const { rt } = await scenario(t)
  const page = await client(rt)
  const sessionId = await newSession(page, rt)
  const input = { sessionId, action: 'add', id: randomUUID(), text: 'must not be sent' }
  for (const [meta, reason] of [
    [null, 'invalid__meta'],
    [[], 'invalid__meta'],
    ['not-an-object', 'invalid__meta'],
    [{ operationId: null }, 'invalid_operationId'],
    [{ operationId: 17 }, 'invalid_operationId'],
    [{ operationId: '../operation' }, 'invalid_operationId'],
  ] as const) {
    const request = { ...input, _meta: meta }
    assert.throws(() => MONKEYAI_METHODS.sessionQueue.params(request), (error: unknown) => error instanceof InvalidParams && error.reason === reason)
    const reply = await page.call(MONKEYAI_METHODS.sessionQueue.name, request)
    assert.ok('error' in reply)
    assert.equal((reply.error.data as { reason: string }).reason, reason)
  }
  const operationId = randomUUID()
  const valid = { ...input, _meta: { operationId } }
  assert.equal(MONKEYAI_METHODS.sessionQueue.params(valid)._meta?.operationId, operationId)
  const unsupported = await page.call(MONKEYAI_METHODS.sessionQueue.name, valid)
  assert.ok('error' in unsupported)
  assert.equal((unsupported.error.data as { reason: string }).reason, 'operations_unavailable')
  const current = await page.request<{ queue: { messages: unknown[] } }>(MONKEYAI_METHODS.sessionQueue.name, { sessionId, action: 'get' })
  assert.deepEqual(current.queue.messages, [])
  assert.equal(rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage').length, 0)
})

test('queue attachment references have matching Go and TypeScript validation and no unsupported fallback', { timeout: 30_000 }, async t => {
  const { rt } = await scenario(t)
  const page = await client(rt), sessionId = await newSession(page, rt)
  const fileRef = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID(), sessionId, path: 'old.png' }
  const input = { sessionId, action: 'add', id: randomUUID(), text: 'again' }
  const cases: [Record<string, unknown>, string][] = [
    [{}, 'invalid_attachment'],
    [{ fileRef: null }, 'invalid_device_file_ref'],
    [{ fileRef: [] }, 'invalid_device_file_ref'],
    [{ fileRef: 'file:///C:/work/old.png' }, 'invalid_device_file_ref'],
    [{ fileRef: { ...fileRef, path: '../outside' } }, 'invalid_device_file_ref'],
    [{ fileRef, uri: 'file:///must-not-read' }, 'invalid_attachment'],
    [{ fileRef, uploadId: randomUUID() }, 'invalid_attachment'],
    [{ uri: 'file:///must-not-read', uploadId: randomUUID() }, 'invalid_attachment'],
  ]
  for (const [source, reason] of cases) {
    const request = { ...input, attachments: [{ name: 'old.png', ...source }] }
    assert.throws(() => MONKEYAI_METHODS.sessionQueue.params(request), (error: unknown) => error instanceof InvalidParams && error.reason === reason)
    const reply = await page.call(MONKEYAI_METHODS.sessionQueue.name, request)
    assert.ok('error' in reply)
    assert.equal((reply.error.data as { reason: string }).reason, reason)
  }
  const valid = { ...input, attachments: [{ name: 'old.png', fileRef }] }
  assert.doesNotThrow(() => MONKEYAI_METHODS.sessionQueue.params(valid))
  const unsupported = await page.call(MONKEYAI_METHODS.sessionQueue.name, valid)
  assert.ok('error' in unsupported)
  assert.equal((unsupported.error.data as { reason: string }).reason, 'operations_unavailable')
  assert.equal(rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage').length, 0)
})
