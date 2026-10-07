import { test } from 'node:test'
import { WebSocket } from 'ws'
import { runtimeAcpTarget, runtimeCapabilityUrl } from '@monkeyai/protocol'
import { expectGolden } from '../src/golden.ts'
import { http, scenario, transcript } from '../src/harness.ts'
import { WEB_ORIGIN } from '../src/launch.ts'

// 本机 HTTP 面与 ACP 握手（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：鉴权、Host 与 Origin 检查、各端点对外的状态码，
// 以及 initialize 的应答。没有账号时会话建不起来，错误原因也是契约的一部分。

async function upgrade(url: string, protocols: string[], headers: Record<string, string> = {}): Promise<number> {
  const socket = new WebSocket(url, protocols, { headers })
  socket.on('error', () => {})
  return new Promise((resolve) => {
    socket.once('open', () => { socket.terminate(); resolve(101) })
    socket.once('unexpected-response', (_request, response) => { response.resume(); socket.terminate(); resolve(response.statusCode ?? 0) })
  })
}

test('the local HTTP surface admits only the bearer of the token, from the right host and origin', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t, { account: false })
  const base = rt.endpoint.httpBase
  const auth = { authorization: `Bearer ${rt.endpoint.token}` }
  const acp = runtimeAcpTarget(rt.endpoint)
  const statuses: Record<string, unknown> = {}
  const show = async (name: string, url: string, headers: Record<string, string> = {}, method = 'GET') => {
    const response = await http(url, { method, headers })
    statuses[name] = { status: response.status, ...(response.headers['content-type']?.includes('json') ? { body: JSON.parse(response.body) } : {}) }
  }
  await show('health', base + '/health', auth)
  await show('health without token', base + '/health')
  await show('health with a wrong token', base + '/health', { authorization: 'Bearer ' + 'x'.repeat(rt.endpoint.token.length) })
  await show('health from a foreign origin', base + '/health', { ...auth, origin: 'https://evil.example' })
  await show('health from the page origin', base + '/health', { ...auth, origin: WEB_ORIGIN })
  await show('health under another host name', base + '/health', { ...auth, host: 'localhost:' + new URL(base).port })
  await show('unknown path', base + '/nope', auth)
  await show('unknown capability', runtimeCapabilityUrl(rt.endpoint, 'nope'), auth, 'POST')
  await show('forged file link', base + '/files/' + 'a'.repeat(32) + '/x.txt')
  statuses['acp upgrade'] = await upgrade(acp.url, acp.protocols)
  statuses['acp upgrade without token'] = await upgrade(acp.url, [acp.protocols[0]!])
  statuses['acp upgrade from a foreign origin'] = await upgrade(acp.url, acp.protocols, { origin: 'https://evil.example' })
  statuses['acp upgrade from the page origin'] = await upgrade(acp.url, acp.protocols, { origin: WEB_ORIGIN })
  statuses['upgrade on another path'] = await upgrade(base.replace('http', 'ws') + '/other', acp.protocols)
  expectGolden('http-surface', n.value(statuses))
})

test('initialize, unknown methods, malformed frames and sessions without an account', { timeout: 60_000 }, async (t) => {
  const { rt, n } = await scenario(t, { account: false })
  const wire = await rt.connect()
  await wire.call('initialize', { protocolVersion: 1, clientCapabilities: {} })
  await wire.call('_monkeyai/not/registered', {})
  await wire.call('session/new', { cwd: rt.workspace, mcpServers: [] })
  await wire.call('session/list', {})
  wire.raw('{not json')
  await wire.until(() => wire.frames.some((frame) => frame.direction === 'in' && frame.message.id === null && 'error' in frame.message), 'parse error reply')
  expectGolden('handshake', transcript(wire, n))
})
