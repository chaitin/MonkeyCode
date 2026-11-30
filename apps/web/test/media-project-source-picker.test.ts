/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证素材选择、导入和轨道锁约束。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const calls: Array<{ tool: string; args: Record<string, unknown> }> = []
let failingPath = ''
const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
  '@hugeicons/react': { HugeiconsIcon: () => null },
  '@hugeicons/core-free-icons': {},
  '@/services/acp': { connect: async () => ({ request: async (method: string, args: Record<string, unknown>) => {
    if (method.endsWith('/link')) return { url: 'https://media.example/music.wav' }
    if (args.path === 'media') return { path: 'media', entries: [
      { name: 'frame.PNG', path: 'media/frame.PNG', kind: 'file' },
      { name: 'broken.png', path: 'media/broken.png', kind: 'file' },
      { name: 'music.wav', path: 'media/music.wav', kind: 'file' },
      { name: 'clip.mp4', path: 'media/clip.mp4', kind: 'file' },
      { name: 'notes.txt', path: 'media/notes.txt', kind: 'file' },
      { name: 'link.png', path: 'media/link.png', kind: 'symlink' },
    ], nextOffset: null }
    return { path: '', entries: [{ name: 'media', path: 'media', kind: 'directory' }], nextOffset: null }
  } }) },
  '@/services/design': { designCall: async (tool: string, args: Record<string, unknown>) => { calls.push({ tool, args }); if (args.sourcePath && args.sourcePath === failingPath) throw new Error('素材不可读'); return { source: `assets/${args.kind}/imported` } } },
})
const { projectFileKind, readProjectFileDuration } = loader.load(loader.source('features/design-canvas/media-project-files.ts')) as {
  projectFileKind(name: string): string | undefined
  readProjectFileDuration(url: string, kind: 'video' | 'audio', signal: AbortSignal): Promise<number>
}
const { MediaProjectSourcePicker } = loader.load(loader.source('features/design-canvas/MediaProjectSourcePicker.tsx')) as { MediaProjectSourcePicker(props: Record<string, unknown>): React.ReactNode }
const { MediaProjectMediaDialog } = loader.load(loader.source('features/design-canvas/MediaProjectMediaDialog.tsx')) as { MediaProjectMediaDialog(props: Record<string, unknown>): React.ReactNode }

test('reusing an imported video from the library keeps subtitle and attached audio snapshots', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const subtitles = [{ id: 's', text: '对白', x: .5, y: .12, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', startMs: 500 }]
  const audioTracks = [{ id: 'music', source: 'assets/audio/music.wav', startMs: 0, sourceStartMs: 0, sourceEndMs: 5_000, sourceDurationMs: 5_000, volume: .6, muted: true }]
  const clip = { id: 'c', kind: 'video', source: 'assets/videos/a.mp4', title: '字幕视频', startMs: 0, durationMs: 2_000, sourceStartMs: 1_000, sourceEndMs: 3_000, subtitles, audioTracks }
  const added: Array<{ subtitles: unknown; audioTracks: unknown }> = []
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: 'd', node: { id: 'p', projectKind: 'video', tracks: [{ id: 'v', kind: 'video', clips: [clip] }] }, sources: [], onAdd: (source: { subtitles: unknown; audioTracks: unknown }) => added.push(source) })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 字幕视频 到时间线"]')!.click())
  assert.deepEqual(added[0]!.subtitles, subtitles)
  assert.notEqual(added[0]!.subtitles, subtitles)
  assert.deepEqual(added[0]!.audioTracks, audioTracks)
  assert.notEqual(added[0]!.audioTracks, audioTracks)
})

test('locking the project disables media import and adding clips and closes its open dialog', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  let adds = 0
  const node = { id: 'p', projectKind: 'video', tracks: [{ id: 'v', kind: 'video', clips: [{ id: 'c', kind: 'image', source: 'one.png', title: '图片', startMs: 0, durationMs: 3_000 }] }] }
  const props = { sessionId: 's', designPath: 'd', sources: [], onAdd() { adds++ } }
  const render = async (locked: boolean) => React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { ...props, node: { ...node, locked } })))
  await render(false)
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  assert.ok(container.querySelector('[role="dialog"]'))
  await render(true)
  assert.equal(container.querySelector('[role="dialog"]'), null)
  const add = container.querySelector<HTMLButtonElement>('[aria-label="添加 图片 到时间线"]')!
  assert.equal(add.disabled, true)
  assert.equal(container.querySelector<HTMLButtonElement>('.media-project-add-media')!.disabled, true)
  assert.equal(container.querySelector<HTMLElement>('.media-project-source-card')!.draggable, false)
  await React.act(async () => add.click())
  const drop = new window.Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [] } })
  await React.act(async () => container.querySelector('.media-project-source-browser')!.dispatchEvent(drop))
  assert.equal(container.querySelector('[role="dialog"]'), null)
  assert.equal(adds, 0)
  assert.equal(calls.length, 0)
  await render(false)
  assert.equal(container.querySelector('[role="dialog"]'), null, '解锁不自动重新打开旧弹窗')
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="添加 图片 到时间线"]')!.disabled, false)
})

test('image panel includes bitmap and SVG clips while excluding video and audio', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const added: any[] = []
  const sources = [
    { id: 'svg', kind: 'image', source: 'assets/images/logo.svg', title: 'logo.svg', durationMs: 3000 },
    { id: 'png', kind: 'image', source: 'assets/images/photo.png', title: '照片.png', durationMs: 3000 },
  ]
  const tracks = [{ id: 'track', kind: 'video', clips: [
    { id: 'clip-svg', kind: 'image', source: 'assets/images/logo.svg', title: 'logo.svg', startMs: 0, durationMs: 3000 },
    { id: 'clip-png', kind: 'image', source: 'assets/images/photo.png', title: '照片.png', startMs: 3000, durationMs: 3000 },
    { id: 'clip-video', kind: 'video', source: 'assets/videos/movie.mp4', title: '视频.mp4', startMs: 6000, durationMs: 3000 },
  ] }]
  const props = { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks }, sources, imageOnly: true, onAdd: (source: unknown) => added.push(source) }
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, props)))
  const library = container.querySelector('.media-project-source-list')!
  assert.match(library.textContent ?? '', /logo\.svg/)
  assert.match(library.textContent ?? '', /照片\.png/, '图片面板列出位图')
  assert.equal(container.querySelector('.media-project-source-kind')!.textContent, '图形')
  assert.doesNotMatch(library.textContent ?? '', /视频\.mp4/)
  assert.match(container.querySelector('.media-project-add-media')!.textContent ?? '', /导入图片/)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 logo.svg 到时间线"]')!.click())
  assert.deepEqual(added.map(item => [item.kind, item.source, item.title, item.durationMs]), [['image', 'assets/images/logo.svg', 'logo.svg', 3000]])
  // 图片弹窗同时支持位图与 SVG。
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  const dialog = container.querySelector('.media-project-media-dialog')!
  assert.deepEqual([...dialog.querySelectorAll('.media-project-view-switch button')].map(item => item.getAttribute('aria-label')), ['网格视图', '列表视图'])
  assert.equal(dialog.querySelector('.media-project-media-available')!.getAttribute('aria-pressed'), 'false')
  assert.equal(dialog.querySelector<HTMLInputElement>('[aria-label="选择本地媒体文件"]')!.accept, '.png,.jpg,.jpeg,.webp,.gif,.svg')
  assert.match(dialog.querySelector('.media-project-media-upload')!.textContent ?? '', /本地上传/)
})

test('image dialog rejects local video uploads and accepts PNG and SVG files', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const originalReader = Object.getOwnPropertyDescriptor(globalThis, 'FileReader')
  const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: window.FileReader })
  URL.createObjectURL = () => 'blob:graphic'
  URL.revokeObjectURL = () => {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl
    if (originalReader) Object.defineProperty(globalThis, 'FileReader', originalReader); else Reflect.deleteProperty(globalThis, 'FileReader')
    dom.close()
  })
  calls.length = 0
  let imported: any[] = []
  let finished!: () => void
  const completion = new Promise<void>(resolve => { finished = resolve })
  await React.act(async () => root.render(React.createElement(MediaProjectMediaDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources: [], imageOnly: true, onImport(items: any[]) { imported = items; finished() }, onClose() {} })))
  const input = container.querySelector<HTMLInputElement>('[aria-label="选择本地媒体文件"]')!
  const upload = async (file: File) => { Object.defineProperty(input, 'files', { configurable: true, value: [file] }); await React.act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true }))) }
  await upload(new window.File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: '' }))
  assert.match(container.querySelector('[role="alert"]')!.textContent ?? '', /clip\.mp4.*图片面板只支持/)
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 0 项/)
  await upload(new window.File([new Uint8Array([1, 2, 3])], 'photo.png', { type: '' }))
  await upload(new window.File([new Uint8Array([60])], 'logo.svg', { type: '' }))
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 2 项/)
  assert.equal(calls.length, 0, '确认前不导入')
  await React.act(async () => { container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click(); await completion })
  assert.equal(calls[0]!.args.kind, 'image')
  assert.equal(calls[0]!.args.dataUrl, 'data:image/png;base64,AQID')
  assert.equal(calls[1]!.args.dataUrl, 'data:image/svg+xml;base64,PA==')
  assert.equal(imported.length, 2)
  assert.equal(imported[0].durationMs, 3000, '图片按静帧时长进入时间轴')
  assert.equal(imported[1].durationMs, 3000)
  assert.equal(imported[0].sourceStartMs, undefined)
})

test('image import lists canvas images without filename titles and reuses their sources', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const images = ['png', 'jpg', 'webp', 'gif', 'svg'].map((extension, index) => ({ id: extension, kind: 'image', source: 'assets/images/scene.' + extension, title: '画布图片 ' + (index + 1), durationMs: 3000 }))
  const sources = [...images, { id: 'video', kind: 'video', source: 'assets/videos/clip.mp4', title: '画布视频', durationMs: 5000 }]
  const added: any[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: 'd', node: { id: 'p', projectKind: 'video', tracks: [] }, sources, imageOnly: true, onAdd: (source: unknown) => added.push(source) })))
  assert.match(container.querySelector('.media-project-source-empty')!.textContent ?? '', /尚未导入图片.*从画布选择图片/)
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  assert.equal(container.querySelectorAll('[role="checkbox"]').length, images.length)
  assert.equal(container.querySelector('[aria-label="选择素材 画布视频"]'), null)
  await React.act(async () => {
    for (const image of images) container.querySelector<HTMLButtonElement>('[aria-label="选择素材 ' + image.title + '"]')!.click()
  })
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click())
  assert.equal(container.querySelector('[role="dialog"]'), null)
  assert.equal(container.querySelectorAll('.media-project-source-card').length, images.length)
  assert.equal(added.length, 0)
  await React.act(async () => {
    for (const image of images) container.querySelector<HTMLButtonElement>('[aria-label="添加 ' + image.title + ' 到时间线"]')!.click()
  })
  assert.deepEqual(added, images)
  assert.equal(calls.length, 0, '画布图片复用原素材，不重新上传或复制')
})

test('library scrollbar stays in the sidebar gap rather than overlapping grid or list cards', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const rule = css.match(/\.media-project-source-list\s*\{([^}]+)\}/)![1]!
  assert.match(rule, /margin-inline-end:-12px/, '滚动区域延伸到侧栏原有留白')
  assert.match(rule, /padding-inline-end:12px/, '覆盖式滚动条与卡片分开')
  assert.match(rule, /scrollbar-gutter:stable/, '传统滚动条出现时不挤动卡片')
  assert.match(rule, /overflow-x:hidden;\s*overflow-y:auto/, '只让素材列表纵向滚动')
})

test('library actions reveal on hover or keyboard focus, not retained pointer focus after playing', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-source-actions\s*\{[^}]*opacity:0;[^}]*pointer-events:none/)
  assert.match(css, /\.media-project-source-card:hover \.media-project-source-actions,\.media-project-source-card:has\(:focus-visible\) \.media-project-source-actions\s*\{[^}]*opacity:1;[^}]*pointer-events:auto/)
  assert.doesNotMatch(css, /\.media-project-source-card:focus-within \.media-project-source-actions/)
})

test('library hover actions add to the timeline or remove only the library entry, and allow reimport', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const source = { id: 'v', kind: 'video', source: 'assets/cat.mp4', title: '小猫摸鱼.mp4', durationMs: 4000 }
  const node = { id: 'p', projectKind: 'video', tracks: [{ id: 'track', kind: 'video', clips: [{ ...source, id: 'clip', startMs: 0 }] }] }
  const original = structuredClone(node)
  const added: any[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: '.monkeyai/design/s', node, sources: [source], onAdd: (item: unknown) => added.push(item) })))
  const add = container.querySelector<HTMLButtonElement>('[aria-label="添加 小猫摸鱼.mp4 到时间线"]')!
  const remove = container.querySelector<HTMLButtonElement>('[aria-label="从素材库移除 小猫摸鱼.mp4"]')!
  assert.equal(add.dataset.tooltip, '添加到时间线')
  assert.equal(container.querySelectorAll('.media-project-source-actions button').length, 2)
  assert.equal(container.querySelector('button button'), null)
  await React.act(async () => add.click())
  assert.deepEqual(added.map(item => [item.kind, item.source, item.title, item.durationMs]), [['video', 'assets/cat.mp4', '小猫摸鱼.mp4', 4000]])
  await React.act(async () => remove.click())
  assert.equal(container.querySelector('.media-project-source-card'), null)
  assert.deepEqual(node, original, '移除素材库条目不会删除或修改工程片段')
  assert.equal(calls.length, 0, '移除不请求删除工作区文件')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择素材 小猫摸鱼.mp4"]')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click())
  assert.ok(container.querySelector('.media-project-source-card'))
  assert.equal(added.length, 1, '重新导入只恢复素材库条目，不自动添加时间轴片段')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 小猫摸鱼.mp4 到时间线"]')!.click())
  assert.equal(added.length, 2)
})

test('the library starts empty and leaves canvas containers to the media dialog', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const sources = [{ id: 'canvas-image', kind: 'image', source: '.monkeyai/media/generated/poster.png', title: '海报', durationMs: 3000 }]
  const added: any[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources, onAdd: (item: unknown) => added.push(item) })))
  assert.equal(container.querySelector('.media-project-source-card'), null, '打开工程不把画布素材铺进素材库')
  assert.match(container.querySelector('.media-project-source-list')!.textContent ?? '', /尚未导入媒体/)
  assert.match(container.querySelector('.media-project-source-empty')!.textContent ?? '', /拖拽文件到此处或点击导入导入媒体/)
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  const card = container.querySelector<HTMLButtonElement>('[aria-label="选择素材 海报"]')!
  assert.match(card.textContent ?? '', /画布素材/)
  await React.act(async () => card.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click())
  // 用 length 而不是 deepEqual 比空数组：node 的 asserts 签名会把 added 收窄成 never[]，后面的 map 就读不到字段了。
  assert.equal(added.length, 0, '导入画布素材只进入素材库，不自动添加到时间轴')
  // 弹窗确认后已经关闭，这里要看的是素材库里那张卡片（它上面的加号才是「添加到时间线」）。
  assert.ok(container.querySelector('[aria-label="添加 海报 到时间线"]'), '导入后的画布素材出现在素材库')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 海报 到时间线"]')!.click())
  assert.deepEqual(added.map(item => item.source), ['.monkeyai/media/generated/poster.png'])
})

test('media dialog keeps multi-selection across filters and cancels without importing or closing the editor', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  let closed = 0, outerKeys = 0, outerWheels = 0, imported = 0
  const sources = [
    { id: 'image-1', kind: 'image', source: 'assets/frame.png', title: '海岸', durationMs: 3000 },
    { id: 'video-1', kind: 'video', source: 'assets/clip.mp4', title: '公路', durationMs: 5000 },
    { id: 'audio-1', kind: 'audio', source: 'assets/music.wav', title: '钢琴', durationMs: 6000 },
  ]
  await React.act(async () => root.render(React.createElement('div', { onKeyDown() { outerKeys++ }, onWheel() { outerWheels++ } }, React.createElement(MediaProjectMediaDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources, onImport() { imported++ }, onClose() { closed++ } }))))
  const select = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="选择素材 ${name}"]`)!
  await React.act(async () => { select('海岸').click(); select('公路').click() })
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 2 项/)
  // 切换列表视图不丢已选，回到网格还能继续勾。
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="列表视图"]')!.click())
  assert.ok(container.querySelector('.media-project-media-grid')!.className.includes('is-list'))
  assert.equal(container.querySelectorAll('[role="checkbox"]').length, 3)
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 2 项/)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="网格视图"]')!.click())
  assert.equal(container.querySelector('.media-project-media-grid')!.className.includes('is-list'), false)
  // 视频工程什么都收得下，「仅显示可用」不会藏掉任何东西。
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="仅显示可用"]')!.click())
  assert.equal(container.querySelectorAll('[role="checkbox"]').length, 3)
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 2 项/)
  const confirm = container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!
  confirm.focus()
  await React.act(async () => confirm.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })))
  assert.equal(document.activeElement?.getAttribute('aria-label'), '网格视图')
  container.querySelector('.media-project-media-grid')!.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 80 }))
  await React.act(async () => container.querySelector('[aria-label="添加媒体资源"]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(closed, 1)
  assert.equal(outerKeys, 0)
  assert.equal(outerWheels, 0)
  assert.equal(imported, 0)
  assert.equal(calls.length, 0)
})

test('media dialog hides what the project cannot accept and keeps the upload card in both views', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const sources = [
    { id: 'image-1', kind: 'image', source: 'assets/frame.png', title: '海岸', durationMs: 3000 },
    { id: 'video-1', kind: 'video', source: 'assets/clip.mp4', title: '公路', durationMs: 5000 },
    { id: 'audio-1', kind: 'audio', source: 'assets/music.wav', title: '钢琴', durationMs: 6000 },
  ]
  await React.act(async () => root.render(React.createElement(MediaProjectMediaDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'audio', tracks: [] }, sources, onImport() {}, onClose() {} })))
  const labels = () => [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')].map(item => item.getAttribute('aria-label'))
  // 音频工程收不下的素材仍然列出来，但不可勾选。
  assert.deepEqual(labels(), ['选择素材 海岸', '选择素材 公路', '选择素材 钢琴'])
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="选择素材 公路"]')!.disabled, true)
  assert.match(container.querySelector('.media-project-media-upload')!.textContent ?? '', /本地上传/)
  const available = container.querySelector<HTMLButtonElement>('[aria-label="仅显示可用"]')!
  await React.act(async () => available.click())
  assert.equal(available.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(labels(), ['选择素材 钢琴'], '「仅显示可用」只留工程收得下的素材')
  assert.equal(container.querySelector('.media-project-media-upload')!.textContent?.includes('本地上传'), true, '上传卡片不随筛选消失')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="列表视图"]')!.click())
  assert.ok(container.querySelector('.media-project-media-grid')!.className.includes('is-list'))
  assert.match(container.querySelector('.media-project-media-upload')!.textContent ?? '', /本地上传/)
  assert.deepEqual(labels(), ['选择素材 钢琴'])
  await React.act(async () => available.click())
  assert.deepEqual(labels(), ['选择素材 海岸', '选择素材 公路', '选择素材 钢琴'], '关掉「仅显示可用」还原全部素材')
})

test('failed batch items stay selected while successful items are imported only once', async t => {
  const i18n = await initTestI18n('zh-CN', 'fr-FR', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { failingPath = ''; await React.act(async () => root.unmount()); await i18n.changeLanguage('zh-CN'); dom.close() })
  calls.length = 0
  failingPath = 'media/broken.png'
  const imported: any[] = []
  let closed = 0
  await React.act(async () => root.render(React.createElement(MediaProjectMediaDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources: [], onImport: (items: unknown[]) => imported.push(...items), onClose() { closed++ } })))
  const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(text))!
  await React.act(async () => button('文件夹 · media').click())
  await React.act(async () => { button('frame.PNG').click(); button('broken.png').click() })
  await React.act(async () => button('导入所选素材').click())
  assert.equal(imported.length, 1)
  assert.match(container.querySelector('[role="alert"]')!.textContent ?? '', /broken.png.*素材不可读/)
  assert.equal(closed, 0)
  assert.equal(container.querySelector('[aria-label="选择素材 frame.PNG"]')!.getAttribute('aria-checked'), 'false')
  assert.equal(container.querySelector('[aria-label="选择素材 broken.png"]')!.getAttribute('aria-checked'), 'true')
  const failedItem = container.querySelector<HTMLElement>('[aria-label="选择素材 broken.png"]')!
  const alert = container.querySelector('[role="alert"]')!
  await React.act(async () => { failedItem.focus(); await i18n.changeLanguage('fr-FR') })
  assert.equal(document.activeElement, failedItem)
  assert.match(alert.textContent!, /Impossible d’importer cette ressource/)
  assert.equal(alert.querySelector('details bdi')?.textContent, '素材不可读')
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(failedItem.getAttribute('aria-label'), 'تحديد «broken.png»')
  assert.equal(failedItem.getAttribute('aria-checked'), 'true')
  assert.equal(alert.querySelector('bdi')?.textContent, 'broken.png')
  failingPath = ''
  await React.act(async () => button('استيراد العناصر المحددة').click())
  assert.equal(imported.length, 2)
  assert.equal(calls.filter(call => call.args.sourcePath === 'media/frame.PNG').length, 1)
  assert.equal(closed, 1)
})

test('local upload stages selected files and writes canonical media bytes only after confirmation', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const originalReader = Object.getOwnPropertyDescriptor(globalThis, 'FileReader')
  const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: window.FileReader })
  const revoked: string[] = []
  URL.createObjectURL = () => 'blob:local-preview'
  URL.revokeObjectURL = url => { revoked.push(url) }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl
    if (originalReader) Object.defineProperty(globalThis, 'FileReader', originalReader); else Reflect.deleteProperty(globalThis, 'FileReader')
    dom.close()
    assert.deepEqual(revoked, ['blob:local-preview'])
  })
  calls.length = 0
  let imported: any[] = []
  let finished!: () => void
  const completion = new Promise<void>(resolve => { finished = resolve })
  await React.act(async () => root.render(React.createElement(MediaProjectMediaDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources: [], onImport(items: any[]) { imported = items; finished() }, onClose() {} })))
  const file = new window.File([new Uint8Array([1, 2, 3])], 'local.PNG', { type: '' })
  const input = container.querySelector<HTMLInputElement>('[aria-label="选择本地媒体文件"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await React.act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })))
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 1 项/)
  assert.equal(calls.length, 0)
  await React.act(async () => { container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click(); await completion })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.args.dataUrl, 'data:image/png;base64,AQID')
  assert.equal(calls[0]!.args.name, 'local.PNG')
  assert.equal(calls[0]!.args.sourcePath, undefined)
  assert.equal(imported[0].durationMs, 3000)
})

test('project file picker recognizes only supported image, video and audio files', () => {
  for (const name of ['frame.PNG', 'frame.jpeg', 'frame.webp', 'frame.gif', 'frame.svg']) assert.equal(projectFileKind(name), 'image')
  for (const name of ['clip.mp4', 'clip.WEBM']) assert.equal(projectFileKind(name), 'video')
  for (const name of ['music.mp3', 'music.wav', 'music.M4A']) assert.equal(projectFileKind(name), 'audio')
  for (const name of ['notes.txt', 'script.ts', 'archive.zip', 'file.mp4.exe']) assert.equal(projectFileKind(name), undefined)
})

test('project file metadata reader validates duration and can be cancelled', async t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  let media: HTMLMediaElement
  const original = document.createElement.bind(document)
  document.createElement = ((tag: string) => {
    const element = original(tag)
    if (tag === 'audio' || tag === 'video') {
      media = element as HTMLMediaElement
      media.load = () => {}
    }
    return element
  }) as typeof document.createElement
  const valid = readProjectFileDuration('https://media.example/clip.mp4', 'video', new AbortController().signal)
  Object.defineProperty(media!, 'duration', { value: 4.5 })
  media!.dispatchEvent(new window.Event('loadedmetadata'))
  assert.equal(await valid, 4_500)
  assert.equal(media!.getAttribute('src'), null)
  const invalid = readProjectFileDuration('https://media.example/bad.wav', 'audio', new AbortController().signal)
  Object.defineProperty(media!, 'duration', { value: Infinity })
  media!.dispatchEvent(new window.Event('loadedmetadata'))
  await assert.rejects(invalid, { reason: 'noDuration' })
  const controller = new AbortController()
  const cancelled = readProjectFileDuration('https://media.example/clip.wav', 'audio', controller.signal)
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
})

test('library video thumbnails load only when visible, seek a preview frame and fall back on errors', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectThumbnail } = loader.load(loader.source('features/design-canvas/MediaProjectVisuals.tsx')) as { MediaProjectThumbnail(props: Record<string, unknown>): React.ReactNode }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(MediaProjectThumbnail, { sessionId: 's', path: 'media/clip.mp4', kind: 'video' })))
  assert.equal(container.querySelector('video'), null)
  await dom.reveal()
  const video = container.querySelector('video')!
  assert.ok(video)
  Object.defineProperty(video, 'duration', { value: 2 })
  await React.act(async () => video.dispatchEvent(new window.Event('loadedmetadata')))
  assert.equal(video.currentTime, .1)
  await React.act(async () => video.dispatchEvent(new window.Event('error')))
  assert.equal(container.querySelector('video'), null)
  assert.ok(container.querySelector('.media-project-thumbnail svg'))
})

test('library cards audition audio and preview video, one at a time', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.play = function () { return Promise.resolve() }
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const tracks = [
    { id: 'video-1', kind: 'video', clips: [{ id: 'clip-v', kind: 'video', source: 'assets/videos/one.mp4', title: '公路.mp4', startMs: 0, durationMs: 4_000 }] },
    { id: 'audio-1', kind: 'audio', clips: [{ id: 'clip-a', kind: 'audio', source: 'assets/audio/voice.wav', title: '旁白.wav', startMs: 0, durationMs: 6_000 }] },
    { id: 'subtitle-1', kind: 'subtitle', clips: [{ id: 'clip-p', kind: 'image', source: 'assets/images/photo.png', title: '海报.png', startMs: 0, durationMs: 3_000 }] },
  ]
  const props = { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks }, sources: [], onAdd: () => {} }
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, props)))
  const play = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const progress = () => container.querySelector<HTMLElement>('.media-project-source-progress')
  const card = (label: string) => play(label).closest('.media-project-source-card')!
  assert.equal(container.querySelector('[aria-label="试听 海报.png"]'), null, '图片没有可播的内容，不给试听键')
  assert.equal(play('试听 旁白.wav').getAttribute('aria-pressed'), 'false')
  assert.equal(container.querySelector('audio'), null, '点之前不取地址也不挂媒体元素')
  await React.act(async () => play('试听 旁白.wav').click())
  await React.act(async () => { await Promise.resolve() })
  const audio = container.querySelector('audio')!
  assert.equal(audio.getAttribute('src'), 'https://media.example/music.wav')
  assert.equal(play('试听 旁白.wav').getAttribute('aria-pressed'), 'true')
  assert.equal(play('试听 旁白.wav').getAttribute('data-tooltip'), '停止试听 旁白.wav')
  assert.ok(card('试听 旁白.wav').classList.contains('is-playing'))
  assert.ok(progress(), '播放中封面底边显示进度')
  Object.defineProperty(audio, 'duration', { value: 10 })
  Object.defineProperty(audio, 'currentTime', { value: 2.5 })
  await React.act(async () => audio.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(progress()!.style.width, '25%', '进度按播放位置回填')
  await React.act(async () => audio.dispatchEvent(new window.Event('ended')))
  assert.equal(container.querySelector('audio'), null, '播完自动收工')
  assert.equal(play('试听 旁白.wav').getAttribute('aria-pressed'), 'false')
  await React.act(async () => play('试听 旁白.wav').click())
  await React.act(async () => { await Promise.resolve() })
  assert.ok(container.querySelector('audio'))
  await React.act(async () => play('预览 公路.mp4').click())
  await React.act(async () => { await Promise.resolve() })
  assert.equal(container.querySelector('audio'), null, '换卡片时上一段先停下')
  assert.equal(container.querySelectorAll('.media-project-source-preview').length, 1, '视频用封面上的预览层播放，不和缩略图抢元素')
  assert.equal(play('预览 公路.mp4').getAttribute('aria-pressed'), 'true')
  await React.act(async () => play('从素材库移除 公路.mp4').click())
  assert.equal(container.querySelector('.media-project-source-preview'), null, '从库里移除即停止预览')
})

test('workspace files import directly without needing any canvas media nodes', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const added: any[] = []
  const props = { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'project-1', projectKind: 'video', tracks: [] }, sources: [], onAdd: (source: unknown) => added.push(source), onClose() {} }
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, props)))
  const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(text))!
  await React.act(async () => button('导入媒体').click())
  await React.act(async () => button('文件夹 · media').click())
  assert.doesNotMatch(container.textContent ?? '', /notes\.txt|link\.png/)
  await React.act(async () => button('frame.PNG').click())
  assert.equal(calls.length, 0, '勾选素材不会提前导入')
  await React.act(async () => button('导入所选素材').click())
  assert.equal(container.querySelector('.media-project-media-dialog'), null)
  assert.deepEqual(calls, [{ tool: 'canvas_import_project_source', args: { sessionId: 's', nodeId: 'project-1', kind: 'image', sourcePath: 'media/frame.PNG' } }])
  assert.equal(added.length, 0, '导入工作区文件不自动添加时间轴片段')
  assert.ok(container.querySelector('[aria-label="添加 frame.PNG 到时间线"]'), '导入后的文件出现在素材库')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 frame.PNG 到时间线"]')!.click())
  assert.equal(added[0].source, 'assets/image/imported')
  assert.equal(added[0].durationMs, 3_000)
  assert.equal(added[0].sourceStartMs, undefined)
  // 音频工程可浏览同一资源目录，但只允许加入音频。
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { ...props, node: { id: 'project-1', projectKind: 'audio', tracks: [] } })))
  await React.act(async () => button('导入媒体').click())
  await React.act(async () => button('文件夹 · media').click())
  assert.equal(button('frame.PNG').disabled, true)
  assert.equal(button('clip.mp4').disabled, true)
  assert.equal(button('music.wav').disabled, false)
  window.HTMLMediaElement.prototype.load = function () {}
  const original = document.createElement.bind(document)
  document.createElement = ((tag: string) => {
    const element = original(tag)
    if (tag === 'audio') {
      Object.defineProperty(element, 'duration', { value: 6 })
      queueMicrotask(() => element.dispatchEvent(new window.Event('loadedmetadata')))
    }
    return element
  }) as typeof document.createElement
  await React.act(async () => button('music.wav').click())
  await React.act(async () => (container.querySelector('[aria-label="返回上级文件夹"]') as HTMLButtonElement).click())
  assert.match(container.textContent ?? '', /文件夹 · media/)
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 1 项/)
  await React.act(async () => button('导入所选素材').click())
  assert.equal(added.length, 1, '导入音频也不自动添加时间轴片段')
  assert.ok(container.querySelector('[aria-label="添加 music.wav 到时间线"]'))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 music.wav 到时间线"]')!.click())
  assert.equal(added[1].kind, 'audio')
  assert.equal(added[1].durationMs, 6_000)
  assert.equal(added[1].sourceEndMs, 6_000)
  assert.equal(calls[1]?.args.sourcePath, 'media/music.wav')
})

test('library keeps the search row and switches between grid and list views', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  const added: any[] = []
  const node = { id: 'p', projectKind: 'video', tracks: [{ id: 'track', kind: 'video', clips: [{ id: 'clip', kind: 'video', source: 'assets/cat.mp4', title: '小猫摸鱼.mp4', startMs: 0, durationMs: 4000 }] }] }
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: '.monkeyai/design/s', node, sources: [], onAdd: (item: unknown) => added.push(item), onClose() {} })))
  const view = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  assert.ok(container.querySelector<HTMLInputElement>('[aria-label="搜索素材"]')!.placeholder.includes('搜索媒体'), '搜索行不因导入入口改版而消失')
  assert.equal(view('网格视图').getAttribute('aria-pressed'), 'true', '默认两列网格')
  assert.ok(container.querySelector('.media-project-source-list')!.className.includes('is-grid'))
  // 有素材时导入入口落在列表第一格，不再顶开搜索行。
  assert.match(container.querySelector('.media-project-source-import')!.textContent ?? '', /导入媒体/)
  assert.equal(container.querySelectorAll('.media-project-view-switch button').length, 2, '只保留两种浏览方式')
  assert.equal(view('大图视图'), null, '移除大图视图按钮')
  for (const [label, view2] of [['列表视图', 'is-list'], ['网格视图', 'is-grid']] as const) {
    await React.act(async () => view(label).click())
    assert.ok(container.querySelector('.media-project-source-list')!.className.includes(view2), `${label} 切换列表密度`)
    assert.equal(view(label).getAttribute('aria-pressed'), 'true')
  }
  assert.ok(container.querySelector('.media-project-source-card'), '切换视图不影响素材本身')
  assert.equal(added.length, 0)
})

test('dropping files on the library stages them for confirmation instead of importing at once', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:dropped-file'; URL.revokeObjectURL = () => {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl; dom.close() })
  calls.length = 0
  let added = 0
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources: [], onAdd: () => added++, onClose() {} })))
  const drag = (type: string, files: File[]) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files, dropEffect: '' } })
    return event
  }
  const browser = container.querySelector('.media-project-source-browser')!
  await React.act(async () => browser.dispatchEvent(drag('dragenter', [])))
  assert.ok(browser.className.includes('is-drop-target'), '拖拽悬停时高亮素材库')
  await React.act(async () => browser.dispatchEvent(drag('drop', [new window.File([new Uint8Array([1, 2, 3])], 'drop.PNG')])))
  assert.ok(!container.querySelector('.media-project-source-browser')!.className.includes('is-drop-target'), '松手后取消高亮')
  const dialog = container.querySelector('.media-project-media-dialog')!
  assert.match(dialog.textContent ?? '', /drop\.PNG/, '拖入的文件先进入「添加媒体」弹窗')
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 1 项/, '拖入的文件默认勾选，确认前不写工作区')
  assert.equal(calls.length, 0)
  assert.equal(added, 0)
  // 关掉弹窗再打开时不再带着上一批拖入的文件。
  await React.act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="关闭添加媒体资源"]')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  assert.doesNotMatch(container.querySelector('.media-project-media-dialog')!.textContent ?? '', /drop\.PNG/)
  assert.equal(added, 0)
})
