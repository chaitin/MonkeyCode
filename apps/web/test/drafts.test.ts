import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ComposerDraft, DraftTarget } from '@monkeyai/protocol'
import {
  clearDrafts,
  emptyDraft,
  flushDrafts,
  forgetSessionDrafts,
  getDraft,
  hydrateDrafts,
  newSessionDraftKey,
  peekDraft,
  saveDraft,
  sessionDraftKey,
  setDraftWriter,
} from '../src/features/sessions/drafts.ts'

function writer() {
  const writes: { target: DraftTarget; draft: ComposerDraft | null }[] = []
  setDraftWriter((target, draft) => { writes.push({ target, draft }) })
  return writes
}

test('草稿按键留在缓存里，清空的不留条目', t => {
  clearDrafts()
  setDraftWriter(null)
  t.after(() => { clearDrafts(); setDraftWriter(null) })
  const key = sessionDraftKey('alice', 's1')
  assert.deepEqual(getDraft(key), emptyDraft())
  assert.equal(peekDraft(key), undefined, '读不会凭空建一条草稿')
  saveDraft(key, { text: 'hello', files: [] })
  saveDraft(sessionDraftKey('alice', 's2'), { text: '', files: [{ name: 'a.md', uri: 'file:///a.md', size: 1 }] })
  assert.equal(getDraft(key).text, 'hello')
  assert.equal(getDraft(sessionDraftKey('alice', 's2')).files.length, 1)
  saveDraft(key, { text: '', files: [] })
  assert.equal(peekDraft(key), undefined)
})

test('打字按防抖写回运行时，空草稿写 null 表示清除', t => {
  clearDrafts()
  const writes = writer()
  t.after(() => { clearDrafts(); setDraftWriter(null) })
  saveDraft(sessionDraftKey('alice', 's1'), { text: 'h', files: [] })
  saveDraft(sessionDraftKey('alice', 's1'), { text: 'he', files: [] })
  saveDraft(newSessionDraftKey('alice', 'proj'), { text: '新会话', files: [] })
  assert.deepEqual(writes, [], '还在防抖窗口里，一次都没发')
  flushDrafts()
  assert.deepEqual(writes, [
    { target: { sessionId: 's1' }, draft: { text: 'he', files: [] } },
    { target: { newSession: 'proj' }, draft: { text: '新会话', files: [] } },
  ], '同一个输入框合并成最后一次')

  writes.length = 0
  saveDraft(sessionDraftKey('alice', 's1'), { text: '', files: [] })
  flushDrafts()
  assert.deepEqual(writes, [{ target: { sessionId: 's1' }, draft: null }])
})

test('防抖到点自己写出去，不用等下一次输入', t => {
  clearDrafts()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const writes = writer()
  t.after(() => { clearDrafts(); setDraftWriter(null) })
  saveDraft(sessionDraftKey('alice', 's1'), { text: '等一下', files: [] })
  t.mock.timers.tick(399)
  assert.deepEqual(writes, [])
  t.mock.timers.tick(1)
  assert.deepEqual(writes, [{ target: { sessionId: 's1' }, draft: { text: '等一下', files: [] } }])
})

test('正在编辑待发送消息时，落盘的是被顶下去的原草稿', t => {
  clearDrafts()
  const writes = writer()
  t.after(() => { clearDrafts(); setDraftWriter(null) })
  saveDraft(sessionDraftKey('alice', 's1'), {
    text: '改到一半的待发送消息',
    files: [],
    editing: { id: 'q1', original: { text: '原来没发的话', files: [] }, attachments: [] },
  })
  flushDrafts()
  assert.deepEqual(writes, [{ target: { sessionId: 's1' }, draft: { text: '原来没发的话', files: [] } }])
})

test('从运行时读回来的草稿直接进缓存，不会再写一遍', t => {
  clearDrafts()
  const writes = writer()
  t.after(() => { clearDrafts(); setDraftWriter(null) })
  hydrateDrafts('alice', {
    sessions: { s1: { text: '上次没发完', files: [] } },
    newSessions: { general: { text: '首页打了一半', files: [] } },
  })
  assert.equal(getDraft(sessionDraftKey('alice', 's1')).text, '上次没发完')
  assert.equal(getDraft(newSessionDraftKey('alice')).text, '首页打了一半')
  flushDrafts()
  assert.deepEqual(writes, [])
})

test('会话删了连带丢掉它的草稿和待写，切账号只清缓存', t => {
  clearDrafts()
  const writes = writer()
  t.after(() => { clearDrafts(); setDraftWriter(null) })
  saveDraft(sessionDraftKey('alice', 's1'), { text: '要删的会话', files: [] })
  saveDraft(sessionDraftKey('alice', 's2'), { text: '留着', files: [] })
  forgetSessionDrafts('s1')
  assert.equal(peekDraft(sessionDraftKey('alice', 's1')), undefined)
  flushDrafts()
  assert.deepEqual(writes, [{ target: { sessionId: 's2' }, draft: { text: '留着', files: [] } }], '删掉的会话不再写回')

  writes.length = 0
  clearDrafts()
  assert.equal(peekDraft(sessionDraftKey('alice', 's2')), undefined)
  flushDrafts()
  assert.deepEqual(writes, [], '清缓存不等于清盘上的草稿')
})
