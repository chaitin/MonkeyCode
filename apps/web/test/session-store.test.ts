/**
 * [INPUT]: 依赖真实会话 store、历史分页与可控 ACP 和宿主目标。
 * [OUTPUT]: 验证文件清单在迟到状态及历史翻页期间不回退、历史状态、模式失败重读、输入提交与入队前占位、设计创建边界及跨连接响应隔离。
 * [POS]: 会话编排回归；覆盖未缓存任务等待、失败、成功时的画布身份与账号隔离；远程设计在提交前拒绝，普通任务保留媒体配置。
 * 验证停止回执更新任务摘要，迟到的输出不覆盖新状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { DesignTaskSelection, SessionHistoryPage, ModelThinking } from '@monkeyai/protocol'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import * as errors from '../src/shared/errors.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const { create } = require('zustand')
const { methods } = require('@agentclientprotocol/sdk')
// 一页只有一条以正文命名的助手消息；olderCursor 为 null 表示已到开头，newerCursor 为 null 表示已到最新
const page = (text: string, olderCursor: string | null, eventSeq = 10, newerCursor: string | null = null, id = 'a'): SessionHistoryPage => ({
  session: { id: 's', cwd: '/workspace', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
  messages: [{ id, role: 'assistant', parts: [{ type: 'text', text }], at: 0 }],
  toolCalls: {},
  olderCursor,
  newerCursor,
  eventSeq,
})
const flushStream = () => new Promise(resolve => setTimeout(resolve, 40))
// 源码加载器返回 any，回调参数在这里显式标注，避免 noImplicitAny 报错
type SessionRow = { id: string; updatedAt: string }

function fixture() {
  let handlers: any
  // 默认：最新页后面还有一页 'older'；带游标往前读到的页是开头，往后读到的页直接到最新
  let readPage: (params: any) => Promise<SessionHistoryPage> = async (params) =>
    params.cursor ? page(params.cursor, null, 10, params.direction === 'newer' ? null : 'back', params.cursor) : page('latest', 'older')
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
  // store 及其相对模块按源码加载；settings 不再是 sessions 的依赖，联动回调默认为空
  // 画布 store 经 @/services/host 在加载时就去摸 window，这里没有 DOM，给个空宿主
  const loader = createSourceLoader({ zustand: { create }, '@/services/acp': acp, '@/shared/errors': errors, '@/services/host': { host: {}, windowTarget: () => null } })
  const module = loader.load(loader.source('features/sessions/store.ts'))
  const mediaPreview = loader.load(loader.source('features/sessions/media-preview.ts'))
  return {
    store: module.useSessions,
    mediaPreview,
    loader,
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

for (const outcome of ['success', 'failure'] as const) test(`uncached design session keeps its known layout while history is pending and after ${outcome}`, async () => {
  const f = fixture()
  const { designFromPayload } = f.loader.load(f.loader.source('entities/design-canvas/design-state.ts'))
  const payload = { canvasId: 'canvas-s', localDesignPath: '.monkeyai/design/canvas-s' }
  const design = designFromPayload(payload, 's')
  f.store.setState({ sessions: [{ id: 's', cwd: '/workspace', title: 'Design', status: 'idle', updatedAt: '', design, expertId: 'monkeyai-design' }] })
  let resolve!: (value: SessionHistoryPage) => void, reject!: (reason: Error) => void
  f.setReader(() => new Promise((done, fail) => { resolve = done; reject = fail }))
  const opening = f.store.getState().open('s')
  assert.equal(f.store.getState().views.s.design, design, '等待历史时也保留摘要里的画布身份')
  assert.equal(f.store.getState().views.s.expertId, 'monkeyai-design')
  assert.equal(f.store.getState().views.s.loading, 'latest')
  await new Promise(done => setImmediate(done))
  if (outcome === 'failure') reject(new Error('history unavailable'))
  else resolve({ ...page('loaded', null), session: { ...page('', null).session, capabilities: { design: payload } } })
  await opening
  assert.deepEqual(f.store.getState().views.s.design, design)
  assert.equal(f.store.getState().views.s.loading, null)
  assert.equal(f.store.getState().views.s.historyError, outcome === 'failure' ? 'history unavailable' : undefined)
  f.store.getState().reset()
  f.store.setState({ sessions: [{ id: 's', cwd: '/other-account', title: 'Plain', status: 'idle', updatedAt: '' }] })
  f.setReader(async () => ({ ...page('plain', null), session: { ...page('', null).session, cwd: '/other-account' } }))
  await f.store.getState().open('s')
  assert.equal(f.store.getState().views.s.design, undefined, '换账号后不继承同名任务的旧画布身份')
  f.store.getState().reset()
})

test('switching beyond the view cache and back keeps design navigation during a cold reload', async () => {
  const f = fixture()
  const { MAX_INACTIVE_VIEWS } = f.loader.load(f.loader.source('features/sessions/store.ts'))
  const payload = { canvasId: 'canvas-s', localDesignPath: '.monkeyai/design/canvas-s' }
  f.store.setState({ sessions: ['s', ...Array.from({ length: MAX_INACTIVE_VIEWS + 1 }, (_, index) => 'plain-' + index)].map(id => ({ id, cwd: '/workspace', title: id, status: 'idle', updatedAt: '' })) })
  f.setReader(async ({ sessionId }) => ({
    ...page('loaded', null), session: { ...page('', null).session, id: sessionId, ...(sessionId === 's' ? { capabilities: { design: payload } } : {}) },
  }))
  await f.store.getState().open('s')
  const design = f.store.getState().views.s.design
  assert.ok(design)
  for (let index = 0; index <= MAX_INACTIVE_VIEWS; index++) await f.store.getState().open('plain-' + index)
  assert.equal(f.store.getState().views.s, undefined, '切换足够多任务后，原任务不再缓存')
  assert.deepEqual(f.store.getState().sessions.find((item: { id: string }) => item.id === 's').design, design)
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(done => { resolve = done }))
  const opening = f.store.getState().open('s')
  assert.deepEqual(f.store.getState().views.s.design, design, '切回时不等待历史就能恢复设计导航')
  assert.equal(f.store.getState().views['plain-' + MAX_INACTIVE_VIEWS].design, undefined, '普通任务不继承刚离开的画布')
  await new Promise(done => setImmediate(done))
  resolve({ ...page('reloaded', null), session: { ...page('', null).session, capabilities: { design: payload } } })
  await opening
  assert.deepEqual(f.store.getState().views.s.design, design)
  f.store.getState().reset()
})

test('session file summaries survive paging and live changes update the summary while older messages remain visible', async () => {
  const f = fixture()
  const first = { path: '/workspace/a.ts', operation: 'created', toolCallId: 'write-a', messageId: 'a' }
  const second = { path: '/workspace/b.ts', operation: 'updated', toolCallId: 'edit-b', messageId: 'latest' }
  f.setReader(async (params) => ({ ...page(params.cursor ?? 'latest', params.cursor ? null : 'older', 10, null, params.cursor ?? 'a'), session: { ...page('', null).session, files: [first] } }) as any)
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

test('a late complete file state cannot undo a newer delta at the real session entry point', async () => {
  const f = fixture()
  const first = { path: '/workspace/first.md', operation: 'created', toolCallId: 'first', messageId: 'a' }
  const changed = { path: '/workspace/new.md', operation: 'created', toolCallId: 'write', messageId: 'a' }
  f.setReader(async () => ({ ...page('latest', 'older'), session: { ...page('', null).session, files: [first] } }) as any)
  await f.store.getState().open('s')
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed' }, _meta: { messageId: 'a', eventSeq: 12, updateIndex: 0, fileChanges: [changed] } })
  f.handlers.onSessionState({ sessionId: 's', state: { files: [first] }, eventSeq: 11, finish: false })
  assert.deepEqual(f.store.getState().views.s.files, [first, changed])
  assert.deepEqual(f.store.getState().views.s.messages.find((message: any) => message.id === 'a').files, [changed])
  f.store.getState().reset()
})

for (const snapshotSeq of [10, 12]) test('loading older history keeps live file changes and accepts an authoritative snapshot at revision ' + snapshotSeq, async () => {
  const f = fixture()
  const first = { path: '/workspace/first.md', operation: 'created', toolCallId: 'first', messageId: 'a' }
  const changed = { path: '/workspace/new.md', operation: 'created', toolCallId: 'write', messageId: 'a' }
  const fromSnapshot = { path: '/workspace/snapshot.md', operation: 'created', toolCallId: 'other', messageId: 'other' }
  f.setReader(async () => ({ ...page('latest', 'older'), session: { ...page('', null).session, files: [first] } }) as any)
  await f.store.getState().open('s')
  let finish!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(resolve => { finish = resolve }))
  const loading = f.store.getState().loadOlder('s')
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed' }, _meta: { messageId: 'a', eventSeq: 11, updateIndex: 0, fileChanges: [changed] } })
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'non-file-tool', status: 'completed' }, _meta: { messageId: 'a', eventSeq: 13, updateIndex: 0 } })
  finish({ ...page('older', null, snapshotSeq, 'back', 'older'), session: { ...page('', null).session, files: snapshotSeq === 10 ? [first] : [first, changed, fromSnapshot] } } as any)
  await loading
  const view = f.store.getState().views.s
  assert.deepEqual(view.files, snapshotSeq === 10 ? [first, changed] : [first, changed, fromSnapshot])
  assert.deepEqual(view.messages.find((message: any) => message.id === 'a').files, [changed])
  assert.deepEqual(view.messages.map((message: any) => message.id), ['older', 'a'])
  assert.equal(view.toolCalls['non-file-tool'].status, 'completed')
  f.store.getState().reset()
})

test('completed media generation publishes its workspace preview path', () => {
  const f = fixture()
  const seen: Array<[string, string]> = []
  const unsubscribe = f.mediaPreview.subscribeGeneratedMedia((sessionId: string, path: string) => seen.push([sessionId, path]))
  const path = '.monkeyai/media/generated/generated-image.png'
  f.handlers.onUpdate({
    sessionId: 's',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'media-1',
      name: 'mcp__monkeyai-media__media_generate_image',
      status: 'completed',
      rawOutput: JSON.stringify({ source_path: path }),
    },
  })
  unsubscribe()
  assert.deepEqual(seen, [['s', path]])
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

test('ordinary conversation creation uses the runtime workspace and queues its first message without creating a project', async () => {
  const f = fixture()
  const cwd = '/profile/workspaces/chat-test'
  f.setResponder(method => method === methods.agent.session.new ? { sessionId: 'plain', _meta: { cwd, isDefaultWorkspace: true, model: 'model' } } : {})
  await f.store.getState().create('', 'Hello', { model: 'model' })
  const creation = f.requests.find(request => request.method === methods.agent.session.new).params
  assert.equal(creation.cwd, '')
  assert.deepEqual(creation._meta.capabilities, { design: { profile: 'media', required: false } })
  assert.equal(f.store.getState().views.plain.cwd, cwd)
  assert.equal(f.store.getState().views.plain.isDefaultWorkspace, true)
  assert.equal(f.store.getState().sessions[0].cwd, cwd)
  assert.equal(f.store.getState().sessions[0].projectId, undefined)
  assert.equal(f.requests.some(request => request.method === '_monkeyai/projects/create'), false)
  const added = f.requests.find(request => request.method === '_monkeyai/session/queue')
  assert.equal(added.params.action, 'add')
  assert.equal(added.params.text, 'Hello')
  assert.equal(f.store.getState().views.plain.sending, false)
})

test('new design sessions expose their design type to the sidebar immediately', async () => {
  const f = fixture()
  const selection: DesignTaskSelection = { designType: 'prototype', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null }
  f.setResponder(method => method === methods.agent.session.new ? { sessionId: 'design', _meta: { cwd: '/workspace', capabilities: { design: { ...selection, canvasId: 'canvas' } } } } : {})
  await f.store.getState().create('/workspace', 'Design it', { design: selection })
  assert.equal(f.store.getState().sessions[0].design?.designType, 'prototype')
  assert.equal(f.store.getState().sessions[0].design?.canvasId, 'canvas')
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

test('history accumulates older pages in front of the live tail, stops at the beginning, and jumps by turn cursor', async () => {
  const f = fixture()
  const store = f.store.getState()
  await store.open('s')
  const view = () => f.store.getState().views.s
  assert.deepEqual(view().messages.map((m: any) => m.id), ['a'])
  assert.equal(view().olderCursor, 'older')
  assert.equal(view().newerCursor, null, 'the first page is the live tail')
  await store.loadOlder('s')
  assert.deepEqual(view().messages.map((m: any) => m.id), ['older', 'a'], 'older pages are prepended, the tail stays')
  assert.equal(view().newerCursor, null)
  assert.equal(view().olderCursor, null)
  assert.deepEqual(f.requests.at(-1).params, { sessionId: 's', limit: 20, cursor: 'older', direction: 'older' })
  const loads = f.requests.length
  await store.loadOlder('s')
  await store.loadNewer('s')
  assert.equal(f.requests.length, loads, 'nothing to load at either end')
  // 跳到某一轮：从它的起点往后读一页，替换整段区间
  f.setReader(async (params) => page(params.cursor, 'before-turn', 10, 'after-turn', params.cursor))
  await store.showTurn('s', 'turn')
  assert.deepEqual(f.requests.at(-1).params, { sessionId: 's', limit: 20, cursor: 'turn', direction: 'newer' })
  assert.deepEqual(view().messages.map((m: any) => m.id), ['turn'])
  assert.equal(view().olderCursor, 'before-turn')
  assert.equal(view().newerCursor, 'after-turn')
  // 从那里往后拼，读到最新为止
  f.setReader(async (params) => page(params.cursor, null, 10, null, params.cursor))
  await store.loadNewer('s')
  assert.deepEqual(view().messages.map((m: any) => m.id), ['turn', 'after-turn'])
  assert.equal(view().newerCursor, null)
  assert.equal(view().olderCursor, 'before-turn', 'appending keeps the older boundary')
})

test('the loaded range is capped by whole pages: prepending drops the newest page, appending drops the oldest', async () => {
  const f = fixture()
  const store = f.store.getState()
  // 每页一条消息，往前无穷多页
  f.setReader(async (params) => (params.cursor ? page(params.cursor, `${params.cursor}-`, 10, params.direction === 'older' ? 'back' : null, params.cursor) : page('p0', 'p0-', 10, null, 'p0')))
  await store.open('s')
  for (let i = 0; i < 8; i++) await store.loadOlder('s')
  const view = () => f.store.getState().views.s
  assert.equal(view().pages.length, 8)
  assert.equal(view().messages.length, 8)
  assert.equal(view().messages.at(-1)!.id, 'p0-', 'the live tail page was dropped first')
  assert.equal(view().newerCursor, 'p0-', 'after dropping the tail the range is no longer at the latest')
  // 再往后拼一页：丢最早的一页，游标跟着最早剩下的页走
  await store.loadNewer('s')
  assert.equal(view().pages.length, 8)
  assert.equal(view().messages.at(-1)!.id, 'p0-')
  assert.equal(view().olderCursor, view().pages[0].older)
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
  const at = new Date('2026-09-11T23:59:00+08:00').getTime()
  f.setReader(async () => ({ ...page('Before', null), messages: [{ ...page('Before', null).messages[0], at }] }))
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
  await flushStream()
  const view = f.store.getState().views.s
  assert.equal(view.messages[0].at, at, 'streaming and tool updates must preserve the original message time')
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

test('live content reaches a range that ends at the latest, is only flagged for a range parked in history, and returning to latest clears the flag', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  await f.store.getState().loadOlder('s')
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'new', eventSeq: 11 },
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new response' } },
  })
  await flushStream()
  assert.deepEqual(f.store.getState().views.s.messages.map((m: any) => m.id), ['older', 'a', 'new'], 'scrolling back within the range does not stop live content')
  assert.equal(f.store.getState().views.s.newMessages, false)
  f.setReader(async (params) => page(params.cursor, 'before', 10, 'after', params.cursor))
  await f.store.getState().showTurn('s', 'turn')
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'newer', eventSeq: 12 },
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'while parked' } },
  })
  await flushStream()
  assert.deepEqual(f.store.getState().views.s.messages.map((m: any) => m.id), ['turn'], 'a range parked in history is not touched')
  assert.equal(f.store.getState().views.s.newMessages, true)
  f.setReader(async () => page('latest', 'older'))
  await f.store.getState().showLatest('s')
  assert.equal(f.store.getState().views.s.newMessages, false)
  assert.equal(f.store.getState().views.s.newerCursor, null)
})

test('a live update arriving while a jump loads a page parked in history leaves a new-message indicator', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  const loading = f.store.getState().showTurn('s', 'turn')
  await new Promise((r) => setImmediate(r))
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'new', eventSeq: 11 },
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new response' } },
  })
  resolve(page('turn', null, 12, 'after', 'turn'))
  await loading
  assert.deepEqual(f.store.getState().views.s.messages.map((m: any) => m.id), ['turn'])
  assert.equal(f.store.getState().views.s.newMessages, true)
})

test('prepending while live content streams keeps the tail intact and does not replay buffered events twice', async () => {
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
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a', eventSeq: 11 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '!' } } })
  resolve(page('older', null, 12, 'back', 'older'))
  await loading
  const view = f.store.getState().views.s
  assert.deepEqual(view.messages.map((m: any) => m.parts[0]), [{ type: 'text', text: 'older' }, { type: 'text', text: 'latest!' }])
  assert.equal(view.newMessages, false)
  assert.equal(view.newerCursor, null)
})

test('sending during navigation waits for the pending page and returns to latest before submitting', async () => {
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
    f.requests.some((r) => r.method === '_monkeyai/session/queue'),
    false,
  )
  resolve(page('older', null))
  await loading
  await sending
  const promptIndex = f.requests.findIndex((r) => r.method === '_monkeyai/session/queue')
  assert.equal(f.requests[promptIndex - 1].method, '_monkeyai/session/messages')
  assert.equal(f.requests[promptIndex - 1].params.cursor, undefined)
  assert.equal(f.store.getState().views.s.newerCursor, null)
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

test('creation sends model, expert, thinking and permission mode before queueing the first message with attachments', async () => {
  const f = fixture()
  f.setResponder((method) => {
    if (method === methods.agent.session.new)
      return { sessionId: 's', modes: { currentModeId: 'plan' }, _meta: { projectId: 'project', model: 'chosen', expertId: 'expert', thinking: { enabled: true, effort: 'high' } } }
    return {}
  })
  const files = [{ name: 'file.md', uri: 'file:///workspace/file.md', size: 120 }]
  const id = await f.store
    .getState()
    .create('/workspace', 'Question', { projectId: 'project', profile: 'expert', model: 'chosen', thinking: { enabled: true, effort: 'high' }, mode: 'plan', resourceChanges: [{ kind: 'resource', id: 'skill/local/notes', enabled: false }] }, files)
  assert.equal(id, 's')
  assert.deepEqual(f.requests.find((r) => r.method === methods.agent.session.new).params._meta, {
    projectId: 'project',
    profile: 'expert',
    model: 'chosen',
    thinking: { enabled: true, effort: 'high' },
    mode: 'plan',
    resourceChanges: [{ kind: 'resource', id: 'skill/local/notes', enabled: false }],
    capabilities: { design: { profile: 'media', required: false } },
  })
  assert.deepEqual(f.store.getState().views.s.thinking, { enabled: true, effort: 'high' })
  assert.equal(f.store.getState().views.s.model, 'chosen')
  assert.equal(f.store.getState().views.s.expertId, 'expert')
  assert.equal(f.store.getState().views.s.mode, 'plan')
  assert.equal(f.store.getState().views.s.projectId, 'project')
  assert.equal(f.store.getState().sessions[0].projectId, 'project')
  await new Promise((resolve) => setImmediate(resolve))
  const added = f.requests.filter(r => r.method === '_monkeyai/session/queue')
  assert.equal(added.length, 1)
  assert.equal(added[0].params.text, 'Question')
  assert.deepEqual(added[0].params.attachments, [{ name: files[0].name, uri: files[0].uri }])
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

test('sidebar refresh restores design metadata without opening the session', async () => {
  const f = fixture()
  f.setResponder(() => ({ sessions: [{ sessionId: 'design', cwd: '/workspace', _meta: { status: 'idle', capabilities: { design: { designType: 'image', canvasId: 'canvas' } } } }] }))
  await f.store.getState().refresh()
  assert.equal(f.store.getState().sessions[0].design?.designType, 'image')
  assert.equal(f.store.getState().sessions[0].design?.canvasId, 'canvas')
  assert.deepEqual(f.store.getState().views, {}, 'the icon does not depend on opening the session')
})

test('file-only queue submissions report failures without changing the running turn or creating a false user message', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 11, finish: false })
  let reject!: (error: Error) => void
  f.setResponder(() => new Promise((_, fail) => { reject = fail }))
  const before = f.store.getState().views.s.messages
  const file = { name: 'notes.md', uri: 'file:///workspace/notes.md' }
  const sent = f.store.getState().send('s', '', [file])
  const rejected = assert.rejects(sent, error => errors.errorMessage(error) === 'queue failed')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.requests.at(-1).params.action, 'add')
  assert.deepEqual(f.requests.at(-1).params.attachments, [file])
  assert.deepEqual(f.store.getState().views.s.messages, before)
  reject(Object.assign(new Error('Internal error'), { data: { details: 'queue failed' } }))
  await rejected
  assert.equal(f.store.getState().views.s.status, 'running')
  assert.equal(f.store.getState().views.s.error, undefined)
  assert.deepEqual(f.store.getState().notifications, [])
})

test('replayed attachment chunks append to their user message in order', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const at = new Date('2026-09-11T23:59:00+08:00').getTime()
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'user', messageAt: at }, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Read' } } })
  f.handlers.onUpdate({
    sessionId: 's',
    _meta: { messageId: 'user' },
    update: { sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', name: 'notes.md', uri: 'file:///workspace/notes.md' } },
  })
  assert.deepEqual(f.store.getState().views.s.messages.at(-1).parts, [
    { type: 'text', text: 'Read' },
    { type: 'file', name: 'notes.md', uri: 'file:///workspace/notes.md' },
  ])
  assert.equal(f.store.getState().views.s.messages.at(-1).at, at)
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'reply', messageAt: at + 1000 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply' } } })
  await flushStream()
  assert.equal(f.store.getState().views.s.messages.at(-1).at, at + 1000, 'replayed replies use their stored time, not replay time')
})

test('permission controls wait for acknowledgement and refresh the confirmed mode after an error', async () => {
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
  const confirmed = page('latest', 'older')
  confirmed.session.mode = 'plan'
  f.setReader(async () => confirmed)
  f.setResponder(() => {
    throw new Error('mode failed')
  })
  await assert.rejects(f.store.getState().setMode('s', 'bypassPermissions'))
  assert.equal(f.store.getState().views.s.mode, 'plan')
  assert.equal(f.requests.filter(request => request.method === '_monkeyai/session/messages').length, 2, '切换失败后重读已确认模式')
  assert.equal(f.requests.filter(request => request.method === 'session/set_mode').length, 2, '失败恢复不重发权限变更')
  assert.equal(f.store.getState().views.s.configError, undefined, 'configuration failures are reported by the initiating control')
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

test('failed thinking edits retain the previous choice and reject to the initiating control', async () => {
  const f = fixture()
  const snapshot = page('reply', null)
  snapshot.session.thinking = { enabled: true, effort: 'high' }
  f.setReader(async () => snapshot)
  await f.store.getState().open('s')
  f.setResponder(() => {
    throw new Error('cannot change thinking')
  })
  await assert.rejects(f.store.getState().setThinking('s', { enabled: false }), /cannot change thinking/)
  assert.deepEqual(f.store.getState().views.s.thinking, { enabled: true, effort: 'high' })
  assert.equal(f.store.getState().views.s.configError, undefined)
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

test('live completion emits one scoped success for both state events and the prompt response; history is silent', async () => {
  const f = fixture()
  const scope = { accountId: 'alice', serverUrl: 'https://example.test' }
  f.store.setState({ notificationScope: scope })
  await f.store.getState().open('s')
  assert.deepEqual(f.store.getState().notifications, [])
  let finish!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { finish = resolve }))
  const sending = f.store.getState().send('s', 'hello')
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 11, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 12, finish: true })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 12, finish: true })
  finish({ stopReason: 'end_turn' })
  await sending
  const notices = f.store.getState().takeNotifications()
  assert.equal(notices.length, 1)
  assert.equal(notices[0].kind, 'success')
  assert.deepEqual(notices[0].scope, scope)
  assert.deepEqual(f.store.getState().takeNotifications(), [])
  await f.store.getState().open('s')
  assert.equal(f.store.getState().attention.s.id, notices[0].id, 'opening history does not lose unread completion')
  f.store.getState().acknowledge('s')
  assert.equal(f.store.getState().attention.s, undefined)
})

/** 让侧栏进入「未读完成」：先跑起来，再结束一轮。 */
async function settleSuccess(f: ReturnType<typeof fixture>) {
  f.store.setState({ sessions: [{ id: 's', title: 'Session', status: 'running', cwd: '/workspace', updatedAt: '2026-11-08T10:00:00Z' }] })
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 11, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 12, finish: true })
  assert.equal(f.store.getState().attention.s?.kind, 'success')
}

test('reading to the end reports read so other clients stop marking the task unread', async () => {
  const f = fixture()
  await settleSuccess(f)
  f.store.getState().markRead('s')
  await new Promise(resolve => setImmediate(resolve))
  const reads = f.requests.filter(r => r.method === '_monkeyai/session/flags')
  assert.deepEqual(reads.map(r => r.params), [{ sessionId: 's', read: true }])
  // 同一轮重复上报合并：不重复写服务端
  f.store.getState().markRead('s')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.requests.filter(r => r.method === '_monkeyai/session/flags').length, 1)
})

test('opening a conversation alone does not report read; only reaching the end does', async () => {
  const f = fixture()
  await settleSuccess(f)
  // 打开（进入会话）只清本窗口的标记，不该替用户宣布"看完了"
  f.store.getState().acknowledge('s')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(
    f.requests.filter(r => r.method === '_monkeyai/session/flags').length,
    0,
    'acknowledge must stay local',
  )
  f.store.getState().markRead('s')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(
    f.requests.filter(r => r.method === '_monkeyai/session/flags').length,
    1,
  )
})

test('a later turn reports read again instead of being swallowed by the previous one', async () => {
  const f = fixture()
  await settleSuccess(f)
  f.store.getState().markRead('s')
  await new Promise(resolve => setImmediate(resolve))
  const first = f.store.getState().sessions.find((s: SessionRow) => s.id === 's')!.updatedAt

  // 新一轮结束后活动时刻变了，必须能再报一次
  f.store.setState((state: { sessions: SessionRow[] }) => ({ sessions: state.sessions.map(s => (s.id === 's' ? { ...s, updatedAt: '2026-11-08T11:00:00.000Z' } : s)) }))
  assert.notEqual(first, '2026-11-08T11:00:00.000Z')
  f.store.getState().markRead('s')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(
    f.requests.filter(r => r.method === '_monkeyai/session/flags').length,
    2,
  )
})

test('a newer readAt from another client clears this window while a stale one does not', async () => {
  const f = fixture()
  await settleSuccess(f)
  // 固定一个更新时间，避免依赖测试夹具里空串的历史页字段
  const updatedAt = '2026-11-08T10:00:00.000Z'
  f.store.setState((state: { sessions: SessionRow[] }) => ({ sessions: state.sessions.map(s => (s.id === 's' ? { ...s, updatedAt } : s)) }))

  // 更早的已读只覆盖旧轮次：不该压掉这一轮的完成提醒
  f.store.getState().applyReadAt('s', '2026-11-08T09:59:00.000Z')
  assert.equal(f.store.getState().attention.s?.kind, 'success')

  // 覆盖最新一轮的已读：别处看过了，这里就不该再标
  f.store.getState().applyReadAt('s', updatedAt)
  assert.equal(f.store.getState().attention.s, undefined)
  // 清完之后再收到新的一轮，提醒照常出现
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 13, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 14, finish: true })
  assert.equal(f.store.getState().attention.s?.kind, 'success')
})

test('readAt from another client never clears a pending request', async () => {
  const f = fixture()
  f.store.setState({ sessions: [{ id: 's', title: 'Session', status: 'running', cwd: '/workspace', updatedAt: '2026-11-08T10:00:00Z' }] })
  f.handlers.onPermission({ sessionId: 's', toolCall: { toolCallId: 'tool' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })
  assert.equal(f.store.getState().attention.s.kind, 'request')
  f.store.getState().applyReadAt('s', '2026-11-08T10:00:00Z')
  assert.equal(f.store.getState().attention.s?.kind, 'request', 'unanswered approvals stay visible')
})

test('requests work before opening a session and remain pending until answered or cancelled', async () => {
  const f = fixture()
  f.store.setState({ sessions: [{ id: 's', title: 'Session', status: 'running', cwd: '/workspace', updatedAt: '' }] })
  const permission = f.handlers.onPermission({ sessionId: 's', toolCall: { toolCallId: 'tool' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })
  assert.equal(f.store.getState().attention.s.kind, 'request')
  assert.equal(f.store.getState().attention.s.request, 'approval')
  assert.equal(f.store.getState().views.s.status, 'running')
  f.store.getState().acknowledge('s')
  assert.equal(f.store.getState().attention.s.kind, 'request', 'reading cannot answer a pending request')
  await f.store.getState().open('s')
  assert.ok(f.store.getState().views.s.ask, 'history hydration keeps the live permission callback')
  await f.store.getState().answer('s', 'allow')
  assert.deepEqual(await permission, { outcome: { outcome: 'selected', optionId: 'allow' } })
  assert.equal(f.store.getState().attention.s, undefined)
  assert.deepEqual(f.store.getState().notifications, [])
  const answer = f.handlers.onQuestion({ sessionId: 's', requestId: 'question', questions: [] })
  assert.equal(f.store.getState().attention.s.request, 'input')
  f.handlers.onRequestCancelled({ sessionId: 's', requestId: 'unrelated' })
  assert.equal(f.store.getState().attention.s.request, 'input')
  f.handlers.onRequestCancelled({ sessionId: 's', requestId: 'question' })
  assert.deepEqual(await answer, { cancelled: true })
  assert.equal(f.store.getState().attention.s, undefined)
  assert.equal(f.store.getState().views.s.question, null)
  // 切到免审批后运行时代为放行：按工具调用 ID 收掉审批卡片，不算用户回答
  const released = f.handlers.onPermission({ sessionId: 's', toolCall: { toolCallId: 'tool-2' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })
  assert.equal(f.store.getState().attention.s.request, 'approval')
  f.handlers.onRequestCancelled({ sessionId: 's', requestId: 'permission-2', toolCallId: 'other', reason: 'approved' })
  assert.ok(f.store.getState().views.s.ask, 'another tool call leaves the card alone')
  f.handlers.onRequestCancelled({ sessionId: 's', requestId: 'permission-2', toolCallId: 'tool-2', reason: 'approved' })
  assert.deepEqual(await released, { outcome: { outcome: 'cancelled' } })
  assert.equal(f.store.getState().views.s.ask, null)
  assert.equal(f.store.getState().attention.s, undefined)
})

test('interrupted tasks never report success and terminal errors replace pending requests once', async () => {
  const f = fixture()
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, finish: false, eventSeq: 1 })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'interrupted' }, finish: true, eventSeq: 2 })
  assert.deepEqual(f.store.getState().notifications, [], 'an interruption never toasts')
  assert.equal(f.store.getState().attention.s.kind, 'interrupted', 'but it lights the sidebar dot')
  f.store.getState().acknowledge('s')
  assert.equal(f.store.getState().attention.s, undefined, 'opening the session clears it')
  const question = f.handlers.onQuestion({ sessionId: 's', requestId: 'q', questions: [] })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'error', lastError: 'failed' }, finish: true, eventSeq: 3 })
  assert.deepEqual(await question, { cancelled: true })
  assert.equal(f.store.getState().views.s.question, null)
  assert.equal(f.store.getState().attention.s.kind, 'error')
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'error' }, finish: true, eventSeq: 4 })
  assert.deepEqual(f.store.getState().takeNotifications().map((notice: any) => notice.kind), ['error'])
})

test('switching accounts clears attention and rejects late completion notifications', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  f.store.setState({ notificationScope: { accountId: 'old', serverUrl: 'https://old.test' } })
  let finish!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { finish = resolve }))
  const sending = f.store.getState().send('s', 'hello')
  await new Promise(resolve => setImmediate(resolve))
  f.store.getState().reset()
  finish({ stopReason: 'end_turn' })
  await sending
  assert.deepEqual(f.store.getState().attention, {})
  assert.deepEqual(f.store.getState().notifications, [])
  assert.equal(f.store.getState().notificationScope, null)
})

test('a queued first message survives empty history pages and enters the transcript only through runtime updates', async () => {
  const f = fixture()
  f.setResponder((method, params) => method === methods.agent.session.new
    ? { sessionId: 's', modes: { currentModeId: 'auto' } }
    : { sessionId: 's', queue: { paused: false, messages: [{ id: params.id, text: params.text, attachments: [] }] }, eventSeq: 10 })
  f.setReader(async () => ({ ...page('', null), messages: [] }))
  const id = await f.store.getState().create('/workspace', 'first question')
  await f.store.getState().open(id)
  assert.equal(f.store.getState().views.s.sending, false)
  assert.deepEqual(f.store.getState().views.s.messages, [])
  assert.equal(f.store.getState().views.s.queue.messages[0].text, 'first question')
  await f.store.getState().showLatest(id)
  assert.equal(f.store.getState().views.s.queue.messages.length, 1)
  f.handlers.onSessionState({ sessionId: id, state: { status: 'running' }, queue: { paused: false, messages: [] }, eventSeq: 11, finish: false })
  f.handlers.onUpdate({ sessionId: id, _meta: { messageId: 'user-first', eventSeq: 12 }, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'first question' } } })
  assert.equal(f.store.getState().views.s.queue.messages.length, 0)
  assert.deepEqual(f.store.getState().views.s.messages.map((message: { id: string }) => message.id), ['user-first'])
})

test('a first-message echo cannot duplicate the user already loaded from a running history snapshot', async () => {
  // sendMessage 的出站记录已经进入历史，但 ACK / user_message 回显稍后才到；
  // 回显序号比快照新，不能仅靠历史页的 eventSeq 过滤。
  for (const echoDuringLoad of [false, true]) {
    for (const content of ['text', 'attachments', 'both']) {
      const f = fixture()
      const parts: SessionHistoryPage['messages'][number]['parts'] = [
        ...(content === 'attachments' ? [] : [{ type: 'text' as const, text: 'hello' }]),
        ...(content === 'text' ? [] : [
          { type: 'file' as const, name: 'notes.md', uri: 'file:///workspace/notes.md' },
          { type: 'file' as const, name: 'image.png', uri: 'file:///workspace/image.png' },
        ]),
      ]
      const snapshot: SessionHistoryPage = {
        ...page('', null, 10),
        session: { ...page('', null).session, status: 'running' },
        messages: [
          { id: 'u-turn-1', role: 'user', at: 1, parts },
          { id: 'a-turn-1', role: 'assistant', at: 1, parts: [] },
        ],
      }
      f.setResponder(method => method === methods.agent.session.new ? { sessionId: 's' } : {})
      await f.store.getState().create('/workspace', content === 'attachments' ? '' : 'hello', {}, parts.flatMap(part => part.type === 'file' ? [{ name: part.name, uri: part.uri }] : []))
      const echo = () => {
        f.handlers.onMessage({ sessionId: 's', message: snapshot.messages[0], eventSeq: 11 })
      }
      f.setReader(async () => {
        if (echoDuringLoad) echo()
        return snapshot
      })
      await f.store.getState().open('s')
      if (!echoDuringLoad) echo()
      const view = () => f.store.getState().views.s
      assert.deepEqual(view().messages.map((message: { id: string }) => message.id), ['u-turn-1', 'a-turn-1'], 'one user bubble while the model is still waiting')
      assert.deepEqual(view().messages[0].parts, parts, 'neither text nor attachments are repeated')
      assert.equal(view().status, 'running')
      f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a-turn-1', eventSeq: 12, updateIndex: 0 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello!' } } })
      await flushStream()
      assert.deepEqual(view().messages.map((message: { id: string }) => message.id), ['u-turn-1', 'a-turn-1'], 'the reply fills the existing placeholder')
      assert.deepEqual(view().messages[1].parts, [{ type: 'text', text: 'Hello!' }])
      f.store.getState().reset()
    }
  }
})

test('turn completion refreshes history even before the queue receipt returns, and the receipt does not refresh again', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let finish!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { finish = resolve }))
  const sending = f.store.getState().send('s', 'question')
  await new Promise(resolve => setImmediate(resolve))
  const loads = () => f.requests.filter(r => r.method === '_monkeyai/session/messages').length
  const before = loads()
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, finish: true, eventSeq: 11 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(loads(), before + 1)
  finish({ sessionId: 's', queue: { paused: false, messages: [] }, eventSeq: 10 })
  await sending
  assert.equal(loads(), before + 1)
})

test('sequenced text survives snapshot buffering and reconnect replay exactly once before the turn finishes', async () => {
  const f = fixture()
  f.setReader(async () => page('A', null, 10))
  await f.store.getState().open('s')
  let complete!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(resolve => { complete = resolve }))
  const loading = f.store.getState().showLatest('s')
  await new Promise(resolve => setImmediate(resolve))
  const delta = (text: string, eventSeq: number, updateIndex: number) => ({ sessionId: 's', _meta: { messageId: 'a', eventSeq, updateIndex }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
  const first = delta('ha', 11, 0), second = delta('ha', 11, 1)
  for (const item of [first, first, second, second]) f.handlers.onUpdate(item)
  complete(page('A', null, 10))
  await loading
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'Ahaha' }])
  f.handlers.onDisconnect()
  f.setReader(async () => page('Ahaha', null, 11))
  await f.store.getState().open('s')
  f.handlers.onUpdate(second)
  f.handlers.onUpdate(delta('!', 12, 0))
  await flushStream()
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'Ahaha!' }])
  const before = f.store.getState().views.s.messages.map((message: { parts: unknown }) => message.parts)
  f.setReader(async () => page('Ahaha!', null, 13))
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 13, finish: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.store.getState().views.s.messages.map((message: { parts: unknown }) => message.parts), before, 'finishing the turn only confirms already-correct content')
  f.store.getState().reset()
})

test('opening an uncached running reply installs the snapshot prefix before replaying newer text', async () => {
  const f = fixture()
  let complete!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(resolve => { complete = resolve }))
  const opening = f.store.getState().open('s')
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onUpdate({ sessionId: 's', _meta: { messageId: 'a', eventSeq: 11, updateIndex: 0 }, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' suffix' } } })
  await flushStream()
  complete(page('prefix', null, 10))
  await opening
  assert.deepEqual(f.store.getState().views.s.messages[0].parts, [{ type: 'text', text: 'prefix suffix' }])
  f.store.getState().reset()
})

test('the outline loads on demand, refreshes with every history page and jumps to the page of a turn by its cursor', async () => {
  const f = fixture()
  let revision = 0
  const outline = () => ({ eventSeq: ++revision, entries: [{ id: 'u1', at: 1, text: 'first', attachments: 0, cursor: 'turn-cursor' }] })
  f.setResponder((method) => (method === '_monkeyai/session/outline' ? outline() : {}))
  await f.store.getState().open('s')
  assert.equal(f.store.getState().views.s.outline, undefined, 'history pages do not fetch the outline until the session page asks for it')
  await f.store.getState().loadOutline('s')
  assert.deepEqual(f.store.getState().views.s.outline, [{ id: 'u1', at: 1, text: 'first', attachments: 0, cursor: 'turn-cursor' }])
  await f.store.getState().showTurn('s', 'turn-cursor')
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(f.requests.filter((r) => r.method === '_monkeyai/session/messages').at(-1).params, { sessionId: 's', limit: 20, cursor: 'turn-cursor', direction: 'newer' })
  assert.equal(f.requests.filter((r) => r.method === '_monkeyai/session/outline').length, 2, 'each history page refreshes an already loaded outline')
  f.setResponder(() => { throw new Error('outline unavailable') })
  await f.store.getState().loadOutline('s')
  assert.equal(f.store.getState().views.s.outline?.length, 1, 'a failed refresh keeps the previous list')
})

test('a late queue receipt never clears the next turn or its question, and older queue snapshots are ignored', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let finish!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { finish = resolve }))
  const sending = f.store.getState().send('s', 'queued')
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 30, finish: false, queue: { paused: true, messages: [{ id: 'later', text: 'later', attachments: [] }] } })
  let answered = false
  const question = f.handlers.onQuestion({ sessionId: 's', requestId: 'new-turn-question', questions: [] }).then(() => { answered = true })
  finish({ sessionId: 's', eventSeq: 20, queue: { paused: false, messages: [] } })
  await sending
  assert.equal(f.store.getState().views.s.status, 'running')
  assert.equal(f.store.getState().views.s.question.requestId, 'new-turn-question')
  assert.equal(answered, false)
  assert.equal(f.store.getState().views.s.queue.paused, true)
  assert.equal(f.store.getState().views.s.queue.messages[0].id, 'later')
  f.store.getState().dismissQuestion('s')
  await question
})

test('metadata and queue updates survive an older snapshot while browsing a historical range', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let finish!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(resolve => { finish = resolve }))
  const loading = f.store.getState().showTurn('s', 'old-turn')
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running', title: 'New title' }, eventSeq: 22, finish: false, queue: { paused: true, messages: [{ id: 'q', text: 'next', attachments: [] }] } })
  finish(page('older snapshot', null, 20, 'next-cursor'))
  await loading
  const view = f.store.getState().views.s
  assert.equal(view.status, 'running')
  assert.equal(view.title, 'New title')
  assert.equal(view.queue.paused, true)
  assert.equal(view.queue.messages[0].text, 'next')
  assert.equal(view.messages[0].parts[0].text, 'older snapshot')
})

test('automatic continuation suppresses intermediate success notices and still notifies at final completion', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 21, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 22, finish: true, queueContinues: true })
  assert.deepEqual(f.store.getState().notifications, [])
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, eventSeq: 23, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 24, finish: true, queueContinues: false })
  assert.deepEqual(f.store.getState().notifications.map((notice: { kind: string }) => notice.kind), ['success'])
})

test('计划执行交给计划通知，随后普通聊天仍提醒完成', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const status = (eventSeq:number, state:'running'|'idle', scheduled = false) => f.handlers.onSessionState({sessionId:'s', state:{status:state}, eventSeq, finish:state==='idle', scheduleFinished:scheduled})
  status(21,'running'); status(22,'idle',true)
  assert.deepEqual(f.store.getState().notifications, [])
  status(23,'running'); status(24,'idle')
  assert.deepEqual(f.store.getState().notifications.map((n:{kind:string})=>n.kind), ['success'])
})

test('a completion notice waits for the background sub-agents the turn left running', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const agent = (status: string) => ({ id: 'a1', type: 'agent' as const, status, subject: '查找引用', background: true, toolCallId: 'call-1', startedAt: 1 })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running', tasks: [agent('running')] }, eventSeq: 31, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 32, finish: true })
  assert.deepEqual(f.store.getState().notifications, [], '主轮次结束了，可它派出去的子代理还在跑，这时候报完成是假的')
  // 子代理收尾的通知只带 tasks、不带 status；这一刻才是真的干完
  f.handlers.onSessionState({ sessionId: 's', state: { tasks: [agent('completed')] }, eventSeq: 33, finish: false })
  assert.deepEqual(f.store.getState().notifications.map((notice: { kind: string }) => notice.kind), ['success'])
})

test('a disconnect stops the tasks still running, so nothing keeps looking busy on a dead connection', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const agent = { id: 'a1', type: 'agent' as const, status: 'running', subject: '查找引用', background: true, toolCallId: 'call-1', startedAt: 1 }
  const done = { ...agent, id: 'a0', status: 'completed', toolCallId: 'call-0' }
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running', tasks: [agent, done] }, eventSeq: 31, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 32, finish: true })
  f.handlers.onDisconnect()
  assert.deepEqual(f.store.getState().views.s.tasks.map((task: { status: string }) => task.status), ['stopped', 'completed'])
  assert.equal(f.store.getState().attention.s?.kind, 'interrupted')
  f.store.getState().reset()
})

test('errors and long-running background processes never hold up the notice', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const server = { id: 'p1', type: 'process' as const, status: 'running', subject: 'dev server', background: true, toolCallId: 'call-2', startedAt: 1 }
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running', tasks: [server] }, eventSeq: 41, finish: false })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, eventSeq: 42, finish: true })
  assert.deepEqual(f.store.getState().notifications.map((notice: { kind: string }) => notice.kind), ['success'], '起一个长期运行的服务不该让完成通知永远不来')

  const other = fixture()
  await other.store.getState().open('s')
  const agent = { id: 'a1', type: 'agent' as const, status: 'running', subject: '查找引用', background: true, toolCallId: 'call-3', startedAt: 1 }
  other.handlers.onSessionState({ sessionId: 's', state: { status: 'running', tasks: [agent] }, eventSeq: 43, finish: false })
  other.handlers.onSessionState({ sessionId: 's', state: { status: 'error', lastError: 'boom' }, eventSeq: 44, finish: true })
  assert.deepEqual(other.store.getState().notifications.map((notice: { kind: string }) => notice.kind), ['error'], '已经定性的失败不该等子代理，拖着只会让人更晚知道')
})

test('steer receipt keeps the transcript following the tail and a late queue response cannot bring the pending row back', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let respond!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { respond = resolve }))
  const send = f.store.getState().queue({ sessionId: 's', action: 'sendNow', id: 'q' })
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onSessionState({ sessionId: 's', state: {}, finish: false, eventSeq: 30, queue: { paused: false, messages: [] } })
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Use this' } }, _meta: { eventSeq: 29, messageId: 'u-steer-20', queueMessageId: 'q', messageOrigin: { type: 'steer', state: 'received' } } })
  f.handlers.onSessionState({ sessionId: 's', state: {}, finish: false, eventSeq: 31, messageOrigins: [{ id: 'u-steer-20', origin: { type: 'steer', state: 'applied', appliedAt: 1234 } }] })
  respond({ sessionId: 's', eventSeq: 28, queue: { paused: false, messages: [{ id: 'q', text: 'Use this', attachments: [], steer: { state: 'pending', order: 27 } }] } })
  await send
  const view = f.store.getState().views.s
  assert.deepEqual(view.queue.messages, [])
  assert.equal(view.scrollTarget, undefined, 'the steer already waited at the tail; jumping to it would unlock stick-to-bottom mid-stream')
  assert.deepEqual(view.messages.at(-1).origin, { type: 'steer', state: 'applied', appliedAt: 1234 })
  const idle = f.store.getState().queue({ sessionId: 's', action: 'sendNow', id: 'r' })
  await new Promise(resolve => setImmediate(resolve))
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Next turn' } }, _meta: { eventSeq: 40, messageId: 'u-next', queueMessageId: 'r' } })
  respond({ sessionId: 's', eventSeq: 40, queue: { paused: false, messages: [] } })
  await idle
  assert.equal(f.store.getState().views.s.scrollTarget.messageId, 'u-next', 'an idle send now still reveals the new turn')
  f.store.getState().clearScrollTarget('s')
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'From another window' } }, _meta: { messageId: 'someone-else', queueMessageId: 'other' } })
  assert.equal(f.store.getState().views.s.scrollTarget, undefined)
})

test('composer send requests a new idle turn while leaving the old queue paused', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const queue = { paused: true, messages: [{ id: 'old', text: 'Old queued message', attachments: [] }] }
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'interrupted' }, eventSeq: 20, finish: false, queue })
  f.setResponder(() => ({ sessionId: 's', eventSeq: 21, queue }))
  await f.store.getState().send('s', 'New request')
  const request = f.requests.filter(request => request.method === '_monkeyai/session/queue').at(-1)
  assert.equal(request.params.action, 'add')
  assert.equal(request.params.text, 'New request')
  assert.equal(request.params.sendIfIdle, true)
  assert.equal(f.requests.some(request => request.params?.action === 'resume'), false)
  assert.deepEqual(f.store.getState().views.s.queue, queue)
})

test('text bursts publish once per session per interval without merging text, thought or message boundaries', async t => {
  const f = fixture()
  await f.store.getState().open('s')
  await f.store.getState().open('background')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let revisions = 0
  const unsubscribe = f.store.subscribe(() => revisions++)
  t.after(() => { unsubscribe(); f.store.getState().reset() })
  const chunk = (sessionId: string, kind: string, text: string, messageId = 'live') => f.handlers.onUpdate({ sessionId, update: { sessionUpdate: kind, content: { type: 'text', text } }, _meta: { messageId, messageAt: 123 } })
  for (let i = 0; i < 90; i++) chunk('s', 'agent_message_chunk', 'a')
  for (let i = 0; i < 60; i++) chunk('s', 'agent_thought_chunk', 'b')
  for (let i = 0; i < 40; i++) chunk('s', 'agent_message_chunk', 'c')
  for (let i = 0; i < 25; i++) chunk('background', 'agent_message_chunk', 'd')
  assert.equal(revisions, 0)
  t.mock.timers.tick(32)
  assert.equal(revisions, 0)
  t.mock.timers.tick(1)
  assert.equal(revisions, 2)
  assert.deepEqual(f.store.getState().views.s.messages.at(-1).parts, [{ type: 'text', text: 'a'.repeat(90) }, { type: 'thought', text: 'b'.repeat(60) }, { type: 'text', text: 'c'.repeat(40) }])
  assert.equal(f.store.getState().views.s.messages.at(-1).at, 123)
  assert.deepEqual(f.store.getState().views.background.messages.at(-1).parts, [{ type: 'text', text: 'd'.repeat(25) }])
  chunk('s', 'agent_message_chunk', 'new reply', 'next-message')
  t.mock.timers.tick(33)
  assert.equal(f.store.getState().views.s.messages.at(-1).id, 'next-message')
  assert.equal(f.store.getState().views.s.messages.length, 3)
})

test('steer, tools, questions and completion flush preceding text immediately', async t => {
  const f = fixture()
  await f.store.getState().open('s')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => f.store.getState().reset())
  const chunk = (id: string, text: string) => f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, _meta: { messageId: id } })
  chunk('a', ' before steer')
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Correction' } }, _meta: { messageId: 'user-steer', messageOrigin: { type: 'steer', state: 'received' } } })
  assert.deepEqual(f.store.getState().views.s.messages.map((message: any) => message.parts), [[{ type: 'text', text: 'latest before steer' }], [{ type: 'text', text: 'Correction' }]])
  chunk('reply', 'Before tool')
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Tool', status: 'in_progress' }, _meta: { messageId: 'reply' } })
  assert.deepEqual(f.store.getState().views.s.messages.at(-1).parts, [{ type: 'text', text: 'Before tool' }, { type: 'tool_call', toolCallId: 'tool' }])
  chunk('reply', 'After tool')
  const question = f.handlers.onQuestion({ sessionId: 's', requestId: 'ask', questions: [] })
  assert.equal(f.store.getState().views.s.messages.at(-1).parts.at(-1).text, 'After tool')
  assert.equal(f.store.getState().views.s.question.requestId, 'ask')
  f.store.getState().dismissQuestion('s')
  await question
  chunk('reply', ' tail')
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'idle' }, finish: false, eventSeq: 99 })
  assert.equal(f.store.getState().views.s.messages.at(-1).parts.at(-1).text, 'After tool tail')
  t.mock.timers.tick(100)
  assert.equal(f.store.getState().views.s.messages.at(-1).parts.at(-1).text, 'After tool tail')
})

test('history snapshots split a pending text batch at its original event sequence without loss or duplication', async t => {
  const f = fixture()
  await f.store.getState().open('s')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => f.store.getState().reset())
  let resolve!: (page: SessionHistoryPage) => void
  f.setReader(() => new Promise(done => { resolve = done }))
  const loading = f.store.getState().showLatest('s')
  await new Promise(done => setImmediate(done))
  for (let eventSeq = 11; eventSeq <= 110; eventSeq++) f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: eventSeq + ',' } }, _meta: { messageId: 'a', eventSeq } })
  const first = 'snapshot:' + Array.from({ length: 40 }, (_, index) => index + 11 + ',').join('')
  resolve(page(first, null, 50))
  await loading
  const expected = 'snapshot:' + Array.from({ length: 100 }, (_, index) => index + 11 + ',').join('')
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, expected)
  t.mock.timers.tick(100)
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, expected)
})

test('disconnect retains received text while account reset drops pending updates and uncached sessions stay silent', async t => {
  const f = fixture()
  await f.store.getState().open('s')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const chunk = (text: string, sessionId = 's') => f.handlers.onUpdate({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, _meta: { messageId: 'a' } })
  chunk(' received')
  f.handlers.onDisconnect()
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, 'latest received')
  chunk(' old account')
  f.store.getState().reset()
  await f.store.getState().open('s')
  t.mock.timers.tick(100)
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, 'latest')
  let updates = 0
  const unsubscribe = f.store.subscribe(() => updates++)
  chunk('uncached', 'not-cached')
  t.mock.timers.tick(100)
  assert.equal(updates, 0)
  unsubscribe()
  f.store.getState().reset()
})

test('a throttled display timer cannot retain an unbounded stream backlog', async t => {
  const f = fixture()
  await f.store.getState().open('s')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let updates = 0
  const unsubscribe = f.store.subscribe(() => updates++)
  t.after(() => { unsubscribe(); f.store.getState().reset() })
  for (let i = 0; i < 777; i++) f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }, _meta: { messageId: 'a' } })
  assert.equal(updates, 3)
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, 'latest' + 'x'.repeat(768))
  t.mock.timers.tick(33)
  assert.equal(updates, 4)
  assert.equal(f.store.getState().views.s.messages[0].parts[0].text, 'latest' + 'x'.repeat(777))
})

test('compaction marks the view busy until the runtime answers and applies the returned usage', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  let release!: (value: unknown) => void
  f.setResponder((method) => (method === '_monkeyai/session/compact' ? new Promise((resolve) => { release = resolve }) : {}))
  const pending = f.store.getState().compact('s')
  assert.equal(f.store.getState().views.s.compacting, true)
  assert.equal(f.store.getState().views.s.configuring, true, 'sending and model changes wait for the compaction')
  await new Promise((resolve) => setImmediate(resolve))
  release({ context: { used: 600, window: 2000 }, skipped: false, tokensSaved: 900 })
  assert.deepEqual(await pending, { context: { used: 600, window: 2000 }, skipped: false, tokensSaved: 900 })
  assert.deepEqual(f.store.getState().views.s.context, { used: 600, size: 2000 })
  assert.equal(f.store.getState().views.s.compacting, false)
  assert.equal(f.store.getState().views.s.configuring, false)
  assert.ok(f.requests.some((r) => r.method === '_monkeyai/session/compact' && r.params.sessionId === 's'))
  // 失败同样释放输入框
  f.setResponder((method) => { if (method === '_monkeyai/session/compact') throw new Error('session_running'); return {} })
  await assert.rejects(f.store.getState().compact('s'), /session_running/)
  assert.equal(f.store.getState().views.s.compacting, false)
  assert.equal(f.store.getState().views.s.configuring, false)
})

test('deleting sessions drops projections, drafts and list entries, keeps failures, and follows deletions announced by the runtime', async () => {
  const f = fixture()
  const drafts = f.loader.load(f.loader.source('features/sessions/drafts.ts'))
  const summary = (id: string) => ({ id, cwd: '/workspace', title: id, status: 'idle', updatedAt: '' })
  await f.store.getState().open('s')
  f.store.setState({ sessions: [summary('s'), summary('t'), summary('u'), summary('v')] })
  const draftKey = (id: string) => drafts.sessionDraftKey('acct', id)
  drafts.saveDraft(draftKey('s'), { text: 'draft s', files: [] })
  drafts.saveDraft(draftKey('t'), { text: 'draft t', files: [] })
  drafts.saveDraft(draftKey('v'), { text: 'draft v', files: [] })
  f.setResponder((method, params) => (method === '_monkeyai/sessions/delete' ? { deleted: params.sessionIds.filter((id: string) => id !== 'u'), failed: [{ sessionId: 'u', reason: 'busy' }] } : {}))
  const result = await f.store.getState().removeMany(['s', 't', 'u', 's'])
  assert.deepEqual(f.requests.at(-1), { method: '_monkeyai/sessions/delete', params: { sessionIds: ['s', 't', 'u'] } }, 'duplicates are sent once')
  assert.deepEqual(result, { deleted: ['s', 't'], failed: [{ sessionId: 'u', reason: 'busy' }] })
  assert.deepEqual(f.store.getState().sessions.map((s: { id: string }) => s.id), ['u', 'v'], 'only sessions the runtime deleted leave the list')
  assert.equal(f.store.getState().views.s, undefined)
  assert.equal(drafts.peekDraft(draftKey('s')), undefined)
  assert.equal(drafts.peekDraft(draftKey('t')), undefined)
  assert.deepEqual(drafts.peekDraft(draftKey('v'))?.text, 'draft v')
  assert.deepEqual(await f.store.getState().removeMany([]), { deleted: [], failed: [] })
  assert.equal(f.requests.filter((r) => r.method === '_monkeyai/sessions/delete').length, 1, 'an empty selection does not reach the runtime')
  // 另一个客户端删掉的会话也要从列表消失；单个删除同样清草稿
  f.handlers.onSessionDeleted('u')
  assert.deepEqual(f.store.getState().sessions.map((s: { id: string }) => s.id), ['v'])
  await f.store.getState().remove('v')
  assert.deepEqual(f.store.getState().sessions, [])
  assert.equal(drafts.peekDraft(draftKey('v')), undefined)
})

test('pinning and archiving update the list optimistically, settle on the runtime answer, and roll back on failure', async () => {
  const f = fixture()
  const summary = (id: string) => ({ id, cwd: '/workspace', title: id, status: 'idle', updatedAt: '' })
  f.store.setState({ sessions: [summary('s'), summary('t')] })
  f.setResponder((method, params) => (method === '_monkeyai/session/flags' ? { pinned: params.pinned ?? false, archivedAt: params.archived ? '2026-09-16T00:00:00Z' : null } : {}))
  const pinning = f.store.getState().setPinned('s', true)
  assert.equal(f.store.getState().sessions[0].pinned, true, 'pinned before the runtime answers')
  await pinning
  assert.deepEqual(f.requests.at(-1), { method: '_monkeyai/session/flags', params: { sessionId: 's', pinned: true } })
  const archiving = f.store.getState().setArchived('s', true)
  assert.equal(f.store.getState().sessions[0].pinned, undefined, 'archiving drops the pin at once')
  assert.ok(f.store.getState().sessions[0].archivedAt)
  await archiving
  assert.equal(f.store.getState().sessions[0].archivedAt, '2026-09-16T00:00:00Z', 'the runtime timestamp wins')
  f.setResponder((method) => { if (method === '_monkeyai/session/flags') throw new Error('offline'); return {} })
  await assert.rejects(f.store.getState().setArchived('s', false), /offline/)
  assert.equal(f.store.getState().sessions[0].archivedAt, '2026-09-16T00:00:00Z', 'failure restores the previous flags')
  // 运行时的状态通知用 false / null 表示取消
  f.handlers.onSessionState({ sessionId: 's', state: { archivedAt: null }, finish: false, eventSeq: 5 })
  assert.equal(f.store.getState().sessions[0].archivedAt, undefined)
  f.handlers.onSessionState({ sessionId: 't', state: { pinned: true }, finish: false, eventSeq: 6 })
  assert.equal(f.store.getState().sessions[1].pinned, true)
  f.handlers.onSessionState({ sessionId: 't', state: { pinned: false }, finish: false, eventSeq: 7 })
  assert.equal(f.store.getState().sessions[1].pinned, undefined)
})

test('a disconnect marks every running session as interrupted for the sidebar, and opening a session with a pending request returns to the latest page', async () => {
  const f = fixture()
  f.store.setState({ ready: true, sessions: [{ id: 's', title: 'Session', status: 'running', cwd: '/workspace', updatedAt: '' }, { id: 't', title: 'Idle', status: 'idle', cwd: '/workspace', updatedAt: '' }] })
  f.handlers.onSessionState({ sessionId: 's', state: { status: 'running' }, finish: false, eventSeq: 1 })
  f.handlers.onDisconnect()
  assert.equal(f.store.getState().attention.s?.kind, 'interrupted')
  assert.equal(f.store.getState().attention.t, undefined, 'idle sessions were not interrupted')
  assert.deepEqual(f.store.getState().notifications, [])
  f.store.getState().reset()

  const g = fixture()
  await g.store.getState().open('s')
  const permission = g.handlers.onPermission({ sessionId: 's', toolCall: { toolCallId: 'tool' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })
  // 模拟停在历史中间：区间还有更新的一页
  g.store.setState((state: any) => ({ views: { ...state.views, s: { ...state.views.s, newerCursor: 'more' } } }))
  g.requests.length = 0
  await g.store.getState().open('s')
  assert.equal(g.store.getState().views.s.newerCursor, null, 'the pending approval pulls the view back to the latest page')
  assert.ok(g.requests.some((r) => r.method === '_monkeyai/session/messages' && !r.params.cursor), 'the latest page was re-read')
  assert.ok(g.store.getState().views.s.ask, 'the permission callback survives the reload')
  await g.store.getState().answer('s', 'allow')
  await permission
})

test('child sessions announced by the runtime join the list without sidebar attention, task actions patch the view, and the sub-agent dialog follows deletions', async () => {
  const f = fixture()
  f.store.setState({ ready: true, sessions: [{ id: 's', title: 'Parent', status: 'running', cwd: '/w', updatedAt: '' }] })
  await f.store.getState().open('s')
  const parent = { sessionId: 's', toolCallId: 'tc-agent' }
  f.handlers.onSessionState({ sessionId: 'child', state: { cwd: '/w', title: '查找引用', status: 'running', updatedAt: '2026-09-16T00:00:00Z', parent, agent: { type: 'explore', description: '查找引用' } }, finish: false, eventSeq: 1 })
  const child = f.store.getState().sessions.find((s: { id: string }) => s.id === 'child')
  // 标题随通知带上来源；子会话没有来源，摘要里显式写成 undefined 以便覆盖掉旧值
  assert.deepEqual(child, { id: 'child', cwd: '/w', projectId: undefined, isDefaultWorkspace: undefined, title: '查找引用', titleSource: undefined, status: 'running', updatedAt: '2026-09-16T00:00:00Z', parent, agent: { type: 'explore', description: '查找引用' } })
  assert.equal(f.store.getState().attention.child, undefined, 'a running child is not tracked for attention')
  f.handlers.onSessionState({ sessionId: 'child', state: { status: 'idle' }, finish: true, eventSeq: 2 })
  assert.equal(f.store.getState().attention.child, undefined, 'a finished child never notifies; its result reaches the parent')
  assert.deepEqual(f.store.getState().notifications, [])
  assert.equal(f.store.getState().sessions.find((s: { id: string }) => s.id === 'child')?.status, 'idle')

  // 父会话的任务列表随状态通知进入视图
  const task = { id: 'proc-1', type: 'process' as const, status: 'running' as const, subject: 'build', command: 'make', background: true, toolCallId: 'tc-bash', startedAt: 1 }
  const taskSeq = f.store.getState().views.s.historySeq! + 1
  f.handlers.onSessionState({ sessionId: 's', state: { tasks: [task] }, finish: false, eventSeq: taskSeq })
  assert.deepEqual(f.store.getState().views.s.tasks, [task])
  let finishOutput!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { finishOutput = resolve }))
  const output = f.store.getState().taskAction('s', 'proc-1', 'get')
  await new Promise(resolve => setImmediate(resolve))
  f.setResponder((method, params) => (method === '_monkeyai/session/task' ? { task: { ...task, status: 'stopped', finishedAt: 2 }, stopped: params.action === 'cancel' } : {}))
  const result = await f.store.getState().taskAction('s', 'proc-1', 'cancel')
  assert.equal(result?.stopped, true)
  assert.deepEqual(f.requests.at(-1), { method: '_monkeyai/session/task', params: { sessionId: 's', taskId: 'proc-1', action: 'cancel' } })
  assert.equal(f.store.getState().views.s.tasks[0].status, 'stopped', 'the answer settles the task in the view')
  finishOutput({ task, output: 'build complete' })
  assert.equal((await output)?.output, 'build complete')
  assert.equal(f.store.getState().views.s.tasks[0].status, 'stopped')
  assert.equal(f.store.getState().sessions.find((session: { id: string }) => session.id === 's')?.processesRunning, false)

  f.store.getState().showSubagent('child')
  assert.equal(f.store.getState().subagent, 'child')
  f.handlers.onSessionDeleted('child')
  assert.equal(f.store.getState().subagent, null, 'deleting the shown child closes the dialog')
  assert.equal(f.store.getState().sessions.some((s: { id: string }) => s.id === 'child'), false)
})

test('a session the runtime built without the optional design capability still opens and queues', async () => {
  const f = fixture()
  f.setResponder(method => method === methods.agent.session.new ? { sessionId: 'degraded', _meta: { cwd: '/workspace', skippedCapabilities: ['design'] } } : {})
  const id = await f.store.getState().create('/workspace', 'Hello', { model: 'model' })
  assert.equal(id, 'degraded')
  assert.equal(f.store.getState().views.degraded.cwd, '/workspace')
  assert.deepEqual(f.store.getState().views.degraded.design, undefined)
  assert.equal(f.requests.some(request => request.method === '_monkeyai/session/queue'), true)
})

test('a message occupies the transcript as a local submission from send until the queue confirms it', async () => {
  const f = fixture()
  const { localSubmission } = f.loader.load(f.loader.source('features/sessions/transcript.ts'))
  await f.store.getState().open('s')
  let finish!: (value: unknown) => void
  f.setResponder(() => new Promise(resolve => { finish = resolve }))
  const file = { name: 'report.pdf', uri: 'monkeyai-upload-source:report', size: 10 * 1024 * 1024 }
  const sending = f.store.getState().send('s', 'inspect', [file])
  await new Promise(resolve => setImmediate(resolve))
  const queued = f.requests.find(r => r.method === '_monkeyai/session/queue')
  const view = f.store.getState().views.s
  // 远程目标上传附件期间队列里还没有这条消息；本地占位带着用户看到的正文和附件
  assert.equal(view.sending, true)
  assert.deepEqual(view.submission, { id: queued.params.id, text: 'inspect', attachments: [{ name: 'report.pdf', uri: 'monkeyai-upload-source:report' }] })
  assert.deepEqual(localSubmission(view), view.submission)
  assert.equal(localSubmission({ ...view, queue: { paused: false, submittingId: queued.params.id, messages: [{ id: queued.params.id, text: 'inspect', attachments: [] }] } }), undefined, 'the queue bubble takes over once the item is recorded')
  finish({ sessionId: 's', eventSeq: 20, queue: { paused: false, submittingId: queued.params.id, messages: [{ id: queued.params.id, text: 'inspect', attachments: [{ name: 'report.pdf', path: 'uploads/report.pdf' }] }] } })
  await sending
  assert.equal(f.store.getState().views.s.sending, false)
  assert.equal(f.store.getState().views.s.submission, undefined)
})

test('a failed submission leaves no local placeholder behind', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  f.setResponder(() => { throw Object.assign(new Error('Internal error'), { data: { details: 'queue failed' } }) })
  await assert.rejects(f.store.getState().send('s', 'inspect'), error => errors.errorMessage(error) === 'queue failed')
  assert.equal(f.store.getState().views.s.submission, undefined)
  assert.equal(f.store.getState().views.s.sending, false)
})
