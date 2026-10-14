import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const calls: Array<{ tool: string; args: Record<string, unknown> }> = []
let failingPath = ''
const loader = createSourceLoader({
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
  const added: unknown[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { sessionId: 's', designPath: '.monkeyai/design/s', node, sources: [source], onAdd: (item: unknown) => added.push(item) })))
  const add = container.querySelector<HTMLButtonElement>('[aria-label="添加 小猫摸鱼.mp4 到时间线"]')!
  const remove = container.querySelector<HTMLButtonElement>('[aria-label="从素材库移除 小猫摸鱼.mp4"]')!
  assert.equal(add.dataset.tooltip, '添加到时间线')
  assert.equal(container.querySelectorAll('.media-project-source-actions button').length, 2)
  assert.equal(container.querySelector('button button'), null)
  await React.act(async () => add.click())
  assert.deepEqual(added, [source])
  await React.act(async () => remove.click())
  assert.equal(container.querySelector('.media-project-source-card'), null)
  assert.deepEqual(node, original, '移除素材库条目不会删除或修改工程片段')
  assert.equal(calls.length, 0, '移除不请求删除工作区文件')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择素材 小猫摸鱼.mp4"]')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click())
  assert.ok(container.querySelector('.media-project-source-card'))
  assert.equal(added.length, 2)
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
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-media-filters button')].find(button => button.textContent?.startsWith('音频'))!.click())
  assert.equal(container.querySelectorAll('[role="checkbox"]').length, 1)
  assert.match(container.querySelector('.media-project-media-footer')!.textContent ?? '', /已选 2 项/)
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-media-filters button')].find(button => button.textContent?.startsWith('全部'))!.click())
  await React.act(async () => (container.querySelector('.media-project-media-selected-only input') as HTMLInputElement).click())
  assert.equal(container.querySelectorAll('[role="checkbox"]').length, 2)
  const confirm = container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!
  confirm.focus()
  await React.act(async () => confirm.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })))
  assert.equal(document.activeElement?.getAttribute('aria-label'), '搜索媒体资源')
  container.querySelector('.media-project-media-grid')!.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 80 }))
  await React.act(async () => container.querySelector('[aria-label="添加媒体资源"]')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(closed, 1)
  assert.equal(outerKeys, 0)
  assert.equal(outerWheels, 0)
  assert.equal(imported, 0)
  assert.equal(calls.length, 0)
})

test('failed batch items stay selected while successful items are imported only once', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { failingPath = ''; await React.act(async () => root.unmount()); dom.close() })
  calls.length = 0
  failingPath = 'media/broken.png'
  const imported: any[] = []
  let closed = 0
  await React.act(async () => root.render(React.createElement(MediaProjectMediaDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'p', projectKind: 'video', tracks: [] }, sources: [], onImport: (items: unknown[]) => imported.push(...items), onClose() { closed++ } })))
  const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(text))!
  await React.act(async () => button('文件夹 · media').click())
  await React.act(async () => { button('frame.PNG').click(); button('broken.png').click() })
  await React.act(async () => button('确认').click())
  assert.equal(imported.length, 1)
  assert.match(container.querySelector('[role="alert"]')!.textContent ?? '', /broken.png.*素材不可读/)
  assert.equal(closed, 0)
  assert.equal(container.querySelector('[aria-label="选择素材 frame.PNG"]')!.getAttribute('aria-checked'), 'false')
  assert.equal(container.querySelector('[aria-label="选择素材 broken.png"]')!.getAttribute('aria-checked'), 'true')
  failingPath = ''
  await React.act(async () => button('确认').click())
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
  await assert.rejects(invalid, /无法读取素材时长/)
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
  await React.act(async () => button('添加媒体').click())
  await React.act(async () => button('文件夹 · media').click())
  assert.doesNotMatch(container.textContent ?? '', /notes\.txt|link\.png/)
  await React.act(async () => button('frame.PNG').click())
  assert.equal(calls.length, 0, '勾选素材不会提前导入')
  await React.act(async () => button('确认').click())
  assert.equal(container.querySelector('.media-project-media-dialog'), null)
  assert.deepEqual(calls, [{ tool: 'canvas_import_project_source', args: { sessionId: 's', nodeId: 'project-1', kind: 'image', sourcePath: 'media/frame.PNG' } }])
  assert.equal(added[0].source, 'assets/image/imported')
  assert.equal(added[0].durationMs, 3_000)
  assert.equal(added[0].sourceStartMs, undefined)
  // 音频工程可浏览同一资源目录，但只允许加入音频。
  await React.act(async () => root.render(React.createElement(MediaProjectSourcePicker, { ...props, node: { id: 'project-1', projectKind: 'audio', tracks: [] } })))
  await React.act(async () => button('添加媒体').click())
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
  await React.act(async () => button('确认').click())
  assert.equal(added[1].kind, 'audio')
  assert.equal(added[1].durationMs, 6_000)
  assert.equal(added[1].sourceEndMs, 6_000)
  assert.equal(calls[1]?.args.sourcePath, 'media/music.wav')
})
