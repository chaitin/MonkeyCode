/**
 * [INPUT]: 依赖会话投影纯函数、真实压缩文案、CompactionNotice 与隔离 DOM。
 * [OUTPUT]: 验证引擎真实的压缩事件序列（starting → usage → 结果，共用同一条消息）在实时与历史后长得一样：开始时一行进行中提示，完成后同一行换成结果与释放量，之后的新开始另起一条；跳过只说明无需压缩；返回最新页后结果仍可见；规模与“仍高于目标”说明按文案展示。
 * [POS]: 压缩记录可见性回归；覆盖用户反馈“看不到压缩信息”的实时与历史两条路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { applyPage, applyUpdate, emptyView, type TranscriptIds, type BufferedEvent } from '../src/features/sessions/transcript.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const ids = (): TranscriptIds => { let n = 0; return { nextId: (prefix) => prefix + '-' + ++n, now: () => 1000 + ++n } }
const update = (u: SessionNotification['update'], seq: number, meta: Record<string, unknown> = {}): SessionNotification => ({ sessionId: 's', update: u, _meta: { eventSeq: seq, updateIndex: 0, ...meta } })
const compaction = (status: string, seq: number, meta: Record<string, unknown>, messageId = 'reply'): SessionNotification =>
  update({ sessionUpdate: 'compaction_update', compactionId: String(seq), status, _meta: meta } as SessionNotification['update'], seq, { messageId })
const text = (seq: number, messageId = 'u1'): SessionNotification => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'go' } }, seq, { messageId })

const page = (view: ReturnType<typeof emptyView>): SessionHistoryPage => ({
  session: { title: '', cwd: '/w', status: 'idle' } as SessionHistoryPage['session'],
  messages: view.messages, toolCalls: {}, eventSeq: 99, olderCursor: null, newerCursor: null,
})

/** 引擎的真实顺序：先手动压缩开始（空闲时自成一条消息），再压缩结果，再上下文覆盖；自动压缩开始和结果夹在一轮回复中间 */
function engineRun() {
  let view = emptyView('s', '/w')
  const i = ids()
  view = applyUpdate(view, compaction('starting', 1, { kind: 'manual', beforeTokens: 118000 }), i)
  const inProgress = view.messages.at(-1)!
  view = applyUpdate(view, compaction('completed', 2, { kind: 'manual', tokensSaved: 61234, beforeTokens: 118000, afterTokens: 56766, triggerTokens: 102400 }), i)
  view = applyUpdate(view, update({ sessionUpdate: 'usage_update', used: 1000, size: 128000 } as SessionNotification['update'], 3), i)
  view = applyUpdate(view, text(4), i)
  view = applyUpdate(view, compaction('starting', 5, { kind: 'auto', beforeTokens: 110000, triggerTokens: 102400 }), i)
  view = applyUpdate(view, compaction('completed', 6, { kind: 'auto', tokensSaved: 40000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: false }), i)
  view = applyUpdate(view, update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after' } }, 7, { messageId: 'reply' }), i)
  return { view, inProgressId: inProgress.id }
}

test('a compaction stays visible from start to result and the result is not torn off by usage, chunks or history', () => {
  engineRun()
  const i = ids()
  // 自动压缩的开始与结果夹在一轮回复中间：结果是结果，后面正文继续往后排
  let v = applyUpdate(emptyView('s', '/w'), update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } }, 4, { messageId: 'reply' }), i)
  v = applyUpdate(v, compaction('starting', 5, { kind: 'auto', beforeTokens: 110000, triggerTokens: 102400 }), i)
  v = applyUpdate(v, compaction('completed', 6, { kind: 'auto', tokensSaved: 40000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: false }), i)
  v = applyUpdate(v, update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after' } }, 7, { messageId: 'reply' }), i)
  assert.deepEqual(v.messages.at(-1)!.parts.map(part => part.type), ['text', 'compaction', 'text'])
  assert.deepEqual(v.messages.at(-1)!.parts[1], { type: 'compaction', kind: 'auto', tokensSaved: 40000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: false })
  // 同一轮里又一次自动压缩：开始时并进这轮回复末尾，结果替换它，前面那次的结果和正文都不动
  v = applyUpdate(v, compaction('starting', 8, { kind: 'auto' }), i)
  assert.deepEqual(v.messages.at(-1)!.parts.at(-1), { type: 'compaction', kind: 'auto', status: 'in_progress' })
  v = applyUpdate(v, compaction('completed', 9, { kind: 'auto', tokensSaved: 100 }), i)
  assert.deepEqual(v.messages.at(-1)!.parts.slice(1), [
    { type: 'compaction', kind: 'auto', tokensSaved: 40000, beforeTokens: 110000, afterTokens: 70000, triggerTokens: 102400, targetTokens: 60000, targetReached: false },
    { type: 'text', text: 'after' },
    { type: 'compaction', kind: 'auto', tokensSaved: 100 },
  ], 'each compaction keeps exactly one line and later text keeps its place')

  // 空闲时手动压缩：先自成一条；开始提示在历史刷新之后也还在
  v = applyUpdate(emptyView('s', '/w'), compaction('starting', 1, { kind: 'manual' }), i)
  assert.deepEqual(applyPage(v, page(v), 'refresh', [] as BufferedEvent[]).messages[0]!.parts, [{ type: 'compaction', kind: 'manual', status: 'in_progress' }], 'the start survives the refresh')
  const pendingId = v.messages.at(-1)!.id
  // 服务端的持久记录只记压缩结果：刷新最新页时进行中的提示被结果替换
  const started = v
  v = applyUpdate(v, compaction('completed', 2, { kind: 'manual', tokensSaved: 61234, beforeTokens: 118000, triggerTokens: 102400 }), i)
  v = applyUpdate(v, update({ sessionUpdate: 'usage_update', used: 1000, size: 128000 } as SessionNotification['update'], 6), i)
  v = applyUpdate(v, text(7), i)
  // 结果留在独立的记录里，等待中的那条换成结果而不是被删掉
  const record = v.messages.find(m => m.id === pendingId)!
  assert.deepEqual(record.parts, [{ type: 'compaction', kind: 'manual', tokensSaved: 61234, beforeTokens: 118000, triggerTokens: 102400 }])
  assert.deepEqual(v.messages.at(-1)!.parts, [{ type: 'text', text: 'go' }], 'the reply keeps its own message')

  // 与服务端持久记录（runtime CompactionPart）一致：实时的结果与历史里的结果内容同形
  const parts = (messages: ReturnType<typeof emptyView>['messages']) => messages.map(message => message.parts)
  assert.deepEqual(parts(applyPage(emptyView('s', '/w'), page(v), 'latest', []).messages), parts(v.messages))

  // 刷新最新页时记录被历史替换：结果重新可见（不在历史中间时）
  const refreshed = applyPage({ ...v, newerCursor: 'older' }, page(v), 'refresh', [] as BufferedEvent[])
  assert.deepEqual(refreshed.messages.find(m => m.id === pendingId)!.parts, [{ type: 'compaction', kind: 'manual', tokensSaved: 61234, beforeTokens: 118000, triggerTokens: 102400 }])
  // 进行中还不是服务端的记录：刷新把它换掉也不能让用户看不到——同一件事的结果随后另起一条
  const fresh = page(emptyView('s', '/w'))
  assert.deepEqual(applyPage({ ...started, newerCursor: 'older' }, { ...fresh, olderCursor: 'older-page' }, 'refresh', [] as BufferedEvent[]).messages, [], 'a refresh replaces the pending line with the server history')
  const after = applyUpdate(applyPage({ ...started, newerCursor: 'older' }, { ...fresh, olderCursor: 'older-page' }, 'refresh', [] as BufferedEvent[]), compaction('completed', 2, { kind: 'manual', tokensSaved: 61234 }), i)
  assert.deepEqual(after.messages.at(-1)!.parts, [{ type: 'compaction', kind: 'manual', tokensSaved: 61234 }], 'the result of a replaced start is still shown')
  // 停在历史中间时只标记有新消息，不把记录钉在旧页里
  assert.equal(applyUpdate({ ...emptyView('s', '/w'), newerCursor: 'older', newMessages: false }, compaction('starting', 1, { kind: 'manual' }), i).newMessages, true)
})

test('skipped and interrupted compactions say so instead of looking like a failed or missing record', () => {
  const i = ids()
  let view = applyUpdate(emptyView('s', '/w'), compaction('skipped', 1, { kind: 'manual', beforeTokens: 9000 }), i)
  assert.deepEqual(view.messages[0]!.parts, [{ type: 'compaction', kind: 'manual', status: 'skipped' }])
  view = applyUpdate(view, compaction('interrupted', 2, { kind: 'manual' }), i)
  assert.equal((view.messages[0]!.parts[1] as { status?: string }).status, 'cancelled')
})

test('the compaction line shows why it ran, how much it freed and whether the target was reached', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createInstance } = await import('i18next')
  const i18n = createInstance()
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) },
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg', { className: 'message-compaction-marker' }) },
    '@hugeicons/core-free-icons': { FileZipIcon: [] },
  })
  const resource = loader.load(loader.source('shared/i18n/locales/zh-CN.ts')).default
  await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { translation: resource } }, interpolation: { escapeValue: false } })
  const { CompactionNotice } = loader.load(loader.source('features/sessions/CompactionNotice.tsx'))
  const render = (part: Record<string, unknown>) => renderToStaticMarkup(React.createElement(CompactionNotice, { part: { type: 'compaction', ...part } }))
  const failed = render({ kind: 'auto', status: 'failed' })
  assert.match(failed, /压缩失败/)
  assert.doesNotMatch(failed, /释放/)
  const skipped = render({ kind: 'manual', status: 'skipped' })
  assert.match(skipped, /无需压缩/)
  assert.doesNotMatch(skipped, /已压缩/)
  // 折叠时结论和释放量就在一行；规模明细收在“详情”里，展开按钮一直可见
  const done = render({ kind: 'manual', tokensSaved: 61234, beforeTokens: 118000, triggerTokens: 102400 })
  assert.match(done, /上下文已压缩/)
  assert.match(done, /61,234/)
  assert.match(done, /message-compaction-toggle/)
  assert.match(done, /详情/)
  assert.doesNotMatch(done, /118,000/)
  assert.doesNotMatch(done, /高于目标/)
  const missed = render({ kind: 'auto', tokensSaved: 1000, afterTokens: 70000, targetTokens: 60000, targetReached: false })
  assert.match(missed, /message-compaction-warning/)
  assert.match(missed, /70,000/)
  const start = render({ kind: 'auto', status: 'in_progress', beforeTokens: 118000 })
  assert.match(start, /开始压缩/)
  assert.doesNotMatch(start, /释放|118,000/)
})
