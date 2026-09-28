import { test } from 'node:test'
import { EngineRpcError } from '../engines/ohmyagent/rpc.ts'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { splitAttachmentMessage } from '../store/attachments.ts'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionEvent, SessionHistoryPage, SessionMessageNotification, SessionStateNotification, ModelThinking, NewSessionOptions, Project, SessionQueueRequest, SessionQueueResponse } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineModelConfig, EngineCreateSessionParams, PermissionMode } from '../engines/types.ts'
import { AgentApi } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { LocalConfig } from '../store/local-config.ts'
import { SessionStore } from '../store/sessions.ts'

async function fixture(t: any, options: NewSessionOptions = {}, cwd?: string, messageSnapshots = false) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-session-events-'))
  // session/new 要求非空 cwd 是已存在的绝对目录
  cwd ??= join(root, 'workspace')
  mkdirSync(cwd, { recursive: true })
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      version: 'v1',
      model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
      models: [
        {
          id: 'model',
          model: 'wire-model',
          display_name: 'Model',
          protocol: 'anthropic',
          ownership_type: 'user',
          user: { id: 'owner', name: 'Owner' },
          context_window_tokens: 2000,
          max_output_tokens: 1000,
          supports_vision: false,
          credit_multiplier: 1,
        },
      ],
    }),
  )
  const config = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'access-secret'),
    userId: 'owner',
    deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'prefix', scopes: [], expires_at: null }), set: async () => {} },
  })
  await config.refresh()
  const emitter = new EventEmitter()
  const modelSwitches: EngineModelConfig[] = []
  const creationModes: (PermissionMode | undefined)[] = []
  const modeChanges: PermissionMode[] = []
  const sentConfigs: (EngineModelConfig | undefined)[] = []
  let activeConfig: EngineModelConfig | undefined
  let thinkingHook: () => Promise<void> = async () => {}
  let compactHook: () => Promise<void> = async () => {}
  const thinkingChanges: ModelThinking[] = []
  let sentNext: (() => void) | undefined
  const nextMessage = () =>
    new Promise<void>((resolve) => {
      sentNext = resolve
    })
  let sent!: () => void
  const messageSent = new Promise<void>((resolve) => {
    sent = resolve
  })
  const permissions: unknown[] = []
  const answers: unknown[] = []
  let signal: (() => void) | null = null
  const responded = () =>
    new Promise<void>((resolve) => {
      signal = resolve
    })
  let rpcId = 0
  const raw = (method: string, params: Record<string, unknown>) =>
    emitter.emit('message', { sessionId: params.session_id ?? 'session', direction: 'in', message: { jsonrpc: '2.0', method, params } })
  const call = (method: string, params: Record<string, unknown>, result: unknown = {}) => {
    const id = ++rpcId
    emitter.emit('message', { sessionId: 'session', direction: 'out', message: { jsonrpc: '2.0', id, method, params } })
    emitter.emit('message', { sessionId: 'session', direction: 'in', requestMethod: method, message: { jsonrpc: '2.0', id, result } })
  }
  const emit = (name: string, value: any) => {
    if (name === 'turnStopped')
      raw('turn/stopped', { session_id: value.sessionId, stop_reason: value.stopReason, context_used: value.contextUsed, context_window: value.contextWindow })
    if (name === 'turnStarted') raw('turn/started', { session_id: value.sessionId, source: 'notification' })
    if (name === 'permission')
      raw('permission/request', { session_id: value.sessionId, request_id: value.requestId, tool_call_id: value.toolCallId, tool: value.tool, input: value.input })
    if (name === 'question') raw('question/request', { session_id: value.sessionId, request_id: value.requestId, questions: value.questions })
    return emitter.emit(name, value)
  }
  const engine = Object.assign(emitter, {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    createSession: async (params: EngineCreateSessionParams) => {
      creationModes.push(params.permissionMode)
      activeConfig = params.modelConfig
      return { sessionId: 'session', model: 'wire-model' }
    },
    switchModel: async (_id: string, _model: string, config: EngineModelConfig) => {
      modelSwitches.push(config)
      activeConfig = config
      return { model: 'wire-model' }
    },
    switchMode: async (sessionId: string, mode: PermissionMode) => {
      modeChanges.push(mode)
      call('session/switchMode', { session_id: sessionId, permission_mode: mode }, { permission_mode: mode })
      return mode
    },
    setThinking: async (sessionId: string, thinking: ModelThinking) => {
      thinkingChanges.push(thinking)
      await thinkingHook()
      call('session/setThinking', { session_id: sessionId, enabled: thinking.enabled, effort: thinking.effort ?? '' }, thinking)
      activeConfig = { ...activeConfig!, thinking: { ...thinking } }
      return thinking
    },
    compact: async (sessionId: string) => {
      // 真引擎先发 compaction/usage 事件再回响应；钩子里发事件模拟这个顺序
      await compactHook()
      call('session/compact', { session_id: sessionId }, { context_used: 600, context_window: 2000 })
      return { contextUsed: 600, contextWindow: 2000 }
    },
    destroySession: async () => {},
    deleteSession: async () => false,
    listExperts: async () => [],
    sendMessage: async (sessionId: string, message: string) => {
      sentConfigs.push(activeConfig)
      call('session/sendMessage', { session_id: sessionId, message })
      sent()
      sentNext?.()
      sentNext = undefined
    },
    steer: async (sessionId: string, message: string) => {
      call('session/steer', { session_id: sessionId, message }, { status: 'queued' })
      const params = { session_id: sessionId, type: 'user_message', data: { message, source: 'steer' } }
      raw('event/stream', params)
      emitter.emit('event', params)
    },
    respondPermission: async (...args: unknown[]) => {
      call('permission/respond', { request_id: args[0], approved: args[1], remember: args[2] })
      permissions.push(args)
      signal?.()
    },
    respondQuestion: async (...args: unknown[]) => {
      call('question/respond', { request_id: args[0], answers: args[1], cancelled: args[2] })
      answers.push(args)
      signal?.()
    },
    cancel: async () => {
      call('cancel', { session_id: 'session' })
      emit('turnStopped', { sessionId: 'session', stopReason: 'interrupted' })
      return { stopped: true }
    },
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), configSync: config })
  const updates: acp.SessionNotification[] = []
  const states: SessionStateNotification[] = []
  const snapshots: SessionMessageNotification[] = []
  const connection = acp
    .client({ name: 'test-ui' })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      updates.push(params)
    })
    .onNotification('_monkeyai/session/message', p => p as SessionMessageNotification, ({ params }) => { snapshots.push(params) })
    .onNotification(
      '_monkeyai/session/state',
      (p) => p as SessionStateNotification,
      ({ params }) => {
        states.push(params)
      },
    )
    .onRequest(acp.methods.client.session.requestPermission, () => ({ outcome: { outcome: 'selected' as const, optionId: 'allow' } }))
    .onRequest(
      '_monkeyai/session/question',
      (p) => p as object,
      () => ({ answers: [{ header: 'choice', question: 'Which?', selected: ['A'] }] }),
    )
    .connect(runtime.app)
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { _meta: { messageSnapshots } } })
  await connection.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [], _meta: { ...options } })
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  const event = (type: string, data: object, tool_call_id?: string) => {
    const params = { session_id: 'session', type, data, tool_call_id }
    raw('event/stream', params)
    emitter.emit('event', params)
  }
  const directory = join(root, 'runtime', 'sessions', 'session')
  const readEvents = () =>
    readFileSync(join(directory, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SessionEvent)
  return {
    root,
    cwd,
    directory,
    runtime,
    engine,
    emitter,
    connection,
    updates,
    states,
    snapshots,
    permissions,
    answers,
    responded,
    event,
    readEvents,
    messageSent,
    emit,
    raw,
    call,
    modelSwitches,
    creationModes,
    modeChanges,
    sentConfigs,
    nextMessage,
    thinkingChanges,
    setThinkingHook: (hook: typeof thinkingHook) => {
      thinkingHook = hook
    },
    setCompactHook: (hook: typeof compactHook) => {
      compactHook = hook
    },
  }
}

test('a delayed first acknowledgement shares queue identity with history and sends one complete input snapshot', { timeout: 10000 }, async t => {
  const f = await fixture(t, {}, undefined, true)
  let acknowledge!: () => void
  const ack = new Promise<void>(resolve => { acknowledge = resolve })
  let sent!: () => void
  const outbound = new Promise<void>(resolve => { sent = resolve })
  f.engine.sendMessage = async (sessionId, message) => {
    f.emitter.emit('message', { sessionId, direction: 'out', message: { jsonrpc: '2.0', id: 100, method: 'session/sendMessage', params: { session_id: sessionId, message } } })
    sent()
    await ack
    f.emitter.emit('message', { sessionId, direction: 'in', requestMethod: 'session/sendMessage', message: { jsonrpc: '2.0', id: 100, result: {} } })
  }
  const file = join(f.cwd, 'notes.md')
  writeFileSync(file, 'notes')
  await queueCall(f, { action: 'add', id: 'q-first', text: 'hello', attachments: [{ name: 'notes.md', uri: pathToFileURL(file).href }] })
  await outbound
  const pending = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  const user = pending.messages[0]
  assert.equal(user.queueMessageId, 'q-first', 'history knows which submitting bubble this input belongs to before ACK')
  assert.ok(f.states.some(state => state.queue?.submittingMessageId === user.id), 'clients receive the current message association before ACK')
  assert.deepEqual(user.parts.map(part => part.type), ['text', 'file'])
  assert.equal(f.snapshots.length, 0, 'the user has not been acknowledged yet')
  acknowledge()
  await settledQueue(f)
  assert.equal(f.snapshots.length, 1)
  assert.deepEqual(f.snapshots[0].message, user)
  assert.ok(f.snapshots[0].eventSeq > pending.eventSeq)
  assert.equal(f.updates.some(update => update.update.sessionUpdate === 'user_message_chunk'), false, 'snapshot-capable clients never also receive user chunks')
  f.event('user_message', { message: 'hello' })
  f.event('model_delta', { text: 'ha' })
  f.event('model_delta', { text: 'ha' })
  f.event('tool_call', { id: 'tool', name: 'Bash', input: { command: 'echo hello' } }, 'tool')
  f.event('tool_result', { content: 'x'.repeat(70_000) }, 'tool')
  const running = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(f.snapshots.length, 1, 'the native echo does not announce a second user input')
  const deltas = f.updates.filter(update => update.update.sessionUpdate === 'agent_message_chunk')
  assert.equal(deltas.length, 2)
  assert.ok(deltas.every(update => Number.isSafeInteger(update._meta?.updateIndex)))
  assert.notDeepEqual(deltas[0]._meta, deltas[1]._meta, 'identical text still has distinct delivery positions')
  assert.equal(running.messages.filter(message => message.role === 'user').length, 1)
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await settledQueue(f)
  f.snapshots.length = 0
  await f.connection.agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: f.cwd, mcpServers: [] })
  assert.deepEqual(f.snapshots.map(item => item.message), running.messages, 'session/load also sends complete snapshots with the same identities')
  assert.equal(f.snapshots[1].toolCalls?.tool.outputTruncated, true, 'snapshot replay retains bounded tool previews')
  assert.equal(f.snapshots[1].toolCalls?.tool.output, running.toolCalls.tool.output)
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  rmSync(join(f.directory, 'replay.jsonl'))
  const rebuilt = new SessionStore(f.root)
  assert.equal(rebuilt.page('session').messages[0].queueMessageId, 'q-first', 'rebuilding history preserves the submission link')
  rebuilt.flushAll()
})

test('identical steers retain distinct queue identities in complete input snapshots and history', { timeout: 10000 }, async t => {
  const f = await fixture(t, {}, undefined, true)
  await queueCall(f, { action: 'add', id: 'initial', text: 'hello' })
  await f.messageSent
  await settledQueue(f)
  for (const id of ['first-steer', 'second-steer']) {
    await queueCall(f, { action: 'add', id, text: 'same instruction' })
    await queueCall(f, { action: 'sendNow', id })
  }
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  const users = page.messages.filter(message => message.role === 'user')
  assert.deepEqual(users.map(message => message.queueMessageId), ['initial', 'first-steer', 'second-steer'])
  assert.equal(new Set(users.map(message => message.id)).size, 3)
  assert.deepEqual(f.snapshots.map(item => item.message.queueMessageId), ['initial', 'first-steer', 'second-steer'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

test('retrying an unconfirmed queue item binds only the current attempt to the submitting state', { timeout: 10000 }, async t => {
  const f = await fixture(t, {}, undefined, true)
  f.engine.sendMessage = async (sessionId, message) => {
    f.emitter.emit('message', { sessionId, direction: 'out', message: { jsonrpc: '2.0', id: 100, method: 'session/sendMessage', params: { session_id: sessionId, message } } })
    throw new Error('lost acknowledgement')
  }
  await queueCall(f, { action: 'add', id: 'retry', text: 'hello' })
  assert.equal((await settledQueue(f)).dispatchingId, 'retry')
  const before = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(before.messages.filter(m => m.role === 'user').length, 1)
  let preparing!: () => void, dispatch!: () => void, sent!: () => void, acknowledge!: () => void
  const started = new Promise<void>(resolve => { preparing = resolve })
  const ready = new Promise<void>(resolve => { dispatch = resolve })
  const outbound = new Promise<void>(resolve => { sent = resolve })
  const ack = new Promise<void>(resolve => { acknowledge = resolve })
  f.engine.sendMessage = async (sessionId, message) => {
    preparing()
    await ready
    f.emitter.emit('message', { sessionId, direction: 'out', message: { jsonrpc: '2.0', id: 200, method: 'session/sendMessage', params: { session_id: sessionId, message } } })
    sent()
    await ack
    f.emitter.emit('message', { sessionId, direction: 'in', requestMethod: 'session/sendMessage', message: { jsonrpc: '2.0', id: 200, result: {} } })
  }
  const sending = queueCall(f, { action: 'sendNow', id: 'retry' })
  try {
    await started
    const preparingQueue = (await queueCall(f, { action: 'get' })).queue
    assert.equal(preparingQueue.submittingId, 'retry')
    assert.equal(preparingQueue.submittingMessageId, undefined, 'preparation cannot reuse the previous attempt')
    dispatch()
    await outbound
    const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
    const users = page.messages.filter(m => m.role === 'user')
    assert.equal(users.length, 2)
    assert.deepEqual(users.map(m => m.queueMessageId), ['retry', 'retry'])
    const queue = (await queueCall(f, { action: 'get' })).queue
    assert.equal(queue.submittingMessageId, users[1].id, 'only this attempt is sending, before its ACK arrives')
    assert.notEqual(queue.submittingMessageId, users[0].id)
    assert.ok(f.states.some(state => state.queue?.submittingMessageId === users[1].id), 'the association is pushed to clients without needing another queue query')
  } finally {
    dispatch()
    acknowledge()
    await sending
    f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  }
  assert.equal((await settledQueue(f)).submittingMessageId, undefined)
})

test('remembered model thinking persists as a selection preference without changing existing conversations', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const current = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(current.session.thinking, { enabled: true, effort: 'medium' })
  await agent.request('_monkeyai/preferences/model-thinking/set', { model: 'model', thinking: { enabled: true, effort: 'high' } })
  const config = await agent.request<{ models: { thinking: Record<string, ModelThinking> } }>('_monkeyai/config/get', {})
  assert.deepEqual(config.models.thinking.model, { enabled: true, effort: 'high' })
  assert.deepEqual(new LocalConfig(f.root, Buffer.alloc(32, 1)).modelThinking().model, { enabled: true, effort: 'high' })
  assert.deepEqual((await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })).session.thinking, current.session.thinking)
  assert.equal(f.modelSwitches.length, 0)
  assert.equal(f.thinkingChanges.length, 0)
  let created!: EngineCreateSessionParams
  f.engine.createSession = async (params) => {
    created = params
    return { sessionId: params.resume ?? 'remembered-session', model: 'wire-model' }
  }
  const next = await agent.request(acp.methods.agent.session.new, { cwd: f.cwd, mcpServers: [] })
  assert.deepEqual(next._meta?.thinking, { enabled: true, effort: 'high' })
  assert.deepEqual(created.modelConfig?.thinking, { enabled: true, effort: 'high' })
  await agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  await agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: '/workspace', mcpServers: [] })
  assert.deepEqual(created.modelConfig?.thinking, { enabled: true, effort: 'medium' })
  await agent.request('_monkeyai/preferences/model-thinking/set', { model: 'model', thinking: { enabled: false } })
  assert.deepEqual(new LocalConfig(f.root, Buffer.alloc(32, 1)).modelThinking().model, { enabled: false })
  await assert.rejects(agent.request('_monkeyai/preferences/model-thinking/set', { model: 'missing', thinking: { enabled: true, effort: 'medium' } }))
  await assert.rejects(agent.request('_monkeyai/preferences/model-thinking/set', { model: 'model', thinking: { enabled: true, effort: 'invalid' } }))
  assert.deepEqual(new LocalConfig(f.root, Buffer.alloc(32, 1)).modelThinking().model, { enabled: false })
})

test('conversations without a project or folder receive isolated workspaces that survive reopening and only go with the session when asked', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const calls: EngineCreateSessionParams[] = []
  let count = 0
  f.engine.createSession = async (params) => {
    calls.push(params)
    return { sessionId: params.resume ?? 'plain-' + ++count, model: 'wire-model' }
  }
  const create = () => agent.request(acp.methods.agent.session.new, { cwd: '', mcpServers: [], _meta: { model: 'model' } })
  const first = await create()
  const second = await create()
  const firstCwd = first._meta?.cwd as string
  const secondCwd = second._meta?.cwd as string
  assert.equal(first._meta?.isDefaultWorkspace, true)
  assert.equal(first._meta?.projectId, undefined)
  assert.equal(statSync(firstCwd).isDirectory(), true)
  assert.equal(dirname(firstCwd), join(f.root, 'workspaces'))
  assert.match(basename(firstCwd), /^chat-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'the directory name is a UUID like every other id here, not a six-character mkdtemp tail')
  assert.notEqual(firstCwd, secondCwd)
  assert.equal(calls[0].cwd, firstCwd)
  assert.deepEqual(await agent.request('_monkeyai/projects/list', {}), [])
  assert.equal(JSON.parse(readFileSync(join(f.root, 'prefs.json'), 'utf8')).last_workspace, f.cwd)
  await agent.request(acp.methods.agent.session.close, { sessionId: first.sessionId })
  await agent.request(acp.methods.agent.session.load, { sessionId: first.sessionId, cwd: '', mcpServers: [] })
  assert.equal(calls.at(-1)?.cwd, firstCwd)
  const history = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: first.sessionId })
  assert.equal(history.session.isDefaultWorkspace, true)
  assert.equal(history.session.cwd, firstCwd)
  const list = await agent.request(acp.methods.agent.session.list, {})
  assert.equal(list.sessions.find((session) => session.sessionId === first.sessionId)?._meta?.isDefaultWorkspace, true)
  writeFileSync(join(firstCwd, 'notes.txt'), 'Generated in the conversation workspace')
  // 默认只删会话记录：工作区和里面的产物留着
  await agent.request(acp.methods.agent.session.delete, { sessionId: first.sessionId })
  assert.equal(readFileSync(join(firstCwd, 'notes.txt'), 'utf8'), 'Generated in the conversation workspace', 'plain deletion keeps the conversation workspace')
  // 没产生过文件的空工作区不值得留：不勾也顺手收掉，免得越积越多
  const empty = await create()
  const emptyCwd = empty._meta?.cwd as string
  assert.deepEqual(readdirSync(emptyCwd), [])
  await agent.request(acp.methods.agent.session.delete, { sessionId: empty.sessionId })
  assert.equal(existsSync(emptyCwd), false, 'an empty workspace is removed even without the switch')
  // 勾了“同时删除工作区”才连目录一起删（单删走 _meta，批删是参数）；别的对话的工作区不受影响
  const third = await create()
  const thirdCwd = third._meta?.cwd as string
  await agent.request(acp.methods.agent.session.delete, { sessionId: second.sessionId, _meta: { deleteWorkspace: true } })
  assert.equal(existsSync(secondCwd), false, 'the conversation workspace goes with the session when asked')
  assert.equal(statSync(thirdCwd).isDirectory(), true, 'other conversations keep their workspaces')
  const batch = await agent.request<{ deleted: string[]; failed: unknown[] }>('_monkeyai/sessions/delete', { sessionIds: [third.sessionId], deleteWorkspace: true })
  assert.deepEqual(batch, { deleted: [third.sessionId], failed: [] })
  assert.equal(existsSync(thirdCwd), false, 'batch deletion honours the same switch')
  // 项目和文件夹是用户自己的目录：就算勾了删工作区也不动里面的文件
  const kept = join(f.cwd, 'keep.txt')
  writeFileSync(kept, 'User file in a folder session')
  await agent.request(acp.methods.agent.session.delete, { sessionId: 'session', _meta: { deleteWorkspace: true } })
  assert.equal(readFileSync(kept, 'utf8'), 'User file in a folder session')
})

test('failed default-workspace creation removes only empty directories', async (t) => {
  const f = await fixture(t)
  let cwd = ''
  f.engine.createSession = async (params) => {
    cwd = params.cwd
    throw new Error('creation failed')
  }
  await assert.rejects(f.connection.agent.request(acp.methods.agent.session.new, { cwd: '', mcpServers: [] }))
  assert.equal(existsSync(cwd), false)
  f.engine.createSession = async (params) => {
    cwd = params.cwd
    writeFileSync(join(cwd, 'output.txt'), 'retained')
    throw new Error('creation failed after writing')
  }
  await assert.rejects(f.connection.agent.request(acp.methods.agent.session.new, { cwd: '', mcpServers: [] }))
  assert.equal(readFileSync(join(cwd, 'output.txt'), 'utf8'), 'retained')
})

test('successful file changes reach live ACP updates, history, and the file preview endpoint', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const path = join(f.root, 'result.html')
  writeFileSync(path, '<h1>Result</h1>')
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Create a page' }] })
  await f.messageSent
  f.event('tool_call', { id: 'write', name: 'Write', input: { file_path: path, content: '<h1>Result</h1>' } })
  f.event('tool_result', { content: 'Created result.html', is_error: false }, 'write')
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.files?.[0].path, path)
  assert.equal(page.messages.at(-1)?.files?.[0].toolCallId, 'write')
  const update = f.updates.find(event => event.update.sessionUpdate === 'tool_call_update' && event.update.toolCallId === 'write')
  assert.deepEqual(update?._meta?.files, page.session.files)
  assert.deepEqual(update?._meta?.messageFiles, page.messages.at(-1)?.files)
  const preview = await agent.request<any>('_monkeyai/session/files/preview', { sessionId: 'session', path, toolCallId: 'write' })
  assert.equal(preview.content, '<h1>Result</h1>')
  assert.equal(preview.kind, 'html')
  await assert.rejects(agent.request('_monkeyai/session/files/preview', { sessionId: 'session', path: join(f.root, 'auth.json') }))
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
})

test('generated titles reach ACP, session listings and persisted metadata after the placeholder is set', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Please help with login' }] })
  await f.messageSent
  f.event('session_summary', { summary: 'Fix login' })
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.title, 'Fix login')
  assert.deepEqual(
    f.updates.filter((event) => event.update.sessionUpdate === 'session_info_update').map((event) => (event.update as any).title),
    ['Fix login'],
  )
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  f.event('session_summary', { summary: 'Fix login and add coverage' })
  const list = await agent.request(acp.methods.agent.session.list, {})
  assert.equal(list.sessions[0].title, 'Fix login and add coverage')
  assert.deepEqual(
    f.updates.filter((event) => event.update.sessionUpdate === 'session_info_update').map((event) => (event.update as any).title),
    ['Fix login', 'Fix login and add coverage'],
  )
  await agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  const reopened = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(reopened.session.title, 'Fix login and add coverage')
})

test('renaming publishes local title state and protects it from later generated summaries after reopening', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  f.event('session_summary', { summary: 'Generated title' })
  const journal = readFileSync(join(f.directory, 'events.jsonl'), 'utf8')
  await agent.request('_monkeyai/session/rename', { sessionId: 'session', title: 'My task' })
  assert.equal(f.states.at(-1)?.state.title, 'My task')
  assert.equal(readFileSync(join(f.directory, 'events.jsonl'), 'utf8'), journal)
  await agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  await agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: '/workspace', mcpServers: [] })
  f.event('session_summary', { summary: 'Later generated title' })
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.title, 'My task')
  assert.equal(page.session.titleSource, 'user')
  assert.deepEqual(
    f.updates.filter((event) => event.update.sessionUpdate === 'session_info_update').map((event) => (event.update as any).title),
    ['Generated title'],
  )
})

test('clearing a manual title restores the latest generated title', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  f.event('session_summary', { summary: 'Generated title' })
  await agent.request('_monkeyai/session/rename', { sessionId: 'session', title: 'My task' })
  f.event('session_summary', { summary: 'Later generated title' })
  const restored = await agent.request<{ title: string; titleSource?: string }>('_monkeyai/session/rename', { sessionId: 'session', title: '' })
  assert.deepEqual(restored, { title: 'Later generated title', titleSource: 'agent' })
  assert.deepEqual(f.states.at(-1)?.state, { title: 'Later generated title', titleSource: 'agent' })
  await agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  await agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: '/workspace', mcpServers: [] })
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.title, 'Later generated title')
  assert.equal(page.session.titleSource, 'agent')
})

test('rejected project requests carry their reason instead of an Internal error envelope', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const reason = async (params: unknown) => {
    const error = await agent.request('_monkeyai/projects/create', params).then(() => null, (e: unknown) => e)
    assert.ok(error instanceof acp.RequestError, 'the client receives a structured request error')
    assert.equal(error.code, -32602, 'a rejected folder is invalid input, not an internal failure')
    assert.notEqual(error.message, 'Internal error')
    return (error.data as { reason?: string } | undefined)?.reason
  }
  await agent.request('_monkeyai/projects/create', { name: 'Project', cwd: f.root })
  assert.equal(await reason({ name: 'Again', cwd: f.root }), 'project_folder_exists')
  assert.equal(await reason({ name: 'Missing', cwd: join(f.root, 'absent') }), 'project_folder_invalid')
  assert.equal(await reason({ name: ' ', cwd: f.root }), 'project_name_invalid')
  const notFound = await agent.request('_monkeyai/projects/move', { id: 'absent', beforeId: null }).then(() => null, (e: unknown) => e)
  assert.equal((notFound as acp.RequestError).data && ((notFound as acp.RequestError).data as { reason?: string }).reason, 'project_not_found')
})

test('tasks created from a project preserve its ID and folder in history and session listings', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const project = await agent.request<Project>('_monkeyai/projects/create', { name: 'Project', cwd: f.root })
  assert.deepEqual(await agent.request('_monkeyai/projects/list', {}), [project])
  let creation!: EngineCreateSessionParams
  f.engine.createSession = async (params) => {
    creation = params
    return { sessionId: 'project-task', model: 'wire-model' }
  }
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: '/unrelated', mcpServers: [], _meta: { projectId: project.id } }))
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: project.cwd, mcpServers: [], _meta: { projectId: 'unknown' } }))
  const task = await agent.request(acp.methods.agent.session.new, { cwd: project.cwd, mcpServers: [], _meta: { projectId: project.id, model: 'model' } })
  assert.equal(creation.cwd, project.cwd)
  assert.equal(task._meta?.projectId, project.id)
  await agent.request(acp.methods.agent.session.close, { sessionId: task.sessionId })
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: task.sessionId })
  assert.equal(page.session.projectId, project.id)
  assert.equal(page.session.cwd, project.cwd)
  const list = await agent.request(acp.methods.agent.session.list, {})
  assert.equal(list.sessions.find((session) => session.sessionId === task.sessionId)?._meta?.projectId, project.id)
})

test('renaming a project keeps its tasks and removing it keeps them too, only dropping the bookmark', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const project = await agent.request<Project>('_monkeyai/projects/create', { name: 'Project', cwd: f.root })
  f.engine.createSession = async () => ({ sessionId: 'project-task', model: 'wire-model' })
  const task = await agent.request(acp.methods.agent.session.new, { cwd: project.cwd, mcpServers: [], _meta: { projectId: project.id, model: 'model' } })
  await agent.request(acp.methods.agent.session.close, { sessionId: task.sessionId })

  const renamed = await agent.request<Project>('_monkeyai/projects/update', { id: project.id, name: 'Renamed' })
  assert.equal(renamed.name, 'Renamed')
  assert.equal(renamed.cwd, project.cwd, 'renaming never moves the folder')
  const afterRename = await agent.request(acp.methods.agent.session.list, {})
  assert.equal(afterRename.sessions.find((s) => s.sessionId === task.sessionId)?._meta?.projectId, project.id)

  assert.deepEqual(await agent.request('_monkeyai/projects/remove', { id: project.id }), [])
  assert.deepEqual(await agent.request('_monkeyai/projects/list', {}), [])
  const afterRemove = await agent.request(acp.methods.agent.session.list, {})
  const kept = afterRemove.sessions.find((s) => s.sessionId === task.sessionId)
  assert.ok(kept, 'removing the bookmark must not delete the tasks that used it')
  assert.equal(kept._meta?.projectId, project.id, 'the stale ID stays on the session; the sidebar groups by existing projects')
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: task.sessionId })
  assert.equal(page.session.cwd, project.cwd, 'the task keeps working in the same folder')
})

test('pointing a project at the folder it was moved to brings its existing tasks along, with no migration step', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const folder = join(f.root, 'project')
  const moved = join(f.root, 'project-moved')
  mkdirSync(folder)
  const project = await agent.request<Project>('_monkeyai/projects/create', { name: 'Project', cwd: folder })
  const creations: EngineCreateSessionParams[] = []
  f.engine.createSession = async (params) => {
    creations.push(params)
    return { sessionId: 'project-task', model: 'wire-model' }
  }
  const task = await agent.request(acp.methods.agent.session.new, { cwd: project.cwd, mcpServers: [], _meta: { projectId: project.id, model: 'model' } })

  renameSync(folder, moved)
  const relocated = await agent.request<Project>('_monkeyai/projects/update', { id: project.id, cwd: moved })
  assert.equal(relocated.id, project.id, 'the bookmark keeps its identity, so the task stays attached to it')
  assert.equal(relocated.missing, undefined)

  // 会话记录里还是旧路径，没有任何批量改写；它在下一次真正要用工作目录时自己接上
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: task.sessionId, prompt: [{ type: 'text', text: 'Go' }] })
  await f.messageSent
  f.emit('turnStopped', { sessionId: 'project-task', stopReason: 'complete' })
  await prompt

  const resumed = creations.at(-1)!
  assert.equal(resumed.resume, task.sessionId, 'the engine instance bound to the old folder is rebuilt, not reused')
  assert.equal(resumed.cwd, relocated.cwd, 'resume carries the new folder; the engine would otherwise fall back to the one it recorded')
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: task.sessionId })
  assert.equal(page.session.cwd, relocated.cwd, 'and the move is persisted, so it survives a reload')
})

test('a project folder renamed behind the app fails loudly up front instead of deep inside the engine', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const folder = join(f.root, 'project')
  const renamed = join(f.root, 'project-renamed')
  mkdirSync(folder)
  const project = await agent.request<Project>('_monkeyai/projects/create', { name: 'Project', cwd: folder })
  let resumes = 0
  f.engine.createSession = async () => {
    resumes++
    return { sessionId: 'project-task', model: 'wire-model' }
  }
  const task = await agent.request(acp.methods.agent.session.new, { cwd: project.cwd, mcpServers: [], _meta: { projectId: project.id, model: 'model' } })

  renameSync(folder, renamed)
  const missing = (error: unknown) => JSON.stringify(error).includes('project_folder_missing')

  assert.equal((await agent.request<Project[]>('_monkeyai/projects/list', {}))[0].missing, true, 'the sidebar can tell the bookmark went stale')
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: project.cwd, mcpServers: [], _meta: { projectId: project.id, model: 'model' } }), missing)

  // 引擎 resume 不校验 cwd，会话会照常起来，直到第一次读写文件才炸；这一轮必须在那之前就被拦下
  const before = resumes
  await assert.rejects(agent.request(acp.methods.agent.session.prompt, { sessionId: task.sessionId, prompt: [{ type: 'text', text: 'Go' }] }), missing)
  assert.equal(resumes, before, 'the engine is never asked to work in a folder that is gone')

  // 历史全在本机记录里，读它不碰文件系统，所以文件夹没了也照样能看
  const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: task.sessionId })
  assert.equal(page.session.cwd, project.cwd)

  // 从待发送队列派发失败时，原因要记进 lastError：转录直接显示这个字符串，
  // 留下 "Invalid params" 信封的话，用户看到的就是一句什么也没说的报错
  await agent.request('_monkeyai/session/queue', { sessionId: task.sessionId, action: 'add', id: 'queued', text: 'Go', sendIfIdle: true })
  let lastError: string | undefined
  for (let i = 0; i < 200 && !lastError; i++) {
    lastError = (await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: task.sessionId })).session.lastError
    if (!lastError) await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(lastError, 'project_folder_missing')

  renameSync(renamed, folder)
  assert.equal((await agent.request<Project[]>('_monkeyai/projects/list', {}))[0].missing, undefined, 'putting the folder back needs no repair step')
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: task.sessionId, prompt: [{ type: 'text', text: 'Go' }] })
  await f.messageSent
  f.emit('turnStopped', { sessionId: 'project-task', stopReason: 'complete' })
  await prompt
})

test('raw engine content and interactions are journaled while ACP and history reads stay out of the log', async (t) => {
  const f = await fixture(t)
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Question' }] })
  await f.messageSent
  f.event('model_delta', { text: 'Hello' })
  f.event('model_delta', { text: ' world' })
  f.event('thinking_delta', { text: 'reasoning' })
  f.event('tool_call', { id: 'tool', name: 'Read', input: { file_path: '/workspace/file' } })
  let done = f.responded()
  f.emit('permission', { sessionId: 'session', requestId: 'permission', toolCallId: 'tool', tool: 'Read', input: { file_path: '/workspace/file' } })
  await done
  done = f.responded()
  f.emit('question', { sessionId: 'session', requestId: 'question', questions: [{ header: 'choice', question: 'Which?', options: [{ label: 'A' }] }] })
  await done
  f.event('tool_result', { content: 'File result', is_error: false }, 'tool')
  f.event('thinking_delta', { text: 'after tool reasoning' })
  f.event('model_delta', { text: 'After tool' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(page.messages[0].parts, [{ type: 'text', text: 'Question' }])
  assert.deepEqual(page.messages[1].parts, [
    { type: 'text', text: 'Hello world' },
    { type: 'thought', text: 'reasoning' },
    { type: 'tool_call', toolCallId: 'tool' },
    { type: 'thought', text: 'after tool reasoning' },
    { type: 'text', text: 'After tool' },
  ])
  assert.equal(page.toolCalls.tool.output, 'File result')
  // 回复的时间戳跟着它最后一段内容走，所以实时推送里对齐历史的是最后一条分片
  const liveReply = f.updates.filter(event => event.update.sessionUpdate === 'agent_message_chunk').at(-1)
  assert.equal(liveReply?._meta?.messageAt, page.messages[1].at, 'live timestamps match persisted history')
  assert.deepEqual(readdirSync(f.directory).sort(), ['events.jsonl', 'meta.json', 'replay.jsonl'])
  const events = f.readEvents()
  assert.equal(events.filter((e) => e.message.method === 'session/sendMessage').length, 1)
  assert.equal(events.filter((e) => e.message.method === 'turn/stopped').length, 1)
  assert.equal(events.filter((e) => e.message.method === 'permission/request').length, 1)
  assert.equal(events.filter((e) => e.message.method === 'permission/respond').length, 1)
  assert.equal(events.filter((e) => e.message.method === 'question/request').length, 1)
  assert.equal(events.filter((e) => e.message.method === 'question/respond').length, 1)
  assert.equal(JSON.stringify(events).includes('_monkeyai/'), false)
  assert.equal(
    events.some((e) => e.message.method === 'session/update'),
    false,
  )
  assert.equal(events.find((e) => e.requestMethod === 'session/sendMessage')?.message.id, events.find((e) => e.message.method === 'session/sendMessage')?.message.id)
  assert.equal(JSON.stringify(events).includes('gateway-secret'), false)
  const before = readFileSync(join(f.directory, 'events.jsonl'), 'utf8')
  await f.connection.agent.request('_monkeyai/session/rename', { sessionId: 'session', title: 'Renamed' })
  await f.connection.agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: '/workspace', mcpServers: [] })
  await f.connection.agent.request('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(
    f.updates.filter((event) => event._meta?.replay).map((event) => event.update.sessionUpdate),
    ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call_update', 'agent_thought_chunk', 'agent_message_chunk'],
  )
  for (const event of f.updates.filter(event => event._meta?.replay)) {
    assert.equal(event._meta?.messageAt, page.messages.find(message => message.id === event._meta?.messageId)?.at)
  }
  assert.equal(readFileSync(join(f.directory, 'events.jsonl'), 'utf8'), before)
})

test('file attachments become copied path references and survive journal replay with their original names', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'monkeyai-attachment-workspace-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const f = await fixture(t, {}, cwd)
  const name = '会议 notes #100%.md'
  const path = join(cwd, name)
  const content = 'The attached document.\n' + '大文件'.repeat(40000)
  writeFileSync(path, content)
  const uri = pathToFileURL(path).href
  const copied: string[] = []
  for (const text of ['Read these notes', '']) {
    const sent = f.nextMessage()
    const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId: 'session',
      prompt: [...(text ? [{ type: 'text' as const, text }] : []), { type: 'resource_link', name, uri }],
    })
    await sent
    const request = f.readEvents().filter((event) => event.message.method === 'session/sendMessage').at(-1)!
    assert.equal(request.message.params?.mentions, undefined)
    const input = splitAttachmentMessage(String(request.message.params?.message), cwd)
    assert.equal(input.text, text)
    assert.equal(input.files.length, 1)
    assert.equal(input.files[0]!.name, name)
    assert.equal(readFileSync(fileURLToPath(input.files[0]!.uri), 'utf8'), content)
    assert.notEqual(input.files[0]!.uri, uri)
    copied.push(input.files[0]!.uri)
    assert.ok(!String(request.message.params?.message).includes('The attached document.'))
    f.event('user_message', { message: request.message.params?.message })
    f.event('model_delta', { text: 'Done' })
    f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
    await prompt
  }
  rmSync(path)
  assert.notEqual(copied[0], copied[1])
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.messages.length, 4)
  assert.deepEqual(page.messages[0].parts, [{ type: 'text', text: 'Read these notes' }, { type: 'file', name, uri: copied[0] }])
  assert.deepEqual(page.messages[2].parts, [{ type: 'file', name, uri: copied[1] }])
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  await f.connection.agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd, mcpServers: [] })
  const links = f.updates.filter((event) => event._meta?.replay && event.update.sessionUpdate === 'user_message_chunk' && event.update.content.type === 'resource_link')
  assert.equal(links.length, 2)
  assert.deepEqual((links[0].update as any).content, { type: 'resource_link', name, uri: copied[0] })
  assert.equal(readFileSync(fileURLToPath(copied[0]!), 'utf8'), content)
  await assert.rejects(f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [] }))
})

for (const action of ['cancel', 'close'] as const) {
  test(`${action} during attachment preparation never sends a late message or leaves partial files`, { timeout: 5000 }, async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'monkeyai-attachment-cancel-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const f = await fixture(t, {}, cwd)
    const file = join(cwd, 'file.bin')
    writeFileSync(file, Buffer.from([0, 255]))
    let begin!: () => void, release!: () => void
    const started = new Promise<void>((resolve) => { begin = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const originalCopy = fsPromises.copyFile
    const copying = t.mock.method(fsPromises, 'copyFile', async (...args: Parameters<typeof originalCopy>) => {
      begin()
      await gate
      return originalCopy(...args)
    })
    syncBuiltinESMExports()
    t.after(() => { release(); copying.mock.restore(); syncBuiltinESMExports() })
    const sending = t.mock.method(f.engine, 'sendMessage', async () => {})
    const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'resource_link', name: 'file.bin', uri: pathToFileURL(file).href }] })
    await started
    if (action === 'cancel') await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
    else await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
    assert.equal((await prompt).stopReason, 'cancelled')
    release()
    const directory = join(cwd, '.monkeyai/uploads')
    for (let attempt = 0; attempt < 100 && readdirSync(directory).some((name) => name.startsWith('attachment-')); attempt++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(readdirSync(directory), ['.gitignore'])
    assert.equal(sending.mock.callCount(), 0)
  })
}

test('attachment preparation errors retain their reason in the ACP response and release the conversation', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'monkeyai-attachment-error-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const f = await fixture(t, {}, cwd)
  await assert.rejects(f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'resource_link', name: 'missing.jpg', uri: pathToFileURL(join(cwd, 'missing.jpg')).href }] }), /attachment_unavailable: missing.jpg/)
  const sent = f.nextMessage()
  const retry = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Retry without attachments' }] })
  await sent
  f.event('model_delta', { text: 'Done' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  assert.equal((await retry).stopReason, 'end_turn')
})

test('permission selection is applied at creation, persisted on change, and can change during a turn', async (t) => {
  const f = await fixture(t, { mode: 'plan' })
  const agent = f.connection.agent
  assert.deepEqual(f.creationModes, ['plan'])
  const currentMode = async () => (await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })).session.mode
  assert.equal(await currentMode(), 'plan')
  await agent.request(acp.methods.agent.session.setMode, { sessionId: 'session', modeId: 'bypassPermissions' })
  assert.equal(await currentMode(), 'bypassPermissions')
  assert.equal(f.modeChanges.at(-1), 'bypassPermissions')
  await agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  await agent.request(acp.methods.agent.session.setMode, { sessionId: 'session', modeId: 'default' })
  assert.equal(f.creationModes.at(-1), 'bypassPermissions')
  assert.equal(await currentMode(), 'default')
  await assert.rejects(agent.request(acp.methods.agent.session.setMode, { sessionId: 'session', modeId: 'invalid' }))
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: f.cwd, mcpServers: [], _meta: { mode: 'invalid' } }))
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Work' }] })
  await f.messageSent
  // 引擎支持轮次进行中切换权限模式：不用等空闲，切换立即持久化
  await agent.request(acp.methods.agent.session.setMode, { sessionId: 'session', modeId: 'auto' })
  assert.equal(await currentMode(), 'auto')
  assert.equal(f.modeChanges.at(-1), 'auto')
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  f.engine.switchMode = async () => {
    throw new Error('mode rejected')
  }
  await assert.rejects(agent.request(acp.methods.agent.session.setMode, { sessionId: 'session', modeId: 'default' }))
  assert.equal(await currentMode(), 'auto')
})

test('cancel records its incoming notification and commits partial output as an interrupted replay', async (t) => {
  const f = await fixture(t)
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Question' }] })
  await f.messageSent
  f.event('model_delta', { text: 'Partial' })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  const result = await prompt
  assert.equal(result.stopReason, 'cancelled')
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.status, 'interrupted')
  assert.deepEqual(page.messages.at(-1)?.parts, [{ type: 'text', text: 'Partial' }])
  assert.ok(f.readEvents().some((e) => e.message.method === 'cancel' && e.direction === 'out'))
})

test('standalone background notifications are persisted without leaving an unfinished turn', async (t) => {
  const f = await fixture(t)
  f.event('task_notification', { description: 'background', status: 'completed' })
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.ok(page.messages[0].parts.some((part) => part.type === 'thought' && part.text.includes('background')))
  assert.equal(page.session.status, 'created')
  assert.equal(JSON.parse(readFileSync(join(f.directory, 'meta.json'), 'utf8')).message_count, 1)
})

test('a notification turn records which background tasks woke it, live and after replay', async (t) => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session' })
  f.event('task_notification', { task_type: 'process', task_id: 'p1', description: '下载 installer', status: 'completed', exit_code: 0 })
  f.event('task_notification', { task_type: 'agent', agent_id: 'a1', description: '分析符号', status: 'error' })
  const tasks = [{ type: 'process', subject: '下载 installer', status: 'completed' }, { type: 'agent', subject: '分析符号', status: 'error' }]
  const live = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(live.messages[0].origin, { type: 'notification', tasks })
  assert.deepEqual(f.updates.at(-1)?._meta?.messageOrigin, { type: 'notification', tasks })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  rmSync(join(f.directory, 'replay.jsonl'))
  await f.connection.agent.request(acp.methods.agent.session.load, { sessionId: 'session', cwd: '/workspace', mcpServers: [] })
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(page.messages[0].origin, { type: 'notification', tasks })
})

test('engine exit interrupts a background turn and finalizes unfinished tools', async (t) => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session' })
  f.event('model_delta', { text: 'background output' })
  f.event('tool_call', { id: 'tool', name: 'Read', input: { file_path: '/workspace/file' } })
  f.emit('exit', 1)
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.status, 'interrupted')
  assert.deepEqual(page.messages[0].parts, [
    { type: 'text', text: 'background output' },
    { type: 'tool_call', toolCallId: 'tool' },
  ])
  assert.equal(page.toolCalls.tool.status, 'failed')
  assert.equal(JSON.parse(readFileSync(join(f.directory, 'meta.json'), 'utf8')).message_count, 1)
})

test('a sub-agent becomes its own child session: its events never enter the parent transcript or log, and the parent turn keeps going', async (t) => {
  const f = await fixture(t)
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Question' }] })
  await f.messageSent
  f.event('tool_call', { id: 'agent-call', name: 'Agent', input: { description: '审查改动', prompt: 'review', subagent_type: 'explore' } }, 'agent-call')
  f.event('model_delta', { text: 'parent output' })
  const stamps = { parent_session_id: 'session', parent_tool_call_id: 'agent-call', parent_name: 'reviewer', parent_agent_type: 'explore', parent_description: '审查改动' }
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'user_message', data: { message: 'review' } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'model_delta', data: { text: 'child output' }, native_extra: [1, 2] })
  // 之后的事件哪怕只带自己的 session_id 也归到子会话
  f.raw('event/stream', { session_id: 'child', type: 'model_delta', data: { text: ' more' } })
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.status, 'running')
  assert.deepEqual(page.messages[1].parts, [{ type: 'tool_call', toolCallId: 'agent-call' }, { type: 'text', text: 'parent output' }])
  assert.equal(f.readEvents().some((e) => e.message.params?.session_id === 'child'), false, 'child events are not archived in the parent log')
  const task = page.session.tasks?.[0]
  assert.deepEqual({ ...task, startedAt: 0 }, { id: 'agent-call', type: 'agent', status: 'running', subject: '审查改动', agentType: 'explore', background: false, toolCallId: 'agent-call', sessionId: 'child', startedAt: 0 })
  const child = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.deepEqual(child.session.parent, { sessionId: 'session', toolCallId: 'agent-call' })
  assert.deepEqual(child.session.agent, { type: 'explore', name: 'reviewer', description: '审查改动' })
  assert.equal(child.session.title, '审查改动')
  assert.equal(child.session.status, 'running')
  assert.deepEqual(child.messages.map((m) => [m.role, m.parts]), [['user', [{ type: 'text', text: 'review' }]], ['assistant', [{ type: 'text', text: 'child output more' }]]])
  const announced = f.states.find((state) => state.sessionId === 'child')
  assert.equal(announced?.state.parent?.sessionId, 'session', 'clients learn about the child session from a state notification carrying its identity')
  assert.equal(announced?.state.cwd, child.session.cwd)
  // 同步子代理的结果回到父会话：任务收尾，子会话结束
  f.event('agent_result', { status: 'completed', agentId: 'agent-1', agentType: 'explore', sessionId: 'child', content: 'child output more' }, 'agent-call')
  f.event('tool_result', { tool: 'Agent', content: JSON.stringify({ status: 'completed', agentId: 'agent-1', agentType: 'explore', content: 'child output more' }), is_error: false }, 'agent-call')
  const settled = (await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })).session.tasks![0]
  assert.equal(settled.status, 'completed')
  assert.equal(settled.agentId, 'agent-1')
  assert.ok(settled.finishedAt)
  const finished = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.equal(finished.session.status, 'idle')
  assert.equal(finished.messages.length, 2, 'the child turn was finalized without a turn/stopped from the engine')
  assert.deepEqual(finished.messages[1].parts, [{ type: 'text', text: 'child output more' }])
  assert.ok(f.states.some((state) => state.sessionId === 'session' && state.state.tasks?.[0]?.status === 'completed'), 'task changes are broadcast with the parent state')
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
})

test('a late send failure after engine exit cannot overwrite the interrupted turn', async (t) => {
  const f = await fixture(t)
  const originalSend = f.engine.sendMessage.bind(f.engine)
  let fail!: (error: Error) => void
  f.engine.sendMessage = async (...args) => {
    await originalSend(...args)
    await new Promise<void>((_, reject) => {
      fail = reject
    })
  }
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Question' }] })
  await f.messageSent
  await new Promise((resolve) => setImmediate(resolve))
  f.event('model_delta', { text: 'partial' })
  const journal = readFileSync(join(f.directory, 'events.jsonl'), 'utf8')
  f.emit('exit', 1)
  fail(new Error('engine exited'))
  assert.equal((await prompt).stopReason, 'cancelled')
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.status, 'interrupted')
  assert.equal(readFileSync(join(f.directory, 'events.jsonl'), 'utf8'), journal)
})

test('session thinking changes are blocked during a turn and the next prompt waits for an idle change', async (t) => {
  const f = await fixture(t, { model: 'model', thinking: { enabled: true, effort: 'high' } })
  const agent = f.connection.agent
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'First' }] })
  await f.messageSent
  assert.deepEqual(f.sentConfigs[0]?.thinking, { enabled: true, effort: 'high' })
  await assert.rejects(agent.request('_monkeyai/session/thinking/set', { sessionId: 'session', thinking: { enabled: true, effort: 'medium' } }))
  assert.equal(f.thinkingChanges.length, 0)
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  let entered!: () => void
  const switching = new Promise<void>((resolve) => {
    entered = resolve
  })
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  f.setThinkingHook(async () => {
    entered()
    await gate
  })
  const change = agent.request('_monkeyai/session/thinking/set', { sessionId: 'session', thinking: { enabled: true, effort: 'medium' } })
  await switching
  const sent = f.nextMessage()
  const next = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Next' }] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.sentConfigs.length, 1)
  release()
  await change
  await sent
  assert.deepEqual(f.sentConfigs[1]?.thinking, { enabled: true, effort: 'medium' })
  assert.equal(f.modelSwitches.length, 0)
  assert.ok(f.readEvents().some((event) => event.message.method === 'session/setThinking'))
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await next
})

test('a failed session thinking change leaves its previous setting effective', async (t) => {
  const f = await fixture(t, { model: 'model', thinking: { enabled: true, effort: 'high' } })
  const reason = 'thinking effort "max" is not supported by this model (supported: minimal, low, medium, high, xhigh)'
  f.setThinkingHook(async () => {
    throw new EngineRpcError(-32000, reason)
  })
  await assert.rejects(f.connection.agent.request('_monkeyai/session/thinking/set', { sessionId: 'session', thinking: { enabled: true, effort: 'max' } }), (error: any) => error.code === -32000 && error.message === reason)
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(page.session.thinking, { enabled: true, effort: 'high' })
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Question' }] })
  await f.messageSent
  assert.equal(f.thinkingChanges.length, 1)
  assert.deepEqual(f.sentConfigs[0]?.thinking, { enabled: true, effort: 'high' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
})

test('session/new rejects relative or missing working directories and accepts existing ones', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const reason = (error: unknown) => JSON.stringify(error).includes('invalid_cwd')
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: 'relative/dir', mcpServers: [] }), reason)
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: join(f.root, 'missing'), mcpServers: [] }), reason)
  await assert.rejects(agent.request(acp.methods.agent.session.new, { cwd: join(f.root, 'prefs.json'), mcpServers: [] }), reason)
  const another = join(f.root, 'another')
  mkdirSync(another)
  f.engine.createSession = async () => ({ sessionId: 'another-session', model: 'wire-model' })
  const created = await agent.request(acp.methods.agent.session.new, { cwd: another, mcpServers: [] })
  assert.equal(created._meta?.cwd, another)
})

test('a sub-agent on the atomic stream (no token deltas) still projects as one turn, and rebuilding its replay keeps the transcript and its final status', async (t) => {
  const f = await fixture(t)
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Fan out' }] })
  await f.messageSent
  f.event('tool_call', { id: 'agent-call', name: 'Agent', input: { description: '摸清前端', prompt: '你是一个只读的代码探索代理。请总结前端结构。', subagent_type: 'explore' } }, 'agent-call')
  // 并发时的 atomic 转发：只有完整的原子事件（用户输入、工具调用与结果、model_done），没有逐字文本
  const stamps = { parent_session_id: 'session', parent_tool_call_id: 'agent-call', parent_name: 'frontend-explorer', parent_agent_type: 'explore', parent_description: '摸清前端' }
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'user_message', data: { message: '你是一个只读的代码探索代理。请总结前端结构。' } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'tool_call', tool_call_id: 'read-1', data: { id: 'read-1', name: 'Read', input: { file_path: '/w/src/main.tsx' } } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'tool_result', tool_call_id: 'read-1', data: { tool: 'Read', content: 'code', is_error: false } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'model_done', data: { text: '前端在 apps/web，分 app、pages、widgets 几层。', thinking: '' } })
  const running = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.deepEqual(running.messages.map((m) => [m.role, m.parts]), [
    ['user', [{ type: 'text', text: '你是一个只读的代码探索代理。请总结前端结构。' }]],
    ['assistant', [{ type: 'tool_call', toolCallId: 'read-1' }, { type: 'text', text: '前端在 apps/web，分 app、pages、widgets 几层。' }]],
  ], 'model_done fills in the text that was never streamed')
  f.event('agent_result', { status: 'completed', agentId: 'agent-2', agentType: 'explore', sessionId: 'child', content: '前端在 apps/web，分 app、pages、widgets 几层。' }, 'agent-call')
  f.event('tool_result', { tool: 'Agent', content: JSON.stringify({ status: 'completed', agentId: 'agent-2', agentType: 'explore', content: '前端在 apps/web，分 app、pages、widgets 几层。' }), is_error: false }, 'agent-call')
  const finished = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.equal(finished.session.status, 'idle')
  assert.equal(finished.messages.length, 2, 'one turn for the whole sub-agent run')
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  // 重建投影（复制会话目录、删掉 replay 后用新的 store 读）：子会话没有自己的 turn/stopped，重放时按一整轮累积，终态以 meta 为准，不会变成中断或被拆成多轮
  const copy = mkdtempSync(join(tmpdir(), 'monkeyai-child-rebuild-'))
  t.after(() => rmSync(copy, { recursive: true, force: true }))
  cpSync(join(f.root, 'runtime', 'sessions', 'child'), join(copy, 'runtime', 'sessions', 'child'), { recursive: true })
  rmSync(join(copy, 'runtime', 'sessions', 'child', 'replay.jsonl'))
  const rebuilt = new SessionStore(copy).page('child')
  assert.equal(rebuilt.session.status, 'idle')
  assert.deepEqual(rebuilt.messages.map((m) => [m.role, m.parts]), [
    ['user', [{ type: 'text', text: '你是一个只读的代码探索代理。请总结前端结构。' }]],
    ['assistant', [{ type: 'tool_call', toolCallId: 'read-1' }, { type: 'text', text: '前端在 apps/web，分 app、pages、widgets 几层。' }]],
  ])
})

test('a foreground sub-agent still running when the parent turn ends is interrupted with it, and its later events stay out of the parent', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Delegate' }] })
  await f.messageSent
  f.event('tool_call', { id: 'agent-call', name: 'Agent', input: { description: 'delegate', prompt: 'go' } }, 'agent-call')
  f.raw('event/stream', { session_id: 'child', parent_session_id: 'session', parent_tool_call_id: 'agent-call', type: 'model_delta', data: { text: 'child-first' } })
  f.raw('event/stream', { session_id: 'child', type: 'model_delta', data: { text: 'child-second' } })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  const parent = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(parent.session.tasks?.[0]?.status, 'stopped', 'a foreground agent cannot outlive the turn')
  const child = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.equal(child.session.status, 'interrupted')
  f.raw('event/stream', { session_id: 'child', type: 'model_delta', data: { text: 'child-after' } })
  const recorded = JSON.stringify(f.readEvents())
  assert.equal(recorded.includes('child-first'), false)
  assert.equal(recorded.includes('child-after'), false)
  const childEvents = readFileSync(join(f.root, 'runtime', 'sessions', 'child', 'events.jsonl'), 'utf8')
  assert.equal(childEvents.includes('child-first') && childEvents.includes('child-second') && childEvents.includes('child-after'), true)
})

const queueCall = (f: Awaited<ReturnType<typeof fixture>>, action: Omit<SessionQueueRequest, 'sessionId'> & Record<string, unknown>) =>
  f.connection.agent.request<SessionQueueResponse>('_monkeyai/session/queue', { sessionId: 'session', ...action })
async function settledQueue(f: Awaited<ReturnType<typeof fixture>>) {
  for (let i = 0; i < 200; i++) {
    const result = await queueCall(f, { action: 'get' })
    if (!result.queue.submittingId) return result.queue
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Queue submission did not settle')
}
const submittedTexts = (f: Awaited<ReturnType<typeof fixture>>) => f.readEvents().filter(event => event.direction === 'out' && event.message.method === 'session/sendMessage').map(event => event.message.params!.message)

test('queued messages run one per turn, stop pauses before draining, and resume sends the remaining head', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  const first = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'A' }] })
  await f.messageSent
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await queueCall(f, { action: 'add', id: 'c', text: 'C' })
  assert.deepEqual(submittedTexts(f), ['A'])
  const next = f.nextMessage()
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  assert.equal((await first).stopReason, 'end_turn')
  await next
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.text), ['C'])
  assert.deepEqual(submittedTexts(f), ['A', 'B'])
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  assert.equal((await settledQueue(f)).paused, true)
  assert.deepEqual(submittedTexts(f), ['A', 'B'])
  const last = f.nextMessage()
  await queueCall(f, { action: 'resume' })
  await last
  assert.deepEqual(submittedTexts(f), ['A', 'B', 'C'])
  assert.deepEqual((await settledQueue(f)).messages, [])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

test('paused queue supports id-based edits, moves, removal and sending one item without resuming the rest', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  for (const id of ['a', 'b', 'c']) await queueCall(f, { action: 'add', id, text: id })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await queueCall(f, { action: 'add', id: 'a', text: 'a' })
  await queueCall(f, { action: 'move', id: 'c', beforeId: 'a' })
  await queueCall(f, { action: 'update', id: 'b', text: 'edited B' })
  await queueCall(f, { action: 'remove', id: 'a' })
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.text), ['c', 'edited B'])
  await queueCall(f, { action: 'sendNow', id: 'b' })
  assert.deepEqual(submittedTexts(f), ['edited B'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  assert.equal((await settledQueue(f)).paused, true)
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['c'])
  await assert.rejects(queueCall(f, { action: 'update', id: 'b', text: 'too late' }))
  await assert.rejects(queueCall(f, { action: 'move', id: 'c', beforeId: 'b' }))
})

test('steer consumes only its selected item and preserves user/assistant boundaries in notifications and replay', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  f.event('model_delta', { text: 'before steer' })
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await queueCall(f, { action: 'add', id: 'c', text: 'C' })
  await queueCall(f, { action: 'sendNow', id: 'c' })
  f.event('model_delta', { text: 'after steer' })
  assert.deepEqual(submittedTexts(f), ['A'])
  assert.equal(f.readEvents().filter(event => event.message.method === 'session/steer').length, 1)
  assert.equal(f.readEvents().some(event => event.message.method === 'cancel'), false)
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(page.messages.map(message => [message.role, message.parts.filter(part => part.type === 'text').map(part => part.text).join('')]), [['user', 'A'], ['assistant', 'before steer'], ['user', 'C'], ['assistant', 'after steer']])
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['b'])
  const users = f.updates.filter(update => update.update.sessionUpdate === 'user_message_chunk')
  assert.equal(users.length, 2)
  assert.notEqual(users[0]._meta?.messageId, users[1]._meta?.messageId)
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  rmSync(join(f.directory, 'replay.jsonl'))
  const restored = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(restored.messages, page.messages)
})

test('an unconfirmed queue submission stays paused across close and cannot be automatically resumed', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  const original = f.engine.sendMessage.bind(f.engine)
  f.engine.sendMessage = async () => { throw new Error('transport disconnected') }
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  const failed = await settledQueue(f)
  assert.equal(failed.paused, true)
  assert.equal(failed.dispatchingId, 'a')
  await assert.rejects(queueCall(f, { action: 'resume' }))
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  const restored = await queueCall(f, { action: 'get' })
  assert.equal(restored.queue.dispatchingId, 'a')
  assert.equal(restored.queue.paused, true)
  f.engine.sendMessage = original
  await queueCall(f, { action: 'sendNow', id: 'a' })
  assert.deepEqual((await settledQueue(f)).messages, [])
  assert.equal((await settledQueue(f)).paused, true)
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

test('busy rejection waits for the autonomous background turn without losing its transcript or dropping the queue head', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  const original = f.engine.sendMessage.bind(f.engine)
  f.engine.sendMessage = async () => {
    f.emit('turnStarted', { sessionId: 'session' })
    f.event('model_delta', { text: 'background work' })
    throw new EngineRpcError(-32000, 'Session is busy')
  }
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  const waiting = await settledQueue(f)
  assert.equal(waiting.paused, false)
  assert.equal(waiting.messages[0].id, 'a')
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.status, 'running')
  assert.deepEqual(page.messages.map(message => message.role), ['assistant'])
  f.engine.sendMessage = original
  const next = f.nextMessage()
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await next
  assert.deepEqual(submittedTexts(f), ['A'])
  await settledQueue(f)
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

for (const stopReason of ['error', 'max_turns', 'output_limit']) {
  test(`queue pauses on ${stopReason} instead of interpreting idle as success`, { timeout: 10000 }, async t => {
    const f = await fixture(t)
    await queueCall(f, { action: 'add', id: 'a', text: 'A' })
    await f.messageSent
    await settledQueue(f)
    await queueCall(f, { action: 'add', id: 'b', text: 'B' })
    f.emit('turnStopped', { sessionId: 'session', stopReason })
    assert.equal((await settledQueue(f)).paused, true)
    assert.deepEqual(submittedTexts(f), ['A'])
  })
}

test('queued attachments survive deletion of their source and reopening, without a second copy on send', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  const path = join(f.cwd, 'paste.png')
  writeFileSync(path, 'image bytes')
  await queueCall(f, { action: 'add', id: 'image', text: '', attachments: [{ name: '截图.png', uri: pathToFileURL(path).href }] })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  const stored = (await settledQueue(f)).messages[0].attachments[0]
  rmSync(path)
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  assert.equal((await queueCall(f, { action: 'get' })).queue.messages[0].attachments[0].path, stored.path)
  await queueCall(f, { action: 'resume' })
  await f.messageSent
  await settledQueue(f)
  assert.equal(readFileSync(join(f.cwd, stored.path), 'utf8'), 'image bytes')
  assert.equal(readdirSync(join(f.cwd, '.monkeyai/uploads')).filter(name => name.startsWith('attachment-')).length, 1)
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

test('an editing message waits at the head without pausing earlier messages or letting later ones overtake', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  for (const id of ['a', 'b', 'c']) await queueCall(f, { action: 'add', id, text: id.toUpperCase() })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await queueCall(f, { action: 'beginEdit', id: 'b', editId: 'edit-b' })
  const first = f.nextMessage()
  await queueCall(f, { action: 'resume' })
  await first
  await settledQueue(f)
  assert.deepEqual(submittedTexts(f), ['A'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  const waiting = await settledQueue(f)
  assert.equal(waiting.paused, false)
  assert.deepEqual(waiting.editingIds, ['b'])
  assert.deepEqual(waiting.messages.map(message => message.id), ['b', 'c'])
  assert.deepEqual(submittedTexts(f), ['A'])
  await assert.rejects(queueCall(f, { action: 'update', id: 'b', text: 'wrong owner' }))
  await assert.rejects(queueCall(f, { action: 'sendNow', id: 'b' }))
  const edited = f.nextMessage()
  await queueCall(f, { action: 'update', id: 'b', editId: 'edit-b', text: 'Edited B' })
  await edited
  assert.deepEqual((await settledQueue(f)).editingIds, [])
  assert.deepEqual(submittedTexts(f), ['A', 'Edited B'])
  const last = f.nextMessage()
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await last
  await settledQueue(f)
  assert.deepEqual(submittedTexts(f), ['A', 'Edited B', 'C'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

test('a failed save keeps the editing hold, and cancelling it releases the unchanged message', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await queueCall(f, { action: 'beginEdit', id: 'b', editId: 'edit-b' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await assert.rejects(queueCall(f, { action: 'update', id: 'b', editId: 'edit-b', text: '' }))
  assert.deepEqual((await settledQueue(f)).editingIds, ['b'])
  assert.deepEqual(submittedTexts(f), ['A'])
  const next = f.nextMessage()
  await queueCall(f, { action: 'endEdit', id: 'b', editId: 'edit-b' })
  await next
  await settledQueue(f)
  assert.deepEqual(submittedTexts(f), ['A', 'B'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
})

for (const action of ['update', 'endEdit'] as const) {
  test(`${action} does not resume a queue the user stopped during editing`, { timeout: 10000 }, async t => {
    const f = await fixture(t)
    await queueCall(f, { action: 'add', id: 'a', text: 'A' })
    await f.messageSent
    await settledQueue(f)
    await queueCall(f, { action: 'add', id: 'b', text: 'B' })
    await queueCall(f, { action: 'beginEdit', id: 'b', editId: 'edit-b' })
    await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
    await queueCall(f, { action, id: 'b', editId: 'edit-b', ...(action === 'update' ? { text: 'Edited B' } : {}) })
    const waiting = await settledQueue(f)
    assert.equal(waiting.paused, true)
    assert.deepEqual(waiting.editingIds, [])
    assert.equal(waiting.messages[0].text, action === 'update' ? 'Edited B' : 'B')
    assert.deepEqual(submittedTexts(f), ['A'])
  })
}

test('another client or a stale edit cancellation cannot release an active edit', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await queueCall(f, { action: 'beginEdit', id: 'b', editId: 'first-edit' })
  const other = acp.client({ name: 'other-editor' }).connect(f.runtime.app)
  t.after(() => other.close())
  await other.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  await assert.rejects(other.agent.request('_monkeyai/session/queue', { sessionId: 'session', action: 'beginEdit', id: 'b', editId: 'first-edit' }))
  await other.agent.request('_monkeyai/session/queue', { sessionId: 'session', action: 'endEdit', id: 'b', editId: 'first-edit' })
  assert.deepEqual((await settledQueue(f)).editingIds, ['b'])
  await queueCall(f, { action: 'endEdit', id: 'b', editId: 'first-edit' })
  await queueCall(f, { action: 'beginEdit', id: 'b', editId: 'second-edit' })
  await queueCall(f, { action: 'endEdit', id: 'b', editId: 'first-edit' })
  assert.deepEqual((await settledQueue(f)).editingIds, ['b'])
  await queueCall(f, { action: 'endEdit', id: 'b', editId: 'second-edit' })
  assert.deepEqual((await settledQueue(f)).editingIds, [])
})

test('disconnecting an editor pauses before releasing its hold; reconnect can edit again without sending old content', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await queueCall(f, { action: 'beginEdit', id: 'b', editId: 'edit-b' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  const other = acp.client({ name: 'reconnected-editor' }).connect(f.runtime.app)
  t.after(() => other.close())
  await other.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  f.connection.close()
  let snapshot: SessionQueueResponse | undefined
  for (let i = 0; i < 100; i++) {
    snapshot = await other.agent.request<SessionQueueResponse>('_monkeyai/session/queue', { sessionId: 'session', action: 'get' })
    if (snapshot.queue.paused && !snapshot.queue.editingIds?.length) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(snapshot?.queue.paused, true)
  assert.deepEqual(snapshot?.queue.editingIds, [])
  assert.deepEqual(submittedTexts(f), ['A'])
  await other.agent.request('_monkeyai/session/queue', { sessionId: 'session', action: 'beginEdit', id: 'b', editId: 'edit-b' })
  await other.agent.request('_monkeyai/session/queue', { sessionId: 'session', action: 'update', id: 'b', editId: 'edit-b', text: 'Edited after reconnect' })
  assert.deepEqual(submittedTexts(f), ['A'])
  snapshot = await other.agent.request<SessionQueueResponse>('_monkeyai/session/queue', { sessionId: 'session', action: 'get' })
  assert.equal(snapshot.queue.paused, true)
  assert.equal(snapshot.queue.messages[0].text, 'Edited after reconnect')
})

test('accepted steers remain visible until consumed and identical messages follow submission order', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  t.mock.method(f.engine, 'steer', async (sessionId: string, message: string) => { f.call('session/steer', { session_id: sessionId, message }, { status: 'queued' }) })
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  for (const id of ['b', 'c']) await queueCall(f, { action: 'add', id, text: 'same steer' })
  await queueCall(f, { action: 'sendNow', id: 'c' })
  await queueCall(f, { action: 'sendNow', id: 'b' })
  const waiting = await settledQueue(f)
  assert.deepEqual(waiting.messages.map(message => message.steer?.state), ['pending', 'pending'])
  assert.equal(f.updates.filter(update => update.update.sessionUpdate === 'user_message_chunk').length, 1)
  for (const action of ['beginEdit', 'remove', 'sendNow', 'move'] as const) await assert.rejects(queueCall(f, { action, id: 'c', editId: 'edit-c', beforeId: null }))
  f.event('model_delta', { text: 'old answer' })
  f.event('user_message', { message: 'same steer', source: 'steer' })
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['b'])
  const received = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  const first = received.messages.find(message => message.origin?.type === 'steer')!
  assert.deepEqual(first.origin, { type: 'steer', state: 'received' })
  const liveUser = f.updates.filter(update => update.update.sessionUpdate === 'user_message_chunk').at(-1)!
  assert.equal(liveUser._meta?.queueMessageId, 'c')
  assert.deepEqual(liveUser._meta?.messageOrigin, first.origin)
  f.event('user_message', { message: 'same steer', source: 'steer' })
  f.event('model_start', {})
  const used = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  const steers = used.messages.filter(message => message.origin?.type === 'steer')
  assert.equal(steers.length, 2)
  assert.ok(steers.every(message => message.origin?.type === 'steer' && message.origin.state === 'applied' && message.origin.appliedAt! >= message.at))
  assert.deepEqual(first.origin, { type: 'steer', state: 'received' }, 'history snapshots must not change after the model starts')
  assert.equal(f.states.flatMap(state => state.messageOrigins ?? []).filter(update => update.origin.type === 'steer' && update.origin.state === 'applied').length, 2)
  assert.deepEqual((await settledQueue(f)).messages, [])
})

test('a steer drained on cancellation is retained in history without claiming the model used it', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await queueCall(f, { action: 'sendNow', id: 'b' })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(page.messages.find(message => message.origin?.type === 'steer')?.origin, { type: 'steer', state: 'deferred' })
  assert.ok(f.states.some(state => state.messageOrigins?.some(update => update.origin.type === 'steer' && update.origin.state === 'deferred')))
  await f.connection.agent.request(acp.methods.agent.session.close, { sessionId: 'session' })
  rmSync(join(f.directory, 'replay.jsonl'))
  const restored = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(restored.messages, page.messages)
})

test('a missing steer consumption event pauses the queue instead of silently resending', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  t.mock.method(f.engine, 'steer', async (sessionId: string, message: string) => { f.call('session/steer', { session_id: sessionId, message }) })
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  await queueCall(f, { action: 'sendNow', id: 'b' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  const queue = await settledQueue(f)
  assert.equal(queue.paused, true)
  assert.equal(queue.messages[0].steer?.state, 'unconfirmed')
  await assert.rejects(queueCall(f, { action: 'resume' }))
  assert.deepEqual(submittedTexts(f), ['A'])
})

// 引擎拒收迟到 steer 的两种措辞：本轮决定收尾后 loop 不再接收，以及本轮已经结束、会话不在运行
const lateSteerRejections = ['Session is no longer accepting steer messages', 'Session is not running']

for (const rejection of lateSteerRejections) test(`a steer rejected after the turn closes ("${rejection}") moves to the head and is sent first once the turn completes`, { timeout: 10000 }, async t => {
  const f = await fixture(t)
  t.mock.method(f.engine, 'steer', async (sessionId: string) => {
    // 引擎先收尾，再拒收：finishTurn 的续发会被这次提交占位挡住
    f.emit('turnStopped', { sessionId, stopReason: 'complete' })
    await new Promise(resolve => setTimeout(resolve, 0))
    throw new EngineRpcError(-32000, rejection)
  })
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  for (const id of ['b', 'c']) await queueCall(f, { action: 'add', id, text: id.toUpperCase() })
  await queueCall(f, { action: 'sendNow', id: 'c' })
  const queue = await settledQueue(f)
  assert.equal(queue.paused, false)
  assert.deepEqual(queue.messages.map(message => message.id), ['b'])
  assert.deepEqual(submittedTexts(f), ['A', 'C'])
  assert.equal(f.states.some(state => state.state?.lastError), false)
})

test('a steer rejected after the turn closes is still sent first when the queue is paused, without releasing the rest', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  await queueCall(f, { action: 'add', id: 'b', text: 'B' })
  // 停止后队列暂停；新输入只发自己，B 留在暂停的队列里
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await queueCall(f, { action: 'add', id: 'a', text: 'A', sendIfIdle: true })
  await f.messageSent
  assert.equal((await settledQueue(f)).paused, true)
  t.mock.method(f.engine, 'steer', async (sessionId: string) => {
    f.emit('turnStopped', { sessionId, stopReason: 'complete' })
    await new Promise(resolve => setTimeout(resolve, 0))
    throw new EngineRpcError(-32000, 'Session is not running')
  })
  await queueCall(f, { action: 'add', id: 'c', text: 'C' })
  const next = f.nextMessage()
  await queueCall(f, { action: 'sendNow', id: 'c' })
  await next
  const queue = await settledQueue(f)
  assert.deepEqual(submittedTexts(f), ['A', 'C'])
  assert.equal(queue.paused, true, 'the explicit send does not release the paused queue')
  assert.deepEqual(queue.messages.map(message => message.id), ['b'])
  assert.equal(f.states.some(state => state.state?.lastError), false)
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['b'])
  assert.deepEqual(submittedTexts(f), ['A', 'C'])
})

test('a steer rejected before the turn stops waits at the head and pauses with the queue on interruption', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  t.mock.method(f.engine, 'steer', async () => { throw new EngineRpcError(-32000, 'Session is no longer accepting steer messages') })
  await queueCall(f, { action: 'add', id: 'a', text: 'A' })
  await f.messageSent
  await settledQueue(f)
  for (const id of ['b', 'c']) await queueCall(f, { action: 'add', id, text: id.toUpperCase() })
  await queueCall(f, { action: 'sendNow', id: 'c' })
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['c', 'b'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'interrupted' })
  const queue = await settledQueue(f)
  assert.equal(queue.paused, true)
  assert.deepEqual(queue.messages.map(message => message.id), ['c', 'b'])
  assert.deepEqual(submittedTexts(f), ['A'])
})

test('normal send ACK publishes the user and removes the queue item before output in the same event batch', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  t.mock.method(f.engine, 'sendMessage', async (sessionId: string, message: string) => {
    f.call('session/sendMessage', { session_id: sessionId, message })
    f.event('model_delta', { text: 'instant answer' })
    f.emit('turnStopped', { sessionId, stopReason: 'complete' })
  })
  await queueCall(f, { action: 'add', id: 'q', text: '?' })
  assert.deepEqual((await settledQueue(f)).messages, [])
  const chunks = f.updates.filter(update => ['user_message_chunk', 'agent_message_chunk'].includes(update.update.sessionUpdate))
  assert.deepEqual(chunks.map(update => update.update.sessionUpdate), ['user_message_chunk', 'agent_message_chunk'])
  assert.equal(chunks[0]._meta?.queueMessageId, 'q')
  assert.notEqual(chunks[0]._meta?.messageId, chunks[1]._meta?.messageId)
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(page.messages.map(message => message.parts), [[{ type: 'text', text: '?' }], [{ type: 'text', text: 'instant answer' }]])
})

test('background continuation keeps a new question queued and identifies its own reply source', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  await queueCall(f, { action: 'add', id: 'q', text: '?' })
  f.event('task_notification', { description: 'Development server', status: 'stopped' })
  f.event('model_delta', { text: 'Restarting the server' })
  const background = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(submittedTexts(f), [])
  assert.deepEqual(background.messages.map(message => message.role), ['assistant'])
  const origin = { type: 'notification', tasks: [{ type: 'agent', subject: 'Development server', status: 'stopped' }] }
  assert.deepEqual(background.messages[0].origin, origin)
  assert.deepEqual(f.updates.at(-1)?._meta?.messageOrigin, origin)
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.text), ['?'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await f.messageSent
  assert.deepEqual((await settledQueue(f)).messages, [])
  assert.deepEqual(submittedTexts(f), ['?'])
  const sent = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.deepEqual(sent.messages.find(message => message.role === 'user')?.parts, [{ type: 'text', text: '?' }])
})

for (const emptyBy of ['stop', 'remove'] as const) {
  test(`new input starts normally after ${emptyBy} leaves an empty paused queue`, { timeout: 10000 }, async t => {
    const f = await fixture(t)
    if (emptyBy === 'remove') {
      f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
      await queueCall(f, { action: 'add', id: 'old', text: 'Old queued input' })
    }
    await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
    if (emptyBy === 'remove') await queueCall(f, { action: 'remove', id: 'old' })
    assert.deepEqual((await settledQueue(f)).messages, [])
    await queueCall(f, { action: 'add', id: 'new', text: 'Fresh input' })
    await f.messageSent
    const queue = await settledQueue(f)
    assert.equal(queue.paused, false)
    assert.deepEqual(queue.messages, [])
    assert.deepEqual(submittedTexts(f), ['Fresh input'])
  })
}

test('new input cannot release a stopped message that is still copying attachments into an empty queue', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  const file = join(f.cwd, 'note.txt')
  writeFileSync(file, 'Attachment')
  let begin!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const originalCopy = fsPromises.copyFile
  const copying = t.mock.method(fsPromises, 'copyFile', async (...args: Parameters<typeof originalCopy>) => {
    begin()
    await gate
    return originalCopy(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { release(); copying.mock.restore(); syncBuiltinESMExports() })
  const adding = queueCall(f, { action: 'add', id: 'old', text: 'Stopped input', attachments: [{ uri: pathToFileURL(file).href, name: 'note.txt' }], sendIfIdle: true })
  await started
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await queueCall(f, { action: 'add', id: 'new', text: 'New input' })
  release()
  await adding
  const queue = await settledQueue(f)
  assert.equal(queue.paused, true)
  assert.deepEqual(queue.messages.map(message => message.id).sort(), ['new', 'old'])
  assert.deepEqual(submittedTexts(f), [])
})

test('sending after stop starts only the new input and leaves the old queue paused until explicit resume', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  await queueCall(f, { action: 'add', id: 'old', text: 'Old queued input' })
  await f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await queueCall(f, { action: 'add', id: 'new', text: 'Fresh input', sendIfIdle: true })
  await f.messageSent
  const queue = await settledQueue(f)
  assert.equal(queue.paused, true)
  assert.deepEqual(queue.messages.map(message => message.id), ['old'])
  assert.deepEqual(submittedTexts(f), ['Fresh input'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['old'])
  assert.deepEqual(submittedTexts(f), ['Fresh input'])
  await queueCall(f, { action: 'resume' })
  assert.deepEqual((await settledQueue(f)).messages, [])
  assert.deepEqual(submittedTexts(f), ['Fresh input', 'Old queued input'])
})

test('fresh sends wait for a pending stop acknowledgement without requiring queue resume', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  await queueCall(f, { action: 'add', id: 'old', text: 'Old queued input' })
  let begin!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(() => release())
  t.mock.method(f.engine, 'cancel', async () => {
    f.emit('turnStopped', { sessionId: 'session', stopReason: 'interrupted' })
    begin()
    await gate
    return { stopped: true }
  })
  const stopping = f.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: 'session' })
  await started
  const adding = queueCall(f, { action: 'add', id: 'new', text: 'After stop', sendIfIdle: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(submittedTexts(f), [])
  release()
  await stopping
  await adding
  await f.messageSent
  assert.deepEqual(submittedTexts(f), ['After stop'])
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['old'])
})

test('send-if-idle does not announce an idle message as queued before submitting it', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.states.length = 0
  await queueCall(f, { action: 'add', id: 'direct', text: 'Send directly', sendIfIdle: true })
  await f.messageSent
  await new Promise(resolve => setImmediate(resolve))
  const visible = f.states.flatMap(state => state.queue?.messages.some(message => message.id === 'direct') ? [state.queue] : [])
  assert.ok(visible.length > 0)
  assert.equal(visible.every(queue => queue.submittingId === 'direct'), true)
})

test('send-if-idle still queues during a running turn and never steers implicitly', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.emit('turnStarted', { sessionId: 'session', source: 'notification' })
  await queueCall(f, { action: 'add', id: 'q', text: 'Wait for this turn', sendIfIdle: true })
  assert.deepEqual(submittedTexts(f), [])
  assert.equal(f.readEvents().some(event => event.message.method === 'session/steer'), false)
  assert.deepEqual((await settledQueue(f)).messages.map(message => message.id), ['q'])
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await f.messageSent
  assert.deepEqual((await settledQueue(f)).messages, [])
  assert.deepEqual(submittedTexts(f), ['Wait for this turn'])
})

test('manual compaction is journaled, projected as its own record and answered with the new usage', async (t) => {
  const f = await fixture(t, { model: 'model' })
  f.setCompactHook(async () => {
    f.event('compaction', { kind: 'manual', tokens_saved: 900, before_tokens: 1500, after_tokens: 600, target_reached: true })
    f.event('usage', { context_used: 600, context_window: 2000 })
  })
  const result = await f.connection.agent.request('_monkeyai/session/compact', { sessionId: 'session' })
  assert.deepEqual(result, { context: { used: 600, window: 2000 }, skipped: false, tokensSaved: 900 })
  const update = f.updates.find((u) => u.update.sessionUpdate === 'compaction_update')
  assert.ok(update, 'clients see the compaction as it happens')
  assert.deepEqual((update.update as { _meta?: unknown })._meta, { kind: 'manual', tokensSaved: 900, beforeTokens: 1500, afterTokens: 600 })
  assert.ok(f.states.some((s) => s.state.context?.used === 600 && s.state.context.window === 2000), 'the usage reaches the session list without a turn')
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.messages.length, 1)
  assert.equal(page.messages[0].role, 'assistant')
  assert.deepEqual(page.messages[0].parts, [{ type: 'compaction', kind: 'manual', tokensSaved: 900, beforeTokens: 1500, afterTokens: 600 }])
  assert.equal(page.session.status, 'created', 'compaction is not a turn')
  assert.deepEqual(page.session.context, { used: 600, window: 2000 })
  assert.ok(f.readEvents().some((event) => event.direction === 'out' && event.message.method === 'session/compact'), 'the request is part of the conversation journal')
})

test('a compaction below the target is reported as skipped without touching history, and busy sessions refuse to compact', async (t) => {
  const f = await fixture(t, { model: 'model' })
  f.setCompactHook(async () => {
    f.event('compaction', { status: 'skipped', kind: 'manual', reason: 'context_below_target', before_tokens: 100, target_tokens: 1200 })
  })
  const result = await f.connection.agent.request<{ skipped: boolean }>('_monkeyai/session/compact', { sessionId: 'session' })
  assert.equal(result.skipped, true)
  assert.ok(!f.updates.some((u) => u.update.sessionUpdate === 'compaction_update'))
  let page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.messages.length, 0)

  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Work' }] })
  await f.messageSent
  await assert.rejects(f.connection.agent.request('_monkeyai/session/compact', { sessionId: 'session' }), (error: any) => error.code === -32602 && error.data?.reason === 'session_running')
  // 轮次里的自动压缩留在当前回复里，位置在它发生的地方
  f.event('compaction', { kind: 'auto', tokens_saved: 400, before_tokens: 1800, after_tokens: 1400 })
  f.event('compaction', { kind: 'micro', tokens_saved: 20 })
  f.event('model_delta', { text: 'after' })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete', contextUsed: 1400, contextWindow: 2000 })
  await prompt
  page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  const reply = page.messages.find((m) => m.role === 'assistant')!
  assert.deepEqual(reply.parts, [{ type: 'compaction', kind: 'auto', tokensSaved: 400, beforeTokens: 1800, afterTokens: 1400 }, { type: 'text', text: 'after' }], 'micro compaction is not shown')
  assert.equal(f.updates.filter((u) => u.update.sessionUpdate === 'compaction_update').length, 1)
})

test('pinning and archiving publish local state, reach session listings, and archiving is undone by new input', async (t) => {
  const f = await fixture(t, { model: 'model' })
  const agent = f.connection.agent
  const journal = readFileSync(join(f.directory, 'events.jsonl'), 'utf8')
  assert.deepEqual(await agent.request('_monkeyai/session/flags', { sessionId: 'session', pinned: true }), { pinned: true, archivedAt: null })
  assert.deepEqual(f.states.at(-1)?.state, { pinned: true })
  const listMeta = async () => (await agent.request(acp.methods.agent.session.list, {})).sessions[0]._meta
  assert.equal((await listMeta())?.pinned, true)
  const archived = await agent.request<{ pinned: boolean; archivedAt: string | null }>('_monkeyai/session/flags', { sessionId: 'session', archived: true })
  assert.equal(archived.pinned, false, 'archiving drops the pin')
  assert.ok(archived.archivedAt)
  assert.deepEqual(f.states.at(-1)?.state, { archivedAt: archived.archivedAt, pinned: false })
  const listed = await listMeta()
  assert.equal(listed?.archivedAt, archived.archivedAt)
  assert.equal(listed?.pinned, undefined)
  const meta = JSON.parse(readFileSync(join(f.directory, 'meta.json'), 'utf8'))
  assert.equal(meta.archivedAt, archived.archivedAt)
  assert.equal('pinned' in meta, false, 'unset flags leave no key behind')
  assert.equal(readFileSync(join(f.directory, 'events.jsonl'), 'utf8'), journal, 'flags never fabricate engine events')
  // 归档的会话收到新消息就回到列表
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Continue' }] })
  await f.messageSent
  assert.equal('archivedAt' in JSON.parse(readFileSync(join(f.directory, 'meta.json'), 'utf8')), false, 'the flag is gone before the engine is asked')
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  assert.ok(f.states.some((s) => s.state.archivedAt === null), 'unarchiving is broadcast to clients')
  await agent.request('_monkeyai/session/flags', { sessionId: 'session', archived: false, pinned: true })
  assert.deepEqual(f.states.at(-1)?.state, { pinned: true, archivedAt: null })
})

test('a woken child whose first new event is a tool call (events ahead of the SendMessage result, no user_message) still reopens as one turn', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const first = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Spawn' }] })
  await f.messageSent
  f.event('tool_call', { id: 'agent-call', name: 'Agent', input: { description: '排查阻塞项', prompt: 'investigate', run_in_background: true } }, 'agent-call')
  const stamps = { parent_session_id: 'session', parent_tool_call_id: 'agent-call', parent_name: 'investigator', parent_agent_type: 'explore', parent_description: '排查阻塞项' }
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'user_message', data: { message: 'investigate' } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'model_done', data: { text: '找到两个阻塞项', thinking: '' } })
  f.event('tool_result', { tool: 'Agent', content: JSON.stringify({ status: 'running', agentId: 'daed9237', task_id: 'daed9237', agentType: 'explore' }), is_error: false }, 'agent-call')
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await first
  f.event('task_notification', { message: 'done', task_id: 'daed9237', task_type: 'agent', agent_id: 'daed9237', status: 'completed', description: '排查阻塞项' })
  assert.equal((await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })).session.status, 'idle')
  const statesBefore = f.states.length

  // 唤醒：子代理的工具调用先于父会话的 SendMessage 结果到达，而且没有 user_message
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'tool_call', tool_call_id: 'read-2', data: { id: 'read-2', name: 'Read', input: { file_path: '/w/plan.md' } } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'tool_result', tool_call_id: 'read-2', data: { tool: 'Read', content: 'plan', is_error: false } })
  f.raw('event/stream', { session_id: 'child', ...stamps, type: 'model_done', data: { text: '顺序是先 A 后 B', thinking: '' } })
  const reopened = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.equal(reopened.session.status, 'running')
  assert.ok(f.states.slice(statesBefore).some((state) => state.sessionId === 'child' && state.state.status === 'running'), 'watchers hear the child running as soon as it emits again')
  assert.deepEqual(reopened.messages.map((m) => [m.role, m.parts]), [
    ['user', [{ type: 'text', text: 'investigate' }]],
    ['assistant', [{ type: 'text', text: '找到两个阻塞项' }]],
    ['assistant', [{ type: 'tool_call', toolCallId: 'read-2' }, { type: 'text', text: '顺序是先 A 后 B' }]],
  ], 'the continuation is one new turn, not one fragment per event')
  const sent = f.nextMessage()
  const second = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Wake it' }] })
  await sent
  f.event('tool_call', { id: 'send-call', name: 'SendMessage', input: { to: 'daed9237', message: '核实并排序', summary: '核实两个阻塞项并排实施顺序' } }, 'send-call')
  f.event('tool_result', { tool: 'SendMessage', content: JSON.stringify({ status: 'async_launched', agentId: 'daed9237', note: 'resumed' }), is_error: false }, 'send-call')
  const woken = (await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })).session.tasks![0]
  assert.equal(woken.status, 'running')
  assert.equal(woken.lastToolCallId, 'send-call')
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await second
  f.event('task_notification', { message: 'done', task_id: 'daed9237', task_type: 'agent', agent_id: 'daed9237', status: 'completed', description: '核实两个阻塞项并排实施顺序' })
  const closed = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'child' })
  assert.equal(closed.session.status, 'idle')
  assert.equal(closed.messages.length, 3)
})
