/**
 * [INPUT]: 依赖真实画布、存储校验、DOM 与本机宿主替身。
 * [OUTPUT]: 验证多图拖放、切换语言后 GIF 确认与保存目标、输出比例与裁剪保存。
 * [POS]: 图片序列的画布交互回归；图片能力订阅使用明确的本机设备目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { CanvasDocument, VideoCanvasNode, VideoTimelineClip } from '@monkeyai/protocol'
import { applyCanvasOperation, parseCanvasOperation } from '../../design-provider/src/canvas/store.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

const base = { x: 800, y: 0, width: 100, height: 100, zIndex: 1 }
const images = [
  { ...base, id: 'left', type: 'image', source: 'assets/images/left.png' },
  { ...base, id: 'right', type: 'image', x: 920, source: 'assets/images/right.png' },
  { ...base, id: 'bottom', type: 'image', y: 120, source: 'assets/images/bottom.png' },
] as const
const blank = { ...base, id: 'target', type: 'video', x: 0, width: 500, height: 300, empty: true } as const

async function canvasSetup(t: TestContext, realEditor = false) {
  const i18n = await initTestI18n('zh-CN', 'ar')
  const dom = createMarkdownDom()
  let persisted: CanvasDocument = { schemaVersion: 1, id: 'canvas', title: '序列', nodes: [blank, ...images], createdAt: 1, updatedAt: 1 }
  const requests: any[] = []
  const errors: unknown[] = []
  const messages: string[] = []
  let navigation: any, editor: any
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const videoTools: any = { VideoNodeContent: () => null, VideoPromptComposer: () => React.createElement('div', { 'data-video-composer': true }), VideoTimelineDialog: (props: any) => { editor = props; return React.createElement('button', { 'aria-label': '关闭测试序列', onClick: props.onClose }) } }
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, input: any) => {
      if (name === 'canvas_get') return { document: structuredClone(persisted) }
      if (name === 'canvas_select') return {}
      requests.push({ name, input })
      if (name === 'canvas_append_video_images') {
        const target = persisted.nodes.find(node => node.id === input.nodeId) as VideoCanvasNode
        const clips = [...(target.clips ?? [])]
        for (const [index, item] of input.images.entries()) clips.push({ id: `frame-${clips.length}`, source: persisted.nodes.find(node => node.id === item.imageNodeId)?.type === 'image' ? (persisted.nodes.find(node => node.id === item.imageNodeId) as any).source : `assets/images/upload-${index}.png`, title: item.name || item.imageNodeId, startMs: clips.length * 100, durationMs: 100 })
        persisted = applyCanvasOperation(persisted, { type: 'node.update', nodeId: target.id, patch: { type: 'video', clips, durationMs: clips.length * 100, empty: null, loopCount: 0 } }, persisted.updatedAt + 1)
        return { document: structuredClone(persisted), nodeIds: [target.id] }
      }
      if (name === 'canvas_apply') {
        persisted = applyCanvasOperation(persisted, parseCanvasOperation(JSON.parse(JSON.stringify(input.operation))), persisted.updatedAt + 1)
        return { document: structuredClone(persisted) }
      }
      throw new Error(name)
    } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'image', imageUrl: 'data:image/png;base64,eA==' }) }) },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'web', platform: 'linux' } },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    'sonner': { toast: { success() {}, error: (message: string) => messages.push(message), info: (message: string) => messages.push(message) } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: wrapper, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: wrapper, DropdownMenuSeparator: () => null },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigation = props; return null } },
    './CanvasAssetSidebar': { canvasLayers: () => [], CanvasAssetSidebar: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
    './VideoTools': videoTools,
    './AudioNodeContent': { AudioNodeContent: () => null }, './MediaProjectTools': { MediaProjectNodeContent: () => null },
  })
  if (realEditor) videoTools.VideoTimelineDialog = loader.load(loader.source('features/design-canvas/VideoTools.tsx')).VideoTimelineDialog
  const { useDesignCanvas: store } = loader.load(loader.source('entities/design-canvas/store.ts'))
  store.setState({ documents: { s: structuredClone(persisted) } })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const host = document.createElement('div'); document.body.append(host)
  const root = createRequire(import.meta.url)('react-dom/client').createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); store.getState().reset(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/canvas' })))
  const viewport = host.querySelector<HTMLElement>('.design-canvas-viewport')!
  viewport.setPointerCapture = () => {}; viewport.hasPointerCapture = () => false
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 900 })
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 700 })
  await React.act(async () => navigation.onView({ x: 100, y: 80 }, .5, 'custom'))
  const pointer = (target: Element, type: string, x: number, y: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 }); target.dispatchEvent(event)
  })
  const targetElement = () => host.querySelector<HTMLElement>('[data-canvas-node="target"]')!
  const start = async (ids = ['left']) => {
    await React.act(async () => store.getState().select('s', ids, 'left'))
    await pointer(host.querySelector('[data-canvas-node="left"]')!, 'pointerdown', 520, 100)
    await pointer(viewport, 'pointermove', 150, 130)
  }
  const update = (patch: any) => React.act(async () => {
    persisted = applyCanvasOperation(persisted, { type: 'node.update', nodeId: 'target', patch: { type: 'video', ...patch } }, persisted.updatedAt + 1)
    store.setState({ documents: { s: structuredClone(persisted) } })
  })
  return { host, store, i18n, requests, errors, messages, start, pointer, viewport, update, targetElement, persisted: () => persisted, editor: () => editor }
}

test('canvas multi-image drops preserve originals, append in spatial order and undo as one step', async t => {
  const s = await canvasSetup(t)
  await s.start(['bottom', 'right', 'left'])
  assert.ok(s.targetElement().classList.contains('is-sequence-drop-target'))
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  assert.deepEqual(s.requests[0].input.images.map((item: any) => item.imageNodeId), ['left', 'right', 'bottom'])
  assert.equal(s.store.getState().past.s.length, 1)
  assert.deepEqual(s.persisted().nodes.filter(node => node.type === 'image'), images)
  assert.ok(s.host.querySelector('[aria-label="导出 GIF"]'))
  assert.equal(s.host.querySelector('[data-video-composer]'), null)
  await React.act(async () => s.store.getState().undo('s'))
  const empty = s.persisted().nodes.find(node => node.id === 'target') as VideoCanvasNode
  assert.equal(empty.empty, true)
  assert.deepEqual(empty.clips, [])
  assert.equal(empty.durationMs, undefined)
  await React.act(async () => s.store.getState().redo('s'))
  assert.equal((s.persisted().nodes.find(node => node.id === 'target') as VideoCanvasNode).clips?.length, 3)
  assert.deepEqual(s.errors, [])
})

test('real video, busy targets and cancelled drops never consume or move images', async t => {
  const s = await canvasSetup(t)
  await s.update({ source: 'assets/videos/original.mp4', empty: null })
  await s.start()
  assert.ok(s.targetElement().classList.contains('is-sequence-drop-rejected'))
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  assert.equal(s.requests.length, 0)
  assert.match(s.messages.at(-1)!, /视频工程/)
  await s.update({ source: 'assets/videos/original.mp4', locked: true })
  await s.start()
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  assert.equal(s.requests.length, 0)
  await s.start()
  await s.pointer(s.viewport, 'pointercancel', 150, 130)
  assert.deepEqual(s.persisted().nodes.filter(node => node.type === 'image'), images)
})

test('dropping a GIF asks before expanding and cancellation leaves the document unchanged', async t => {
  const s = await canvasSetup(t)
  await React.act(async () => s.store.setState({ documents: { s: { ...s.persisted(), nodes: s.persisted().nodes.map(node => node.id === 'left' ? { ...node, source: 'assets/images/motion.gif' } : node) } } }))
  await s.start()
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  assert.equal(s.requests.length, 0)
  const dialog = s.host.querySelector('[aria-labelledby="sequence-gif-title"]')!
  assert.match(dialog.querySelector('#sequence-gif-hint')!.textContent!, /原 GIF 会保留/)
  assert.match(dialog.querySelector('#sequence-gif-limits')!.textContent!, /120/)
  await React.act(async () => (Array.from(dialog.querySelectorAll('button')).find(button => button.textContent === '取消') as HTMLButtonElement).click())
  assert.equal(s.requests.length, 0)
  await s.start()
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  await React.act(async () => { await s.i18n.changeLanguage('ar') })
  const pending = s.host.querySelector('[aria-labelledby="sequence-gif-title"]')!
  assert.equal(pending.getAttribute('lang'), 'ar')
  assert.equal(pending.querySelector('h2')!.textContent, 'هل تريد استخراج إطارات GIF المتحركة؟')
  assert.equal(s.requests.length, 0)
  await React.act(async () => (pending.querySelector('.is-primary') as HTMLButtonElement).click())
  assert.equal(s.requests[0].input.language, 'ar')
  assert.equal(s.requests[0].input.nodeId, 'target')
  assert.equal(s.requests[0].input.images[0].imageNodeId, 'left')
  assert.equal(s.requests[0].input.images[0].expandGif, true)
  assert.deepEqual(s.errors, [])
})

async function editorSetup(t: TestContext) {
  const i18n = await initTestI18n('zh-CN', 'de-DE', 'ar')
  const dom = createMarkdownDom()
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (_name: string, input: any) => ({ url: `https://media.example/${input.path}` }) }) },
    './VideoColorTools': { ColorGradedVideo: () => null }, './VideoSubtitleTools': { VideoSubtitleOverlay: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@monkeyai/ui/components/button': {}, '@monkeyai/ui/components/popover': {},
  })
  const { VideoTimelineDialog } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const saved: any[] = []
  const node = { ...blank, empty: undefined, clips: [{ id: 'a', source: 'assets/images/a.png', title: 'A', startMs: 0, durationMs: 100 }, { id: 'b', source: 'assets/images/b.png', title: 'B', startMs: 100, durationMs: 100 }], durationMs: 200 }
  const host = document.createElement('div'); document.body.append(host)
  const root = createRequire(import.meta.url)('react-dom/client').createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoTimelineDialog, { sessionId: 's', designPath: 'canvas', node, onClose() {}, onConfirm: (...args: any[]) => { saved.push(args) } })))
  const click = (label: string) => React.act(async () => (host.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement).click())
  const input = async (label: string, value: string, blur = false) => React.act(async () => {
    const element = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    element.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
    if (blur) element.blur()
  })
  const button = (text: string) => React.act(async () => (Array.from(host.querySelectorAll('button')).find(item => item.textContent === text) as HTMLButtonElement).click())
  const choose = async (label: string, text: string) => {
    await click(label)
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(item => item.textContent === text)!
    assert.ok(option)
    await React.act(async () => { option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); option.click() })
  }
  return { host, saved, click, input, button, choose, i18n }
}

test('saved output canvas changes the display ratio without changing its center and is undoable', async t => {
  const s = await canvasSetup(t)
  await s.start()
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  const editor = s.editor()
  const settings = { width: 200, height: 200, fit: 'cover', positionX: 1, positionY: .5 }
  await React.act(async () => editor.onConfirm(editor.node.clips, 0, editor.node, settings))
  const current = () => s.persisted().nodes.find(node => node.id === 'target') as VideoCanvasNode
  assert.deepEqual(current().sequenceCanvas, settings)
  assert.deepEqual([current().width, current().height, current().x, current().y], [500, 500, 0, -100])
  await React.act(async () => s.store.getState().undo('s'))
  assert.equal(current().sequenceCanvas, undefined)
  assert.deepEqual([current().width, current().height, current().x, current().y], [500, 300, 0, 0])
  await React.act(async () => s.store.getState().redo('s'))
  assert.deepEqual(current().sequenceCanvas, settings)
  await assert.rejects(editor.onConfirm(editor.node.clips, 0, editor.node, settings), { reason: 'changed' })
  await React.act(async () => editor.onConfirm([], 0, current(), settings))
  assert.equal(current().empty, true)
  assert.deepEqual(current().clips, [])
  await React.act(async () => s.store.getState().undo('s'))
  assert.equal(current().clips?.length, 1)
  assert.deepEqual(current().sequenceCanvas, settings)
  assert.deepEqual(s.errors, [])
})

test('real crop dialog saves through the canvas store and strict backend parser, then reopens saved settings', async t => {
  const s = await canvasSetup(t, true)
  await s.start()
  await s.pointer(s.viewport, 'pointerup', 150, 130)
  const button = (text: string) => React.act(async () => (Array.from(s.host.querySelectorAll('button')).find(item => item.textContent === text) as HTMLButtonElement).click())
  await button('3:4')
  await button('裁剪填满')
  await React.act(async () => {
    const input = s.host.querySelector<HTMLInputElement>('[aria-label="水平裁剪位置"]')!
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '75')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await button('保存序列')
  assert.equal(s.host.querySelector('[aria-labelledby="video-timeline-title"]'), null)
  assert.equal(s.host.querySelector('[role="alert"]'), null)
  const current = s.persisted().nodes.find(node => node.id === 'target') as VideoCanvasNode
  assert.deepEqual(current.sequenceCanvas, { width: 375, height: 500, fit: 'cover', positionX: .75, positionY: .5 })
  const request = s.requests.find(item => item.name === 'canvas_apply')
  assert.ok(request)
  assert.deepEqual(parseCanvasOperation(JSON.parse(JSON.stringify(request.input.operation))), request.input.operation)
  await button('编辑序列')
  assert.equal((s.host.querySelector('[aria-label="GIF 输出宽度"]') as HTMLInputElement).value, '375')
  assert.equal((s.host.querySelector('[aria-label="水平裁剪位置"]') as HTMLInputElement).value, '75')
  assert.deepEqual(s.errors, [])
})

test('sequence canvas controls preview presets, custom sizes and crop position without mutating originals', async t => {
  const s = await editorSetup(t)
  await s.button('1:1')
  assert.equal((s.host.querySelector('.image-sequence-editor-preview') as HTMLElement).style.aspectRatio, '500 / 500')
  await s.button('裁剪填满')
  const preview = s.host.querySelector('.image-sequence-editor-preview img') as HTMLImageElement
  assert.equal(preview.style.objectFit, 'cover')
  await s.input('水平裁剪位置', '75')
  assert.equal(preview.style.objectPosition, '75% 50%')
  await s.button('完整显示')
  assert.equal(preview.style.objectPosition, '50% 50%', '完整显示始终居中，与透明留白导出一致')
  await s.button('裁剪填满')
  assert.equal(preview.style.objectPosition, '75% 50%', '切回裁剪恢复上次位置')
  await s.button('重置裁剪位置')
  assert.equal(preview.style.objectPosition, '50% 50%')
  await s.button('自定义')
  await s.input('GIF 输出宽度', '240', true)
  await s.input('GIF 输出高度', '180', true)
  await s.button('保存序列')
  assert.deepEqual(s.saved[0][3], { width: 240, height: 180, fit: 'cover', positionX: .5, positionY: .5 })
  assert.equal(s.saved[0][2].sequenceCanvas, undefined, '只保存草稿，原始节点没有被直接修改')
})

test('sequence editor reorders, changes frame duration and fps, and allows clearing the last frame', async t => {
  const s = await editorSetup(t)
  assert.equal(s.host.querySelectorAll('.image-sequence-player-frame img').length, 2, '预加载所有帧，切换时不重复取址')
  await s.click('后移第 1 帧')
  assert.equal(s.host.querySelector('[data-sequence-clip]')?.getAttribute('data-sequence-clip'), 'b')
  await s.input('第 1 帧时长（毫秒）', '253', true)
  assert.equal((s.host.querySelector('[aria-label="第 1 帧时长（毫秒）"]') as HTMLInputElement).value, '250')
  await s.button('播放设置')
  assert.equal(s.host.querySelector('select[aria-label="循环播放"]'), null, '不使用系统原生下拉')
  await s.input('统一帧率', '12')
  await React.act(async () => (Array.from(s.host.querySelectorAll('button')).find(button => button.textContent === '应用全部') as HTMLButtonElement).click())
  await s.choose('循环播放', '指定播放次数')
  await React.act(async () => (Array.from(s.host.querySelectorAll('button')).find(button => button.textContent === '保存序列') as HTMLButtonElement).click())
  assert.deepEqual(s.saved[0][0].map((clip: any) => [clip.id, clip.startMs, clip.durationMs]), [['b', 0, 80], ['a', 80, 80]])
  assert.equal(s.saved[0][1], 1)
  await s.click('删除第 1 帧')
  await s.click('删除第 1 帧')
  assert.match(s.host.textContent!, /保存后，容器会移除所有序列帧/)
  await React.act(async () => (Array.from(s.host.querySelectorAll('button')).find(button => button.textContent === '清空序列') as HTMLButtonElement).click())
  assert.deepEqual(s.saved[1][0], [])
})

test('排序后切换阿语和德语仍保存相同的帧、时长和裁剪位置', async t => {
  const s = await editorSetup(t)
  await s.click('后移第 1 帧')
  await s.input('第 1 帧时长（毫秒）', '251', true)
  await s.button('裁剪填满')
  const crop = s.host.querySelector<HTMLInputElement>('[aria-label="水平裁剪位置"]')!
  await React.act(async () => { crop.focus(); await s.i18n.changeLanguage('ar') })
  assert.equal(document.activeElement, crop)
  assert.equal(crop.dir, 'ltr')
  assert.equal(crop.getAttribute('aria-label'), s.i18n.t('videoEdit.gif.cropX'))
  await s.input(s.i18n.t('videoEdit.gif.cropX'), '75')
  await React.act(async () => { await s.i18n.changeLanguage('de-DE') })
  await s.button(s.i18n.t('videoEdit.gif.save'))
  assert.deepEqual(s.saved[0][0].map((frame: VideoTimelineClip) => [frame.title, frame.startMs, frame.durationMs]), [['B', 0, 250], ['A', 250, 100]])
  assert.equal(s.saved[0][3].positionX, 0.75)
})
