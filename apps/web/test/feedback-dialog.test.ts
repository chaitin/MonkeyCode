/**
 * [INPUT]: 依赖真实反馈组件、草稿仓库与隔离的截图和提交宿主。
 * [OUTPUT]: 验证窗口截图、草稿恢复、码点边界、十语附件提示与异步反馈回执的语言。
 * [POS]: 反馈交互回归；联系二维码不能被当作反馈截图提交。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation, initTestI18n } from './helpers/load-source.ts'
import { FEEDBACK_CONTENT_MAX, FEEDBACK_RATING_MAX, type FeedbackResult, type FeedbackSubmitRequest } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '../../../packages/protocol/src/desktop-locale.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

// 反馈弹窗的三条约定：草稿里没有截图时打开前先自动截取当前页面、关掉再打开草稿还在且不再截图、缩略图能点开放大。

const until = async (check: () => boolean, label: string) => {
  for (let i = 0; i < 50 && !check(); i++) await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  assert.ok(check(), label)
}

async function fixture(t: TestContext, options: { realLanguage?: boolean; submit?: () => Promise<FeedbackResult> } = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  // 组件里 new File 与 FileReader 都要落在 jsdom 这一边，不然 FileReader 认不出 Node 的 File
  const previous = { File: globalThis.File, FileReader: (globalThis as { FileReader?: unknown }).FileReader }
  Object.assign(globalThis, { File: window.File, FileReader: window.FileReader })
  const capture = { count: 0, shot: new Uint8Array([137, 80, 78, 71]) }
  const submitted: FeedbackSubmitRequest[] = []
  const successes: string[] = []
  const externalUrls: string[] = []
  const pass = ({ children }: any) => React.createElement('div', null, children)
  // 截图那一刻侧栏的名字和邮箱要打着码，抓完就放开
  const holdsAtCapture: number[] = []
  let readHolds = () => -1
  const loader = createSourceLoader({
    'react-i18next': options.realLanguage ? createRequire(import.meta.url)('react-i18next') : fakeTranslation(),
    sonner: { toast: { success(title: string) { successes.push(title) } } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/lib/utils': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
    '@monkeyai/ui/components/button': { Button: ({ children, variant, size, ...props }: any) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/label': { Label: ({ children, ...props }: any) => React.createElement('label', props, children) },
    '@monkeyai/ui/components/textarea': { Textarea: (props: any) => React.createElement('textarea', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@monkeyai/ui/components/dialog': {
      Dialog: ({ open, children }: any) => open ? React.createElement('div', { 'data-dialog': 'open' }, children) : null,
      DialogContent: ({ children, closeLabel, showCloseButton, ...props }: any) => React.createElement('div', props, children),
      DialogHeader: pass, DialogFooter: pass,
      DialogTitle: ({ children }: any) => React.createElement('h2', null, children),
      DialogDescription: ({ children }: any) => React.createElement('p', null, children),
    },
    '@monkeyai/ui/components/select': {
      Select: ({ value, items, onValueChange, disabled }: any) => React.createElement('select', { value, disabled, onChange: (event: any) => onValueChange(event.target.value) }, items.map((item: any) => React.createElement('option', { key: item.value, value: item.value }, item.label))),
      SelectTrigger: () => null, SelectContent: () => null, SelectItem: () => null, SelectValue: () => null,
    },
    '@/shared/ui/ZoomViewer': { ZoomViewer: ({ title, children }: any) => React.createElement('div', { 'data-zoom': title }, children) },
    '@/services/host': { host: { kind: 'electron', captureWindow: async () => { capture.count++; holdsAtCapture.push(readHolds()); return { mimeType: 'image/png', data: capture.shot } }, openExternal: async (url: string) => { externalUrls.push(url) } } },
    '@/services/feedback': { submitFeedback: async (input: FeedbackSubmitRequest) => { submitted.push(input); return options.submit ? options.submit() : { data: { id: 'f1', created_at: 'now', attachments: [], created: true }, error: null } } },
    '@/entities/branding/oem': { oemBrand: () => ({ id: 'default' }) },
  })
  const { useFeedbackDialog } = loader.load(loader.source('features/feedback/dialog-store.ts'))
  const { useIdentityMask } = loader.load(loader.source('entities/account/identity.ts'))
  readHolds = () => useIdentityMask.getState().holds
  const { FeedbackDialog } = loader.load(loader.source('features/feedback/FeedbackDialog.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    Object.assign(globalThis, previous)
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(FeedbackDialog)))
  return { container, capture, submitted, successes, holdsAtCapture, externalUrls, useFeedbackDialog, useIdentityMask }
}

test('opening captures the page first, closing keeps the draft, reopening with a shot does not capture again, and thumbnails open the viewer', { timeout: UI_TEST_TIMEOUT }, async t => {
  const { container, capture, submitted, holdsAtCapture, externalUrls, useFeedbackDialog, useIdentityMask } = await fixture(t)
  assert.equal(container.querySelector('[data-dialog]'), null, 'nothing shows before an entry asks for it')

  // 侧栏点了"反馈"：先抓屏，再弹出，截图已经挂在草稿上
  await React.act(async () => useFeedbackDialog.getState().show('bug'))
  await until(() => container.querySelector('[data-dialog]') !== null, 'the dialog opens after the capture')
  assert.equal(capture.count, 1)
  assert.deepEqual(holdsAtCapture, [1], 'the identity mask is held while the page is captured')
  assert.equal(useIdentityMask.getState().holds, 0, 'and released once the capture is attached')
  await until(() => container.querySelectorAll('form img').length === 1, 'the capture is attached as a thumbnail')
  assert.equal(container.querySelector('form img')?.getAttribute('alt'), 'screenshot-1.png')
  assert.match(container.querySelector('form img')?.getAttribute('src') ?? '', /^data:image\/png;base64,/)

  // 联系入口在表单外，打开咨询不会提交或清空反馈，也不会把二维码加入附件。
  const consult = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('support.consultAction'))!
  assert.equal(consult.closest('form'), null)
  await React.act(async () => consult.click())
  assert.deepEqual(externalUrls, ['https://baizhi.cloud/consult?utm_source=monkeyai-desktop&utm_medium=app&utm_content=feedback'])
  assert.equal(submitted.length, 0)
  assert.equal(useFeedbackDialog.getState().draft.images.length, 1)

  // 输入正文，关闭，再打开：正文和截图都还在，草稿里已经有截图就不会再截（页面水印会变，靠字节去重拦不住）
  const textarea = container.querySelector('textarea')!
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
  await React.act(async () => {
    setValue.call(textarea, '画布拖图片会卡住')
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(useFeedbackDialog.getState().draft.content, '画布拖图片会卡住')
  // 弹窗每次打开都是新元素，按钮要现查
  const closeDialog = () => React.act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'feedback.close')!.click())
  await closeDialog()
  assert.equal(container.querySelector('[data-dialog]'), null)
  capture.shot = new Uint8Array([137, 80, 78, 71, 1])
  await React.act(async () => useFeedbackDialog.getState().show())
  await until(() => container.querySelector('[data-dialog]') !== null, 'the dialog reopens')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 150)) })
  assert.equal(capture.count, 1, 'a draft that already has a screenshot is resumed, not re-captured')
  assert.equal(container.querySelectorAll('form img').length, 1)
  assert.equal(container.querySelector('textarea')?.value, '画布拖图片会卡住')

  // 删掉截图再打开：没有截图了，重新截当前页面；缩略图点开放大
  const remove = container.querySelector('button[aria-label="feedback.images.remove name=screenshot-1.png"]') as HTMLButtonElement
  await React.act(async () => remove.click())
  assert.equal(container.querySelectorAll('form img').length, 0)
  await closeDialog()
  await React.act(async () => useFeedbackDialog.getState().show())
  await until(() => container.querySelectorAll('form img').length === 1, 'an empty screenshot list is filled again on open')
  assert.equal(capture.count, 2)
  const thumb = container.querySelector('button[aria-label="feedback.images.view name=screenshot-1.png"]') as HTMLButtonElement
  await React.act(async () => thumb.click())
  assert.equal(container.querySelector('[data-zoom]')?.getAttribute('data-zoom'), 'screenshot-1.png')

  // 提交：正文、截图和幂等键一起走，成功后草稿清空、弹窗关闭
  const submit = [...container.querySelectorAll('button')].find(button => button.textContent === 'feedback.submit')!
  await React.act(async () => submit.click())
  await until(() => submitted.length === 1, 'submitted once')
  const input = submitted[0] as { category: string; content: string; images: string[]; idempotencyKey: string }
  assert.equal(input.category, 'bug')
  assert.equal(input.content, '画布拖图片会卡住')
  assert.equal(input.images.length, 1)
  assert.match(input.images[0]!, /^data:image\/png;base64,/)
  assert.match(input.idempotencyKey, /^[A-Za-z0-9_-]{1,128}$/)
  await until(() => container.querySelector('[data-dialog]') === null, 'closed after sending')
  assert.deepEqual([useFeedbackDialog.getState().draft.content, useFeedbackDialog.getState().draft.images.length], ['', 0])

  await React.act(async () => useFeedbackDialog.getState().reveal())
  const send = container.querySelector<HTMLButtonElement>('form button[type=submit]')!
  await React.act(async () => container.querySelector<HTMLButtonElement>('[role=radio]')!.click())
  assert.equal(send.disabled, false)
  await React.act(async () => send.click())
  assert.equal(document.activeElement?.id, 'feedback-content')
  assert.equal(container.querySelector('#feedback-content-error')?.textContent, 'feedback.contentRequired')
  assert.equal(submitted.length, 1)
  await React.act(async () => useFeedbackDialog.getState().addImages([{ name: 'shot.png', type: 'image/png', dataUrl: input.images[0], size: 5 }]))
  assert.equal(container.querySelector('#feedback-content-error'), null)
  await React.act(async () => send.click())
  assert.equal(submitted.length, 2)
  assert.equal((submitted[1] as { content?: string }).content, undefined)
})

test('十语反馈按 Unicode 码点校验，换语保留超限原文和附件，回执使用到达时的语言', async t => {
  const i18n = await initTestI18n(...DESKTOP_LOCALES.map(l => l.value))
  let finish!: (result: FeedbackResult) => void
  const f = await fixture(t, { realLanguage: true, submit: () => new Promise(resolve => { finish = resolve }) })
  await React.act(async () => f.useFeedbackDialog.getState().show())
  await until(() => f.container.querySelector('form img') !== null, '已截取测试窗口')
  const text = f.container.querySelector('textarea')!
  const send = f.container.querySelector<HTMLButtonElement>('button[type=submit]')!
  const write = (value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(text, value)
    text.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(text.hasAttribute('maxlength'), false, 'UTF-16 的原生限制会截断补充平面字符')
  const limit = '𠮷'.repeat(FEEDBACK_CONTENT_MAX - 1) + '📷'
  const thirdStar = f.container.querySelectorAll<HTMLButtonElement>('[role=radio]')[2]!
  await React.act(async () => thirdStar.click())
  await write(limit + 'ا')
  await React.act(async () => send.click())
  for (const { value } of DESKTOP_LOCALES) {
    await React.act(async () => { await i18n.changeLanguage(value) })
    assert.equal(text.value, limit + 'ا')
    const label = thirdStar.getAttribute('aria-label')!
    assert.ok(label.includes((3).toLocaleString(value)) && label.includes(FEEDBACK_RATING_MAX.toLocaleString(value)), value)
    assert.equal(thirdStar.getAttribute('aria-checked'), 'true')
    assert.equal(thirdStar.title, i18n.t('feedback.ratingClear'))
    assert.equal(f.container.querySelector('#feedback-content-error')?.textContent, i18n.t('feedback.contentTooLong', { limit: FEEDBACK_CONTENT_MAX }))
    assert.ok(f.container.querySelector('form')?.textContent?.includes(i18n.t('feedback.images.captureHint')), value)
    assert.equal(f.submitted.length, 0)
  }
  await write(limit)
  assert.equal(f.container.querySelector('#feedback-content-error'), null)
  await React.act(async () => send.click())
  assert.equal(f.submitted[0]?.content, limit)
  assert.equal(f.submitted[0]?.images?.length, 1)
  assert.equal(f.submitted[0]?.rating, 3)
  await React.act(async () => { await i18n.changeLanguage('fr-FR'); finish({ error: 'invalid_response', data: null }) })
  assert.equal(f.container.querySelector('p[role=alert]')?.textContent, i18n.t('feedback.issues.invalid_response'))
  await React.act(async () => send.click())
  assert.deepEqual(f.submitted[0], f.submitted[1])
  await React.act(async () => { await i18n.changeLanguage('de-DE'); finish({ error: null, data: { id: 'f1', created_at: 'now', created: false, attachments: [] } }) })
  assert.deepEqual(f.successes, ['Feedback gesendet'])
  assert.equal(f.capture.count, 1)
})
