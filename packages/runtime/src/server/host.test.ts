import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { HostLink } from '../host.ts'

class Parent extends EventEmitter {
  messages: Record<string, unknown>[] = []
  postMessage(message: Record<string, unknown>): void {
    this.messages.push(message)
  }
}

test('gateway credential persistence waits for main acknowledgement and propagates failure', async () => {
  const parent = new Parent()
  const host = new HostLink(parent)
  parent.emit('message', { data: { type: 'init', userId: 'owner', serverUrl: 'https://server.invalid', deviceName: 'test', dataKey: 'key', gatewayKey: null } })
  assert.equal(host.init?.userId, 'owner')
  const value = { id: 'key-id', api_key: 'private-key', key_prefix: 'prefix', scopes: [], expires_at: null }
  let finished = false
  const saved = host.saveGatewayKey(value).then(() => {
    finished = true
  })
  assert.equal(finished, false)
  assert.deepEqual(parent.messages[0].key, value)
  parent.emit('message', { data: { type: 'gateway/saved', id: parent.messages[0].id } })
  await saved
  const failure = host.saveGatewayKey(null)
  parent.emit('message', { data: { type: 'gateway/saved', id: parent.messages[1].id, error: 'storage unavailable' } })
  await assert.rejects(failure, /storage unavailable/)
})
