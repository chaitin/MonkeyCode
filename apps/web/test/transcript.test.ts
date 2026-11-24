/**
 * [INPUT]: 依赖会话投影纯函数、ACP 更新和历史样例。
 * [OUTPUT]: 验证消息合并、队列衔接与完整文件引用的保留。 验证实时错误原文保留与非法详情字段忽略。
 * [POS]: 转录状态回归；无宿主或网络依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { applyMessage, applyPage, applyState, applyToolProgress, applyToolSummary, applyUpdate, emptyView, localSubmission, mergeToolCall, replayable, submissionUpload, submittingMessage, visibleUserParts, summaryFromState, summaryFromUpdate, MAX_HISTORY_PAGES, type BufferedEvent, type TranscriptIds } from '../src/features/sessions/transcript.ts'

// 会话投影 reducer 是纯函数：给定旧 view 和一条通知，输出新 view。这里不碰 store、不发请求。

test('text whiteboard and media project references survive user message projection', () => {
  const nodes = [
    { id: 'note-1', title: '故事方案', nodeType: 'text' as const },
    { id: 'audio-1', title: '背景音乐', nodeType: 'audio' as const },
    { id: 'project-1', title: '视频工程', nodeType: 'media-project' as const },
  ]
  const view = applyUpdate(emptyView('s', '/w'), update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '生成故事方案' } }, { messageId: 'u1', messageCanvasNodes: [...nodes, { id: 'bad', title: 'bad', nodeType: 'unknown' }] }), ids())
  assert.deepEqual(view.messages[0]!.parts.filter(part => part.type === 'canvas_node'), nodes.map(node => ({ type: 'canvas_node', ...node })))
})

test('user message shows selected canvas node once and keeps same-named manual attachments', () => {
  const node = { type: 'canvas_node' as const, id: 'image-1', title: '主标', nodeType: 'image' as const }
  const manual = { type: 'file' as const, name: '主标', uri: 'file:///manual.png' }
  const automatic = { type: 'file' as const, name: '主标', uri: 'file:///canvas.png', canvasNodeId: node.id }
  assert.deepEqual(visibleUserParts([node, { type: 'text', text: '丑' }, manual, automatic]), [node, { type: 'text', text: '丑' }, manual])
  assert.deepEqual(visibleUserParts([manual, automatic]), [manual, automatic])
})

function ids(): TranscriptIds {
  let n = 0
  return { nextId: (prefix) => `${prefix}${++n}`, now: () => 1000 }
}

const update = (u: SessionNotification['update'], meta: Record<string, unknown> = {}): SessionNotification => ({ sessionId: 's', update: u, _meta: meta })

test('legacy resource notifications preserve the execution device file reference', () => {
  const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 's', path: 'photo.png' }
  const view = applyUpdate(emptyView('s', 'C:\\work'), update({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', name: 'photo.png', uri: 'file:///C:/work/photo.png', _meta: { fileRef } } }), ids())
  assert.deepEqual(view.messages[0].parts, [{ type: 'file', name: 'photo.png', uri: 'file:///C:/work/photo.png', fileRef }])
})
const text = (value: string, meta?: Record<string, unknown>) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } }, meta)
const thought = (value: string, meta?: Record<string, unknown>) => update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: value } }, meta)
const tool = (id: string, extra: Record<string, unknown> = {}, meta?: Record<string, unknown>) => update({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Run', status: 'pending', ...extra } as SessionNotification['update'], meta)
const toolUpdate = (id: string, extra: Record<string, unknown> = {}, meta?: Record<string, unknown>) => update({ sessionUpdate: 'tool_call_update', toolCallId: id, ...extra } as SessionNotification['update'], meta)

test('text and thought chunks append in order and only merge with the adjacent block of the same kind', () => {
  const i = ids()
  let view = emptyView('s', '/w')
  view = applyUpdate(view, text('Hel', { messageId: 'a1', messageAt: 5 }), i)
  view = applyUpdate(view, text('lo', { messageId: 'a1' }), i)
  view = applyUpdate(view, thought('hmm', { messageId: 'a1' }), i)
  view = applyUpdate(view, thought(' more', { messageId: 'a1' }), i)
  view = applyUpdate(view, text('!', { messageId: 'a1' }), i)
  assert.equal(view.messages.length, 1)
  assert.deepEqual(view.messages[0], { id: 'a1', role: 'assistant', at: 5, parts: [{ type: 'text', text: 'Hello' }, { type: 'thought', text: 'hmm more' }, { type: 'text', text: '!' }] })
  // 没带消息 id 的增量落到当前生成中的消息上；换了 id 就另起一条
  view = applyUpdate(view, text('next', { messageId: 'a2' }), i)
  assert.equal(view.messages.length, 2)
  assert.deepEqual(view.messages[1].parts[0], { type: 'text', text: 'next' })
  // 空文本不产生块
  assert.deepEqual(applyUpdate(view, text('', { messageId: 'a2' }), i).messages, view.messages)
})

test('tool calls attach once as a part and later updates only change the card data', () => {
  const i = ids()
  let view = emptyView('s', '/w')
  view = applyUpdate(view, text('before', { messageId: 'a1' }), i)
  view = applyUpdate(view, tool('t1', { name: 'Bash', rawInput: { command: 'ls' } }, { messageId: 'a1' }), i)
  view = applyUpdate(view, text('after', { messageId: 'a1' }), i)
  view = applyUpdate(view, toolUpdate('t1', { status: 'completed', rawOutput: 'a.txt' }, { messageId: 'a1' }), i)
  assert.deepEqual(view.messages[0].parts.map((part) => part.type), ['text', 'tool_call', 'text'])
  assert.equal(view.toolCalls.t1.status, 'completed')
  assert.equal(view.toolCalls.t1.output, 'a.txt')
  assert.equal(view.toolCalls.t1.outputTruncated, false)
  assert.equal(view.toolCalls.t1.outputLength, 5)
  assert.deepEqual(view.toolCalls.t1.input, { command: 'ls' })
  // 更新先于创建到达：先建卡片，同样只挂一次
  let late = emptyView('s', '/w')
  late = applyUpdate(late, toolUpdate('t2', { status: 'in_progress', title: 'Read' }, { messageId: 'a1' }), i)
  late = applyUpdate(late, tool('t2', { name: 'Read' }, { messageId: 'a1' }), i)
  assert.equal(late.messages[0].parts.filter((part) => part.type === 'tool_call').length, 1)
  assert.equal(late.toolCalls.t2.name, 'Read')
})

test('truncated tool output keeps the preview and records the full length for on-demand loading', () => {
  const merged = mergeToolCall(undefined, { sessionUpdate: 'tool_call_update', toolCallId: 't', rawOutput: 'head', status: 'completed' }, { outputTruncated: true, outputLength: 90_000 })
  assert.equal(merged.output, 'head')
  assert.equal(merged.outputTruncated, true)
  assert.equal(merged.outputLength, 90_000)
  // 后续没有输出的状态更新不改动截断标记
  const status = mergeToolCall(merged, { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'failed' }, undefined)
  assert.equal(status.outputTruncated, true)
  assert.equal(status.outputLength, 90_000)
  assert.equal(status.output, 'head')
  // content 形式的输出没有截断标记时按实际长度记录
  const plain = mergeToolCall(undefined, { sessionUpdate: 'tool_call_update', toolCallId: 't', content: [{ type: 'content', content: { type: 'text', text: 'abc' } }] }, undefined)
  assert.equal(plain.outputLength, 3)
  assert.equal(plain.outputTruncated, false)
})

test('nested tool updates keep the parent program id across later status-only updates', () => {
  const i = ids()
  let view = applyUpdate(emptyView('s', '/w'), tool('code', { name: 'ExecuteCode', rawInput: { code: 'text(1)' } }, { messageId: 'a1' }), i)
  view = applyUpdate(view, tool('child', { name: 'Bash', rawInput: { command: 'ls' }, _meta: { parentToolCallId: 'code' } }, { messageId: 'a1' }), i)
  assert.equal(view.toolCalls.child?.parentToolCallId, 'code')
  view = applyUpdate(view, toolUpdate('child', { status: 'completed', _meta: { parentToolCallId: 'code' } }, { messageId: 'a1' }), i)
  assert.equal(view.toolCalls.child?.parentToolCallId, 'code')
  view = applyUpdate(view, toolUpdate('child', { status: 'failed' }, { messageId: 'a1' }), i)
  assert.equal(view.toolCalls.child?.parentToolCallId, 'code', 'status-only updates do not drop the linkage')
  assert.equal(view.toolCalls.code?.parentToolCallId, undefined)
})

test('user chunks start a message per id, append to the same id and collect attachments', () => {
  const i = ids()
  let view = emptyView('s', '/w')
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hi' } }, { messageId: 'u1', messageAt: 7 }), i)
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: ' there' } }, { messageId: 'u1' }), i)
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: 'file:///a.png', name: 'a.png' } }, { messageId: 'u1' }), i)
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'second' } }, { messageId: 'u2' }), i)
  assert.equal(view.messages.length, 2)
  assert.deepEqual(view.messages[0], { id: 'u1', role: 'user', at: 7, parts: [{ type: 'text', text: 'hi there' }, { type: 'file', name: 'a.png', uri: 'file:///a.png' }] })
  assert.equal(view.messages[1].id, 'u2')
})

test('late user chunks update their own row without moving it past an assistant or merging separate identical inputs', () => {
  const i = ids()
  const user = (text: string, messageId: string) => update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } }, { messageId })
  let view = applyUpdate(emptyView('s', '/w'), user('ha', 'u1'), i)
  view = applyUpdate(view, text('reply', { messageId: 'a1' }), i)
  view = applyUpdate(view, user('ha', 'u1'), i)
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: 'file:///notes.md', name: 'notes.md' } }, { messageId: 'u1' }), i)
  view = applyUpdate(view, user('haha', 'u2'), i)
  assert.deepEqual(view.messages.map(m => m.id), ['u1', 'a1', 'u2'])
  assert.deepEqual(view.messages[0].parts, [{ type: 'text', text: 'haha' }, { type: 'file', uri: 'file:///notes.md', name: 'notes.md' }])
  assert.deepEqual(view.messages[2].parts, [{ type: 'text', text: 'haha' }])
})

test('history contains complete user inputs even when an echo has a newer sequence or the same input is sent again', () => {
  const snapshot: SessionHistoryPage = {
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' },
    messages: [{ id: 'u1', role: 'user', at: 7, parts: [{ type: 'text', text: 'hello' }] }],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 10,
  }
  const echo = (messageId: string) => ({ sessionId: 's', message: { ...snapshot.messages[0], id: messageId }, eventSeq: 11 })
  for (const mode of ['latest', 'refresh', 'jump', 'older', 'newer'] as const) {
    let view = applyPage(emptyView('s', '/w'), snapshot, mode, [])
    view = applyMessage(view, echo('u1'))
    assert.equal(view.messages.length, 1)
    assert.deepEqual(view.messages[0].parts, snapshot.messages[0].parts, 'the echo must not become hellohello inside the existing bubble either')
    assert.equal(view.messages[0].at, 7)
    view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } }, { messageId: 'u1', eventSeq: 12 }))
    assert.deepEqual(view.messages[0].parts, snapshot.messages[0].parts, 'an older runtime using standard user chunks is also safe after a snapshot')
    view = applyMessage(view, echo('u2'))
    assert.deepEqual(view.messages.map(m => m.id), ['u1', 'u2'], 'two real submissions with identical text remain two messages')
  }
})

test('overlapping history completes a partial user echo while unrelated history leaves live user chunks appendable', () => {
  const user = (value: string) => update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: value } }, { messageId: 'u1' })
  const snapshot: SessionHistoryPage = {
    session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' },
    messages: [{ id: 'u1', role: 'user', at: 1, parts: [{ type: 'text', text: 'hello' }, { type: 'file', name: 'notes.md', uri: 'file:///notes.md' }] }],
    toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 10,
  }
  for (const mode of ['older', 'newer'] as const) {
    let partial = applyUpdate(emptyView('s', '/w'), user('hello'))
    partial = applyState(partial, { sessionId: 's', state: {}, finish: false, eventSeq: 11, messageOrigins: [{ id: 'u1', origin: { type: 'steer', state: 'applied', appliedAt: 2 } }] })
    const loaded = applyPage(partial, snapshot, mode, [])
    const echoed = applyMessage(loaded, { sessionId: 's', message: snapshot.messages[0], eventSeq: 10 })
    assert.equal(echoed.messages.length, 1)
    assert.deepEqual(echoed.messages[0].parts, snapshot.messages[0].parts)
    assert.deepEqual(echoed.messages[0].origin, { type: 'steer', state: 'applied', appliedAt: 2 }, 'an overlapping older snapshot must not roll back live steering status')
  }
  const partial = applyUpdate(emptyView('s', '/w'), user('hel'))
  const older = applyPage(partial, { ...snapshot, messages: [{ id: 'earlier', role: 'user', at: 0, parts: [] }] }, 'older', [])
  const completed = applyUpdate(older, user('lo'))
  assert.deepEqual(completed.messages.at(-1)!.parts, [{ type: 'text', text: 'hello' }], 'loading older history must not freeze a newer live user message')
})

test('user chunks attach canvas node snapshots once', () => {
  const i = ids()
  const meta = { messageId: 'u1', messageAt: 7, messageCanvasNodes: [{ id: 'text-layer', title: '文字层', nodeType: 'html' }] }
  let view = applyUpdate(emptyView('s', '/w'), update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '修改它' } }, meta), i)
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: 'file:///a.png', name: 'a.png' } }, meta), i)
  assert.deepEqual(view.messages[0]!.parts, [
    { type: 'canvas_node', id: 'text-layer', title: '文字层', nodeType: 'html' },
    { type: 'text', text: '修改它' },
    { type: 'file', name: 'a.png', uri: 'file:///a.png' },
  ])

})

test('while the range is parked in history, content updates only raise the new-message flag but metadata still applies', () => {
  const i = ids()
  const view = { ...applyUpdate(emptyView('s', '/w'), text('old', { messageId: 'a1' }), i), newerCursor: 'page-2' }
  const gated = applyUpdate(view, text('live', { messageId: 'a2' }), i)
  assert.equal(gated.newMessages, true)
  assert.equal(gated.messages.length, 1, 'the live message must not be appended to an older page')
  assert.equal(applyUpdate(gated, text('more live text', { messageId: 'a2' }), i), gated, 'once flagged, hidden text must not keep invalidating the history view')
  const plan = applyUpdate(view, update({ sessionUpdate: 'plan', entries: [{ content: 'step', status: 'pending', priority: 'medium' }] }), i)
  assert.equal(plan.newMessages, false)
  assert.equal(plan.plan.length, 1)
  // 文件摘要随任何更新落地，即使正文被挡住
  const files = applyUpdate(view, text('x', { messageId: 'a2', files: [{ path: '/w/a.ts', operation: 'created' }] }), i)
  assert.equal(files.files.length, 1)
})

test('state notifications patch view metadata and the sidebar summary separately', () => {
  const view = emptyView('s', '/w')
  const next = applyState(view, { sessionId: 's', state: { status: 'running', title: 'T', model: 'm', thinking: { enabled: true, effort: 'high' }, context: { used: 1, window: 10 }, lastError: undefined }, finish: false, eventSeq: 3 })
  assert.equal(next.status, 'running')
  assert.equal(next.title, 'T')
  assert.equal(next.model, 'm')
  assert.deepEqual(next.thinking, { enabled: true, effort: 'high' })
  assert.deepEqual(next.context, { used: 1, size: 10 })
  assert.equal(next.error, undefined, 'a new running state clears the previous error')
  assert.deepEqual(summaryFromState({ sessionId: 's', state: { status: 'idle', updatedAt: '2026-01-01' }, finish: true, eventSeq: 4 }), { status: 'idle', updatedAt: '2026-01-01' })
  assert.equal(summaryFromState({ sessionId: 's', state: { model: 'm' }, finish: false, eventSeq: 5 }), null)
  assert.deepEqual(summaryFromUpdate(update({ sessionUpdate: 'session_info_update', title: 'New', updatedAt: '2026-02-02' })), { title: 'New', updatedAt: '2026-02-02' })
  assert.equal(summaryFromUpdate(text('x')), null)
  assert.deepEqual(summaryFromState({ sessionId: 's', state: { expertId: 'writer', configurationRevision: 2 }, finish: false, eventSeq: 6 }), { expertId: 'writer', configurationRevision: 2 })
  assert.deepEqual(summaryFromState({ sessionId: 's', state: { expertId: '', configurationRevision: 3 }, finish: false, eventSeq: 7 }), { expertId: '', configurationRevision: 3 })
})

test('buffered live events replay only past the page watermark, in arrival order, without deduplicating shared sequence numbers', () => {
  const events: BufferedEvent[] = [
    { type: 'update', value: text('dup'), seq: 10 },
    { type: 'state', value: { sessionId: 's', state: { status: 'running' }, finish: false, eventSeq: 10 }, seq: 10 },
    { type: 'update', value: text('a'), seq: 11 },
    { type: 'update', value: text('a'), seq: 11 },
    { type: 'state', value: { sessionId: 's', state: { status: 'idle' }, finish: true, eventSeq: 12 }, seq: 12 },
    { type: 'update', value: text('late'), seq: 9 },
    { type: 'update', value: text('no seq'), seq: 0 },
  ]
  const kept = replayable(events, 10)
  assert.deepEqual(kept.map((event) => event.seq), [11, 11, 12])
  assert.equal(kept[0].type, 'update')
  assert.equal(replayable(events, 12).length, 0)
})

test('pages replace, prepend, append, refresh the tail by overlap and are capped by whole pages', () => {
  const message = (id: string) => ({ id, role: 'assistant' as const, parts: [{ type: 'text' as const, text: id }], at: 0 })
  const page = (ids: string[], older: string | null, newer: string | null, extra: Partial<SessionHistoryPage> = {}): SessionHistoryPage => ({
    session: { id: 's', cwd: '/w', mode: 'plan', status: 'idle', createdAt: '', updatedAt: '2026-03-03', title: 'Title', model: 'm', lastError: 'boom' },
    messages: ids.map(message),
    toolCalls: {},
    olderCursor: older,
    newerCursor: newer,
    eventSeq: 20,
    ...extra,
  })
  const ids = (view: { messages: { id: string }[] }) => view.messages.map((m) => m.id)
  const tool = { t: { id: 't', name: 'Bash', title: 'Run', kind: 'execute', status: 'completed', output: 'head', outputTruncated: true, outputLength: 99, startedAt: 0 } } as SessionHistoryPage['toolCalls']
  const latest = applyPage(emptyView('s', '/w'), page(['m3', 'm4'], 'c3', null, { toolCalls: tool }), 'latest', [{ type: 'update', value: text('x'), seq: 21 }])
  assert.equal(latest.newMessages, false, 'a range that ends at the latest shows live content directly')
  assert.equal(latest.mode, 'plan')
  assert.equal(latest.error, 'boom')
  assert.equal(latest.toolCalls.t.outputTruncated, true)
  assert.deepEqual(latest.pages, [{ older: 'c3', newer: null, firstId: 'm3' }])
  // 往前拼：加在前面，尾部和 newerCursor 不变
  const running = { ...latest, toolProgress: { summary: '正在运行测试', sequence: 2 } }
  const older = applyPage(running, page(['m1', 'm2'], 'c1', 'c3'), 'older', [])
  assert.deepEqual(ids(older), ['m1', 'm2', 'm3', 'm4'])
  assert.equal(older.olderCursor, 'c1')
  assert.equal(older.newerCursor, null)
  // 往前拼不换区间，视图仍停在最新：进度条留着，否则要等下一次快照（最长 2 分钟）才回来
  assert.deepEqual(older.toolProgress, running.toolProgress)
  // 换区间 / 跳转 / 刷新则必须清掉：它只描述当前这一轮
  assert.equal(applyPage(running, page(['m7'], 'c7', 'c8'), 'jump', []).toolProgress, undefined)
  assert.equal(applyPage(running, page(['m3', 'm4'], 'c3', null), 'latest', []).toolProgress, undefined)
  // 跳转：整段替换，停在历史中间；加载期间来的正文只留标记
  const jumped = applyPage(older, page(['m7'], 'c7', 'c8'), 'jump', [{ type: 'update', value: text('x'), seq: 21 }])
  assert.deepEqual(ids(jumped), ['m7'])
  assert.equal(jumped.newMessages, true)
  const quiet = applyPage(older, page(['m7'], 'c7', 'c8'), 'jump', [{ type: 'state', value: { sessionId: 's', state: { model: 'm' }, finish: false, eventSeq: 21 }, seq: 21 }])
  assert.equal(quiet.newMessages, false, 'metadata-only state changes do not count as new messages')
  // 往后拼：加在后面，到最新后标记清掉
  const appended = applyPage(jumped, page(['m8', 'm9'], 'c8', null), 'newer', [])
  assert.deepEqual(ids(appended), ['m7', 'm8', 'm9'])
  assert.equal(appended.newerCursor, null)
  assert.equal(appended.olderCursor, 'c7')
  assert.equal(appended.newMessages, false)
  // 刷新尾部：从第一条重合的消息截断，后面换成最新页；对不上就整段替换
  const withLocal = { ...older, messages: [...older.messages, { id: 'u-local', role: 'user' as const, parts: [], at: 0 }] }
  const refreshed = applyPage(withLocal, page(['m4', 'u5', 'a5'], 'c4', null), 'refresh', [])
  assert.deepEqual(ids(refreshed), ['m1', 'm2', 'm3', 'm4', 'u5', 'a5'], 'local placeholders after the overlap are replaced by the authoritative tail')
  assert.equal(refreshed.olderCursor, 'c1', 'earlier pages stay')
  assert.deepEqual(ids(applyPage(older, page(['z1'], 'cz', null), 'refresh', [])), ['z1'], 'no overlap: replace')
  assert.deepEqual(ids(applyPage({ ...older, sending: true }, page(['m4'], 'c4', null), 'refresh', [])), ['m1', 'm2', 'm3', 'm4'], 'while sending, local messages are kept')
  // 上限：往前拼超过页数就丢最新的页，区间不再在最新；往后拼超过就丢最早的页
  let view = latest
  for (let i = 1; i <= MAX_HISTORY_PAGES; i++) view = applyPage(view, page([`p${i}`], `c${i}`, `c${i - 1}`), 'older', [])
  assert.equal(view.pages.length, MAX_HISTORY_PAGES)
  assert.equal(ids(view).includes('m3'), false, 'the live tail page was dropped')
  assert.equal(view.newerCursor, 'c3', 'the boundary of the dropped page becomes the newer cursor')
  const forward = applyPage(view, page(['n1'], 'c3', 'cn'), 'newer', [])
  assert.equal(forward.pages.length, MAX_HISTORY_PAGES)
  assert.equal(ids(forward).includes(`p${MAX_HISTORY_PAGES}`), false, 'the oldest page was dropped')
  assert.equal(forward.olderCursor, forward.pages[0].older)
})

test('queue identity joins a sending bubble with the recorded input before acknowledgement and ignores stale receipts', () => {
  const queue = { paused: false, preparationId: 'p1', submittingId: 'q1', submittingMessageId: 'u-turn-1', messages: [{ id: 'q1', text: 'hello', attachments: [] }] }
  let view: ReturnType<typeof emptyView> = { ...emptyView('s', '/w'), queue }
  assert.equal(submittingMessage(queue, view.messages)?.id, 'q1')
  const message = { id: 'u-turn-1', queueMessageId: 'q1', role: 'user' as const, at: 1, parts: [{ type: 'text' as const, text: 'hello' }] }
  view = applyMessage(view, { sessionId: 's', message, eventSeq: 10 })
  assert.equal(submittingMessage(queue, view.messages), undefined)
  assert.equal(view.messages.length, 1)
  assert.equal(applyMessage(view, { sessionId: 's', message, eventSeq: 10 }), view)
  assert.equal(applyMessage(view, { sessionId: 's', message: { ...message, parts: [] }, eventSeq: 9 }), view)
  const nextQueue = { ...queue, submittingId: 'q2', submittingMessageId: undefined, messages: [{ ...queue.messages[0], id: 'q2' }] }
  assert.equal(submittingMessage(nextQueue, view.messages), undefined, '相同正文不等于新条目已被接收')
  assert.equal(submittingMessage({ ...nextQueue, submittingMessageId: 'u2' }, view.messages)?.id, 'q2')
})

test('sequenced deltas apply once per event and index, preserve identical text, and target a non-tail reply by id', () => {
  const delta = (value: string, eventSeq: number, updateIndex = 0, messageId = 'a1') => text(value, { messageId, eventSeq, updateIndex })
  let view = emptyView('s', '/w')
  view = applyUpdate(view, delta('ha', 1))
  view = applyUpdate(view, delta('ha', 1))
  view = applyUpdate(view, delta('ha', 1, 1))
  view = applyUpdate(view, delta('ha', 2))
  view = applyUpdate(view, delta('second', 3, 0, 'a2'))
  view = applyUpdate(view, delta('!', 4))
  assert.deepEqual(view.messages.map(m => m.id), ['a1', 'a2'])
  assert.deepEqual(view.messages[0].parts, [{ type: 'text', text: 'hahaha!' }])
  assert.equal(applyUpdate(view, delta('ha', 2)), view)
  const replay = { sessionId: 's', message: { id: 'a1', role: 'assistant' as const, at: 1, parts: [{ type: 'text' as const, text: 'hahaha!' }] }, eventSeq: 4 }
  view = applyMessage(view, replay)
  assert.equal(applyUpdate(view, delta('!', 4)), view, 'a full snapshot covers all chunks in its event')
  assert.equal(applyMessage(view, replay), view, 'replaying the snapshot is also idempotent')
  view = applyUpdate(view, delta(' More', 5))
  assert.deepEqual(view.messages[0].parts, [{ type: 'text', text: 'hahaha! More' }])
})

test('steer application updates the existing user message while background replies retain their origin', () => {
  let view = applyUpdate(emptyView('s', '/w'), text('Background work', { messageId: 'background', messageOrigin: { type: 'notification' } }))
  view = applyUpdate(view, update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Please change direction' } }, { messageId: 'steer', messageAt: 1000, messageOrigin: { type: 'steer', state: 'received' } }))
  view = applyUpdate(view, text('Following your change', { messageId: 'reply' }))
  const before = view.messages[1]
  view = applyState(view, { sessionId: 's', state: {}, finish: false, eventSeq: 20, messageOrigins: [{ id: 'steer', origin: { type: 'steer', state: 'applied', appliedAt: 1500 } }] })
  assert.equal(view.messages.length, 3)
  assert.deepEqual(view.messages[0].origin, { type: 'notification' })
  assert.deepEqual(view.messages[1].origin, { type: 'steer', state: 'applied', appliedAt: 1500 })
  assert.deepEqual(before.origin, { type: 'steer', state: 'received' })
  assert.equal(view.messages[2].origin, undefined)
})

test('compaction updates append a record to the current reply or start a standalone one', () => {
  const i = ids()
  const compaction = (id: string, meta: Record<string, unknown>, extra?: Record<string, unknown>) => update({ sessionUpdate: 'compaction_update', compactionId: id, status: 'completed', _meta: meta }, extra)
  let view = emptyView('s', '/w')
  view = applyUpdate(view, text('Hel', { messageId: 'a1' }), i)
  view = applyUpdate(view, compaction('7', { kind: 'auto', tokensSaved: 500, beforeTokens: 900, afterTokens: 400 }, { messageId: 'a1' }), i)
  assert.deepEqual(view.messages[0].parts, [{ type: 'text', text: 'Hel' }, { type: 'compaction', kind: 'auto', tokensSaved: 500, beforeTokens: 900, afterTokens: 400 }])
  // 空闲时的手动压缩带着自己的消息 id，自成一条记录；非法的数字被丢掉
  view = applyUpdate(view, compaction('9', { kind: 'manual', tokensSaved: 'lots' }, { messageId: 'a2', messageAt: 8 }), i)
  assert.equal(view.messages.length, 2)
  assert.deepEqual(view.messages[1], { id: 'a2', role: 'assistant', at: 8, parts: [{ type: 'compaction', kind: 'manual' }] })
  // 停在历史中间时只记"有新消息"
  const older = { ...view, newerCursor: 'more', newMessages: false }
  assert.equal(applyUpdate(older, compaction('10', { kind: 'manual' }), i).newMessages, true)
})

test('tool progress replaces in place by sequence, ignores stale snapshots, and clears when the turn ends', () => {
  const progress = (summary: string, sequence: number) => ({ sessionId: 's', summary, sequence })
  let view = emptyView('s', '/w')
  view = applyToolProgress(view, progress('正在读取认证实现', 0))
  assert.deepEqual(view.toolProgress, { summary: '正在读取认证实现', sequence: 0 })
  view = applyToolProgress(view, progress('正在运行测试', 3))
  assert.deepEqual(view.toolProgress, { summary: '正在运行测试', sequence: 3 })
  // 迟到的旧快照不能盖掉更新的；相同 sequence 同样丢弃
  assert.equal(applyToolProgress(view, progress('过期', 1)), view)
  assert.equal(applyToolProgress(view, progress('同号', 3)), view)
  // 轮次结束就收掉，别让上一轮的进度停在输入框上方
  assert.equal(applyState(view, { sessionId: 's', state: { status: 'idle' }, finish: true, eventSeq: 1 }).toolProgress, undefined)
  // 还在跑的状态通知不清
  assert.deepEqual(applyState(view, { sessionId: 's', state: { status: 'running' }, finish: false, eventSeq: 1 }).toolProgress, view.toolProgress)
  // 停在历史区间时不显示当前进度
  const older = { ...view, toolProgress: undefined, newerCursor: 'c' }
  assert.equal(applyToolProgress(older, progress('不该出现', 9)), older)
})

test('a batch summary attaches to the tool cards it names and ignores ids that have not arrived', () => {
  const i = ids()
  let view = emptyView('s', '/w')
  view = applyUpdate(view, tool('t1', { title: 'Read' }, { messageId: 'a1' }), i)
  view = applyUpdate(view, tool('t2', { title: 'Grep' }, { messageId: 'a1' }), i)
  const summary = { sessionId: 's', summary: '检查了认证实现', toolCallIds: ['t1', 't2', 'missing'] }
  const next = applyToolSummary(view, summary)
  assert.deepEqual(next.toolCalls.t1.summary, '检查了认证实现')
  assert.deepEqual(next.toolCalls.t2.summary, '检查了认证实现')
  assert.equal(next.toolCalls.missing, undefined)
  // 重复到达不再造新对象，避免白刷一次渲染
  assert.equal(applyToolSummary(next, summary), next)
  // 一个都没命中就原样返回
  assert.equal(applyToolSummary(view, { ...summary, toolCallIds: ['nope'] }), view)
  // 后续的工具更新不能把小结抹掉
  const after = applyUpdate(next, toolUpdate('t1', { status: 'completed', rawOutput: 'done' }, { messageId: 'a1' }), i)
  assert.equal(after.toolCalls.t1.summary, '检查了认证实现')
})

test('live errors preserve the original response in a separate part and reject malformed details', () => {
  for (const rawError of ['API error 502: original response\n', undefined, '', '  ', { message: 'not a string' }]) {
    const failure = { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fallback' }, _meta: { reason: 'upstream_rejected', rawError } }, _meta: { messageId: 'a1' } } as unknown as SessionNotification
    const view = applyUpdate(emptyView('s', '/w'), failure, ids())
    const details = typeof rawError === 'string' && rawError.trim() ? { rawError } : {}
    assert.deepEqual(view.messages[0].parts, [{ type: 'error', reason: 'upstream_rejected', ...details }])
  }
})

test('an engine error becomes its own part instead of being appended to the reply text', () => {
  const i = ids()
  let view = emptyView('s', '/w')
  view = applyUpdate(view, text('工作区是空的。', { messageId: 'a1' }), i)
  // 错误借了正文 chunk 的壳（ACP 没有 error 变体），真正的载荷在更新自己的 _meta 里
  const failure = { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n\n⚠️ engine_cancelled' }, _meta: { reason: 'engine_cancelled' } }, _meta: { messageId: 'a1' } } as unknown as SessionNotification
  view = applyUpdate(view, failure, i)
  assert.deepEqual(view.messages[0].parts, [{ type: 'text', text: '工作区是空的。' }, { type: 'error', reason: 'engine_cancelled' }])
  // 后续正文另起一段，不会把错误并进去
  view = applyUpdate(view, text('重来一次。', { messageId: 'a1' }), i)
  assert.deepEqual(view.messages[0].parts.at(-1), { type: 'text', text: '重来一次。' })
  // 没有 reason 的普通正文照常合并
  const plain = applyUpdate(emptyView('s', '/w'), text('普通', { messageId: 'a1' }), i)
  assert.deepEqual(plain.messages[0].parts, [{ type: 'text', text: '普通' }])
})

test('the error banner stands down when the transcript already carries the error, and returns when it does not', () => {
  const state = (lastError: string | undefined, lastErrorInTranscript?: boolean) =>
    ({ sessionId: 's', state: { status: 'error' as const, lastError, lastErrorInTranscript }, finish: true, eventSeq: 1 })
  let view = emptyView('s', '/w')
  // 引擎流式报错：转录里已经有 ErrorPart，横幅不该再画一遍
  view = applyState(view, state('engine_cancelled', true))
  assert.equal(view.error, 'engine_cancelled')
  assert.equal(view.errorInTranscript, true)
  // 发送失败、子代理失败这类转录里没痕迹的，横幅是唯一出口
  view = applyState(view, state('project_folder_missing', false))
  assert.equal(view.errorInTranscript, false)
  // 两个字段同生同灭：只更新一个会让旧标记挂在新错误上
  view = applyState(view, state('engine_cancelled', true))
  view = applyState(view, state('turn failed'))
  assert.equal(view.errorInTranscript, undefined, '新错误没带标记就不该沿用旧的 true')
})

test('turn-end timings attach to the finished assistant messages and leave other rows untouched', () => {
  const view = { ...emptyView('s', '/w'), messages: [{ id: 'u1', role: 'user' as const, at: 1, parts: [] }, { id: 'a1', role: 'assistant' as const, at: 9, parts: [{ type: 'text' as const, text: 'hi' }] }] }
  const next = applyState(view, { sessionId: 's', state: {}, finish: false, eventSeq: 5, messageTimings: [{ id: 'a1', startedAt: 1, endedAt: 9 }, { id: 'missing', startedAt: 0, endedAt: 1 }] })
  assert.deepEqual(next.messages[1], { id: 'a1', role: 'assistant', at: 9, parts: [{ type: 'text', text: 'hi' }], startedAt: 1, endedAt: 9 })
  assert.equal(next.messages[0], view.messages[0])
  // 没有用时也没有来源变化：消息数组原样保留
  assert.equal(applyState(view, { sessionId: 's', state: { status: 'idle' }, finish: true, eventSeq: 6 }).messages, view.messages)
})

test('the reply start from notification meta lands on the assistant message and survives later chunks', () => {
  const i = ids()
  let view = applyUpdate(emptyView('s', '/w'), text('Hel', { messageId: 'a1', messageAt: 5, messageStartedAt: 2 }), i)
  view = applyUpdate(view, text('lo', { messageId: 'a1', messageAt: 8 }), i)
  assert.deepEqual(view.messages[0], { id: 'a1', role: 'assistant', at: 8, startedAt: 2, parts: [{ type: 'text', text: 'Hello' }] })
  view = applyUpdate(view, tool('t1', {}, { messageId: 'a1', messageAt: 9, messageStartedAt: 2 }), i)
  assert.equal(view.messages[0].startedAt, 2)
})

test('a local submission yields to the queue item or history record with its id, and counts as uploading only while bytes remain', () => {
  const submission = { id: 'q1', text: 'hello', attachments: [] }
  const view = { ...emptyView('s', '/w'), submission }
  assert.equal(localSubmission(view), submission)
  assert.equal(localSubmission({ ...view, queue: { paused: false, submittingId: 'q1', messages: [{ id: 'q1', text: 'hello', attachments: [] }] } }), undefined)
  assert.equal(localSubmission({ ...view, queue: { paused: false, messages: [{ id: 'other', text: 'later', attachments: [] }] } }), submission, 'other queue items do not hide it')
  assert.equal(localSubmission({ ...view, messages: [{ id: 'u1', queueMessageId: 'q1', role: 'user', at: 1, parts: [] }] }), undefined)
  assert.equal(localSubmission({ ...view, submission: undefined }), undefined)
  assert.equal(submissionUpload({ upload: undefined }), undefined)
  assert.deepEqual(submissionUpload({ upload: { index: 1, count: 1, sent: 4, total: 10 } }), { index: 1, count: 1, sent: 4, total: 10 })
  assert.deepEqual(submissionUpload({ upload: { index: 1, count: 2, sent: 10, total: 10 } }), { index: 1, count: 2, sent: 10, total: 10 }, 'the next file is still to come')
  assert.equal(submissionUpload({ upload: { index: 2, count: 2, sent: 10, total: 10 } }), undefined)
})
