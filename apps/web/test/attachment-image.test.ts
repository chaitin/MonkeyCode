/**
 * [INPUT]: 依赖真实图片组件、可见性 DOM、宿主、同步缓存未命中与异步读取替身。
 * [OUTPUT]: 验证按需读取、缩放保存和迟到结果隔离，远程设备路径不提供本机文件夹入口。
 * [POS]: 图片交互回归；执行设备文件不暴露控制端文件夹定位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

test('a changed file identity reloads a chip and ignores the previous device response', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const replies: ((value: { kind: 'image'; url: string }) => void)[] = []
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: ({ children }: { children: React.ReactNode }) => children },
    '@/shared/ui/ZoomViewer': { ZoomViewer: ({ actions, children }: { actions: React.ReactNode; children: React.ReactNode }) => React.createElement('div', null, actions, children) },
    '@/services/host': { host: {} },
    '@/shared/notify-error': { notifyError: () => {} },
    './preview': { cachedImagePreview: () => undefined, loadImagePreview: () => new Promise(resolve => replies.push(resolve)) },
  })
  const { AttachmentImage } = loader.load(loader.source('entities/image-preview/AttachmentImage.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 's', path: 'photo.png' }
  const render = (machineId: string) => React.act(async () => root.render(React.createElement(AttachmentImage, { variant: 'chip', name: 'photo.png', source: { kind: 'workspace', sessionId: 's', path: 'file:///C:/work/photo.png', fileRef: { ...fileRef, machineId } } })))
  const click = () => React.act(async () => { container.querySelector<HTMLButtonElement>('.attachment-image')!.click() })
  await render(fileRef.machineId)
  await click()
  await render('dddddddd-dddd-dddd-dddd-dddddddddddd')
  await click()
  assert.equal(replies.length, 2)
  await React.act(async () => replies[1]({ kind: 'image', url: 'data:image/png;base64,bmV3' }))
  assert.equal(container.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,bmV3')
  assert.equal(container.querySelector('[aria-label="image.reveal"]'), null)
  await React.act(async () => replies[0]({ kind: 'image', url: 'data:image/png;base64,b2xk' }))
  assert.equal(container.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,bmV3')
})

// 图片附件的两种形态在真实 Dialog 里：缩略图进入视口才读取、点击放大；chip 点击时才读取并直接放大；读不到只提示。
test('thumbnails load once revealed and open the viewer; chips read on click and open it, or report why they cannot', { timeout: UI_TEST_TIMEOUT }, async t => {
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
  const saves: [string, string][] = []
  const revealed: string[] = []
  let relay = false
  const toasts: string[] = []
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string | string[]) => (Array.isArray(key) ? key[0] : key) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    '@/services/host': { windowTarget: () => relay ? { transport: 'relay' } : null, host: { saveImage: async (dataUrl: string, name: string) => { saves.push([dataUrl, name]); return { saved: true, path: '/Users/me/Downloads/' + name } }, revealInFolder: async (path: string) => { revealed.push(path) } } },
    sonner: { toast: { success: (message: string) => toasts.push(message) } },
    './preview': {
      cachedImagePreview: () => undefined,
      loadImagePreview: async (source: { kind: string; uri?: string; path?: string }) => {
        loads.push(source)
        return (source.uri ?? source.path ?? '').endsWith('bad.png') ? { kind: 'unavailable', reason: 'too_large' } : { kind: 'image', url: 'data:image/png;base64,AAA' }
      },
    },
  })
  const { AttachmentImage, absoluteImagePath } = loader.load(loader.source('entities/image-preview/AttachmentImage.tsx'))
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
  assert.equal(absoluteImagePath({ kind: 'workspace', sessionId: 's', path: 'file://server/share/cover%201.png' }), '//server/share/cover 1.png')
  // 与开发模式一致：StrictMode 下 effect 会挂载、卸载、再挂载
  await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement('div', null,
    React.createElement(AttachmentImage, { variant: 'thumb', source: { kind: 'workspace', sessionId: 's', path: '.monkeyai/uploads/a/1-shot.png' }, name: 'shot.png' }),
    React.createElement(AttachmentImage, { variant: 'chip', source: { kind: 'host', uri: 'file:///tmp/pasted.png' }, name: 'pasted.png' }, React.createElement('span', null, 'pasted.png')),
    React.createElement(AttachmentImage, { variant: 'chip', source: { kind: 'host', uri: 'file:///tmp/bad.png' }, name: 'bad.png' }),
    React.createElement(AttachmentImage, { variant: 'inline', deferred: true, source: { kind: 'remote', url: 'https://example.com/remote.png' }, name: 'remote.png' }),
    React.createElement(AttachmentImage, { variant: 'thumb', source: { kind: 'workspace', sessionId: 's', path: 'file:///Users/me/work/.monkeyai/uploads/a/2-sent%20photo.png' }, name: 'sent photo.png' }),
  ))))
  const thumb = () => container.querySelector<HTMLButtonElement>('.attachment-image[data-variant="thumb"]')!
  const sentThumb = () => [...container.querySelectorAll<HTMLButtonElement>('.attachment-image[data-variant="thumb"]')].at(-1)!
  const chip = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('.attachment-image[data-variant="chip"]')].find(node => node.getAttribute('aria-label')?.endsWith(name))!
  const dialog = () => document.querySelector('[role="dialog"]')
  const click = async (node: Element) => { await React.act(async () => { (node as HTMLElement).click() }); await dom.settle() }

  assert.equal(loads.length, 0, 'nothing is read before the thumbnail is revealed or a chip is clicked')
  assert.equal(thumb().disabled, true)
  await dom.reveal()
  await dom.settle()
  assert.deepEqual(loads, [{ kind: 'workspace', sessionId: 's', path: '.monkeyai/uploads/a/1-shot.png' }, { kind: 'workspace', sessionId: 's', path: 'file:///Users/me/work/.monkeyai/uploads/a/2-sent%20photo.png' }], 'both revealed thumbnails are read')
  assert.equal(thumb().disabled, false)
  assert.equal(thumb().querySelector('img')?.getAttribute('alt'), 'shot.png')
  await click(thumb())
  assert.ok(dialog(), 'clicking the thumbnail opens the viewer')
  assert.equal(dialog()!.querySelector('.zoom-viewer-content img')?.getAttribute('alt'), 'shot.png')
  // 工具栏：保存经宿主写文件；相对路径的工作区图片没有“在文件夹中显示”
  await click(dialog()!.querySelector('[aria-label="image.save"]')!)
  assert.deepEqual(saves, [['data:image/png;base64,AAA', 'shot.png']])
  assert.deepEqual(toasts, ['image.saved'])
  assert.equal(dialog()!.querySelector('[aria-label="image.reveal"]'), null)
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)
  assert.equal(dialog(), null)

  await click(chip('pasted.png'))
  assert.equal(loads.length, 3, 'a chip reads its image only when clicked')
  assert.ok(dialog(), 'and opens the viewer right away')
  assert.equal(dialog()!.querySelector('.zoom-viewer-content img')?.getAttribute('alt'), 'pasted.png')
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)
  await click(chip('pasted.png'))
  assert.equal(loads.length, 3, 'a second click reuses what was read')
  assert.ok(dialog())
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)

  await click(chip('bad.png'))
  assert.equal(dialog(), null, 'an unreadable image opens nothing')
  assert.equal(errors.length, 1)
  assert.match(String((errors[0] as Error).message), /bad\.png · image\.too_large/)

  // 远程图片：占位可点，点击才抓取并内嵌显示，再点才放大
  const remote = () => container.querySelector<HTMLButtonElement>('.attachment-image[data-variant="inline"]')!
  await dom.reveal()
  await dom.settle()
  assert.equal(remote().dataset.state, 'pending')
  assert.equal(remote().disabled, false)
  assert.ok(remote().textContent?.includes('image.load'))
  assert.equal(loads.length, 4, 'revealing a deferred image does not fetch it')
  await click(remote())
  assert.deepEqual(loads.at(-1), { kind: 'remote', url: 'https://example.com/remote.png' })
  assert.equal(remote().querySelector('img')?.getAttribute('alt'), 'remote.png', 'the fetched image shows inline')
  assert.equal(dialog(), null, 'loading does not open the viewer')
  await click(remote())
  assert.ok(dialog(), 'the next click does')
  assert.equal(dialog()!.querySelector('[aria-label="image.reveal"]'), null, 'remote images have no folder to show')
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)

  // 消息里的附件是 file: URI，能在文件夹中显示
  assert.equal(sentThumb().disabled, false)
  await click(sentThumb())
  await click(dialog()!.querySelector('[aria-label="image.reveal"]')!)
  assert.deepEqual(revealed, ['/Users/me/work/.monkeyai/uploads/a/2-sent photo.png'])
  await click(dialog()!.querySelector('[aria-label="diagram.close"]')!)
  relay = true
  await click(sentThumb())
  assert.ok(dialog())
  assert.ok(!dialog()!.querySelector('[aria-label="image.reveal"]'), '远程会话里的 file URI 不能用于本机定位')
})
