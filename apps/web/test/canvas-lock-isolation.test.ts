/**
 * [INPUT]: 依赖真实画布状态、React DOM、账号订阅替身和可控媒体任务。
 * [OUTPUT]: 验证长 GIF 跨语言确认时的起点与焦点、整图设备的文件导入边界及不同容器与会话的任务锁；生成中的图片不把标注画在点阵上面。
 * [POS]: 画布并发操作回归；媒体输入直接提供 Blob，宿主显式提供本机设备目标。
 * 验证分离产物沿用发起语言，失败通知使用当前语言。验证带音轨的视频下载在切换语言后按当前语言说明字幕字体错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { CanvasDocument, CanvasNode, MediaProjectTrack } from '@monkeyai/protocol'
import { applyCanvasOperation } from '../../design-provider/src/canvas/store.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

const base = { x: 0, y: 0, width: 200, height: 100, zIndex: 1 }
const textStyle = { fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#000000', textAlign: 'left' as const, lineHeight: 1.5, letterSpacing: 0 }
const tracks: MediaProjectTrack[] = [{ id: 'track', kind: 'audio', name: '音频', clips: [{ id: 'clip', kind: 'audio', source: 'assets/audio/audio.wav', startMs: 0, durationMs: 1000 }] }]
const nodes: CanvasNode[] = [
  { ...base, id: 'image', type: 'image', source: 'assets/images/image.png' },
  { ...base, id: 'empty-image', type: 'image', source: 'assets/images/empty.svg', empty: true },
  { ...base, id: 'gif-a', type: 'image', source: 'assets/images/a.gif' },
  { ...base, id: 'gif-b', type: 'image', source: 'assets/images/b.gif' },
  { ...base, id: 'video-a', type: 'video', title: 'video-a', source: 'assets/videos/a.mp4', durationMs: 5000, versions: [{ id: 'old', source: 'assets/videos/old.mp4', createdAt: 1, action: 'generated' }] },
  { ...base, id: 'video-b', type: 'video', title: 'video-b', source: 'assets/videos/b.mp4', durationMs: 5000 },
  { ...base, id: 'empty-video', type: 'video', empty: true },
  { ...base, id: 'sequence', type: 'video', durationMs: 1000, clips: [{ id: 'frame', source: 'assets/images/frame.png', startMs: 0, durationMs: 1000 }] },
  { ...base, id: 'audio', type: 'audio', source: 'assets/audio/audio.wav', durationMs: 5000 },
  { ...base, ...textStyle, id: 'text', type: 'text', content: '文本' },
  { ...base, id: 'html', type: 'html', entry: 'artifacts/html/index.html' },
  { ...base, id: 'slide', type: 'html', entry: 'artifacts/slide/index.html', slideIndex: 1 },
  { ...base, id: 'video-project', type: 'media-project', projectKind: 'video', tracks, durationMs: 1000 },
  { ...base, id: 'audio-project', type: 'media-project', projectKind: 'audio', tracks, durationMs: 1000 },
  { ...base, id: 'group', type: 'group' },
].map((node, index) => ({ ...node, x: index * 1000 })) as CanvasNode[]

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function fixture(t: TestContext, imagesOnly = false, gif = { durationMs: 1000, maxDurationMs: 10000 }) {
  const i18n = await initTestI18n('zh-CN', 'ar')
  const gifRequests: Array<{ nodeId: string; language: string; startMs?: number }> = []
  const dom = createMarkdownDom()
  const previousReader = Object.getOwnPropertyDescriptor(globalThis, 'FileReader')
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: window.FileReader })
  let persisted: CanvasDocument = { schemaVersion: 1, id: 'canvas', title: '锁隔离', nodes: structuredClone(nodes), createdAt: 1, updatedAt: 1 }
  const splitOptions: Array<{ name: string; names: { video: string; audio: string; silent: string } }> = []
  const splitAlerts: string[] = []
  const audioJobs = new Map<string, ReturnType<typeof deferred<any>>>()
  const frameJobs = new Map<string, ReturnType<typeof deferred<string>>>()
  const gifJobs = new Map<string, ReturnType<typeof deferred<any>>>()
  const audioImported = deferred<void>()
  const errors: unknown[] = []
  const toastErrors: string[] = []
  let navigation: any
  let outputs = 0
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...props }: any) => React.createElement('button', { onClick, disabled, 'aria-label': props['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, input: any) => {
      if (name === 'canvas_get') return { document: structuredClone(persisted) }
      if (name === 'canvas_select') return {}
      if (name === 'canvas_apply') {
        persisted = applyCanvasOperation(persisted, input.operation, persisted.updatedAt + 1)
        return { document: structuredClone(persisted) }
      }
      if (name === 'canvas_inspect_gif') return { frameCount: 10, ...gif, loopCount: 1 }
      if (name === 'canvas_expand_gif_timeline') {
        gifRequests.push(input)
        const job = deferred<any>(); gifJobs.set(input.nodeId, job)
        await job.promise
        return { document: structuredClone(persisted), nodeIds: [], frameCount: 10, durationMs: 1000 }
      }
      if (name === 'canvas_import_extracted_media') {
        const added = (['video', 'audio'] as const).map(type => ({ ...base, ...input, id: `output-${++outputs}`, type, source: `${outputs}.${type === 'video' ? 'mp4' : 'wav'}` })) as CanvasNode[]
        persisted = { ...persisted, nodes: [...persisted.nodes, ...added], updatedAt: persisted.updatedAt + 1 }
        audioImported.resolve()
        return { document: structuredClone(persisted), nodeIds: added.map(node => node.id) }
      }
      if (name.startsWith('canvas_import_')) {
        const type = name.slice('canvas_import_'.length) as 'image' | 'video' | 'audio'
        const node = { ...base, ...input, id: `output-${++outputs}`, type, source: `${outputs}.${type === 'image' ? 'png' : type === 'video' ? 'mp4' : 'wav'}` } as CanvasNode
        persisted = { ...persisted, nodes: [...persisted.nodes, node], updatedAt: persisted.updatedAt + 1 }
        if (type === 'audio') audioImported.resolve()
        return { document: structuredClone(persisted), nodeIds: [node.id] }
      }
      throw new Error(`Unexpected call: ${name}`)
    } },
    '@/services/acp': { onConnection: () => () => {}, connect: async () => ({ request: async (_name: string, input: any) => ({ url: input.path, kind: 'unavailable', reason: 'unsupported' }) }) },
    ...(imagesOnly ? { '@/services/acp/capability-writes': { clientCapabilityWrites: {
      imageOnly: () => true, available: () => true, catalogAvailable: () => true, supportsTool: (tool: string) => tool === 'canvas_import_image',
      subscribe: () => () => {},
    } } } : {}),
    '@/services/host': { windowTarget: () => imagesOnly ? { transport: 'relay' } : undefined, host: { kind: 'web', platform: 'linux' } },
    '@/entities/account/store': { useAuth: Object.assign((selector: (state: { account: null }) => unknown) => selector({ account: null }), { getState: () => ({ account: null }) }) },
    '@/shared/notify-error': { notifyError: (error: unknown, title?: string) => { errors.push(error); if (title) splitAlerts.push(title) } },
    'sonner': { toast: { success() {}, error(message: string) { toastErrors.push(message) }, info() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigation = props; return null } },
    './CanvasAssetSidebar': { canvasLayers: () => [], CanvasAssetSidebar: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './MediaProjectExportStatus': { MediaProjectExportStatus: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
    './media-project-canvas-export': { withCanvasMediaFile: async (_tool: string, _sessionId: string, _file: File, _mime: string, _signal: AbortSignal, commit: (id: string) => Promise<unknown>) => commit('upload') },
    './audio-extraction': { extractAudioFromVideo: async (_blob: Blob, options: any) => {
      splitOptions.push(options); const job = deferred<any>(); audioJobs.set(options.name, job); return job.promise
    } },
    './VideoTools': { VideoNodeContent: () => null, VideoPromptComposer: () => null, captureVideoFrame: async (url: string) => { const job = deferred<string>(); frameJobs.set(url, job); return job.promise }, VideoFrameDialog: ({ node, onClose, onConfirm, busy }: any) => React.createElement('div', { 'data-frame-dialog': node.id, 'data-busy': String(busy) },
      React.createElement('button', { onClick: onClose }, '关闭截帧'), React.createElement('button', { disabled: busy, onClick: () => onConfirm(1000) }, '确认截帧')) },
    './TextWhiteboard': { TextNodeCard: () => null, TextWhiteboardEditor: () => null, TextWhiteboardPreview: () => null },
    './AudioNodeContent': { AudioNodeContent: () => null },
    './MediaProjectTools': { MediaProjectNodeContent: () => null },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.setState({ documents: { s: structuredClone(persisted) } })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div'); document.body.append(container)
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => {
      for (const job of [...audioJobs.values(), ...frameJobs.values(), ...gifJobs.values()]) job.reject(new Error('cleanup'))
      await Promise.resolve()
    })
    await React.act(async () => root.unmount())
    useDesignCanvas.getState().reset()
    if (previousReader) Object.defineProperty(globalThis, 'FileReader', previousReader)
    else Reflect.deleteProperty(globalThis, 'FileReader')
    dom.close()
  })
  let sessionId = 's'
  const render = async (id: string) => {
    sessionId = id
    await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId, designPath: '.monkeyai/design/canvas', agentRunning: true, onOpenMediaProject() {} })))
  }
  await render('s')
  const viewport = container.querySelector<HTMLElement>('.design-canvas-viewport')!
  viewport.setPointerCapture = () => {}; viewport.hasPointerCapture = () => false
  await React.act(async () => navigation.onView({ x: 0, y: 0 }, 1, 'custom'))
  const select = (id: string) => React.act(async () => useDesignCanvas.getState().select(sessionId, [id], id))
  const click = (label: string) => React.act(async () => {
    const element = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)
    assert.ok(element, `找不到按钮 ${label}`); element.click()
  })
  const pointer = (target: Element, type: string, x: number, y: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 }); target.dispatchEvent(event)
  })
  return { container, i18n, gifRequests, useDesignCanvas, viewport, render, select, click, pointer, audioJobs, frameJobs, gifJobs, audioImported, errors, toastErrors, loader, splitOptions, splitAlerts }
}

test('读取素材期间切换语言，分离产物沿用点击时的名称，失败通知按新语言显示', async t => {
  const f = await fixture(t)
  const files = f.loader.load(f.loader.source('services/acp/files.ts'))
  const reading = deferred<void>(), source = deferred<Blob>()
  t.mock.method(files.clientFiles, 'readBlob', async () => { reading.resolve(); return source.promise })
  await f.select('video-a')
  await f.click('音频分离')
  await reading.promise
  await React.act(async () => { await f.i18n.changeLanguage('ar'); source.resolve(new Blob(['video'])) })
  assert.deepEqual(f.splitOptions[0]?.names, { video: '视频', audio: '音频', silent: '无声' })
  await React.act(async () => f.audioJobs.get('video-a')!.reject(new Error('canvas_extract_no_audio')))
  assert.equal(f.splitAlerts.at(-1), f.i18n.t('videoEdit.separateFailed'))
  assert.equal(f.useDesignCanvas.getState().documents.s.nodes.some((n: CanvasDocument['nodes'][number]) => n.id.startsWith('output-')), false)
})

test('下载带音轨的视频时切换语言，迟到的字幕字体错误按当前语言显示', async t => {
  const f = await fixture(t)
  const doc: CanvasDocument = f.useDesignCanvas.getState().documents.s
  const track = { id: 'sound', source: 'audio.wav', startMs: 0, sourceStartMs: 0, sourceEndMs: 500, sourceDurationMs: 1000, volume: 1 }
  await React.act(async () => f.useDesignCanvas.setState({ documents: { s: { ...doc, nodes: doc.nodes.map(n => n.id === 'video-a' ? { ...n, audioTracks: [track] } : n) } } }))
  const files = f.loader.load(f.loader.source('services/acp/files.ts'))
  t.mock.method(files.clientFiles, 'readBlob', async () => new Blob(['video']))
  const { MediaProjectFontError } = f.loader.load(f.loader.source('features/design-canvas/media-project-fonts.ts'))
  const exporter = f.loader.load(f.loader.source('features/design-canvas/video-audio-export.ts'))
  const started = deferred<void>(), encoding = deferred<Blob>()
  t.mock.method(exporter, 'exportVideoWithAudio', async () => { started.resolve(); return encoding.promise })
  await f.select('video-a')
  const download = f.container.querySelector<HTMLButtonElement>('button.design-canvas-node-download')!
  await React.act(async () => { download.click(); await started.promise })
  await React.act(async () => { await f.i18n.changeLanguage('ar') })
  await React.act(async () => { encoding.reject(new MediaProjectFontError('loadFailed')); await Promise.resolve() })
  assert.equal(f.toastErrors.at(-1), f.i18n.t('mediaInspector.textStyle.loadFailed'))
  assert.deepEqual(f.errors, [])
})

test('first-frame generation stays inside its existing placeholder without rendering a third image container', async t => {
  const f = await fixture(t)
  const first = { ...nodes.find(node => node.id === 'empty-image')!, title: '首帧01', x: 0 }, video = { ...nodes.find(node => node.id === 'empty-video')!, title: '视频01', x: 250 }
  await React.act(async () => f.useDesignCanvas.setState({
    documents: { s: { ...f.useDesignCanvas.getState().documents.s, nodes: [first, video] } },
    activity: { s: { sessionId: 's', revision: 1, tasks: [{ nodeId: first.id, kind: 'generating' }] } },
  }))
  assert.equal(f.container.querySelectorAll('[data-canvas-node]').length, 2)
  assert.equal(f.container.querySelectorAll('[data-canvas-node].is-image').length, 1)
  assert.match(f.container.querySelector(`[data-canvas-node="${first.id}"]`)!.textContent!, /图片生成中/)
  assert.ok(f.container.querySelector(`[data-canvas-node="${first.id}"] [data-slot="image-generation"]`), '图片生成中的容器使用点阵表面')
  assert.equal(f.container.querySelector(`[data-canvas-node="${video.id}"] [data-slot="image-generation"]`), null)
  assert.doesNotMatch(f.container.querySelector(`[data-canvas-node="${video.id}"]`)!.textContent!, /图片生成中/)
  assert.equal(f.container.querySelector('.design-canvas-generation-placeholder'), null, '状态占位应覆盖原首帧内容，不在旁边冒出另一个卡片')
  await React.act(async () => f.useDesignCanvas.setState({
    documents: { s: { ...f.useDesignCanvas.getState().documents.s, nodes: [{ ...first, source: 'assets/images/finished.png', empty: undefined }, video] } },
    activity: { s: { sessionId: 's', revision: 2, tasks: [] } },
  }))
  assert.equal(f.container.querySelectorAll('[data-canvas-node]').length, 2)
  assert.equal(f.container.querySelectorAll('[data-canvas-node].is-image').length, 1)
  assert.doesNotMatch(f.container.querySelector(`[data-canvas-node="${first.id}"]`)!.textContent!, /图片生成中/)
})

test('generating image keeps saved markups off the dither surface', async t => {
  const f = await fixture(t)
  const marked = {
    ...nodes.find(node => node.id === 'image')!,
    markups: [{ id: 'stroke', kind: 'brush' as const, color: '#E23D3D', size: 0.02, opacity: 1, points: [{ x: 0.2, y: 0.2 }, { x: 0.45, y: 0.3 }] }],
  }
  await React.act(async () => f.useDesignCanvas.setState({
    documents: { s: { ...f.useDesignCanvas.getState().documents.s, nodes: [marked] } },
    activity: { s: { sessionId: 's', revision: 1, tasks: [{ nodeId: marked.id, kind: 'generating' }] } },
  }))
  const generating = f.container.querySelector(`[data-canvas-node="${marked.id}"]`)!
  assert.ok(generating.querySelector('[data-slot="image-generation"]'), '生成中使用点阵表面')
  assert.equal(generating.querySelector('[aria-label="图片标注"]'), null, '标注不能画在点阵上面')
  await React.act(async () => f.useDesignCanvas.setState({
    activity: { s: { sessionId: 's', revision: 2, tasks: [] } },
  }))
  assert.ok(f.container.querySelector(`[data-canvas-node="${marked.id}"] [aria-label="图片标注"]`), '生成结束后标注回到原容器')
})

test('all lock sources stay isolated by container and session for every node type', async t => {
  const f = await fixture(t)
  for (const source of ['processing', 'generating', 'activity', 'agentProcessing', 'locked'] as const) {
    for (const target of nodes) {
      await React.act(async () => f.useDesignCanvas.setState({
        documents: { s: { ...f.useDesignCanvas.getState().documents.s, nodes: nodes.map(node => ({ ...node, locked: source === 'locked' && node.id === target.id })) }, other: { ...f.useDesignCanvas.getState().documents.s, nodes } },
        processing: source === 'processing' ? { s: { [target.id]: true } } : {},
        generating: source === 'generating' ? { s: { [target.id]: true } } : {},
        agentProcessing: source === 'agentProcessing' ? { s: { [target.id]: true } } : {},
        activity: source === 'activity' ? { s: { sessionId: 's', revision: 1, tasks: [{ nodeId: target.id, kind: 'processing' }] } } : {},
      }))
      for (const candidate of nodes) {
        assert.equal(f.useDesignCanvas.getState().isNodeBusy('s', candidate.id), candidate.id === target.id, `${source}: ${target.id} 与 ${candidate.id} 隔离`)
        assert.equal(f.useDesignCanvas.getState().isNodeBusy('other', candidate.id), false, '不同会话隔离')
      }
    }
  }
  await React.act(async () => f.useDesignCanvas.setState({
    documents: { s: { ...f.useDesignCanvas.getState().documents.s, nodes: nodes.map(node => node.id === 'html' ? { ...node, draft: true } : node) } },
    processing: {}, generating: {}, activity: {}, agentProcessing: {},
  }))
  assert.equal(f.useDesignCanvas.getState().isNodeBusy('s', 'html'), true)
  assert.equal(f.useDesignCanvas.getState().isNodeBusy('s', 'slide'), false, 'HTML 草稿不应锁住另一个页面')
})

test('every idle container remains draggable while any other container is busy', async t => {
  const f = await fixture(t)
  for (const target of nodes) {
    await React.act(async () => f.useDesignCanvas.getState().activityChanged({ sessionId: 's', revision: Date.now(), tasks: [{ nodeId: target.id, kind: 'processing' }] }))
    assert.equal(f.container.querySelector(`[data-canvas-node="${target.id}"]`)?.getAttribute('aria-disabled'), 'true')
    for (const idle of nodes.filter(node => node.id !== target.id)) {
      await f.select(idle.id)
      const element = f.container.querySelector(`[data-canvas-node="${idle.id}"]`)!
      assert.equal(element.getAttribute('aria-disabled'), 'false', `${target.id} 不应锁住 ${idle.id}`)
      const original = f.useDesignCanvas.getState().documents.s.nodes.find((node: CanvasNode) => node.id === idle.id)!
      await f.pointer(element, 'pointerdown', original.x + 20, original.y + 20)
      await f.pointer(f.viewport, 'pointermove', original.x + 40, original.y + 40)
      await f.pointer(f.viewport, 'pointermove', original.x + 60, original.y + 60)
      await f.pointer(f.viewport, 'pointerup', original.x + 60, original.y + 60)
      const moved = f.useDesignCanvas.getState().documents.s.nodes.find((node: CanvasNode) => node.id === idle.id)!
      assert.equal(moved.x, original.x + 40, `${target.id} 处理中仍可拖动 ${idle.id}: ${f.errors.map(String).join(', ')}`)
      await React.act(async () => f.useDesignCanvas.getState().undo('s'))
    }
  }
  assert.deepEqual(f.errors, [])
})

test('busy media and HTML toolbars reflect their own lock without disabling idle peers', async t => {
  const f = await fixture(t)
  for (const [id, labels] of [
    ['video-a', ['音频分离', '删除', '版本 1']], ['audio', ['剪辑', '删除']],
    ['video-project', ['打开工程', '导出…', '删除']], ['audio-project', ['打开工程', '导出…', '删除']], ['html', ['编辑']],
  ] as const) {
    await f.select(id)
    for (const busy of [true, false]) {
      await React.act(async () => f.useDesignCanvas.setState({ processing: { s: busy ? { [id]: true } : { image: true } } }))
      const toolbar = f.container.querySelector('[role="toolbar"]')!
      for (const label of labels) {
        const button = [...toolbar.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === label || label === '版本 1' && item.textContent?.startsWith(label))
        assert.ok(button, `${id}: ${label}`)
        assert.equal(button.disabled, busy, `${id}: ${label} 只根据自身状态禁用`)
      }
    }
  }
})

test('audio separation is isolated per video and one completion cannot unlock another job', async t => {
  const f = await fixture(t)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, blob: async () => new Blob(['video']) } as Response)
  t.after(() => { globalThis.fetch = originalFetch })
  await f.select('video-a'); await f.click('音频分离')
  assert.ok(f.audioJobs.has('video-a'), f.errors.map(String).join('; '))
  await f.select('video-b')
  const button = [...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '音频分离')!
  assert.equal(button.disabled, false, '另一个视频分离中不应禁用当前视频')
  await f.click('音频分离')
  assert.ok(f.audioJobs.has('video-b'))
  await React.act(async () => f.audioJobs.get('video-a')!.reject(new Error('first failed')))
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '分离中…')?.disabled, true)
  await React.act(async () => {
    f.audioJobs.get('video-b')!.resolve({ audioFile: new window.File(['RIFF'], 'b.wav', { type: 'audio/wav' }), videoFile: new window.File(['video'], 'b.mp4', { type: 'video/mp4' }), durationMs: 5000 })
    await f.audioImported.promise
  })
  await f.select('video-b')
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '音频分离')?.disabled, false)
})

test('local media task locks distinguish identical node IDs across sessions', async t => {
  const f = await fixture(t)
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, blob: async () => new Blob(['video']) } as Response)
  t.after(() => { globalThis.fetch = originalFetch })
  await f.select('video-a'); await f.click('音频分离')
  const first = f.audioJobs.get('video-a')!
  await f.render('other'); await f.select('video-a')
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '音频分离')?.disabled, false)
  await f.click('音频分离')
  const second = f.audioJobs.get('video-a')!
  assert.notEqual(first, second)
  await React.act(async () => first.reject(new Error('old session finished')))
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '分离中…')?.disabled, true)
  await React.act(async () => second.reject(new Error('current session finished')))
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '音频分离')?.disabled, false)
})

test('GIF expansion is isolated per image and failure only releases that image', async t => {
  const f = await fixture(t)
  await f.select('gif-a'); await f.click('时间轴编辑')
  assert.ok(f.gifJobs.has('gif-a'))
  await f.select('gif-b'); await f.click('时间轴编辑')
  assert.ok(f.gifJobs.has('gif-b'), '另一张 GIF 分帧中仍能处理当前 GIF')
  await React.act(async () => f.gifJobs.get('gif-a')!.reject(new Error('first failed')))
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '分帧中…')?.disabled, true)
  await React.act(async () => f.gifJobs.get('gif-b')!.resolve({}))
  await f.select('gif-b')
  assert.equal([...f.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '时间轴编辑')?.disabled, false)
})

test('长 GIF 的区间与请求语言在确认时写入，切换语言保留起点和键盘焦点', async t => {
  const f = await fixture(t, false, { durationMs: 19000, maxDurationMs: 6000 })
  await f.select('gif-a'); await f.click('时间轴编辑')
  const slider = f.container.querySelector<HTMLInputElement>('#gif-timeline-start')!
  assert.equal(slider.max, '13000')
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(slider, '3200')
    slider.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => { await f.i18n.changeLanguage('ar') })
  assert.equal(slider.value, '3200')
  assert.equal(slider.dir, 'ltr')
  assert.equal(document.activeElement, slider)
  const seconds = new Intl.NumberFormat('ar', { style: 'unit', unit: 'second', maximumFractionDigits: 2 })
  assert.equal(slider.getAttribute('aria-valuetext'), seconds.format(3.2))
  assert.ok(f.container.querySelector('#gif-timeline-title')!.textContent!.match(/[؀-ۿ]/u))
  assert.deepEqual(f.gifRequests, [])
  await f.click(f.i18n.t('videoEdit.importFrames.extract'))
  assert.deepEqual(f.gifRequests.map(({ nodeId, startMs, language }) => ({ nodeId, startMs, language })), [{ nodeId: 'gif-a', startMs: 3200, language: 'ar' }])
  await React.act(async () => f.gifJobs.get('gif-a')!.resolve({}))
  assert.equal(f.container.querySelector('#gif-timeline-start'), null)
})

test('video frame capture is isolated and a finished task does not close another video dialog', async t => {
  const f = await fixture(t)
  await f.select('video-a'); await f.click('截帧'); await f.click('确认截帧')
  await f.click('关闭截帧')
  await f.select('video-b'); await f.click('截帧'); await f.click('确认截帧')
  assert.equal(f.frameJobs.size, 2, '另一视频截帧中仍能截取当前视频')
  await React.act(async () => f.frameJobs.get('.monkeyai/design/canvas/assets/videos/a.mp4')!.resolve('data:image/jpeg;base64,YQ=='))
  assert.equal(f.container.querySelector('[data-frame-dialog]')?.getAttribute('data-frame-dialog'), 'video-b')
  assert.equal(f.container.querySelector('[data-frame-dialog]')?.getAttribute('data-busy'), 'true')
  await React.act(async () => f.frameJobs.get('.monkeyai/design/canvas/assets/videos/b.mp4')!.reject(new Error('second failed')))
  assert.equal(f.container.querySelector('[data-frame-dialog]')?.getAttribute('data-busy'), 'false')
})

test('整图设备混合拖入音视频和图片时，仅图片进入读取和导入路径', async t => {
  const f = await fixture(t, true)
  const createElement = document.createElement.bind(document)
  const media: string[] = []
  t.mock.method(document, 'createElement', (tag: string, options?: ElementCreationOptions) => {
    if (tag === 'video' || tag === 'audio') media.push(tag)
    return createElement(tag, options)
  })
  const files = [new window.File(['video'], 'v.mp4', { type: 'video/mp4' }), new window.File(['audio'], 'a.wav', { type: 'audio/wav' }), new window.File(['image'], 'i.png', { type: 'image/png' })]
  const event = new window.MouseEvent('drop', { bubbles: true, clientX: 300, clientY: 400 })
  Object.defineProperty(event, 'dataTransfer', { value: { files, getData: () => '' } })
  await React.act(async () => {
    f.viewport.dispatchEvent(event)
    for (let i = 0; i < 100 && !f.useDesignCanvas.getState().documents.s.nodes.some((node: CanvasNode) => node.id === 'output-1'); i++) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  })
  assert.deepEqual(media, [])
  assert.deepEqual(f.errors.map(error => (error as Error).message), ['design_tool_unavailable', 'design_tool_unavailable'])
  assert.deepEqual(f.useDesignCanvas.getState().documents.s.nodes.filter((node: CanvasNode) => node.id.startsWith('output-')).map((node: CanvasNode) => node.type), ['image'])
})
