import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { HostLink } from '../host.ts'

function fixture() {
  const port = new EventEmitter() as EventEmitter & { postMessage(message: unknown): void }
  const sent: { type: string; id: number }[] = []
  port.postMessage = message => { sent.push(message as typeof sent[number]) }
  const host = new HostLink(port)
  port.emit('message', { data: { type: 'init', browser: { revision: 1, runtimeEpoch: 'old', engineGeneration: 1, endpoint: 'http://127.0.0.1:123/mcp/browser', bearer: 'test' } } })
  return { port, host, sent, browser: host.browser()! }
}

test('closing HostLink rejects browser requests immediately, releases credentials and ignores late responses', async () => {
  const { port, host, sent, browser } = fixture()
  const request = browser.request({ action: 'reset' })
  const failure = assert.rejects(request, /browser_host_closed/)
  const token = host.requestToken(), save = host.saveGatewayKey(null)
  const saveFailure = assert.rejects(save, /Host connection closed/)
  port.emit('close')
  await failure; await saveFailure
  assert.equal(await token, null)
  assert.equal(browser.descriptor(), null)
  port.emit('message', { data: { type: 'browser/response', id: sent[0].id, result: { runtimeEpoch: 'late' } } })
  await assert.rejects(browser.request({ action: 'state', sessionId: 'session' }), /browser_host_closed/)
  assert.equal(browser.descriptor(), null)
  host.close()
})

test('a reset response already queued before close cannot restore a retired descriptor', async () => {
  const { port, host, sent, browser } = fixture()
  const request = browser.request({ action: 'reset' })
  const failure = assert.rejects(request, /browser_host_closed/)
  port.emit('message', { data: { type: 'browser/response', id: sent[0].id, result: { runtimeEpoch: 'late' } } })
  host.close()
  await failure
  assert.equal(browser.descriptor(), null)
})

test('synchronous host send failures leave no pending browser work', async () => {
  const { port, host, browser } = fixture()
  port.postMessage = () => { throw new Error('send failed') }
  await assert.rejects(browser.request({ action: 'state', sessionId: 'session' }), /send failed/)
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
