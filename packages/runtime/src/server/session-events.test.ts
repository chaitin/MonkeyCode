import { test } from 'node:test'
import { EngineRpcError } from '../engines/ohmyagent/rpc.ts'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { splitAttachmentMessage } from '../store/attachments.ts'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionEvent, SessionHistoryPage, SessionStateNotification, ModelThinking, NewSessionOptions, Project } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineModelConfig, EngineCreateSessionParams, PermissionMode } from '../engines/types.ts'
import { AgentApi } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { LocalConfig } from '../store/local-config.ts'

async function fixture(t: any, options: NewSessionOptions = {}, cwd?: string) {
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
  const connection = acp
    .client({ name: 'test-ui' })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      updates.push(params)
    })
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
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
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
    permissions,
    answers,
    responded,
    event,
    readEvents,
    messageSent,
    emit,
    raw,
    modelSwitches,
    creationModes,
    modeChanges,
    sentConfigs,
    nextMessage,
    thinkingChanges,
    setThinkingHook: (hook: typeof thinkingHook) => {
      thinkingHook = hook
    },
  }
}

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

test('conversations without a project or folder receive isolated workspaces that survive reopening and session deletion', async (t) => {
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
  const output = join(firstCwd, 'notes.txt')
  writeFileSync(output, 'Keep this generated file')
  await agent.request(acp.methods.agent.session.delete, { sessionId: first.sessionId })
  assert.equal(readFileSync(output, 'utf8'), 'Keep this generated file')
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
  const liveReply = f.updates.find(event => event.update.sessionUpdate === 'agent_message_chunk')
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

test('child raw messages are preserved without mixing their output or stopping the parent turn', async (t) => {
  const f = await fixture(t)
  const prompt = f.connection.agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Question' }] })
  await f.messageSent
  f.event('model_delta', { text: 'parent output' })
  f.raw('event/stream', { session_id: 'child', parent_session_id: 'session', type: 'model_delta', data: { text: 'child output' }, native_extra: [1, 2] })
  f.raw('turn/stopped', { session_id: 'child', stop_reason: 'complete' })
  const page = await f.connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: 'session' })
  assert.equal(page.session.status, 'running')
  assert.deepEqual(page.messages[1].parts, [{ type: 'text', text: 'parent output' }])
  assert.equal(f.readEvents().filter((e) => e.message.params?.session_id === 'child').length, 2)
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

test('sub-agent session mappings are forgotten when the turn ends', async (t) => {
  const f = await fixture(t)
  const agent = f.connection.agent
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 'session', prompt: [{ type: 'text', text: 'Delegate' }] })
  await f.messageSent
  // 子代理第一条消息带 parent_session_id，之后只带自己的 session_id，都归到根会话
  f.raw('event/stream', { session_id: 'child', parent_session_id: 'session', type: 'model_delta', data: { text: 'child-first' } })
  f.raw('event/stream', { session_id: 'child', type: 'model_delta', data: { text: 'child-second' } })
  f.emit('turnStopped', { sessionId: 'session', stopReason: 'complete' })
  await prompt
  // 轮次结束后映射已清理：只带子会话 id 的消息不再归到根会话
  f.raw('event/stream', { session_id: 'child', type: 'model_delta', data: { text: 'child-after' } })
  const recorded = JSON.stringify(f.readEvents())
  assert.equal(recorded.includes('child-first'), true)
  assert.equal(recorded.includes('child-second'), true)
  assert.equal(recorded.includes('child-after'), false)
})
