/**
 * [INPUT]: 使用桌面十语词表、真实素材侧栏和可延迟返回的工作区目录。
 * [OUTPUT]: 验证切换语言保留搜索、焦点、目录和文件原始路径；旧目录无法冒充新目录。
 * [POS]: 素材查找与放入画布的交互回归，目录和缩略图读取次数可观察。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import * as React from 'react'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { WORKSPACE_IMAGE_DRAG_TYPE } from '../src/shared/workspace-image-drag.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

test('素材侧栏切换十语后仍可按原始路径拖放和导入混排文件名', async t => {
  const locale = await initTestI18n(...DESKTOP_LOCALES.map(option => option.value))
  const dom = createMarkdownDom()
  const folder = '参考-صور'
  const filename = 'Cafe\u0301-京都.png'
  const path = folder + '/' + filename
  let openFolder!: () => void
  const folderReady = new Promise<void>(resolve => { openFolder = resolve })
  const directories: string[] = [], previews: string[] = [], placed: string[][] = []
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ async request(_method: string, params: { path: string }) {
      directories.push(params.path)
      if (!params.path) return { entries: [{ kind: 'directory', name: folder, path: folder }, { kind: 'file', name: 'root.png', path: 'root.png' }] }
      await folderReady
      return { entries: [{ kind: 'file', name: filename, path }] }
    } }) },
    '@/entities/image-preview/preview': { async loadImagePreview(item: { path: string }) { previews.push(item.path); return { kind: 'unavailable' } } },
  })
  const { CanvasAssetSidebar } = loader.load(loader.source('features/design-canvas/CanvasAssetSidebar.tsx')) as typeof import('../src/features/design-canvas/CanvasAssetSidebar.tsx')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(CanvasAssetSidebar, {
    sessionId: 'project', mode: 'workspace', layers: [], refreshKey: 0,
    onPlace: (filePath, name) => placed.push([filePath, name]),
    onModeChange() {}, onFocus() {}, onReorder() {}, onMove() {}, onUpload() {}, onClose() {},
  })))
  const fileButton = () => container.querySelector<HTMLButtonElement>('li button[draggable=true]')
  assert.equal(fileButton()?.textContent, 'root.png')
  const open = container.querySelector<HTMLButtonElement>('li button[draggable=false]')!
  await React.act(async () => open.click())
  assert.equal(fileButton(), null)
  await React.act(async () => { openFolder(); await folderReady })
  const input = container.querySelector<HTMLInputElement>('.design-canvas-asset-search input')!
  input.focus()
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'CAFÉ')
  await React.act(async () => input.dispatchEvent(new window.Event('input', { bubbles: true })))
  const imageButton = fileButton()!
  for (const option of DESKTOP_LOCALES) {
    await React.act(async () => { await locale.changeLanguage(option.value) })
    assert.equal(document.activeElement, input)
    assert.equal(input.value, 'CAFÉ')
    assert.equal(input.placeholder, locale.t('mediaTimeline.assets.searchImages'))
    assert.equal(container.querySelector('aside')?.getAttribute('aria-label'), locale.t('canvasAssets.workspace.title'))
    assert.equal(fileButton(), imageButton)
    assert.equal(imageButton.title, locale.t('canvasAssets.workspace.place', { name: filename }))
    assert.equal(imageButton.textContent, filename)
  }
  const transfers = new Map<string, string>()
  const drag = new window.Event('dragstart', { bubbles: true })
  Object.defineProperty(drag, 'dataTransfer', { value: { setData: (type: string, value: string) => transfers.set(type, value) } })
  imageButton.dispatchEvent(drag)
  assert.deepEqual(JSON.parse(transfers.get(WORKSPACE_IMAGE_DRAG_TYPE)!), { sessionId: 'project', name: filename, path })
  await React.act(async () => imageButton.click())
  assert.deepEqual(placed, [[path, filename]])
  assert.deepEqual(directories, ['', folder])
  assert.deepEqual(previews, ['root.png', path])
})
