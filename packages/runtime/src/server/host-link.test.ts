import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { HostLink } from '../host.ts'

test('closing HostLink releases pending token and credential requests, and late replies are ignored', async () => {
  const port = new EventEmitter() as EventEmitter & { postMessage(message: unknown): void }
  const sent: { type: string; id: number }[] = []
  port.postMessage = message => { sent.push(message as typeof sent[number]) }
  const host = new HostLink(port)
  const token = host.requestToken(), save = host.saveGatewayKey(null)
  const saveFailure = assert.rejects(save, /Host connection closed/)
  port.emit('close')
  await saveFailure
  assert.equal(await token, null)
  port.emit('message', { data: { type: 'token', id: sent[0].id, accessToken: 'late' } })
  assert.equal(await host.requestToken(), null)
  await assert.rejects(host.saveGatewayKey(null), /Host connection closed/)
})

test('synchronous host send failures leave no pending work', async () => {
  const port = new EventEmitter() as EventEmitter & { postMessage(message: unknown): void }
  port.postMessage = () => { throw new Error('send failed') }
  const host = new HostLink(port)
  assert.equal(await host.requestToken(), null)
  await assert.rejects(host.saveGatewayKey(null), /Host connection closed/)
  host.close()
})

test('init carries the page origin and ready reports the local HTTP surface only when it is up', () => {
  const port = new EventEmitter() as EventEmitter & { postMessage(message: unknown): void }
  const sent: unknown[] = []
  port.postMessage = message => { sent.push(message) }
  const host = new HostLink(port)
  port.emit('message', { data: { type: 'init', webOrigin: 'app://monkeyai' } })
  assert.equal(host.init?.webOrigin, 'app://monkeyai')
  for (const webOrigin of ['', 42, null]) {
    port.emit('message', { data: { type: 'init', webOrigin } })
    assert.equal('webOrigin' in host.init!, false)
  }
  host.ready('1.2.3')
  host.ready('1.2.3', { port: 52011, token: 'secret' })
  assert.deepEqual(sent, [{ type: 'ready', version: '1.2.3' }, { type: 'ready', version: '1.2.3', http: { port: 52011, token: 'secret' } }])
  host.close()
})
