/**
 * [INPUT]: 真实图片缓存与组件、隔离 DOM 和可控宿主读取。
 * [OUTPUT]: 验证同步缓存的完成时机、设备/账号隔离、容量和重置边界，以及缩略图重挂不闪回占位。
 * [POS]: node --test apps/web/test/image-preview-cache.test.ts。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('completed previews are available synchronously within the same device scope and bounded cache', async () => {
  let scope = 'account-a'
  let resolvePreview!: (value: unknown) => void
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({}) },
    '@/services/host': { host: { previewAttachment: () => new Promise(resolve => { resolvePreview = resolve }) } },
    '@/services/acp/files': { clientFiles: { scopeKey: () => scope, preview: async () => ({ kind: 'image', imageUrl: 'data:image/png;base64,AAA' }) } },
  })
  const { cachedImagePreview, loadImagePreview, resetImagePreviews } = loader.load(loader.source('entities/image-preview/preview.ts'))
  const source = { kind: 'host', uri: 'file:///tmp/sample.png' }
  assert.equal(cachedImagePreview(source), undefined)
  const pending = loadImagePreview(source)
  assert.equal(cachedImagePreview(source), undefined, '未完成的请求不能冒充可显示的图片')
  resolvePreview({ kind: 'image', dataUrl: 'data:image/png;base64,AAA' })
  const preview = await pending
  assert.equal(cachedImagePreview(source), preview)
  scope = 'account-b'
  assert.equal(cachedImagePreview(source), undefined, '账号或目标改变后不能显示上一范围的图片')
  scope = 'account-a'
  const fileRef = { serverId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', machineId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', sessionId: 's', path: 'photo.png' }
  const workspace = { kind: 'workspace', sessionId: 's', path: 'photo.png', fileRef }
  await loadImagePreview(workspace)
  assert.ok(cachedImagePreview(workspace))
  assert.equal(cachedImagePreview({ ...workspace, fileRef: { ...fileRef, machineId: 'dddddddd-dddd-dddd-dddd-dddddddddddd' } }), undefined)
  for (let index = 0; index < 48; index++) await loadImagePreview({ kind: 'workspace', sessionId: 's', path: index + '.png' })
  assert.equal(cachedImagePreview(source), undefined, '同步结果和异步缓存一起淘汰')
  const newest = { kind: 'workspace', sessionId: 's', path: '47.png' }
  assert.ok(cachedImagePreview(newest))
  resetImagePreviews()
  assert.equal(cachedImagePreview(newest), undefined)
})

test('a late failure after reset cannot evict the replacement request or restore an old preview', async () => {
  const replies: { resolve(value: unknown): void; reject(error: Error): void }[] = []
  const loader = createSourceLoader({
    '@/services/host': { host: { previewAttachment: () => new Promise((resolve, reject) => replies.push({ resolve, reject })) } },
    '@/services/acp/files': { clientFiles: { scopeKey: () => '' } },
  })
  const { cachedImagePreview, loadImagePreview, resetImagePreviews } = loader.load(loader.source('entities/image-preview/preview.ts'))
  const source = { kind: 'host', uri: 'file:///tmp/sample.png' }
  const old = loadImagePreview(source)
  const rejected = assert.rejects(old, /offline/)
  resetImagePreviews()
  const replacement = loadImagePreview(source)
  replies[0].reject(new Error('offline'))
  await rejected
  assert.equal(loadImagePreview(source), replacement, '旧请求的失败不能删除同来源的新请求')
  replies[1].resolve({ kind: 'image', dataUrl: 'data:image/png;base64,bmV3' })
  assert.equal(cachedImagePreview(source), undefined)
  await replacement
  assert.equal(cachedImagePreview(source).url, 'data:image/png;base64,bmV3')
  const late = loadImagePreview({ kind: 'host', uri: 'file:///tmp/late.png' })
  resetImagePreviews()
  replies[2].resolve({ kind: 'image', dataUrl: 'data:image/png;base64,b2xk' })
  await late
  assert.equal(cachedImagePreview({ kind: 'host', uri: 'file:///tmp/late.png' }), undefined)
})

test('remounted thumbnails display the completed preview before visibility callbacks without fetching again', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let reads = 0
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/dialog': { Dialog: () => null },
    '@/services/host': { host: { previewAttachment: async () => { reads++; return { kind: 'image', dataUrl: 'data:image/png;base64,AAA' } } } },
    '@/services/acp/files': { clientFiles: { scopeKey: () => '' } },
  })
  const { AttachmentImage } = loader.load(loader.source('entities/image-preview/AttachmentImage.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const source = { kind: 'host', uri: 'file:///tmp/sample.png' }
  const render = (key: string, extra = {}) => React.act(async () => root.render(React.createElement(AttachmentImage, { key, name: 'sample.png', source, ...extra })))
  await render('draft')
  assert.equal(reads, 0, '首次挂载仍然按可见性读取')
  await dom.reveal()
  assert.equal(reads, 1)
  await render('creation')
  assert.equal(container.querySelector('.attachment-image')?.getAttribute('data-state'), 'ready')
  assert.equal(container.querySelector('.attachment-image-fallback'), null)
  assert.equal(container.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,AAA')
  assert.equal(reads, 1)
  await render('deferred', { deferred: true })
  assert.equal(container.querySelector('img'), null, '延后读取仍然需要主动点击')
  await render('chip', { variant: 'chip' })
  assert.equal(container.querySelector('img'), null, '文件名入口不自动变成缩略图')
})
