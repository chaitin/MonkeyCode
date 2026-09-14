import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { applyPage, applyState, applyUpdate, emptyView, mergeToolCall, replayable, summaryFromState, summaryFromUpdate, type BufferedEvent, type TranscriptIds } from '../src/features/sessions/transcript.ts'

// 会话投影 reducer 是纯函数：给定旧 view 和一条通知，输出新 view。这里不碰 store、不发请求。

function ids(): TranscriptIds {
  let n = 0
  return { nextId: (prefix) => `${prefix}${++n}`, now: () => 1000 }
}

const update = (u: SessionNotification['update'], meta: Record<string, unknown> = {}): SessionNotification => ({ sessionId: 's', update: u, _meta: meta })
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

test('while an older page is shown, content updates only raise the new-message flag but metadata still applies', () => {
  const i = ids()
  const view = { ...applyUpdate(emptyView('s', '/w'), text('old', { messageId: 'a1' }), i), historyCursor: 'page-2' }
  const gated = applyUpdate(view, text('live', { messageId: 'a2' }), i)
  assert.equal(gated.newMessages, true)
  assert.equal(gated.messages.length, 1, 'the live message must not be appended to an older page')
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

test('a loaded page replaces the projection and flags new messages only when live content arrived during an older page load', () => {
  const page: SessionHistoryPage = {
    session: { id: 's', cwd: '/w', mode: 'plan', status: 'idle', createdAt: '', updatedAt: '2026-03-03', title: 'Title', model: 'm', lastError: 'boom' },
    messages: [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'stored' }], at: 0 }],
    toolCalls: { t: { id: 't', name: 'Bash', title: 'Run', kind: 'execute', status: 'completed', output: 'head', outputTruncated: true, outputLength: 99, startedAt: 0 } },
    hasMore: true,
    nextCursor: 'older',
    eventSeq: 20,
  }
  const latest = applyPage(emptyView('s', '/w'), page, null, [], [{ type: 'update', value: text('x'), seq: 21 }])
  assert.equal(latest.newMessages, false, 'the latest page shows live content directly')
  assert.equal(latest.mode, 'plan')
  assert.equal(latest.error, 'boom')
  assert.equal(latest.toolCalls.t.outputTruncated, true)
  assert.equal(latest.historyCursor, null)
  const older = applyPage(emptyView('s', '/w'), page, 'older', [null], [{ type: 'update', value: text('x'), seq: 21 }])
  assert.equal(older.newMessages, true)
  assert.deepEqual(older.newerCursors, [null])
  const quiet = applyPage(emptyView('s', '/w'), page, 'older', [null], [{ type: 'state', value: { sessionId: 's', state: { model: 'm' }, finish: false, eventSeq: 21 }, seq: 21 }])
  assert.equal(quiet.newMessages, false, 'metadata-only state changes do not count as new messages')
})
