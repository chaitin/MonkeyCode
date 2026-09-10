import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { SessionHistoryPage, ModelThinking } from '@monkeyai/protocol'
import type { SessionUpdate } from '@agentclientprotocol/sdk'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { create } = require('zustand')
const { methods } = require('@agentclientprotocol/sdk')
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const page = (text: string, nextCursor: string | null, eventSeq = 10): SessionHistoryPage => ({
  session: { id: 's', cwd: '/workspace', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
  messages: [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text }], at: 0 }],
  toolCalls: {},
  hasMore: !!nextCursor,
  nextCursor,
  eventSeq,
})

function fixture() {
  let handlers: any
  let readPage: (params: any) => Promise<SessionHistoryPage> = async (params) => page(params.cursor ?? 'latest', params.cursor ? null : 'older')
  const requests: any[] = []
  let respond: (method: string, params: any) => unknown = () => ({})
  const agent = {
    request: async (method: string, params: any) => {
      requests.push({ method, params })
      return method === '_monkeyai/session/messages' ? readPage(params) : respond(method, params)
    },
  }
  const acp = {
    connect: async () => agent,
    disconnect: () => {},
    methods,
    setHandlers: (value: any) => {
      handlers = value
    },
  }
  const settings = { useSettings: { getState: () => ({ reset: () => {}, config: null }) } }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)((id: string) => (id === 'zustand' ? { create } : id === '@/services/acp' ? acp : settings), module.exports, module)
  return {
    store: module.exports.useSessions,
    handlers,
    requests,
    setReader: (reader: typeof readPage) => {
      readPage = reader
    },
    setResponder: (handler: typeof respond) => {
      respond = handler
    },
  }
}

test('session file summaries survive paging and live changes update the summary while older messages remain visible', async () => {
  const f = fixture()
  const first = { path: '/workspace/a.ts', operation: 'created', toolCallId: 'write-a', messageId: 'a' }
  const second = { path: '/workspace/b.ts', operation: 'updated', toolCallId: 'edit-b', messageId: 'latest' }
  f.setReader(async (params) => ({ ...page(params.cursor ?? 'latest', params.cursor ? null : 'older'), session: { ...page('', null).session, files: [first] } }) as any)
  await f.store.getState().open('s')
  await f.store.getState().loadOlder('s')
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'edit-b', status: 'completed' }, _meta: { eventSeq: 11, messageId: 'latest', files: [first, second], messageFiles: [second] } })
  assert.deepEqual(f.store.getState().views.s.files, [first, second])
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, 'older')
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'plan', entries: [{ content: 'Build', status: 'in_progress', priority: 'medium' }] }, _meta: { eventSeq: 12 } })
  assert.equal(f.store.getState().views.s.plan[0].content, 'Build')
  f.store.getState().reset()
  assert.deepEqual(f.store.getState().views, {})
})

test('late initialization and list responses cannot repopulate a different account', async () => {
  for (const fail of [false, true]) {
    const f = fixture()
    let finish!: (value: unknown) => void
    let reject!: (reason: Error) => void
    f.setResponder(() => new Promise((resolve, fail) => { finish = resolve; reject = fail }))
    const initializing = f.store.getState().init()
    await new Promise(resolve => setImmediate(resolve))
    f.store.getState().reset()
    const current = [{ id: 'new', cwd: '/new', title: 'New account', status: 'idle', updatedAt: '' }]
    f.store.setState({ ready: true, sessions: current })
    if (fail) reject(new Error('Old connection failed'))
    else finish({ sessions: [{ sessionId: 'old', cwd: '/old', title: 'Old account' }] })
    await initializing
    assert.deepEqual(f.store.getState().sessions, current)
    assert.equal(f.store.getState().ready, true)
    assert.equal(f.store.getState().connectError, null)
  }
})

test('ordinary conversation creation uses the runtime workspace and does not create a project', async () => {
  const f = fixture()
  const cwd = '/profile/workspaces/chat-test'
  let finish!: (value: unknown) => void
  f.setResponder((method) => {
    if (method === methods.agent.session.new) return { sessionId: 'plain', _meta: { cwd, isDefaultWorkspace: true, model: 'model' } }
    if (method === methods.agent.session.prompt)
      return new Promise((resolve) => {
        finish = resolve
      })
    return {}
  })
  const snapshot = page('Reply', null)
  Object.assign(snapshot.session, { id: 'plain', cwd, isDefaultWorkspace: true, title: 'Hello' })
  f.setReader(async () => snapshot)
  await f.store.getState().create('', 'Hello', { model: 'model' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.requests.find((request) => request.method === methods.agent.session.new).params.cwd, '')
  assert.equal(f.store.getState().views.plain.cwd, cwd)
  assert.equal(f.store.getState().views.plain.isDefaultWorkspace, true)
  assert.equal(f.store.getState().sessions[0].cwd, cwd)
  assert.equal(f.store.getState().sessions[0].projectId, undefined)
  assert.equal(
    f.requests.some((request) => request.method === '_monkeyai/projects/create'),
    false,
  )
  finish({ stopReason: 'end_turn' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.store.getState().views.plain.isDefaultWorkspace, true)
})

test('title notifications update sidebar entries even before their conversation is opened', () => {
  const f = fixture()
  f.store.setState({ sessions: [{ id: 's', cwd: '/workspace', title: 'Placeholder', status: 'idle', updatedAt: '' }] })
  f.handlers.onUpdate({ sessionId: 's', _meta: { eventSeq: 11 }, update: { sessionUpdate: 'session_info_update', title: 'Generated title', updatedAt: '2026-09-08T10:00:00Z' } })
  assert.equal(f.store.getState().sessions[0].title, 'Generated title')
  assert.equal(f.store.getState().sessions[0].updatedAt, '2026-09-08T10:00:00Z')
  f.handlers.onSessionState({ sessionId: 's', state: { title: 'Manual title' }, finish: false, eventSeq: 12 })
  assert.equal(f.store.getState().sessions[0].title, 'Manual title')
  assert.deepEqual(f.store.getState().views, {})
})

test('opening stored history synchronizes its title to both the conversation and sidebar', async () => {
  const f = fixture()
  f.store.setState({ sessions: [{ id: 's', cwd: '/workspace', title: 'Placeholder', status: 'idle', updatedAt: '' }] })
  const snapshot = page('reply', null)
  snapshot.session.title = 'Stored generated title'
  f.setReader(async () => snapshot)
  await f.store.getState().open('s')
  assert.equal(f.store.getState().views.s.title, snapshot.session.title)
  assert.equal(f.store.getState().sessions[0].title, snapshot.session.title)
})

test('newer generated and manual titles win over a history snapshot that is still loading', async () => {
  for (const kind of ['generated', 'manual']) {
    const f = fixture()
    f.store.setState({ sessions: [{ id: 's', cwd: '/workspace', title: 'Placeholder', status: 'idle', updatedAt: '' }] })
    let resolve!: (value: SessionHistoryPage) => void
    f.setReader(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const loading = f.store.getState().open('s')
    await new Promise((done) => setImmediate(done))
    if (kind === 'generated') f.handlers.onUpdate({ sessionId: 's', _meta: { eventSeq: 11 }, update: { sessionUpdate: 'session_info_update', title: 'New title' } })
    else f.handlers.onSessionState({ sessionId: 's', state: { title: 'New title' }, finish: false, eventSeq: 11 })
    const snapshot = page('reply', null, 10)
    snapshot.session.title = 'Old snapshot title'
    resolve(snapshot)
    await loading
    assert.equal(f.store.getState().views.s.title, 'New title')
    assert.equal(f.store.getState().sessions[0].title, 'New title')
  }
})

test('history navigation replaces bounded pages and returns through cursors to the latest page', async () => {
  const f = fixture()
  const store = f.store.getState()
  await store.open('s')
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'latest' }])
  await store.loadOlder('s')
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'older' }])
  assert.equal(f.store.getState().views.s.messages.length, 1)
  assert.deepEqual(f.store.getState().views.s.newerCursors, [null])
  await store.loadNewer('s')
  assert.equal(f.store.getState().views.s.historyCursor, null)
  assert.equal(f.requests.at(-1).params.cursor, undefined)
})

test('only live deltas newer than the history watermark are applied after loading', async () => {
  const f = fixture()
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const loading = f.store.getState().open('s')
  await new Promise((r) => setImmediate(r))
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'a', eventSeq: 9 },
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'already in snapshot' } },
  })
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a', eventSeq: 11 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' tail' } } })
  resolve(page('snapshot', null, 10))
  await loading
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'snapshot tail' }])
})

test('live text, thoughts and tools keep their interleaved order while results update existing cards', async () => {
  const f = fixture()
  f.setReader(async () => page('Before', null))
  await f.store.getState().open('s')
  let eventSeq = 10
  const update = (value: SessionUpdate) => f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a', eventSeq: ++eventSeq }, update: value })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' tools' } })
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'plan' } })
  update({ sessionUpdate: 'tool_call', toolCallId: 'first', title: 'First', status: 'in_progress' })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Between tools' } })
  update({ sessionUpdate: 'tool_call', toolCallId: 'second', title: 'Second', status: 'in_progress' })
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'second', status: 'completed', rawOutput: 'second result' })
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'review' } })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'After' } })
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'first', status: 'completed', rawOutput: 'first result' })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' tools' } })
  const view = f.store.getState().views.s
  assert.deepEqual(view.messages[0].parts, [
    { type: 'text', text: 'Before tools' },
    { type: 'thought', text: 'plan' },
    { type: 'tool_call', toolCallId: 'first' },
    { type: 'text', text: 'Between tools' },
    { type: 'tool_call', toolCallId: 'second' },
    { type: 'thought', text: 'review' },
    { type: 'text', text: 'After tools' },
  ])
  assert.equal(view.toolCalls.first.output, 'first result')
  assert.equal(view.toolCalls.second.status, 'completed')
})

test('a buffered text delta after a snapshot tool creates a new part without duplicating the tool', async () => {
  const f = fixture()
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const loading = f.store.getState().open('s')
  await new Promise((r) => setImmediate(r))
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a', eventSeq: 9 }, update: { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Tool' } })
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a', eventSeq: 11 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'After' } } })
  const snapshot = page('Before', null, 10)
  snapshot.messages[0].parts.push({ type: 'tool_call', toolCallId: 'tool' })
  snapshot.toolCalls.tool = { id: 'tool', title: 'Tool', name: 'Read', kind: 'read', status: 'completed', startedAt: 0 }
  resolve(snapshot)
  await loading
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [
    { type: 'text', text: 'Before' },
    { type: 'tool_call', toolCallId: 'tool' },
    { type: 'text', text: 'After' },
  ])
})

test('incoming messages do not overwrite an older page and the user can return to latest', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  await f.store.getState().loadOlder('s')
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'new', eventSeq: 11 },
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new response' } },
  })
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'older' }])
  assert.equal(f.store.getState().views.s.newMessages, true)
  await f.store.getState().showLatest('s')
  assert.equal(f.store.getState().views.s.newMessages, false)
  assert.equal(f.store.getState().views.s.historyCursor, null)
})

test('a live update arriving while an older page loads leaves a new-message indicator', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const loading = f.store.getState().loadOlder('s')
  await new Promise((r) => setImmediate(r))
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'new', eventSeq: 11 },
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new response' } },
  })
  resolve(page('older', null, 12))
  await loading
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'older' }])
  assert.equal(f.store.getState().views.s.newMessages, true)
})

test('sending during navigation waits for the pending page and returns to latest before prompting', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader((params) =>
    params.cursor
      ? new Promise((r) => {
          resolve = r
        })
      : Promise.resolve(page('latest', 'older')),
  )
  const loading = f.store.getState().loadOlder('s')
  await new Promise((r) => setImmediate(r))
  const sending = f.store.getState().send('s', 'new question')
  assert.equal(
    f.requests.some((r) => r.method === methods.agent.session.prompt),
    false,
  )
  resolve(page('older', null))
  await loading
  await sending
  const promptIndex = f.requests.findIndex((r) => r.method === methods.agent.session.prompt)
  assert.equal(f.requests[promptIndex - 1].method, '_monkeyai/session/messages')
  assert.equal(f.requests[promptIndex - 1].params.cursor, undefined)
  assert.equal(f.store.getState().views.s.historyCursor, null)
})

test('stored errors are restored and a new running state clears them', async () => {
  const f = fixture()
  const failed = page('partial', null)
  failed.session.status = 'error'
  failed.session.lastError = 'engine failed'
  f.setReader(async () => failed)
  await f.store.getState().open('s')
  assert.equal(f.store.getState().views.s.error, 'engine failed')
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, finish: false, eventSeq: 11 })
  assert.equal(f.store.getState().views.s.error, undefined)
})

test('an old history response cannot repopulate a reset account', async () => {
  const f = fixture()
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const loading = f.store.getState().open('s')
  await new Promise((r) => setImmediate(r))
  f.store.getState().reset()
  resolve(page('old account', null))
  await loading
  assert.deepEqual(f.store.getState().views, {})
})

test('creation sends model, expert, thinking and permission mode before the first prompt with attachments', async () => {
  const f = fixture()
  let finish!: (value: unknown) => void
  f.setResponder((method) => {
    if (method === methods.agent.session.new)
      return { sessionId: 's', modes: { currentModeId: 'plan' }, _meta: { projectId: 'project', model: 'chosen', thinking: { enabled: true, effort: 'high' } } }
    if (method === methods.agent.session.prompt)
      return new Promise((resolve) => {
        finish = resolve
      })
    return {}
  })
  const files = [{ name: 'file.md', uri: 'file:///workspace/file.md', size: 120 }]
  const id = await f.store
    .getState()
    .create('/workspace', 'Question', { projectId: 'project', profile: 'expert', model: 'chosen', thinking: { enabled: true, effort: 'high' }, mode: 'plan' }, files)
  assert.equal(id, 's')
  assert.deepEqual(f.requests.find((r) => r.method === methods.agent.session.new).params._meta, {
    projectId: 'project',
    profile: 'expert',
    model: 'chosen',
    thinking: { enabled: true, effort: 'high' },
    mode: 'plan',
  })
  assert.deepEqual(f.store.getState().views.s.thinking, { enabled: true, effort: 'high' })
  assert.equal(f.store.getState().views.s.model, 'chosen')
  assert.equal(f.store.getState().views.s.mode, 'plan')
  assert.equal(f.store.getState().views.s.projectId, 'project')
  assert.equal(f.store.getState().sessions[0].projectId, 'project')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(f.requests.filter((r) => r.method === methods.agent.session.prompt).length, 1)
  assert.deepEqual(f.requests.find((r) => r.method === methods.agent.session.prompt).params.prompt, [
    { type: 'text', text: 'Question' },
    { type: 'resource_link', name: files[0].name, uri: files[0].uri },
  ])
  finish({ stopReason: 'end_turn' })
  await new Promise((resolve) => setImmediate(resolve))
})

test('project associations survive sidebar refresh and opening task history', async () => {
  const f = fixture()
  f.setResponder(() => ({ sessions: [{ sessionId: 's', cwd: '/workspace', _meta: { projectId: 'project', status: 'idle' } }] }))
  const snapshot = page('reply', null)
  snapshot.session.projectId = 'project'
  f.setReader(async () => snapshot)
  await f.store.getState().refresh()
  await f.store.getState().open('s')
  assert.equal(f.store.getState().sessions[0].projectId, 'project')
  assert.equal(f.store.getState().views.s.projectId, 'project')
})

test('a file-only message is sent as a resource link and a failed prompt reports back to the composer', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let reject!: (error: Error) => void
  f.setResponder(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  const file = { name: 'notes.md', uri: 'file:///workspace/notes.md' }
  const sent = f.store.getState().send('s', '', [file])
  const rejected = assert.rejects(sent, /prompt failed/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(f.requests.at(-1).params.prompt, [{ type: 'resource_link', ...file }])
  assert.deepEqual(f.store.getState().views.s.messages.at(-2).parts, [{ type: 'file', ...file }])
  reject(new Error('prompt failed'))
  await rejected
  assert.equal(f.store.getState().views.s.error, 'prompt failed')
})

test('replayed attachment chunks append to their user message in order', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'user' }, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Read' } } })
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'user' },
    update: { sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', name: 'notes.md', uri: 'file:///workspace/notes.md' } },
  })
  assert.deepEqual(f.store.getState().views.s.messages.at(-1).parts, [
    { type: 'text', text: 'Read' },
    { type: 'file', name: 'notes.md', uri: 'file:///workspace/notes.md' },
  ])
})

test('permission controls wait for acknowledgement and retain their previous selection after an error', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let resolve!: (value: unknown) => void
  f.setResponder(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const change = f.store.getState().setMode('s', 'plan')
  await new Promise((r) => setImmediate(r))
  assert.equal(f.store.getState().views.s.configuring, true)
  assert.equal(f.store.getState().views.s.mode, 'auto')
  resolve({})
  await change
  assert.equal(f.store.getState().views.s.configuring, false)
  assert.equal(f.store.getState().views.s.mode, 'plan')
  f.setResponder(() => {
    throw new Error('mode failed')
  })
  await assert.rejects(f.store.getState().setMode('s', 'bypassPermissions'))
  assert.equal(f.store.getState().views.s.mode, 'plan')
  assert.equal(f.store.getState().views.s.configError, 'mode failed')
})

test('changing a model retains the latest reported context usage while updating capacity', async () => {
  const f = fixture()
  const snapshot = page('reply', null)
  snapshot.session.context = { used: 29581, window: 320000 }
  f.setReader(async () => snapshot)
  await f.store.getState().open('s')
  f.setResponder(() => ({ model: 'other', thinking: null, contextWindow: 64000 }))
  await f.store.getState().setModel('s', 'other', null)
  assert.deepEqual(f.store.getState().views.s.context, { used: 29581, size: 64000 })
})

test('model and thinking edits update only their conversation and survive reopening', async () => {
  const f = fixture()
  const configs = new Map<string, { model: string; thinking: ModelThinking | null }>([
    ['a', { model: 'same-model', thinking: { enabled: true, effort: 'high' } }],
    ['b', { model: 'same-model', thinking: { enabled: true, effort: 'low' } }],
  ])
  f.setReader(async (params) => {
    const p = page('reply', null)
    Object.assign(p.session, { id: params.sessionId }, configs.get(params.sessionId))
    return p
  })
  f.setResponder((method, params) => {
    const current = configs.get(params.sessionId)!
    if (method === '_monkeyai/session/thinking/set') {
      current.thinking = params.thinking
      return { thinking: current.thinking }
    }
    if (method === '_monkeyai/session/model/set') {
      Object.assign(current, { model: params.model, thinking: params.thinking })
      return { ...current, contextWindow: 64000 }
    }
    return {}
  })
  const store = f.store.getState()
  await store.open('a')
  await store.open('b')
  await store.setThinking('a', { enabled: false })
  assert.deepEqual(f.store.getState().views.a.thinking, { enabled: false })
  assert.deepEqual(f.store.getState().views.b.thinking, { enabled: true, effort: 'low' })
  await store.setModel('a', 'another-model', { enabled: true })
  await store.open('a')
  assert.equal(f.store.getState().views.a.model, 'another-model')
  assert.deepEqual(f.store.getState().views.a.thinking, { enabled: true })
  assert.equal(f.store.getState().views.b.model, 'same-model')
  f.handlers.onSessionState({ sessionId: 'a', state: { thinking: null }, finish: false, eventSeq: 99 })
  assert.equal(f.store.getState().views.a.thinking, null)
  assert.equal(
    f.requests.some((r) => r.method === '_monkeyai/config/models/thinking'),
    false,
  )
})

test('failed thinking edits retain the previous choice and expose the configuration error', async () => {
  const f = fixture()
  const snapshot = page('reply', null)
  snapshot.session.thinking = { enabled: true, effort: 'high' }
  f.setReader(async () => snapshot)
  await f.store.getState().open('s')
  f.setResponder(() => {
    throw new Error('cannot change thinking')
  })
  await assert.rejects(f.store.getState().setThinking('s', { enabled: false }))
  assert.deepEqual(f.store.getState().views.s.thinking, { enabled: true, effort: 'high' })
  assert.equal(f.store.getState().views.s.configError, 'cannot change thinking')
  assert.equal(f.store.getState().views.s.configuring, false)
})

test('disconnect releases configuration controls and discards a late setting response', async () => {
  const f = fixture()
  const snapshot = page('reply', null)
  snapshot.session.thinking = { enabled: true, effort: 'high' }
  f.setReader(async () => snapshot)
  await f.store.getState().open('s')
  let resolve!: (value: unknown) => void
  f.setResponder(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const changing = f.store.getState().setThinking('s', { enabled: false })
  await new Promise((r) => setImmediate(r))
  assert.equal(f.store.getState().views.s.configuring, true)
  f.handlers.onDisconnect()
  assert.equal(f.store.getState().views.s.configuring, false)
  resolve({ thinking: { enabled: false } })
  await changing
  assert.deepEqual(f.store.getState().views.s.thinking, { enabled: true, effort: 'high' })
  f.store.getState().reset()
})
