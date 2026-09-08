import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runtimeDebugArguments } from '../src/main/runtime-debug.ts'

test('normal and packaged launches never expose a runtime inspector', () => {
  assert.deepEqual(runtimeDebugArguments(false, undefined), [])
  assert.deepEqual(runtimeDebugArguments(false, ''), [])
  assert.deepEqual(runtimeDebugArguments(true, '9230'), [])
})

test('development inspector binds localhost and enables Node fetch network inspection', () => {
  assert.deepEqual(runtimeDebugArguments(false, '9230'), ['--inspect=127.0.0.1:9230', '--experimental-network-inspection', '--enable-source-maps'])
  assert.equal(runtimeDebugArguments(false, '0')[0], '--inspect=127.0.0.1:0')
})

test('debug configuration accepts only a port, never arbitrary executable flags or a public bind address', () => {
  for (const invalid of ['-1', '65536', 'NaN', '1.5', '0.0.0.0:9230', '9230 --inspect-brk']) assert.throws(() => runtimeDebugArguments(false, invalid))
})
