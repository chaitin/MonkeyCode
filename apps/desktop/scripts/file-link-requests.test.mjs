/**
 * [INPUT]: 依赖真实链接请求队列与可控发送、取消和计时。
 * [OUTPUT]: 验证请求关联、容量、窗口失效与等待回收。
 * [POS]: 原生预览只读请求的 IPC 协调回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FileLinkRequests } from '../src/main/file-link-requests.ts'

const ref = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', sessionId: 'session', path: 'site/script.js' }

test('only the pending ID completes a request and late replies cannot revive it', async () => {
  const sent = [], broker = new FileLinkRequests(value => sent.push(value), () => {})
  const abort = new AbortController(), promise = broker.request(ref, true, abort.signal)
  assert.deepEqual(sent[0].fileRef, ref); assert.equal(sent[0].refresh, true)
  broker.reply({ id: 'unknown', link: { url: 'wrong' } })
  const expected = { url: 'link', fileRef: ref }
  broker.reply({ id: sent[0].id, link: expected })
  assert.equal(await promise, expected)
  broker.reply({ id: sent[0].id, link: { url: 'late' } })
  broker.close()
})

test('abort, timeout and window close release pending requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const broker = new FileLinkRequests(() => {}, () => {})
  const abort = new AbortController()
  const cancelled = assert.rejects(broker.request(ref, false, abort.signal), /file_read_failed/)
  abort.abort(); await cancelled
  const expired = assert.rejects(broker.request(ref, false, new AbortController().signal), /file_read_failed/)
  t.mock.timers.tick(15_000); await expired
  const closed = assert.rejects(broker.request(ref, false, new AbortController().signal), /device_target_changed/)
  broker.close(); await closed
  await assert.rejects(broker.request(ref, false, new AbortController().signal), /device_target_changed/)
})

test('pending resource requests are bounded', async () => {
  const broker = new FileLinkRequests(() => {}, () => {})
  const pending = Array.from({ length: 64 }, () => assert.rejects(broker.request(ref, false, new AbortController().signal), /device_target_changed/))
  await assert.rejects(broker.request(ref, false, new AbortController().signal), /file_transfer_busy/)
  broker.close(); await Promise.all(pending)
})
