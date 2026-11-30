/**
 * [INPUT]: 真实固定截图编辑器、目标证据快照和隔离 React DOM。
 * [OUTPUT]: 验证文字编辑保留目标，重画区域清除旧目标和点击点，新捕获保留自己的点位。
 * [POS]: 目标信息编辑保真的独立回归，不修改旧测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { BrowserAnnotation, BrowserAnnotationItem } from '@monkeyai/protocol'
import type { BrowserAnnotationCapture } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

const item: BrowserAnnotationItem = { id: 'note', number: 7, text: '放大数字', rect: { x: .1, y: .2, width: .3, height: .2 }, point: { x: .2, y: .3 }, target: { kind: 'element', tag: 'strong', name: '000', selector: 'strong#metric' } }
const capture: BrowserAnnotationCapture = { id: 'capture', url: 'file:///fixture.html', title: '页面', capturedAt: 1000, width: 100, height: 80, baseUri: 'file:///base.png', dataUrl: 'data:image/png;base64,test', rect: item.rect, point: item.point, target: item.target }
const annotation: BrowserAnnotation = { version: 1, id: capture.id, url: capture.url, title: capture.title, capturedAt: capture.capturedAt, width: 100, height: 80, baseUri: capture.baseUri, items: [item] }
async function mount(t: TestContext, initial?: BrowserAnnotation) {
  const dom = createMarkdownDom(), { createRoot } = await import('react-dom/client')
  window.HTMLElement.prototype.setPointerCapture = () => {}
  const committed: BrowserAnnotation[] = []
  const loader = createSourceLoader({ './browser-annotation': { renderBrowserAnnotation: async () => 'marked', annotationError: (value: unknown) => String(value) } })
  const { BrowserAnnotationEditor } = loader.load(loader.source('entities/image-preview/BrowserAnnotationEditor.tsx')) as typeof import('../src/entities/image-preview/BrowserAnnotationEditor')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(BrowserAnnotationEditor, { capture, initial, selectedId: initial?.items[0].id, onClose() {}, onCommit: async value => { committed.push(value) } })))
  const save = async () => {
    const button = [...host.querySelectorAll('button')].find(button => button.textContent === '加入聊天' || button.textContent === '保存修改')!
    assert.ok(button, JSON.stringify([...host.querySelectorAll('button')].map(button => button.textContent)))
    await React.act(async () => button.click())
    assert.equal(committed.length, 1)
    return committed[0]
  }
  return { host, save }
}
test('只改批注正文保留原始元素摘要与实际点击点', async t => {
  const f = await mount(t, annotation)
  const textarea = f.host.querySelector('textarea')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '改成 36px')
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const saved = await f.save()
  assert.equal(saved.items[0].text, '改成 36px')
  assert.deepEqual(saved.items[0].target, item.target)
  assert.deepEqual(saved.items[0].point, item.point)
})
test('固定截图上重新划区只能成为区域，不能沿用旧元素或点击点', async t => {
  const f = await mount(t, annotation)
  const image = f.host.querySelector<HTMLElement>('.browser-annotation-image')!
  image.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 80 }) as DOMRect
  await React.act(async () => image.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 50, clientY: 40 })))
  const saved = await f.save(), added = saved.items.at(-1)!
  assert.deepEqual(added.target, { kind: 'region' })
  assert.equal(added.point, undefined)
  assert.deepEqual(saved.items[0], item)
})
test('新点选捕获保留目标与实际点击点', async t => {
  const f = await mount(t)
  const textarea = f.host.querySelector('textarea')!
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '放大')
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const saved = await f.save()
  assert.deepEqual(saved.items[0].target, capture.target)
  assert.deepEqual(saved.items[0].point, capture.point)
})
