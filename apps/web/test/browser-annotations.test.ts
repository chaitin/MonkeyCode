/**
 * [INPUT]: 批注契约、草稿缓存和历史复用投影。
 * [OUTPUT]: 验证预算、编号、底图隔离及草稿和历史的无损往返。
 * [POS]: 截图批注纯数据回归，不调用外部服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBrowserAnnotation, browserAnnotationText, type BrowserAnnotation } from '../../../packages/protocol/src/browser-annotations.ts'
import { clearDrafts, getDraft, hydrateDrafts, saveDraft } from '../src/features/sessions/drafts.ts'
import { userMessageDraft } from '../src/features/sessions/transcript.ts'
const annotation: BrowserAnnotation = { version: 1, id: 'capture-1', url: 'file:///fixture.html', title: '示例网页', capturedAt: 1000, width: 100, height: 80, baseUri: 'file:///private/base.png', items: [
  { id: 'note-1', number: 1, text: '标题加粗', rect: { x: .1, y: .2, width: .4, height: .2 } },
  { id: 'note-3', number: 3, text: '按钮改成深蓝\n保留白字', rect: { x: .6, y: .7, width: .2, height: .1 } },
] }
test('截图批注保留稳定编号，模型文字不包含底图、URL或选区', () => {
  assert.equal(isBrowserAnnotation(annotation), true)
  assert.match(browserAnnotationText(annotation), /3\. 按钮改成深蓝\n保留白字/u)
  for (const secret of [annotation.baseUri!, annotation.url, 'rect', 'width', 'selector']) assert.equal(browserAnnotationText(annotation).includes(secret), false)
})
test('批注预算使用 Unicode 码点并拒绝越界或重复编号', () => {
  const valid = structuredClone(annotation)
  valid.items[0].text = '😀'.repeat(2000)
  assert.equal(isBrowserAnnotation(valid), true)
  valid.items[0].text += '😀'
  assert.equal(isBrowserAnnotation(valid), false)
  for (const mutate of [
    (a: BrowserAnnotation) => { a.items[1].number = 1 },
    (a: BrowserAnnotation) => { a.items[1].id = 'note-1' },
    (a: BrowserAnnotation) => { a.items[0].rect.width = 1 },
    (a: BrowserAnnotation) => { a.items[0].rect.x = NaN },
    (a: BrowserAnnotation) => { a.width = 8193 },
    (a: BrowserAnnotation) => { a.items[0].text = '   ' },
  ]) { const a = structuredClone(annotation); mutate(a); assert.equal(isBrowserAnnotation(a), false) }
})
test('草稿恢复与消息复用保留固定截图和全部批注', () => {
  clearDrafts()
  const file = { name: '网页批注.png', uri: 'file:///marked.png', browserAnnotation: annotation }
  saveDraft('account:s:session', { text: '其他输入', files: [file] })
  assert.deepEqual(getDraft('account:s:session').files[0], file)
  clearDrafts()
  hydrateDrafts('account', { sessions: { session: { text: '', files: [file] } }, newSessions: {} })
  assert.deepEqual(getDraft('account:s:session').files[0], file)
  const message = { id: 'u1', role: 'user' as const, at: 1000, parts: [{ type: 'file' as const, ...file }] }
  assert.deepEqual(userMessageDraft(message).files[0].browserAnnotation, annotation)
  clearDrafts()
})
