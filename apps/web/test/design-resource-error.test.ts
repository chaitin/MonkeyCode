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
