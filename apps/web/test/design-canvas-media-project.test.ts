/**
 * [INPUT]: 依赖画布组件、工程状态和 DOM 指针事件。
 * [OUTPUT]: 验证拖动中切换界面语言仍导入原素材。验证素材拖入工程、保留原节点和撤销行为。
 * [POS]: 媒体工程交互回归；设计图片状态不阻断非图片轨道编辑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { CanvasDocument, CanvasNode, MediaProjectCanvasNode } from '@monkeyai/protocol'
import { applyCanvasOperation } from '../../design-provider/src/canvas/store.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

let i18n: Awaited<ReturnType<typeof initTestI18n>>
before(async () => { i18n = await initTestI18n('zh-CN', 'ar') })

const base = { x: 800, y: 0, width: 100, height: 100, zIndex: 1 }
const image: CanvasNode = { ...base, id: 'image', type: 'image', source: 'assets/images/frame.png' }
const video: CanvasNode = { ...base, id: 'video', type: 'video', source: 'assets/videos/movie.mp4', durationMs: 8000, trimStartMs: 1000, trimEndMs: 5000 }
const audio: CanvasNode = { ...base, id: 'audio', type: 'audio', source: 'assets/audio/music.wav', durationMs: 12000 }
const project: MediaProjectCanvasNode = { ...base, id: 'project', type: 'media-project', projectKind: 'video', x: 0, width: 500, height: 300, durationMs: 0, tracks: [] }

test('real canvas pointer drags import media into the project without moving originals and support undo', async t => {
  const dom = createMarkdownDom()
  const previousResize = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
  let persisted: CanvasDocument = { schemaVersion: 1, id: 'canvas', title: '工程', nodes: [project, image, video, audio], createdAt: 1, updatedAt: 1 }
  const operations: any[] = []
  const errors: unknown[] = []
  let navigation: any
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, input: any) => {
      if (name === 'canvas_get') return { document: structuredClone(persisted) }
      if (name === 'canvas_select') return {}
      if (name === 'canvas_apply') {
        operations.push(input.operation)
        persisted = applyCanvasOperation(persisted, input.operation, persisted.updatedAt + 1)
        return { document: structuredClone(persisted) }
      }
      throw new Error(`Unexpected call: ${name}`)
    } },
    '@/services/acp': {
      connect: async () => ({ request: async () => ({ kind: 'unavailable', reason: 'missing' }) }),
      onConnection: () => () => {},
    },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'web', platform: 'linux' } },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    'sonner': { toast: { success() {}, error() {}, info() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: wrapper, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: wrapper, DropdownMenuSeparator: () => null },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigation = props; return null } },
    './CanvasAssetSidebar': { canvasLayers: () => [], CanvasAssetSidebar: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts() {} },
    './VideoTools': { VideoNodeContent: () => null, VideoPromptComposer: () => null },
    './AudioNodeContent': { AudioNodeContent: () => null },
    './MediaProjectTools': { MediaProjectNodeContent: () => null },
  })
  const { useDesignCanvas } = loader.load(loader.source('entities/design-canvas/store.ts'))
  useDesignCanvas.setState({ documents: { s: structuredClone(persisted) } })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    useDesignCanvas.getState().reset()
    if (previousResize) Object.defineProperty(globalThis, 'ResizeObserver', previousResize)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  const openedProjects: string[] = []
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/canvas', agentRunning: true, onOpenMediaProject: (nodeId: string) => openedProjects.push(nodeId) })))
  const viewport = container.querySelector<HTMLElement>('.design-canvas-viewport')!
  viewport.setPointerCapture = () => {}; viewport.hasPointerCapture = () => false
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 900 })
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 700 })
  await React.act(async () => navigation.onView({ x: 100, y: 80 }, .5, 'custom'))
  const pointer = (target: Element, type: string, x: number, y: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  })
  const projectElement = () => container.querySelector('[data-canvas-node="project"]')!
  const exportJobs = loader.load(loader.source('features/design-canvas/media-project-export-jobs.ts')).useMediaProjectExportJobs as typeof import('../src/features/design-canvas/media-project-export-jobs.ts').useMediaProjectExportJobs
  await React.act(async () => exportJobs.setState({ jobs: { [JSON.stringify(['s', 'project'])]: { id: 'export', sessionId: 's', nodeId: 'project', projectKind: 'video', title: '工程', destination: 'local', format: 'mp4', width: 1280, height: 720, status: 'running', progress: { phase: 'rendering', progress: .42 } } } }))
  const exportStatus = projectElement().querySelector('.media-project-export-status')!
  assert.ok(exportStatus.closest('.media-project-node-heading'))
  assert.equal(exportStatus.closest('.design-canvas-node-content'), null, '导出状态必须在内容层外，不能覆盖或拦截预览')
  assert.equal(projectElement().querySelector('.design-canvas-node-content.is-processing'), null, '导出不能把工程预览模糊或锁定')
  assert.equal(projectElement().querySelector<HTMLElement>('.media-project-node-heading')!.style.width, '250px', '标题行宽度随画布缩放换算，文字保持屏幕尺寸')
  await React.act(async () => useDesignCanvas.getState().select('s', ['project'], 'project'))
  const selectedToolbar = container.querySelector('.media-project-toolbar')!
  assert.ok(selectedToolbar.querySelector('.media-project-export-status'), '选中工程的状态必须进入工具栏，不能被同位置工具栏遮挡')
  assert.equal(projectElement().querySelector('.media-project-export-status'), null, '选中时不重复渲染会被挡住的标题状态')
  assert.equal(container.querySelectorAll('[aria-label="媒体工程后台导出进度"]').length, 1)
  await React.act(async () => navigation.onView({ x: 100, y: 30 }, .5, 'custom'))
  assert.ok(container.querySelector('.media-project-toolbar.is-below .media-project-export-status'), '靠近顶部时，下方工具栏也必须展示状态')
  await React.act(async () => navigation.onView({ x: 100, y: 80 }, .5, 'custom'))
  await React.act(async () => useDesignCanvas.getState().select('s', ['project', 'image'], 'project'))
  assert.equal(container.querySelector('.media-project-toolbar'), null)
  assert.ok(projectElement().querySelector('.media-project-node-heading .media-project-export-status'), '多选时使用独立标题状态')
  await React.act(async () => useDesignCanvas.getState().select('s', [], undefined))
  assert.ok(projectElement().querySelector('.media-project-node-heading .media-project-export-status'), '取消选中后恢复容器外标题状态')
  await React.act(async () => projectElement().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  assert.deepEqual(openedProjects, ['project'], '双击交给页面导航，不在画布内挂载编辑器')
  assert.equal(container.querySelector('.media-project-editor'), null)
  const latestProject = () => persisted.nodes.find(node => node.id === 'project') as MediaProjectCanvasNode
  const start = async (id = 'image', selection = [id]) => {
    await React.act(async () => useDesignCanvas.getState().select('s', selection, id))
    await pointer(container.querySelector(`[data-canvas-node="${id}"]`)!, 'pointerdown', 520, 100)
    await pointer(viewport, 'pointermove', 150, 130)
  }
  const undo = () => React.act(async () => useDesignCanvas.getState().undo('s'))

  await start()
  assert.ok(projectElement().classList.contains('is-media-project-drop-target'))
  assert.match(projectElement().textContent!, /松手添加到视频工程/)
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(projectElement().querySelector('.media-project-drop-hint')?.textContent, i18n.t('canvasAssets.tools.dropVideo'))
  assert.ok(projectElement().classList.contains('is-media-project-drop-target'))
  await pointer(viewport, 'pointerup', 150, 130)
  await React.act(async () => { await i18n.changeLanguage('zh-CN') })
  assert.equal(latestProject().tracks[0].clips[0].kind, 'image')
  assert.equal(latestProject().durationMs, 3000)
  assert.deepEqual(persisted.nodes.find(node => node.id === 'image'), image, '原素材位置与归属不变')
  assert.equal(operations.length, 1, '导入只产生一次可撤销的工程更新')
  await undo()
  assert.equal(latestProject().tracks.length, 0)
  await React.act(async () => useDesignCanvas.getState().redo('s'))
  assert.equal(latestProject().tracks[0].clips.length, 1)
  await undo()

  await start('video', ['video', 'image', 'audio'])
  await pointer(viewport, 'pointerup', 150, 130)
  const visuals = latestProject().tracks.filter(track => track.kind === 'video')
  const sound = latestProject().tracks.find(track => track.kind === 'audio')!
  assert.deepEqual(visuals.map(track => track.clips.map(clip => [clip.kind, clip.startMs, clip.durationMs])), [[['image', 0, 3000]], [['video', 0, 4000]]], '画布导入的图片与视频分别进入独立轨道')
  const videoClip = visuals[1]!.clips[0]!
  assert.equal(videoClip.kind === 'video' && videoClip.sourceStartMs, 1000)
  assert.equal(sound.clips[0].durationMs, 12000)
  assert.equal(latestProject().durationMs, 12000)
  assert.deepEqual(persisted.nodes.slice(1), [image, video, audio])
  await undo()

  await start()
  const count = operations.length
  await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await pointer(viewport, 'pointerup', 150, 130)
  assert.equal(operations.length, count, 'Escape 取消导入与位置变更')
  await start()
  await pointer(viewport, 'pointercancel', 150, 130)
  assert.equal(latestProject().tracks.length, 0, 'pointercancel 不导入')
  await undo()

  await start()
  await React.act(async () => useDesignCanvas.setState({ processing: { s: { project: true } } }))
  assert.equal(projectElement().classList.contains('is-media-project-drop-target'), false)
  await pointer(viewport, 'pointerup', 150, 130)
  assert.equal(latestProject().tracks.length, 0, '松手时重新检查目标是否忙碌')
  await React.act(async () => useDesignCanvas.setState({ processing: {} }))
  await undo()

  await start()
  await React.act(async () => useDesignCanvas.setState({ processing: { s: { image: true } } }))
  await pointer(viewport, 'pointerup', 150, 130)
  assert.equal(latestProject().tracks.length, 0)
  assert.deepEqual(persisted.nodes.find(node => node.id === 'image'), image, '来源忙碌时取消操作')
  await React.act(async () => useDesignCanvas.setState({ processing: {} }))

  await pointer(container.querySelector('[data-canvas-node="image"]')!, 'pointerdown', 520, 100)
  await pointer(viewport, 'pointerup', 520, 100)
  assert.equal(latestProject().tracks.length, 0, '单击不会导入')
  await start()
  await pointer(viewport, 'pointerup', 750, 600)
  assert.equal(latestProject().tracks.length, 0)
  assert.notEqual(persisted.nodes.find(node => node.id === 'image')!.x, image.x, '松手在工程外仍正常移动')
  assert.deepEqual(errors, [])
})
