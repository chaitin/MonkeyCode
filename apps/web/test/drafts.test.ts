import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearDrafts, emptyDraft, getDraft, peekDraft, saveDraft } from '../src/features/sessions/drafts.ts'

test('drafts persist per key, drop when emptied and clear by account prefix or entirely', () => {
  clearDrafts()
  assert.deepEqual(getDraft('alice:s1'), emptyDraft())
  assert.equal(peekDraft('alice:s1'), undefined, 'reading does not create a draft')
  saveDraft('alice:s1', { text: 'hello', files: [] })
  saveDraft('alice:s2', { text: '', files: [{ name: 'a.md', uri: 'file:///a.md', size: 1 }] })
  saveDraft('bob:s1', { text: 'other account', files: [] })
  assert.equal(getDraft('alice:s1').text, 'hello')
  assert.equal(getDraft('alice:s2').files.length, 1)
  // 清空的草稿不保留条目
  saveDraft('alice:s1', { text: '', files: [] })
  assert.equal(peekDraft('alice:s1'), undefined)
  // 按账号前缀清理，不影响其它账号
  clearDrafts('alice:')
  assert.equal(peekDraft('alice:s2'), undefined)
  assert.equal(getDraft('bob:s1').text, 'other account')
  // 账号切换或删除时全部清空
  clearDrafts()
  assert.equal(peekDraft('bob:s1'), undefined)
})
