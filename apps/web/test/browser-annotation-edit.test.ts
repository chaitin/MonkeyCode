/**
 * [INPUT]: 真实批注附件与原网页编辑路由，替换图片读写与公共模态的宿主边界。
 * [OUTPUT]: 验证关闭预览后回原网页修改、删除最后一条、失败保留、迟到请求取消及历史只读。
 * [POS]: 网页注释交互回归，不访问用户文件或调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import * as protocol from '../../../packages/protocol/src/browser-annotations.ts'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { fixture as composerFixture } from './helpers/composer.ts'
import { getDraft } from '../src/features/sessions/drafts.ts'

let language: Awaited<ReturnType<typeof initTestI18n>>
before(async () => { language = await initTestI18n('zh-CN', 'ar') })

const annotation: protocol.BrowserAnnotation = {
  version: 1, id: 'capture', url: 'https://example.test/', title: '页面', capturedAt: 1,
  width: 1000, height: 800, baseUri: 'file:///base.png', items: [
    { id: 'note-1', number: 1, text: '第一条', rect: { x: .1, y: .1, width: .2, height: .1 }, point: { x: .2, y: .15 } },
    { id: 'note-3', number: 3, text: '第三条\n保留换行', rect: { x: .4, y: .4, width: .2, height: .1 }, point: { x: .5, y: .45 }, target: { kind: 'element', tag: 'h1', role: 'heading', name: '标题' } },
  ],
}
async function fixture(t: TestContext, readonly = false) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const saves: protocol.BrowserAnnotation[] = [], renders: protocol.BrowserAnnotation[] = []
  let removed = 0, failure = '', accept = true, locate: Promise<object> | undefined
  const edits: Array<{ target: object; id: string; itemId: string }> = []
  const element = (props: { children?: React.ReactNode; className?: string }) => React.createElement('div', { className: props.className }, props.children)
  const real = createSourceLoader({})
  const loader = createSourceLoader({
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => React.createElement('button', props) },
    '@monkeyai/ui/components/dialog': {
      Dialog: ({ open, children, onOpenChange }: { open: boolean; children: React.ReactNode; onOpenChange(open: boolean): void }) => open ? React.createElement('div', { 'data-test-dialog': true },
        React.createElement('button', { 'aria-label': '关闭预览', onClick: () => onOpenChange(false) }, '关闭'), children) : null,
      DialogContent: element, DialogHeader: element, DialogTitle: element, DialogDescription: element,
    },
    '@/shared/FileTypeIcon': { FileTypeIcon: () => null },
    '@/services/host': { host: { browser: { annotate: async () => { if (failure) throw new Error(failure); return locate ?? { accountId: 'account', sessionId: 'source-session', tabId: 'source-tab' } }, saveAnnotation: async (_scope: unknown, value: protocol.BrowserAnnotation) => {
      if (failure) throw new Error(failure)
      saves.push(value)
      return { name: '网页批注.png', uri: 'file:///marked-' + saves.length + '.png', browserAnnotation: value }
    } }, saveImage: async () => {} } },
    './preview': {
      imageSourceKey: (source: { uri: string }) => source.uri,
      loadImagePreview: async (source: { uri: string }) => ({ kind: 'image', url: source.uri }),
    },
    './browser-annotation': {
      annotationError: real.load(real.source('entities/image-preview/browser-annotation.ts')).annotationError,
      renderBrowserAnnotation: async (_source: string, value: protocol.BrowserAnnotation) => { renders.push(value); return 'data:image/png;base64,marked' },
    },
  })
  const { BrowserAnnotationAttachment } = loader.load(loader.source('entities/image-preview/BrowserAnnotationAttachment.tsx'))
  let latest: FileAttachment | undefined
  function Preview() {
    const [file, setFile] = React.useState<FileAttachment>({ name: '网页批注.png', uri: 'file:///marked.png', browserAnnotation: structuredClone(annotation) })
    const [present, setPresent] = React.useState(true)
    latest = present ? file : undefined
    return present ? React.createElement(BrowserAnnotationAttachment, {
      source: { kind: 'host', uri: file.uri }, annotation: file.browserAnnotation,
      scope: readonly ? undefined : { accountId: 'account', sessionId: 'session' },
      onEdit: readonly ? undefined : (target: object, id: string, itemId: string) => edits.push({ target, id, itemId }),
      onChange: readonly ? undefined : (next: FileAttachment) => { if (!accept) return false; setFile(next); return true },
      onRemove: readonly ? undefined : () => { removed++; setPresent(false) },
    }) : null
  }
  const container = document.createElement('div'), root = createRoot(container)
  document.body.append(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Preview)))
  const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label)
  const click = async (label: string) => {
    const target = button(label)
    assert.ok(target, label + ' 必须存在')
    await React.act(async () => target.click())
  }
  const input = () => container.querySelector<HTMLTextAreaElement>('textarea')!
  const type = async (value: string) => {
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), value)
      input().dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  const open = () => click('查看截图和 ' + latest!.browserAnnotation!.items.length + ' 条批注')
  return { container, button, click, input, type, open, saves, renders, edits, get latest() { return latest }, get removed() { return removed },
    fail: (message: string) => { failure = message }, reject: () => { accept = false },
    holdLocate: () => new Promise<(value: object) => void>(resolve => { locate = new Promise(done => resolve(done)) }),
  }
}
test('逐条修改和截图编号关闭预览并交回原网页，不渲染截图编辑器或重复按钮', async t => {
  const f = await fixture(t)
  await f.open()
  assert.equal(f.button('编辑批注'), undefined)
  assert.equal(f.button('删除附件'), undefined)
  await f.click('修改批注 3')
  assert.equal(f.input(), null)
  assert.equal(f.container.querySelector('[data-test-dialog]'), null)
  assert.deepEqual(f.edits, [{ target: { accountId: 'account', sessionId: 'source-session', tabId: 'source-tab' }, id: 'capture', itemId: 'note-3' }])
  await f.open()
  await f.click('编辑截图标记 1')
  assert.equal(f.edits[1].itemId, 'note-1')
  assert.equal(f.saves.length, 0, '打开原生编辑框不重截图或保存附件')
})
test('逐条删除重绘截图且编号不重排，最后一条直接移除附件', async t => {
  const f = await fixture(t)
  await f.open()
  await f.click('删除批注 1')
  assert.deepEqual(f.latest!.browserAnnotation!.items, [annotation.items[1]])
  assert.equal(f.button('编辑截图标记 1'), undefined)
  assert.ok(f.button('查看截图和 1 条批注'))
  assert.deepEqual(f.renders[0].items, [annotation.items[1]])
  await f.click('删除批注 3')
  assert.equal(f.removed, 1)
  assert.equal(f.latest, undefined)
})
test('最后一条也可直接从列表删除', async t => {
  const f = await fixture(t)
  await f.open()
  await f.click('删除批注 1')
  await f.click('删除批注 3')
  assert.equal(f.removed, 1)
  assert.equal(f.saves.length, 1)
})
test('原网页失效或删除保存失败时保留预览、原文和附件', async t => {
  const f = await fixture(t)
  await f.open()
  f.fail('原网页已关闭')
  await f.click('修改批注 3')
  assert.match(f.container.textContent!, /原网页已关闭/)
  assert.ok(f.container.querySelector('[data-test-dialog]'))
  assert.equal(f.edits.length, 0)
  f.fail('磁盘写入失败')
  await f.click('删除批注 1')
  assert.equal(f.latest!.browserAnnotation!.items.length, 2)
  assert.match(f.container.textContent!, /磁盘写入失败/)
  f.fail('')
  await f.click('删除批注 1')
  assert.deepEqual(f.latest!.browserAnnotation!.items, [annotation.items[1]])
})
test('草稿已变化时不把迟到保存当成成功', async t => {
  const f = await fixture(t)
  await f.open()
  f.reject()
  await f.click('删除批注 3')
  assert.match(f.container.textContent!, /聊天草稿发生了变化/)
  assert.deepEqual(f.latest!.browserAnnotation, annotation)
})
test('关闭预览后，迟到的原网页定位不能唤起修改框', async t => {
  const f = await fixture(t)
  await f.open()
  const release = await f.holdLocate()
  await f.click('修改批注 3')
  await f.click('关闭预览')
  await React.act(async () => release({ accountId: 'account', sessionId: 'session', tabId: 'main' }))
  await f.open()
  assert.equal(f.input(), null)
  assert.equal(f.edits.length, 0)
})
test('同一图片地址的新批注拒绝旧保存回传，地址变化不重挂附件', () => {
  const f = composerFixture(), app = f.mount('annotation-edit-conflict', { annotationsAvailable: true, sessionId: 'session' })
  const handle = () => { app.input(); return app.props.ref.current }
  const file = { name: '批注.png', uri: 'file:///same.png', browserAnnotation: annotation }
  assert.equal(handle().insertAnnotation(file), true)
  const stale = app.find('BrowserAnnotationAttachment')[0].props.onChange
  const newer = { ...file, browserAnnotation: { ...annotation, items: annotation.items.map(item => ({ ...item, text: '新版本' })) } }
  assert.equal(handle().insertAnnotation(newer), true)
  assert.equal(stale(file), false, '只改文字时图片哈希和地址不变，也必须阻止旧数据覆盖新稿')
  assert.equal(getDraft('annotation-edit-conflict').files[0].browserAnnotation!.items[0].text, '新版本')
  const key = app.find('li').find(item => item.props['data-attachment-kind'] === 'annotation').key
  const current = app.find('BrowserAnnotationAttachment')[0].props.onChange
  assert.equal(current({ ...newer, uri: 'file:///new.png' }), true)
  assert.equal(app.find('li').find(item => item.props['data-attachment-kind'] === 'annotation').key, key)
})
test('历史或队列只读预览不显示修改、删除或可点击编号', async t => {
  const f = await fixture(t, true)
  await f.open()
  assert.equal(f.button('修改批注 3'), undefined)
  assert.equal(f.button('删除批注 3'), undefined)
  assert.equal(f.button('编辑截图标记 3'), undefined)
  assert.equal(f.button('编辑批注'), undefined)
  assert.match(f.container.textContent!, /第三条/)
})

test('批注预览切换为阿语时重新显示失败原因并保留原截图编号和用户文字', async t => {
  const f = await fixture(t)
  await f.open()
  f.fail('annotation_capture_changed')
  await f.click('修改批注 3')
  const alert = f.container.querySelector('[role="alert"]')!
  assert.match(alert.textContent!, /截图期间页面发生了变化/)
  try {
    await React.act(async () => { await language.changeLanguage('ar') })
    assert.equal(alert.textContent, 'تغيّرت الصفحة أثناء التقاط الصورة. حدّد موضع التعليق مجددًا.')
    assert.ok(f.button('تعديل التعليق رقم 3'))
    assert.equal(f.container.querySelector('.browser-annotation-comment-text:last-of-type')?.getAttribute('dir'), 'auto')
    assert.ok(f.container.textContent?.includes(annotation.items[1]!.text))
  } finally {
    await React.act(async () => { await language.changeLanguage('zh-CN') })
  }
})
