import assert from 'node:assert/strict'
import test from 'node:test'
import type { RuntimeEndpoint } from '@monkeyai/protocol'
import { runtimeIdentityChanged } from './runtime-endpoint.ts'

const first: RuntimeEndpoint = { httpBase: 'http://127.0.0.1:35001', token: 'token-a' }

test('首次连上 runtime 不丢缓存', () => {
  assert.equal(runtimeIdentityChanged(null, first), false)
})

test('同一端点重复投递不丢缓存', () => {
  assert.equal(runtimeIdentityChanged(first, { ...first }), false)
})

test('runtime 停机或换端口/token（切账号会重启 runtime）要丢缓存', () => {
  assert.equal(runtimeIdentityChanged(first, null), true)
  assert.equal(runtimeIdentityChanged(first, { httpBase: 'http://127.0.0.1:35407', token: 'token-b' }), true)
  assert.equal(runtimeIdentityChanged(first, { httpBase: first.httpBase, token: 'token-b' }), true)
})
