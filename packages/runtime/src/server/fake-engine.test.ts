import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { SessionResourceState } from '@monkeyai/protocol'
import { EngineTimeoutError } from '../engines/ohmyagent/rpc.ts'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import type { EngineCreateSessionParams, EngineSession } from '../engines/types.ts'
import { EMPTY_RESOURCES, FAKE_ENGINE, fakeEngine, startRuntime, until, type EngineLogEntry } from '../test-helpers/runtime-harness.ts'

// 用假引擎（test-helpers/fake-engine.ts）覆盖运行时的核心路径：不需要 Go 二进制，任何机器都能跑，
// 并能稳定复现崩溃、假死和超时。真实引擎的协议契约仍由 stdio / resources-integration 等测试在有二进制时验证。

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

test('a new session streams the reply, reports usage and settles idle', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  const response = await c.prompt(sid, 'echo:hello world')
  assert.equal(response.stopReason, 'end_turn')
  assert.ok((response.usage?.inputTokens ?? 0) > 0)
  assert.equal(c.text(sid), 'hello world')
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.status === 'idle' && s.finish), 'the idle state')
  const created = f.engineLog().find((e) => e.direction === 'in' && e.message.method === 'session/create')
  assert.ok(created, 'the runtime created the session in the engine')
  assert.equal((created.message.params as { model_config: { name: string } }).model_config.name, 'model')
})

test('tool calls go through approval: allow completes, reject fails, allow_always is remembered by the engine', async (t) => {
  const f = await startRuntime(t)
  let decision: 'allow' | 'reject' | 'allow_always' = 'allow'
  const c = f.client('ui', { permission: () => ({ outcome: { outcome: 'selected' as const, optionId: decision } }) })
  await c.init()
  const sid = await c.newSession()

  assert.equal((await c.prompt(sid, 'tool:Bash:listing')).stopReason, 'end_turn')
  assert.equal(c.received.permissions.length, 1)
  assert.equal(c.received.permissions[0].toolCall.name, 'Bash')
  let last = c.toolCalls(sid).at(-1)!
  assert.equal(last.status, 'completed')
  assert.equal(last.rawOutput, 'listing')

  decision = 'reject'
  await c.prompt(sid, 'tool:Write:written')
  assert.equal(c.received.permissions.length, 2)
  last = c.toolCalls(sid).at(-1)!
  assert.equal(last.status, 'failed')

  decision = 'allow_always'
  await c.prompt(sid, 'tool:Grep:one')
  await c.prompt(sid, 'tool:Grep:two')
  assert.equal(c.received.permissions.length, 3, 'the second Grep call is allowed by the engine without asking')
  assert.equal(c.toolCalls(sid).at(-1)!.rawOutput, 'two')
  const remembered = f.engineLog().filter((e) => e.direction === 'in' && e.message.method === 'permission/respond' && e.message.params?.remember === true)
  assert.equal(remembered.length, 1)
})

test('the permission mode can change mid-turn; bypassPermissions releases the waiting approval, other modes leave it to the user', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui', { permission: () => new Promise<acp.RequestPermissionResponse>(() => {}) })
  await c.init()
  const sid = await c.newSession()
  const turn = c.prompt(sid, 'tool:Bash:listing')
  await until(() => c.received.permissions.length === 1, 'the approval request')
  const setMode = (modeId: string) => c.agent.request(acp.methods.agent.session.setMode, { sessionId: sid, modeId })
  const responded = () => f.engineLog().filter((e) => e.direction === 'in' && e.message.method === 'permission/respond')

  await setMode('plan')
  await settle()
  assert.equal(c.received.closed.length, 0, 'a stricter mode keeps waiting for the user')
  assert.equal(responded().length, 0)
  assert.ok(c.received.updates.some((u) => u.sessionId === sid && u.update.sessionUpdate === 'current_mode_update' && u.update.currentModeId === 'plan'), 'the switch is acknowledged while the turn runs')

  await setMode('bypassPermissions')
  assert.equal((await turn).stopReason, 'end_turn')
  const toolCallId = c.received.permissions[0].toolCall.toolCallId
  await until(() => c.received.closed.length === 1, 'the client to be told the card is settled')
  assert.deepEqual(c.received.closed.map((info) => ({ toolCallId: info.toolCallId, reason: info.reason })), [{ toolCallId, reason: 'approved' }])
  const last = c.toolCalls(sid).at(-1)!
  assert.equal(last.status, 'completed')
  assert.equal(last.rawOutput, 'listing')
  assert.equal(responded().length, 1)
  assert.equal(responded()[0].message.params?.approved, true)
  assert.equal(responded()[0].message.params?.remember, undefined, 'a mode switch does not remember the tool')

  await c.prompt(sid, 'tool:Grep:two')
  assert.equal(c.received.permissions.length, 1, 'later tools run without asking')
})

test('deleting a session tears down the engine instance and then removes the engine-side record, leaving other sessions alone', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const first = await c.newSession()
  const second = await c.newSession()
  await c.prompt(first, 'echo:before delete')
  const known = () => JSON.parse(readFileSync(join(f.root, 'runtime', 'ohmyagent', 'fake-sessions.json'), 'utf8')) as Record<string, unknown>
  assert.ok(known()[first] && known()[second], 'the engine keeps both sessions on disk')

  await c.agent.request(acp.methods.agent.session.delete, { sessionId: first })
  const calls = f.engineLog().filter((e) => e.direction === 'in' && (e.message.method === 'session/destroy' || e.message.method === 'session/delete'))
  assert.deepEqual(calls.map((e) => e.message.method), ['session/destroy', 'session/delete'], 'the live instance is released before the stored data is deleted')
  assert.equal(calls[1].message.params?.session_id, first)
  assert.equal(known()[first], undefined, 'the engine no longer knows the deleted session')
  assert.ok(known()[second], 'the other session is untouched')
  await assert.rejects(c.load(first))
  assert.equal((await c.prompt(second, 'echo:still here')).stopReason, 'end_turn')
})

test('questions reach the client and the answer flows back into the reply', async (t) => {
  const f = await startRuntime(t)
  let cancelled = false
  const c = f.client('ui', { question: (params) => (cancelled ? { cancelled: true } : { answers: [{ header: params.questions[0].header, question: params.questions[0].question, selected: ['B'] }] }) })
  await c.init()
  const sid = await c.newSession()
  await c.prompt(sid, 'question:choice|Which one?|A,B')
  assert.equal(c.received.questions.length, 1)
  assert.deepEqual(c.received.questions[0].questions[0].options.map((o) => o.label), ['A', 'B'])
  assert.equal(c.text(sid), 'answered: B')

  cancelled = true
  await c.prompt(sid, 'question:choice|Again?|A,B')
  assert.match(c.text(sid), /question cancelled$/)
})

test('cancelling a hanging turn ends the prompt as cancelled and marks the session interrupted', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  const pending = c.prompt(sid, 'hang')
  await until(() => f.engineLog().some((e) => e.direction === 'in' && e.message.method === 'session/sendMessage'), 'the engine to receive the message')
  await settle()
  await c.cancel(sid)
  const response = await pending
  assert.equal(response.stopReason, 'cancelled')
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.status === 'interrupted'), 'the interrupted state')
  const stopped = f.engineLog().find((e) => e.direction === 'out' && e.message.method === 'turn/stopped')
  assert.equal(stopped?.message.params?.stop_reason, 'interrupted')
})

test('an engine crash mid-turn interrupts the session, and the next prompt restarts the engine and resumes it', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  const response = await c.prompt(sid, 'crash')
  assert.equal(response.stopReason, 'cancelled')
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.status === 'interrupted'), 'the interrupted state')
  await until(() => f.logs.some((line) => line.startsWith('engine exited')), 'the runtime to notice the exit')

  assert.equal((await c.prompt(sid, 'echo:again')).stopReason, 'end_turn')
  assert.match(c.text(sid), /again$/)
  const resumed = f.engineLog().filter((e) => e.direction === 'in' && e.message.method === 'session/create' && e.message.params?.resume === sid)
  assert.equal(resumed.length, 1, 'the new engine process resumed the same session')
  const readies = f.engineLog().filter((e) => e.direction === 'out' && e.message.method === 'system/ready')
  assert.equal(readies.length, 2)
})

test('a turn that ends in an engine error rejects the prompt and records the error', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  // ACP 对未分类的错误只回 Internal error；具体原因经 _monkeyai/session/state 的 lastError 到达客户端
  await assert.rejects(c.prompt(sid, 'error:upstream exploded'))
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.status === 'error' && s.state.lastError === 'upstream exploded'), 'the error state')
})

test('the resource snapshot from the engine is exposed through the session resource state', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  const state = (await c.agent.request(M.sessionResources.name, { sessionId: sid })) as SessionResourceState
  assert.ok(state.snapshot, 'the snapshot is present')
  assert.ok(state.snapshot!.items.some((item) => item.id === 'builtin-tool/Bash' && item.kind === 'tool' && item.available))
  assert.equal(state.error, null)
})

test('history survives a runtime restart: session/load replays it and the session resumes in a fresh engine', async (t) => {
  const first = await startRuntime(t)
  const a = first.client('ui-a')
  await a.init()
  const sid = await a.newSession()
  await a.prompt(sid, 'echo:first words')
  a.close()
  await first.close()

  const second = await startRuntime(t, { root: first.root })
  const b = second.client('ui-b')
  await b.init()
  await b.load(sid)
  const replayed = b.received.updates.filter((u) => u.sessionId === sid && (u._meta as { replay?: boolean } | undefined)?.replay && u.update.sessionUpdate === 'agent_message_chunk')
  assert.ok(replayed.length > 0, 'the earlier reply was replayed')
  assert.equal(replayed.map((u) => (u.update as { content: { text: string } }).content.text).join(''), 'first words')
  assert.equal((await b.prompt(sid, 'echo:second words')).stopReason, 'end_turn')
  assert.equal(b.text(sid), 'second words')
  const resumed = second.engineLog().filter((e) => e.direction === 'in' && e.message.method === 'session/create' && e.message.params?.resume === sid)
  assert.equal(resumed.length, 1)
  rmSync(first.root, { recursive: true, force: true })
})

test('a busy session rejects a second prompt until the first turn ends', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  const slow = c.prompt(sid, 'slow:300')
  await until(() => f.engineLog().some((e) => e.direction === 'in' && e.message.method === 'session/sendMessage'), 'the engine to receive the message')
  await assert.rejects(c.prompt(sid, 'echo:too soon'), (error: unknown) => (error as { code?: number }).code === -32600)
  assert.equal((await slow).stopReason, 'end_turn')
  assert.equal(c.text(sid), 'slow done')
})

// ---------- 引擎适配器层：假死、启动失败、关停预算 ----------

function scratch(t: TestContext, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('a method the engine never answers times out at the quick budget while the channel keeps working', { timeout: 15000 }, async (t) => {
  const root = scratch(t, 'monkeyai-fake-hang-')
  const engine = fakeEngine(root, { env: { FAKE_ENGINE_HANG_METHODS: 'cancel' } })
  t.after(() => engine.stop())
  await engine.start()
  const session = await engine.createSession({ cwd: root, resourceConfig: EMPTY_RESOURCES })
  const started = Date.now()
  await assert.rejects(engine.cancel(session.sessionId), (error: unknown) => error instanceof EngineTimeoutError && error.method === 'cancel')
  assert.ok(Date.now() - started >= 4500, 'the quick timeout budget was honoured')
  assert.equal((await engine.listSessions()).some((s) => s.id === session.sessionId), true, 'later calls still work')
})

// ---------- 恢复超时后引擎里多出来的实例 ----------
// 运行时超时放弃 resume 之后引擎才把会话建成，两边就分叉了：运行时下次 resume 必撞 "Session already active"，
// 而且直到引擎重启都撞。适配器要替放弃的创建善后；运行时层再兜一道底。

const readLog = (file: string): EngineLogEntry[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as EngineLogEntry)
const resumesOf = (log: EngineLogEntry[], id: string) => log.filter((e) => e.direction === 'in' && e.message.method === 'session/create' && e.message.params?.resume === id)
const destroysOf = (log: EngineLogEntry[], id: string) => log.filter((e) => e.direction === 'in' && e.message.method === 'session/destroy' && e.message.params?.session_id === id)

function slowResumeEngine(root: string, delays: string, createTimeoutMs: number): { engine: OhmyagentEngine; logFile: string } {
  const logFile = join(root, 'engine.log')
  const engine = new OhmyagentEngine({ bin: process.execPath, args: [FAKE_ENGINE], profileDir: root, createTimeoutMs, env: { FAKE_ENGINE_LOG: logFile, FAKE_ENGINE_RESUME_DELAYS_MS: delays } })
  return { engine, logFile }
}

test('a resume the adapter gave up on is destroyed once the engine finishes it, and the next resume waits for that instead of colliding', { timeout: 15000 }, async (t) => {
  const root = scratch(t, 'monkeyai-fake-late-resume-')
  const { engine, logFile } = slowResumeEngine(root, '750', 500)
  t.after(() => engine.stop())
  await engine.start()
  const created = await engine.createSession({ cwd: root, resourceConfig: EMPTY_RESOURCES })
  await engine.destroySession(created.sessionId)
  const resume = () => engine.createSession({ cwd: root, resume: created.sessionId, resourceConfig: EMPTY_RESOURCES })
  await assert.rejects(resume(), (error: unknown) => error instanceof EngineTimeoutError && error.method === 'session/create')
  // 引擎 750ms 后才建成；第二次 resume 等适配器把那个实例销毁（最多再等一个预算），然后重新恢复
  const resumed = await resume()
  assert.equal(resumed.sessionId, created.sessionId)
  assert.equal(resumed.resumed, true)
  const log = readLog(logFile)
  const resumes = resumesOf(log, created.sessionId)
  const destroys = destroysOf(log, created.sessionId)
  assert.equal(resumes.length, 2, 'the timed-out resume and the successful one')
  assert.equal(destroys.length, 2, 'the manual destroy and the one that cleared the stray instance')
  assert.ok(log.indexOf(destroys[1]) < log.indexOf(resumes[1]), 'the stray instance is destroyed before the second resume is sent')
})

test('while an abandoned resume is still running in the engine, a new resume gives up with a clear message instead of poisoning the session', { timeout: 15000 }, async (t) => {
  const root = scratch(t, 'monkeyai-fake-late-resume-busy-')
  const { engine, logFile } = slowResumeEngine(root, '600', 100)
  t.after(() => engine.stop())
  await engine.start()
  const created = await engine.createSession({ cwd: root, resourceConfig: EMPTY_RESOURCES })
  await engine.destroySession(created.sessionId)
  const resume = () => engine.createSession({ cwd: root, resume: created.sessionId, resourceConfig: EMPTY_RESOURCES })
  await assert.rejects(resume(), (error: unknown) => error instanceof EngineTimeoutError)
  await assert.rejects(resume(), /引擎仍在恢复这个会话/)
  await until(() => destroysOf(readLog(logFile), created.sessionId).length === 2, 'the stray instance to be destroyed')
  assert.equal((await resume()).sessionId, created.sessionId)
  assert.equal(resumesOf(readLog(logFile), created.sessionId).length, 2, 'the rejected attempt never reached the engine')
})

/** 第一次 resume 前先偷偷建一个同 id 的实例：模拟适配器没有兜住的、运行时不知道的引擎实例 */
class StrayEngine extends OhmyagentEngine {
  private strayed = false
  override async createSession(params: EngineCreateSessionParams): Promise<EngineSession> {
    if (params.resume && !this.strayed) {
      this.strayed = true
      await super.createSession(params)
    }
    return super.createSession(params)
  }
}

test('the runtime destroys an engine instance it does not track and resumes again, so the session keeps working', async (t) => {
  const first = await startRuntime(t)
  const a = first.client('ui-a')
  await a.init()
  const sid = await a.newSession()
  await a.prompt(sid, 'echo:first words')
  a.close()
  await first.close()

  const logFile = join(first.root, 'second-engine.log')
  const engine = new StrayEngine({ bin: process.execPath, args: [FAKE_ENGINE], profileDir: first.root, env: { FAKE_ENGINE_LOG: logFile } })
  const second = await startRuntime(t, { root: first.root, engine, logFile })
  const b = second.client('ui-b')
  await b.init()
  assert.equal((await b.prompt(sid, 'echo:second words')).stopReason, 'end_turn')
  assert.equal(b.text(sid), 'second words')
  assert.ok(second.logs.some((line) => line.includes(`session ${sid}: engine holds an instance the runtime does not track`)), 'the reconciliation is logged')
  const log = second.engineLog()
  const resumes = resumesOf(log, sid)
  const destroys = destroysOf(log, sid)
  assert.equal(resumes.length, 3, 'the stray create, the rejected resume and the retry')
  assert.equal(destroys.length, 1)
  assert.ok(log.indexOf(resumes[1]) < log.indexOf(destroys[0]) && log.indexOf(destroys[0]) < log.indexOf(resumes[2]), 'destroy sits between the rejected resume and the retry')
  rmSync(first.root, { recursive: true, force: true })
})

test('an engine that delays ready past the budget is killed, and one that exits before ready fails start', { timeout: 15000 }, async (t) => {
  const root = scratch(t, 'monkeyai-fake-ready-')
  const slow = fakeEngine(root, { env: { FAKE_ENGINE_READY_DELAY_MS: '5000' }, readyTimeoutMs: 300 })
  let pid = 0
  slow.on('log', (line) => {
    if (line.startsWith('fake-engine pid ')) pid = Number(line.slice('fake-engine pid '.length))
  })
  await assert.rejects(slow.start(), /engine ready timeout/)
  await until(() => pid > 0, 'the engine pid')
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }, 'the stuck engine process to be gone')

  const dead = fakeEngine(root, { env: { FAKE_ENGINE_EXIT_ON_START: '1' } })
  await assert.rejects(dead.start(), /exited before ready/)
})

test('stopping an engine that ignores stdin closure still finishes within the stop budget', { timeout: 20000 }, async (t) => {
  const root = scratch(t, 'monkeyai-fake-stop-')
  const engine = fakeEngine(root, { env: { FAKE_ENGINE_IGNORE_STDIN_CLOSE: '1' } })
  let pid = 0
  engine.on('log', (line) => {
    if (line.startsWith('fake-engine pid ')) pid = Number(line.slice('fake-engine pid '.length))
  })
  await engine.start()
  await until(() => pid > 0, 'the engine pid')
  const started = Date.now()
  await engine.stop()
  const elapsed = Date.now() - started
  assert.ok(elapsed < 9000, `stop took ${elapsed}ms`)
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }, 'the killed engine process to be gone')
})

test('compacting through the engine adapter records the request, lowers the usage, skips when low and refuses while a turn runs', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  // 假引擎按消息长度累计上下文；超过窗口的 60% 才会真正压缩
  await c.prompt(sid, 'echo:' + 'x'.repeat(1200))
  const before = c.received.states.filter((s) => s.sessionId === sid && s.state.context).at(-1)!.state.context!
  const result = await c.agent.request<{ context: { used: number; window: number } | null; skipped: boolean; tokensSaved?: number }>(M.sessionCompact.name, { sessionId: sid })
  assert.equal(result.skipped, false)
  assert.ok((result.tokensSaved ?? 0) > 0)
  assert.ok(result.context && result.context.used < before.used, 'usage drops after compaction')
  await until(() => c.received.updates.some((u) => u.sessionId === sid && u.update.sessionUpdate === 'compaction_update'), 'the compaction update')
  assert.ok(f.engineLog().some((e) => e.direction === 'in' && e.message.method === 'session/compact'), 'the engine received session/compact')
  const again = await c.agent.request<{ skipped: boolean }>(M.sessionCompact.name, { sessionId: sid })
  assert.equal(again.skipped, true, 'a second compaction right away is below the target')

  const slow = c.prompt(sid, 'slow:600')
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.status === 'running'), 'the running state')
  await assert.rejects(c.agent.request(M.sessionCompact.name, { sessionId: sid }), (error: any) => error.code === -32602 && error.data?.reason === 'session_running')
  assert.equal((await slow).stopReason, 'end_turn')
})

test('batch deletion removes every listed session, notifies clients and the host per session, and treats unknown ids as already gone', async (t) => {
  const released: string[] = []
  const f = await startRuntime(t, { onSessionDeleted: (id) => released.push(id) })
  const c = f.client('ui')
  await c.init()
  const other = f.client('other')
  await other.init()
  const first = await c.newSession()
  const second = await c.newSession()
  const kept = await c.newSession()
  await c.prompt(first, 'echo:before delete')
  const result = await c.agent.request<{ deleted: string[]; failed: unknown[] }>(M.sessionsDelete.name, { sessionIds: [first, second, 'missing', first] })
  assert.deepEqual(new Set(result.deleted), new Set([first, second, 'missing']), 'duplicates are deleted once and unknown ids are reported as deleted')
  assert.deepEqual(result.failed, [])
  assert.deepEqual(new Set(released), new Set([first, second, 'missing']), 'the host releases native resources for every id')
  await until(() => other.received.deleted.length === 3 && c.received.deleted.length === 3, 'deletion notices on every client')
  assert.deepEqual(new Set(other.received.deleted), new Set([first, second, 'missing']))
  const known = JSON.parse(readFileSync(join(f.root, 'runtime', 'ohmyagent', 'fake-sessions.json'), 'utf8')) as Record<string, unknown>
  assert.equal(known[first], undefined)
  assert.equal(known[second], undefined)
  assert.ok(known[kept], 'sessions outside the batch are untouched')
  const list = await c.agent.request<{ sessions: { sessionId: string }[] }>(acp.methods.agent.session.list, {})
  assert.deepEqual(list.sessions.map((s) => s.sessionId), [kept])
  await assert.rejects(c.agent.request(M.sessionsDelete.name, { sessionIds: [] }), (error: any) => error.code === -32602 && error.data?.reason === 'missing_sessionIds')
  await assert.rejects(c.agent.request(M.sessionsDelete.name, { sessionIds: ['../escape'] }), (error: any) => error.code === -32602 && error.data?.reason === 'invalid_sessionIds')
  await assert.rejects(c.agent.request(M.sessionsDelete.name, { sessionIds: [kept], deleteWorkspace: 'yes' }), (error: any) => error.code === -32602 && error.data?.reason === 'invalid_deleteWorkspace')
  await c.agent.request(acp.methods.agent.session.delete, { sessionId: kept })
  await until(() => other.received.deleted.length === 4, 'the single deletion notice')
  assert.equal(other.received.deleted.at(-1), kept, 'single deletion announces itself the same way')
})

test('tool summaries reach the client as their own notifications, persist on the tool cards, and the display switch gates both', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  await c.prompt(sid, 'summary:检查了认证实现')

  // 进度快照是瞬态的：走扩展通知，不占 session/update 的位置，也不进消息
  assert.deepEqual(
    c.received.toolProgress.map((p) => [p.sequence, p.summary]),
    [[0, 'reading files'], [1, '检查了认证实现']],
  )
  // 批次小结点名本批的两个工具
  assert.equal(c.received.toolSummaries.length, 1)
  const summary = c.received.toolSummaries[0]
  assert.equal(summary.summary, '检查了认证实现')
  assert.equal(summary.toolCallIds.length, 2)
  // 两者都不该混进 ACP 的正文/思考流，也不该塞进工具卡的标题或输出
  const streamed = c.received.updates.flatMap((u) => {
    const update = u.update
    if ((update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') && update.content.type === 'text') return [update.content.text]
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') return [JSON.stringify(update)]
    return []
  })
  assert.equal(streamed.some((text) => text.includes('检查了认证实现')), false)
  // 引擎恒发这两个事件，运行时认得它们就不会再刷 unhandled 日志
  assert.equal(f.logs.some((line) => line.includes('unhandled engine event')), false)

  // 历史里小结随工具卡一起回来
  const page = (await c.agent.request(M.sessionMessages.name, { sessionId: sid, limit: 100 })) as { toolCalls: Record<string, { summary?: string }> }
  const tools = Object.values(page.toolCalls)
  assert.equal(tools.length, 2)
  assert.deepEqual(tools.map((tool) => tool.summary), ['检查了认证实现', '检查了认证实现'])

  // 关掉开关：新一轮不再下发，历史也不再带小结——但记录本身没丢
  await c.agent.request(M.configDisplaySet.name, { tool_summaries: false })
  const before = { progress: c.received.toolProgress.length, summaries: c.received.toolSummaries.length }
  await c.prompt(sid, 'summary:运行了测试')
  assert.equal(c.received.toolProgress.length, before.progress)
  assert.equal(c.received.toolSummaries.length, before.summaries)
  const hidden = (await c.agent.request(M.sessionMessages.name, { sessionId: sid, limit: 100 })) as { toolCalls: Record<string, { summary?: string }> }
  assert.deepEqual([...new Set(Object.values(hidden.toolCalls).map((tool) => tool.summary))], [undefined])
  assert.ok(Object.keys(hidden.toolCalls).length >= 4, '工具卡本身照常回放，只是不带小结')
  assert.equal(f.logs.some((line) => line.includes('unhandled engine event')), false)

  // 再打开就全回来了，包括关闭期间那一轮
  await c.agent.request(M.configDisplaySet.name, { tool_summaries: true })
  const restored = (await c.agent.request(M.sessionMessages.name, { sessionId: sid, limit: 100 })) as { toolCalls: Record<string, { summary?: string }> }
  assert.deepEqual([...new Set(Object.values(restored.toolCalls).map((tool) => tool.summary))].sort(), ['运行了测试', '检查了认证实现'].sort())
})

test('a streamed engine error reaches the client as its own part, survives the turn/stopped echo, and replays the same way', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  // 假引擎的 error 剧本同时发 error 事件和同文本的 turn/stopped，正是重复展示的场景
  await assert.rejects(c.prompt(sid, 'error:upstream exploded'))

  // 载荷在更新自己的 _meta 里（ACP 没有 error 变体，自造会让客户端 zod 解析失败）
  const errors = c.received.updates.filter((u) => u.sessionId === sid && (u.update._meta as { reason?: string } | undefined)?.reason)
  assert.equal(errors.length, 1, '一条错误只下发一次')
  assert.equal((errors[0].update._meta as { reason: string }).reason, 'upstream exploded', '认不出的原文原样透传')

  // 转录里已经有了 → 不再让横幅画第二遍
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.lastError === 'upstream exploded' && s.state.lastErrorInTranscript === true), 'the transcript-backed error state')

  // 历史回放出同一条：实时看到的和刷新后看到的必须一样
  const page = (await c.agent.request(M.sessionMessages.name, { sessionId: sid, limit: 100 })) as { messages: { parts: { type: string; reason?: string; text?: string }[] }[] }
  const parts = page.messages.at(-1)!.parts
  assert.deepEqual(parts.filter((p) => p.type === 'error'), [{ type: 'error', reason: 'upstream exploded' }])
  assert.equal(parts.some((p) => p.type === 'text' && p.text?.includes('⚠️')), false, '错误不再塞进正文')
})

test('Go runtime wording is normalised into reason codes the interface can translate', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  await assert.rejects(c.prompt(sid, 'error:Post "https://api.invalid/v1": context canceled'))
  // 'context canceled' 是 Go 的 context.Canceled 原文，摆到界面上等于给用户看内部实现
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.lastError === 'engine_cancelled'), 'the normalised reason code')
  const page = (await c.agent.request(M.sessionMessages.name, { sessionId: sid, limit: 100 })) as { messages: { parts: { type: string; reason?: string }[] }[] }
  assert.deepEqual(page.messages.at(-1)!.parts.filter((p) => p.type === 'error'), [{ type: 'error', reason: 'engine_cancelled' }])
})

test('a later failure that never reached the transcript is not mistaken for the previous one', async (t) => {
  const f = await startRuntime(t)
  const c = f.client('ui')
  await c.init()
  const sid = await c.newSession()
  // 第一轮真发了 error 事件：转录里有 ErrorPart，横幅让位
  await assert.rejects(c.prompt(sid, 'error:boom'))
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.lastErrorInTranscript === true), 'the first failure')

  // 第二轮只有 turn/stopped 报同样的原因，没发 error 事件（传输层 panic、兜底合成结果就是这个形态）。
  // 上一轮记下的原因若跨轮沿用，这里会被误判成「已在转录里」——横幅被抑制，而转录里什么都没有，错误彻底消失
  await assert.rejects(c.prompt(sid, 'failquiet:boom'))
  await until(() => c.received.states.some((s) => s.sessionId === sid && s.state.lastError === 'boom' && s.state.lastErrorInTranscript === false), 'the silent failure keeps the banner')

  const page = (await c.agent.request(M.sessionMessages.name, { sessionId: sid, limit: 100 })) as { messages: { parts: { type: string; reason?: string }[] }[] }
  const errors = page.messages.flatMap((m) => m.parts.filter((p) => p.type === 'error'))
  assert.deepEqual(errors, [{ type: 'error', reason: 'boom' }], '只有第一轮在转录里留了痕迹')
})
