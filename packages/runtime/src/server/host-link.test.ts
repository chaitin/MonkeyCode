import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { HostLink } from '../host.ts'

// HostLink 只剩启动这一来一回：init 带启动参数与刚登录的凭据，ready 交回本机 HTTP 面。

function link() {
  const port = new EventEmitter() as EventEmitter & { postMessage(message: unknown): void }
  const sent: unknown[] = []
  port.postMessage = message => { sent.push(message) }
  return { port, sent, host: new HostLink(port) }
}

test('init carries the page origin and only a well-formed credential handoff; ready reports the local HTTP surface', () => {
  const { port, sent, host } = link()
  const tokens = { accessToken: 'a', refreshToken: 'r', expiresAt: '2099-01-01T00:00:00.000Z' }
  port.emit('message', { data: { type: 'init', webOrigin: 'app://monkeyai', credentials: { server: 'https://a.example', tokens } } })
  assert.equal(host.init?.webOrigin, 'app://monkeyai')
  assert.deepEqual(host.init?.credentials, { server: 'https://a.example', tokens })
  for (const webOrigin of ['', 42, null]) {
    port.emit('message', { data: { type: 'init', webOrigin } })
    assert.equal('webOrigin' in host.init!, false)
  }
  port.emit('message', { data: { type: 'init', credentials: { server: 'https://a.example', tokens: { accessToken: 'a' } } } })
  assert.equal('credentials' in host.init!, false)
  host.ready('1.2.3', { port: 52011, token: 'secret' })
  assert.deepEqual(sent, [{ type: 'ready', version: '1.2.3', http: { port: 52011, token: 'secret' } }])
})

test('messages other than init are ignored, and nothing is sent after the host goes away', () => {
  const { port, sent, host } = link()
  let closed = 0
  host.on('close', () => closed++)
  for (const type of ['token', 'acp', 'logout', 'gateway/saved']) port.emit('message', { data: { type } })
  assert.equal(host.init, null)
  port.emit('close')
  port.emit('close')
  host.ready('1.2.3', { port: 1, token: 't' })
  assert.equal(closed, 1)
  assert.deepEqual(sent, [])
})
