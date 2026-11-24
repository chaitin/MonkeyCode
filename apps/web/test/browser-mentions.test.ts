import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BrowserMentionHistory, browserDisplay, browserRange, browserPlainText, editBrowserDisplay, insertBrowserMention, mentionRows, rawBrowserOffset, selectedBrowserMentions } from '../src/features/sessions/browser-mentions.ts'
import type { BrowserMention } from '@monkeyai/protocol/browser'
const chrome: BrowserMention = { kind: 'browser', title: '', site: '', browser: 'Google Chrome', builtin: false, reference: 'br_' + 'x'.repeat(22) }
const tab = (ref: string): BrowserMention => ({ ...chrome, kind: 'tab', title: '订单后台', site: 'orders.test', reference: 'tab_' + ref.repeat(22) })
const pick = (entry: BrowserMention) => insertBrowserMention('@', { start: 0, end: 1, query: '', quoted: false }, entry, '内置浏览器').text.trim()
test('文件和浏览器共同排序；同名页不去重', () => {
  const file = { path: 'src/chrome-login.ts', kind: 'file' as const }
  assert.equal(mentionRows([file], [chrome], 'chrome', '内置浏览器')[0], chrome)
  assert.deepEqual(mentionRows([file], [chrome], 'chrome-login', '内置浏览器'), [file])
  assert.equal(mentionRows([], [tab('x'), tab('y')], '订单', '内置浏览器').length, 2)
})
test('复制重名页只保留选区内完整页面的身份，不向纯文本输出标记', () => {
  const first = pick(tab('x')), second = pick(tab('y')), name = browserDisplay(first)
  const raw = first + ' / ' + second
  assert.equal(browserRange(raw, name.length + 3, browserDisplay(raw).length), second)
  const partial = browserRange(raw, 1, browserDisplay(raw).length)
  assert.equal(partial, name.slice(1) + ' / ' + second)
  assert.deepEqual(selectedBrowserMentions(partial).map(item => item.reference), [tab('y').reference])
  assert.equal(browserPlainText(raw), name.slice(1, -1) + ' / ' + name.slice(1, -1))
})
test('两张同名页剪切后逐步恢复各自的引用，连续键入可合并撤销及重做', () => {
  const h = new BrowserMentionHistory(), a = pick(tab('x')), b = pick(tab('y')), both = a + ' ' + b
  h.record(both, b); h.record(b, '')
  h.input('', 'a', 1); h.input('a', 'ab', 2)
  assert.equal(h.input('ab', '', 0, 'historyUndo'), '')
  assert.equal(h.input('', browserDisplay(b), 0, 'historyUndo'), b)
  assert.equal(h.input(b, browserDisplay(both), 0, 'historyUndo'), both)
  assert.equal(h.input(both, browserDisplay(b), 0, 'historyRedo'), b)
  assert.equal(h.input(b, '', 0, 'historyRedo'), '')
  assert.equal(h.input('', 'ab', 2, 'historyRedo'), 'ab')
})
test('撤销后手写同名文字不继承旧分支；切换草稿后历史不复用', () => {
  const h = new BrowserMentionHistory(), a = pick(tab('x')), name = browserDisplay(a)
  h.record('', a)
  assert.equal(h.input(a, '', 0, 'historyUndo'), '')
  assert.equal(h.input('', name, name.length), name)
  assert.equal(h.input(name, name, 0, 'historyRedo'), name)
  h.record(a, ''); h.reset()
  assert.equal(h.input('', name, 0, 'historyUndo'), name)
})
test('编辑、删除和追加两个完全同名的选择仍只引用各自目标', () => {
  const a = pick(tab('x')), b = pick(tab('y')), raw = a + ' ' + b, visible = browserDisplay(raw), name = browserDisplay(a)
  assert.equal(visible, name + ' ' + name)
  assert.equal(rawBrowserOffset(raw, visible.length), raw.length)
  assert.equal(editBrowserDisplay(raw, name, 0), b)
  assert.equal(editBrowserDisplay(raw, name, name.length), a)
  assert.equal(editBrowserDisplay(raw, visible + ' 对比订单', visible.length + 5), raw + ' 对比订单')
  assert.deepEqual(selectedBrowserMentions(raw).map(m => m.reference), [tab('x').reference, tab('y').reference])
  assert.equal(selectedBrowserMentions(editBrowserDisplay(a, name.replace('订单', '新的'), 3)).length, 0)
})
