/**
 * [INPUT]: 依赖设计目录错误分类及真实 MCP 包装格式。
 * [OUTPUT]: 验证设备缺少设计服务、设备权限不足与登录失效、网络和未知错误的展示依据。
 * [POS]: 云电脑案例区的错误分类回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { designResourceFailure, designResourceFailureKey } = loader.load(loader.source('features/sessions/design-resource-error.ts')) as {
  designResourceFailure(error: unknown): { reason: string; detail?: string }
  designResourceFailureKey(info: { reason: string }): string
}

test('provider 原因码优先，其次能力离线与网络错误', () => {
  assert.equal(designResourceFailure(new Error('design_unsupported')).reason, 'unsupported')
  assert.equal(designResourceFailure(new Error('design_unauthorized')).reason, 'unauthorized')
  assert.equal(designResourceFailure(new Error('design_unavailable')).reason, 'unavailable')
  assert.equal(designResourceFailure(new Error('Streamable HTTP error: Error POSTing to endpoint: {"error":"not_found"}')).reason, 'offline')
  assert.equal(designResourceFailure(new Error('capability_call_failed')).reason, 'offline')
  assert.deepEqual(designResourceFailure({ message: 'Invalid request', data: { reason: 'design_forbidden' } }), { reason: 'permissions' })
  assert.deepEqual(designResourceFailure(new Error('HTTP 403')), { reason: 'permissions' })
  assert.equal(designResourceFailure(new Error('HTTP 401')).reason, 'unauthorized')
  assert.equal(designResourceFailure(new Error('HTTP 503')).reason, 'unavailable')
  assert.equal(designResourceFailure(new Error('fetch failed')).reason, 'unavailable')
  assert.equal(designResourceFailure(new Error('TimeoutError')).reason, 'unavailable')
})

test('未知原因保留截断后的原文，其余原因不带 detail', () => {
  const unknown = designResourceFailure(new Error('x'.repeat(500)))
  assert.equal(unknown.reason, 'unknown')
  assert.equal(unknown.detail?.length, 200)
  assert.equal(designResourceFailure(new Error('design_unsupported')).detail, undefined)
  assert.equal(designResourceFailure(undefined).reason, 'unknown')
  assert.equal(designResourceFailureKey({ reason: 'offline' }), 'design.resourceFailure.offline')
})

test('云电脑缺少设计和票据权限不足分别说明原因', () => {
  const message = 'Streamable HTTP error: Error POSTing to endpoint: {"error":{"code":"remote_host_unsupported"}}'
  assert.deepEqual(designResourceFailure(new Error(message)), { reason: 'device' })
  assert.deepEqual(designResourceFailure({ error: { code: 'permission_denied' } }), { reason: 'permissions' })
})
