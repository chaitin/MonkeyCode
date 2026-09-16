import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

// 图片附件的两种形态在真实 Dialog 里：缩略图进入视口才读取、点击放大；chip 点击时才读取并直接放大；读不到只提示。
test('thumbnails load once revealed and open the viewer; chips read on click and open it, or report why they cannot', { timeout: 15000 }, async t => {
  const dom = createMarkdownDom()
  class ResizeObserver { observe() {} unobserve() {} disconnect() {} }
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: ResizeObserver })
  Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: ResizeObserver })
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 900 })
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
  const { createRoot } = await import('react-dom/client')
  const loads: unknown[] = []
  const errors: unknown[] = []
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string | string[]) => (Array.isArray(key) ? key[0] : key) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    './preview': {
      loadImagePreview: async (source: { kind: string; uri?: string; path?: string }) => {
        loads.push(source)
        return (source.uri ?? source.path ?? '').endsWith('bad.png') ? { kind: 'unavailable', reason: 'too_large' } : { kind: 'image', url: 'data:image/png;base64,AAA' }
      },
    },
  })
  const { AttachmentImage } = loader.load(loader.source('entities/image-preview/AttachmentImage.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    if (previousObserver) Object.defineProperty(globalThis, 'ResizeObserver', previousObserver)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  // 与开发模式一致：StrictMode 下 effect 会挂载、卸载、再挂载
  await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement('div', null,
    React.createElement(AttachmentImage, { variant: 'thumb', source: { kind: 'workspace', sessionId: 's', path: '.monkeyai/uploads/a/1-shot.png' }, name: 'shot.png' }),
    React.createElement(AttachmentImage, { variant: 'chip', source: { kind: 'host', uri: 'file:///tmp/pasted.png' }, name: 'pasted.png' }, React.createElement('span', null, 'pasted.png')),
    React.createElement(AttachmentImage, { variant: 'chip', source: { kind: 'host', uri: 'file:///tmp/bad.png' }, name: 'bad.png' }),
  ))))
  const thumb = () => container.querySelector<HTMLButtonElement>('.attachment-image[data-variant="thumb"]')!
  const chip = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('.attachment-image[data-variant="chip"]')].find(node => node.getAttribute('aria-label')?.endsWith(name))!
  const dialog = () => document.querySelector('[role="dialog"]')
  const click = async (node: Element) => { await React.act(async () => { (node as HTMLElement).click() }); await dom.settle() }

  assert.equal(loads.length, 0, 'nothing is read before the thumbnail is revealed or a chip is clicked')
  assert.equal(thumb().disabled, true)
  await dom.reveal()
  await dom.settle()
  assert.deepEqual(loads, [{ kind: 'workspace', sessionId: 's', path: '.monkeyai/uploads/a/1-shot.png' }])
  assert.equal(thumb().disabled, false)
  assert.equal(thumb().querySelector('img')?.getAttribute('alt'), 'shot.png')
  await click(thumb())
  assert.ok(dialog(), 'clicking the thumbnail opens the viewer')
  assert.equal(dialog()!.querySelector('.zoom-viewer-content img')?.getAttribute('alt'), 'shot.png')
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)
  assert.equal(dialog(), null)

  await click(chip('pasted.png'))
  assert.equal(loads.length, 2, 'a chip reads its image only when clicked')
  assert.ok(dialog(), 'and opens the viewer right away')
  assert.equal(dialog()!.querySelector('.zoom-viewer-content img')?.getAttribute('alt'), 'pasted.png')
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)
  await click(chip('pasted.png'))
  assert.equal(loads.length, 2, 'a second click reuses what was read')
  assert.ok(dialog())
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)

  await click(chip('bad.png'))
  assert.equal(dialog(), null, 'an unreadable image opens nothing')
  assert.equal(errors.length, 1)
  assert.match(String((errors[0] as Error).message), /bad\.png · image\.too_large/)
})
