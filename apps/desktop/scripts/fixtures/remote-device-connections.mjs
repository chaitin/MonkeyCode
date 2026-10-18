/**
 * [INPUT]: stdin 提供隔离中转、测试授权和目标身份，依赖真实 Desktop 票据缓存与 WebSocket。
 * [OUTPUT]: 验证逻辑连接复用、撤销后的票据核验与真实会话读取。
 * [POS]: Go 集成测试的控制端夹具；不读取用户凭据，不输出票据或业务正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { DeviceConnections } from '../../src/main/device-connections.ts'

const WebSocket = createRequire(new URL('../../../../packages/contract/package.json', import.meta.url))('ws')
let input = ''
for await (const chunk of process.stdin) input += chunk
const { origin, token, admin, target, sessionId, revalidate } = JSON.parse(input)
let requests = 0
const pool = new DeviceConnections(async (_target, connectionId) => {
  requests++
  const started = performance.now()
  const response = await fetch(`${origin}/api/v1/endpoints/${target.machineId}/connections`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ supported_protocols: { acp: [1], runtime_api: [1] }, ...(connectionId ? { connection_id: connectionId } : { scopes: ['session:read'] }) }),
  })
  const row = await response.json()
  if (!response.ok) throw Object.assign(new Error('connection allocation or renewal failed'), { data: { reason: row.error?.code } })
  return { connectionId: row.connection_id, machineId: row.machine_id, httpBase: row.http_base, token: row.ticket, version: row.ticket_version, remainingMs: row.expires_in * 1000 - Math.ceil(performance.now() - started), scopes: row.scopes }
})

async function inspect(endpoint) {
  const socket = new WebSocket(endpoint.httpBase.replace(/^http/, 'ws') + 'acp', ['monkeyai.v1', 'monkeyai.token.' + endpoint.token], { headers: { Origin: 'app://monkeyai' }, handshakeTimeout: 10_000 })
  try {
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    assert.equal(socket.protocol, 'monkeyai.v1')
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('session list timed out')) }, 3000)
      const cleanup = () => { clearTimeout(timer); socket.off('message', message); socket.off('close', closed) }
      const closed = () => { cleanup(); reject(new Error('observer closed before session reply')) }
      const message = data => {
        try {
          const reply = JSON.parse(data.toString())
          if (reply.id !== 1) return
          assert.equal(reply.error, undefined)
          assert.ok(reply.result.sessions.some(session => session.sessionId === sessionId))
          cleanup(); resolve()
        } catch (error) { cleanup(); reject(error) }
      }
      socket.on('message', message); socket.once('close', closed)
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/list', params: {} }))
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('observer close timed out')), 3000)
      socket.once('close', () => { clearTimeout(timer); resolve() })
      socket.close(1000, 'window closed')
    })
  } finally { socket.terminate() }
}

const connections = new Set()
try {
  if (revalidate) {
    const first = await pool.get(target)
    await inspect(first)
    const revoked = await fetch(origin + '/_test/control', { method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'revoke_connection', connection_id: first.connectionId }) })
    assert.equal(revoked.status, 204)
    await assert.rejects(inspect(first), /401/)
    await assert.rejects(pool.get(target, first.token), error => error.data?.reason === 'connection_expired')
    const fresh = await pool.get(target)
    assert.notEqual(fresh.connectionId, first.connectionId)
    await inspect(fresh)
    assert.equal(requests, 3, 'one rejected renewal precedes the authorized replacement connection')
    process.stdout.write(JSON.stringify({ revalidated: true, tickets: requests }) + '\n')
  } else {
    for (let window = 0; window < 20; window++) {
      const endpoint = await pool.get(target)
      connections.add(endpoint.connectionId)
      try { await inspect(endpoint) } finally { pool.release(target) }
      await delay(120)
    }
    assert.equal(connections.size, 1)
    assert.equal(requests, 20, 'each reopening renews the same connection')
    process.stdout.write(JSON.stringify({ windows: 20, connections: connections.size, tickets: requests }) + '\n')
  }
} finally { pool.clear() }
