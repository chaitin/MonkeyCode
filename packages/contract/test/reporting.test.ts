/**
 * [INPUT]: 依赖真实 Go runtime 与控制面 HTTP 替身。
 * [OUTPUT]: 验证冷启动、离线删除、队列失败和临时 Agent 收尾。
 * [POS]: 检查实际生命周期与本地报告文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as forward } from 'node:http'
import { gunzipSync } from 'node:zlib'
import { existsSync, readFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { startControlPlane, ACCESS_TOKEN, REFRESH_TOKEN, MODEL_ID } from '../src/control-plane.ts'
import { launchRuntime } from '../src/launch.ts'
import { client, newSession, prompt } from '../src/harness.ts'

const machineId = '20000000-0000-4000-8000-000000000001'

async function reportingRuntime(t: TestContext, options: { policy?: Promise<boolean>; waitPolicy?: boolean } = {}) {
  const cp = await startControlPlane()
  let offline = true
  const states = new Map<string, Record<string, unknown>>()
  const turns = new Map<string, Record<string, unknown>[]>()
  const uploads: string[] = []
  const proxy = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url!, 'http://localhost').pathname
      if (path === '/api/v1/settings') { const enabled = options.policy ? await options.policy : true; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ settings: { session_reporting: { enabled, level: 'stats' } } })); return }
      if (path.startsWith('/api/v1/endpoints/')) { res.end('{}'); return }
      const match = /^\/api\/v1\/sessions\/([^/]+)(\/turns)?$/.exec(path)
      if (match) {
        assert.equal(req.headers.authorization, `Bearer ${ACCESS_TOKEN}`)
        assert.equal(req.headers['x-mai-machine-id'], machineId)
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        const body = (req.headers['content-encoding'] === 'gzip' ? gunzipSync(Buffer.concat(chunks)) : Buffer.concat(chunks)).toString()
        uploads.push(body)
        const value = JSON.parse(body) as Record<string, unknown>
        const id = match[1]!
        if (!match[2]) {
          states.set(id, value)
          res.end(JSON.stringify({ state_seq: value.state_seq, acked_turn: turns.get(id)?.length ?? 0 })); return
        }
        if (offline) { res.writeHead(503).end('{}'); return }
        const incoming = value.turns as Record<string, unknown>[]
        const existing = turns.get(id) ?? []
        for (const turn of incoming) { if (!existing.some(v => v.turn_index === turn.turn_index)) existing.push(turn) }
        turns.set(id, existing)
        res.end(JSON.stringify({ acked_turn: existing.length, accepted: incoming.length, duplicates: 0, snapshots_acked: [] })); return
      }
      const upstream = forward(cp.url + req.url, { method: req.method, headers: req.headers }, response => { res.writeHead(response.statusCode!, response.headers); response.pipe(res) })
      upstream.on('error', () => res.destroy())
      req.pipe(upstream)
    })().catch(error => { res.destroy(); assert.fail(String(error)) })
  })
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
  const rt = await launchRuntime({ serverUrl: url, machineId, credentials: { server: url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + 3600000).toISOString() } } })
  t.after(async () => { await rt.dispose(); proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())); await cp.close() })
  const wire = await client(rt)
  await wire.request('_monkeyai/config/sync', {})
  for (let i = 0; options.waitPolicy !== false && i < 30; i++) {
    const status = await wire.request<{ enabled: boolean }>('_monkeyai/reporting/status', {})
    if (status.enabled) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return { rt, wire, states, turns, uploads, online: () => { offline = false } }
}

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 8000
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(check(), label)
}

test('runtime persists, uploads and deletes a session without exposing conversation contents', { timeout: 30000 }, async t => {
  const { rt, wire, states, turns, uploads, online } = await reportingRuntime(t)
  const id = await newSession(wire, rt)
  await prompt(wire, id, 'private-user-prompt')
  const stateFile = join(rt.profileDir, 'runtime', 'reporting', id, 'state.json')
  assert.ok(existsSync(stateFile), rt.logs())
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { pending?: unknown; next_turn: number }
  assert.equal(state.pending, undefined, rt.logs())
  assert.equal(state.next_turn, 2)
  const reportFile = join(rt.profileDir, 'runtime', 'reporting', id, 'turns', '0000000001.json')
  await until(() => existsSync(reportFile), 'background report is generated')
  await wire.request('_monkeyai/sessions/delete', { sessionIds: [id], deleteWorkspace: false })
  assert.ok(!existsSync(join(rt.profileDir, 'runtime', 'sessions', id)))
  assert.ok(existsSync(reportFile), 'offline delete must retain immutable statistics')
  online()
  for (let i = 0; i < 160 && (!turns.get(id)?.length || existsSync(reportFile)); i++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(turns.get(id)?.length, 1, rt.logs())
  assert.equal(turns.get(id)?.[0]?.stop_reason, 'complete')
  assert.ok(states.get(id)?.client_deleted_at)
  assert.ok(!existsSync(reportFile), 'ACK must clean the report')
  assert.ok(uploads.every(body => !body.includes('private-user-prompt') && !body.includes('Echo:')))
})


test('a first conversation is retained while the reporting policy is loading', { timeout: 30000 }, async t => {
  let decide!: (enabled: boolean) => void
  const policy = new Promise<boolean>(resolve => { decide = resolve })
  const { rt, wire, turns, uploads, online } = await reportingRuntime(t, { policy, waitPolicy: false })
  const id = await newSession(wire, rt)
  await prompt(wire, id, 'echo:first task before policy')
  assert.equal(uploads.length, 0, 'unknown policy must never upload')
  online(); decide(true)
  await until(() => turns.get(id)?.length === 1, 'first turn survives delayed settings')
})

test('statistics write failure leaves queued input unsent and resumable', { timeout: 30000 }, async t => {
  const { rt, wire } = await reportingRuntime(t)
  const id = await newSession(wire, rt)
  const state = join(rt.profileDir, 'runtime', 'reporting', id, 'state.json')
  const backup = state + '.saved'
  renameSync(state, backup); mkdirSync(state)
  const sent = () => rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && (entry.message.params as { message?: string }).message === 'echo:queued reporting failure').length
  await wire.request('_monkeyai/session/queue', { sessionId: id, action: 'add', id: 'queued', text: 'echo:queued reporting failure', sendIfIdle: true })
  type Queue = { queue: { paused: boolean; dispatchingId?: string; messages: { id: string }[] } }
  let queue = await wire.request<Queue>('_monkeyai/session/queue', { sessionId: id, action: 'get' })
  for (let i = 0; !queue.queue.paused && i < 100; i++) { await new Promise(resolve => setTimeout(resolve, 20)); queue = await wire.request<Queue>('_monkeyai/session/queue', { sessionId: id, action: 'get' }) }
  assert.equal(sent(), 0)
  assert.equal(queue.queue.paused, true)
  assert.equal(queue.queue.dispatchingId, undefined, 'a local failure is not an uncertain engine submission')
  assert.deepEqual(queue.queue.messages.map(message => message.id), ['queued'])
  rmSync(state, { recursive: true }); renameSync(backup, state)
  await wire.request('_monkeyai/session/queue', { sessionId: id, action: 'resume' })
  await until(() => sent() === 1, 'the queued message can be retried without manual repair')
})

for (const ending of ['crash', 'logout'] as const) {
  test(`a transient agent is finalized on ${ending}`, { timeout: 30000 }, async t => {
    const { rt, wire } = await reportingRuntime(t)
    const parentSessionId = await newSession(wire, rt)
    const owner = await client(rt, { capability: true })
    const created = await owner.request<{ sessionId: string }>('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { runOnce: true, parentSessionId, model: MODEL_ID } })
    const id = created.sessionId
    const running = prompt(owner, id, ending === 'crash' ? 'crash' : 'hang')
    if (ending === 'logout') {
      await until(() => rt.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && (entry.message.params as { session_id?: string }).session_id === id), 'transient agent started')
      await owner.request('_monkeyai/auth/logout/prepare', {})
    }
    assert.equal((await running).stopReason, 'cancelled')
    const reportFile = join(rt.profileDir, 'runtime', 'reporting', id, 'turns', '0000000001.json')
    await until(() => existsSync(reportFile), 'transient report is generated without restarting the runtime')
    assert.equal((JSON.parse(readFileSync(reportFile, 'utf8')) as { stop_reason: string }).stop_reason, 'interrupted')
    const state = JSON.parse(readFileSync(join(rt.profileDir, 'runtime', 'reporting', id, 'state.json'), 'utf8')) as { pending?: unknown; session: { client_deleted_at?: string } }
    assert.equal(state.pending, undefined)
    assert.ok(state.session.client_deleted_at)
  })
}
