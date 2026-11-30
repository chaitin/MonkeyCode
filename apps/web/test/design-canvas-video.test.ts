/**
 * [INPUT]: 依赖画布组件、视频节点夹具、媒体导入回调和 React DOM。
 * [OUTPUT]: 验证视频容器的生成、跨语言重试进度、预览、编辑及分离音轨交互。
 * [POS]: 画布视频功能的组件回归，使用可控媒体替身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import { openColorField, setColorField } from './helpers/color-field.ts'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { COMPOSER_HEIGHT, CANVAS_EDGE, videoViewportInsets } from '../src/features/design-canvas/composer-geometry.ts'
import { fitSubtitleEditorView } from '../src/features/design-canvas/subtitle-editor-geometry.ts'
import { fitSessionView } from '../src/features/design-canvas/navigation-geometry.ts'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

test('video container keeps primary tools in the toolbar, secondary tools in more and reveal in context menu', async (t) => {
  const i18n = await initTestI18n('zh-CN', 'ar')
  const dom = createMarkdownDom()
  // 这里验证字幕布局而非弹簧动画；真实动效在浏览器验收。
  window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) as any
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const node = { id: 'video-1', type: 'video', title: '产品视频', source: 'assets/videos/product.mp4', x: 20, y: 30, width: 800, height: 450, zIndex: 0, durationMs: 6000, trimStartMs: 0, trimEndMs: 6000, parameters: { aspectRatio: '16:9', durationSeconds: 6 }, versions: [] }
  let navigationProps: any
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get() { return (this as HTMLElement).classList.contains('design-canvas-viewport') ? 812 : 0 } },
    clientHeight: { configurable: true, get() { return (this as HTMLElement).classList.contains('design-canvas-viewport') ? 855 : 0 } },
  })
  const operations: any[] = []
  const mediaImports: Array<{ kind: 'video' | 'audio' | 'image'; input: any }> = []
  const capturedTimes: number[] = []
  let finishSeparation!: () => void
  let releaseCapture!: (dataUrl: string) => void
  const separationDone = new Promise<void>(resolve => { finishSeparation = resolve })
  const originalFetch = globalThis.fetch
  const originalFileReader = globalThis.FileReader
  globalThis.fetch = async () => new Response(new Blob(['video'], { type: 'video/mp4' }), { status: 200 })
  globalThis.FileReader = window.FileReader
  const state: any = {
    documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, generating: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['video-1'], focusedNodeId: 'video-1' } },
    load: async () => {}, apply: async (_sessionId: string, operation: any) => { operations.push(operation) }, createVideo: async () => 'video-1', importImage: async (_sessionId: string, input: any) => { mediaImports.push({ kind: 'image', input }) }, importExtractedMedia: async (_sessionId: string, input: any) => { mediaImports.push({ kind: 'video', input: { ...input, ...input.video } }, { kind: 'audio', input: { ...input, ...input.audio, y: input.y + input.height + 96 } }); finishSeparation() }, media: async () => {}, split: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {}, syncSelection: async () => {},
  }
  let finishGeneration!: () => void
  const regenerateVideo = async () => {
    state.processing.s = { 'video-1': true }
    state.generating.s = { 'video-1': true }
    await new Promise<void>(resolve => { finishGeneration = resolve })
    state.processing.s = {}
    state.generating.s = {}
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, title: rest.title, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/product.mp4' }) }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {}, info: () => {} } },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigationProps = props; return null } },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './media-project-canvas-export': { withCanvasMediaFile: async (_tool: string, _sessionId: string, file: File, _mime: string, _signal: AbortSignal, commit: (id: string) => Promise<unknown>) => commit(`upload:${file.name}`) },
    './audio-extraction': { extractAudioFromVideo: async () => ({ audioFile: new window.File(['RIFF'], '产品视频-音频.wav', { type: 'audio/wav' }), videoFile: new window.File(['video'], '产品视频-无声.mp4', { type: 'video/mp4' }), durationMs: 6000 }) },
    './VideoColorTools': { VideoColorDialog: ({ node: video, onConfirm, onClose }: any) => React.createElement('div', { 'data-color-dialog': true },
      React.createElement('button', { 'aria-label': '应用测试调色', onClick: () => { void onConfirm({ brightness: 25 }, video.source) } }),
      React.createElement('button', { 'aria-label': '取消测试调色', onClick: onClose }),
    ) },
    './VideoTools': {
      VideoNodeContent: ({ node: videoNode }: any) => React.createElement('div', { 'data-video-content': true }, React.createElement('video', { 'data-canvas-media': videoNode.id })),
      VideoPromptComposer: ({ onAspectRatioChange, onSubmit, disabled, textOptions, frameOptions }: any) => React.createElement('div', { 'data-video-composer': true, 'data-disabled': Boolean(disabled), 'data-text-options': JSON.stringify(textOptions), 'data-frame-options': JSON.stringify(frameOptions) },
        React.createElement('input', { 'aria-label': '测试视频生成描述', defaultValue: '' }),
        React.createElement('button', { 'aria-label': '测试切换竖屏', onClick: () => onAspectRatioChange('9:16') }),
        React.createElement('button', { 'aria-label': '测试生成视频', onClick: () => { void onSubmit('生成视频', {}) } }),
      ),
      DEFAULT_VIDEO_WATERMARK: { text: 'Watermark' },
      VideoWatermarkDialog: ({ style, onClose, onConfirm }: any) => React.createElement('section', { 'data-watermark-dialog': true, style },
        React.createElement('button', { 'aria-label': '关闭测试水印', onClick: onClose }),
        React.createElement('button', { 'aria-label': '应用测试水印', onClick: () => onConfirm({ text: '测试水印' }) }),
      ),
      VideoTrimDialog: ({ onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试剪辑', onClick: () => onConfirm(1000, 4500) }, '确认剪辑'),
      VideoTimelineDialog: ({ node: timelineNode, onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试时间轴', onClick: () => onConfirm(timelineNode.clips.map((clip: any) => ({ ...clip, startMs: 500 }))) }, '确认时间轴'),
      VideoFrameDialog: ({ node: frameNode, onClose, onConfirm, busy }: any) => React.createElement('section', { 'data-frame-dialog': frameNode.id, 'data-busy': String(Boolean(busy)) },
        React.createElement('button', { 'aria-label': '关闭测试截帧', onClick: onClose }),
        React.createElement('button', { 'aria-label': '应用测试截帧', onClick: () => onConfirm(1200) }),
      ),
      VideoPreviewDialog: ({ node: previewNode, onClose }: any) => React.createElement('section', { 'data-preview-dialog': previewNode.id },
        React.createElement('button', { 'aria-label': '关闭测试预览', onClick: onClose }),
      ),
      captureVideoFrame: async (_url: string, timeMs: number) => { capturedTimes.push(timeMs); return await new Promise<string>(resolve => { releaseCapture = resolve }) },
    },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: ({ children, className }: any) => React.createElement('div', { role: 'menu', className }, children), DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); globalThis.fetch = originalFetch; globalThis.FileReader = originalFileReader; dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))

  const toolbar = container.querySelector('[aria-label="视频容器工具"]') as HTMLElement
  assert.ok(toolbar)
  assert.equal(toolbar.querySelector('.design-canvas-image-toolbar-title')?.textContent, '产品视频')
  const primaryButtons = [...toolbar.querySelectorAll('button')].filter(item => !item.closest('[role="menu"]'))
  assert.deepEqual(primaryButtons.map(item => item.textContent || item.getAttribute('aria-label')), ['预览', '剪辑', '字幕', '音轨', '调色', '音频分离', '更多视频操作'], '预览紧邻标题之后，音频分离位于顶部工具栏的更多按钮前')
  assert.equal(primaryButtons[0].previousElementSibling?.className, 'design-canvas-image-toolbar-divider', '预览是标题后的第一个工具')
  const moreMenu = toolbar.querySelector('.design-video-history-menu') as HTMLElement
  assert.ok(moreMenu)
  assert.doesNotMatch(moreMenu.textContent ?? '', /音频分离|预览|暂无.*历史版本/, '更多菜单不重复音频分离，也不显示空历史占位项和已提升到工具栏的预览')
  assert.equal(moreMenu.querySelector('.design-video-history-title'), null, '无历史版本时不显示历史分组')
  for (const label of ['水印', '截帧', '删除']) assert.ok([...moreMenu.querySelectorAll('button')].some(item => item.textContent === label), `更多菜单缺少${label}入口`)
  for (const name of ['trim', 'watermark', 'audio', 'frame', 'preview']) {
    const icon = (name === 'trim' || name === 'audio' || name === 'preview' ? toolbar : moreMenu).querySelector(`svg.design-video-tool-icon.is-${name}`)
    assert.ok(icon, `${name} 应使用细线 SVG 图标，而不是 CSS 占位形状`)
    assert.equal(icon.getAttribute('viewBox'), '0 0 24 24')
    assert.equal(icon.getAttribute('stroke'), 'currentColor')
    assert.equal(icon.getAttribute('aria-hidden'), 'true')
    assert.ok(icon.querySelector('path'))
  }
  assert.equal(toolbar.querySelectorAll('.is-trim circle').length, 2, '剪辑图标显示剪刀双环')
  assert.equal(toolbar.querySelectorAll('.is-audio ellipse').length, 2, '音频分离图标显示音符和分离边框')
  assert.equal(toolbar.querySelectorAll('.is-frame circle').length, 1, '截帧图标显示取景框中的快门')
  const previewEntry = primaryButtons[0] as HTMLButtonElement
  assert.equal(previewEntry.disabled, false, '有画面的容器可以直接预览')
  assert.equal(previewEntry.title, '', '可预览时不提示暂不支持')
  const operationsBeforePreview = operations.length
  const pausedCanvasMedia: string[] = []
  const originalMediaPause = window.HTMLMediaElement.prototype.pause
  window.HTMLMediaElement.prototype.pause = function () { pausedCanvasMedia.push(this.dataset.canvasMedia ?? '') }
  await React.act(async () => previewEntry.click())
  assert.equal(container.querySelector('[data-preview-dialog]')?.getAttribute('data-preview-dialog'), node.id, '预览把容器画面放进弹窗，而不是原地播放')
  assert.deepEqual(pausedCanvasMedia, [node.id], '打开预览先停下画布上同一容器可能正在播放的画面，避免两路声音叠在一起')
  assert.equal(operations.length, operationsBeforePreview, '预览只读，不产生任何写回')
  await React.act(async () => (primaryButtons.find(item => item.textContent === '调色') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[data-preview-dialog]'), null, '打开调色会关上预览弹窗，避免两个弹窗叠在一起')
  await React.act(async () => (container.querySelector('[aria-label="取消测试调色"]') as HTMLButtonElement).click())
  await React.act(async () => previewEntry.click())
  await React.act(async () => (container.querySelector('[aria-label="关闭测试预览"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[data-preview-dialog]'), null, '关闭后不残留预览弹窗')
  window.HTMLMediaElement.prototype.pause = originalMediaPause
  const frameEntry = [...moreMenu.querySelectorAll('button')].find(item => item.textContent === '截帧') as HTMLButtonElement
  assert.equal(frameEntry.disabled, false, '截帧可用，不再固定置灰')
  assert.equal(frameEntry.title, '', '可截帧时不再提示暂不支持')
  await React.act(async () => frameEntry.click())
  assert.equal(container.querySelector('[data-frame-dialog]')?.getAttribute('data-frame-dialog'), node.id, '截帧先打开弹窗选画面，不直接落图')
  assert.equal(mediaImports.length, 0, '打开弹窗不应产生任何图片')
  await React.act(async () => (container.querySelector('[aria-label="应用测试截帧"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[data-frame-dialog]')?.getAttribute('data-busy'), 'true', '取帧期间弹窗要显示进行中，避免重复提交')
  await React.act(async () => { releaseCapture('data:image/jpeg;base64,captured-frame') })
  await React.act(async () => { await Promise.resolve() })
  assert.deepEqual(structuredClone(mediaImports), [{ kind: 'image', input: { name: '产品视频-截帧.jpg', dataUrl: 'data:image/jpeg;base64,captured-frame', x: node.x + node.width + 96, y: node.y, width: node.width, height: node.height } }], '确认后把选中画面存成视频右侧的图片容器，容器宽高沿用视频容器')
  assert.deepEqual(capturedTimes, [1200], '取帧时间来自弹窗里的播放头')
  assert.equal(container.querySelector('[data-frame-dialog]'), null, '成功截帧后关闭弹窗')
  mediaImports.length = 0
  await React.act(async () => frameEntry.click())
  await React.act(async () => (container.querySelector('[aria-label="关闭测试截帧"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[data-frame-dialog]'), null, '取消截帧不新增图片')
  assert.equal(mediaImports.length, 0)
  state.processing.s = { 'video-1': true }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  const busyFrameEntry = [...container.querySelectorAll('[role="menu"] button')].find(item => item.textContent === '截帧') as HTMLButtonElement
  assert.equal(busyFrameEntry.disabled, true, '容器处理中不能截帧')
  assert.equal(busyFrameEntry.title, '容器正在处理，完成后即可截帧', '置灰的截帧要说明原因，不能只是一个没有解释的禁用按钮')
  state.processing.s = {}
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.equal(([...toolbar.querySelectorAll('button')].find(item => item.textContent === '预览') as HTMLButtonElement).disabled, false, '有画面时预览可用，不再是固定置灰的占位')
  assert.doesNotMatch(toolbar.textContent ?? '', /Finder|文件资源管理器|文件管理器/, '工具栏与更多菜单均不提供文件管理器入口')
  await React.act(async () => container.querySelector('[data-canvas-node="video-1"]')!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 })))
  const contextMenu = container.querySelector('[aria-label="容器操作"]')!
  assert.ok([...contextMenu.querySelectorAll('button')].some(item => /Finder|文件资源管理器|文件管理器/.test(item.textContent ?? '')), '文件管理器入口只保留在右键菜单')
  await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(container.querySelector('[aria-label="容器操作"]'), null)
  assert.doesNotMatch(toolbar.textContent ?? '', /高清|补帧|字幕消除|添加字幕/, '不应显示暂不支持的工具或旧字幕入口')
  assert.ok(container.querySelector('[data-video-composer]'), '选中视频后应显示下方生成输入框')
  const viewportSize = { width: 812, height: 855 }
  const initialFitInsets = navigationProps.fitInsets
  assert.deepEqual(initialFitInsets, videoViewportInsets(viewportSize), '默认适配必须为视频工具栏、输入框和额外留白预留空间')
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', agentRunning: true, onRegenerateVideo: regenerateVideo })))
  assert.ok(container.querySelector('[data-video-content]'), 'Agent 处理其它任务时，已生成视频不应被误判为生成中')
  state.documents.s = { nodes: [{ ...node, empty: true }], updatedAt: 2 }
  state.selected.s = { nodeIds: ['video-1'], focusedNodeId: 'video-1' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', agentRunning: true, onRegenerateVideo: regenerateVideo })))
  const emptyPreviewEntry = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '预览') as HTMLButtonElement
  assert.equal(emptyPreviewEntry.disabled, true, '残留原片的空容器也不能预览，与容器本身的画面判定一致')
  assert.equal(emptyPreviewEntry.title, '容器还没有画面，无法预览', '置灰的预览要说明原因')
  state.selected.s = { nodeIds: [] }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', agentRunning: true, onRegenerateVideo: regenerateVideo })))
  assert.equal(container.querySelector('.design-generation-state'), null, '唯一空白容器不能仅因 Agent 回复就被猜测为生成中')
  assert.ok(container.querySelector('[data-video-content]'), '空容器仍由普通视频组件渲染')
  assert.equal(container.querySelector('[data-canvas-node="video-1"]')?.getAttribute('aria-disabled'), 'false')
  state.generating = { s: { 'video-1': true } }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', agentRunning: true, onRegenerateVideo: regenerateVideo })))
  assert.equal(container.querySelector('.design-video-generation-feedback strong')?.textContent, '视频生成中', '实际任务运行时才显示生成动效')
  const generationSurface = container.querySelector('[data-slot="image-generation"]')
  assert.ok(generationSurface)
  assert.doesNotMatch(generationSurface.textContent ?? '', /\d+\s*×\s*\d+/, '视频生成占位不展示默认示例尺寸')
  state.generating.s = {}
  assert.deepEqual(navigationProps.fitInsets, initialFitInsets, '未选中视频时也要提前留出输入框，避免首次适配过大')
  const fitted = fitSessionView([node], viewportSize, undefined, navigationProps.fitInsets)
  await React.act(async () => navigationProps.onView(fitted.offset, fitted.scale))
  state.documents.s = { nodes: [node], updatedAt: 3 }
  state.selected.s = { nodeIds: ['video-1'], focusedNodeId: 'video-1' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.ok(container.querySelector('[data-video-content]'))
  const fittedComposer = container.querySelector<HTMLElement>('.design-video-composer-position')!
  assert.ok(Number.parseFloat(fittedComposer.style.top) + COMPOSER_HEIGHT <= viewportSize.height - CANVAS_EDGE)
  assert.equal(navigationProps.scale, fitted.scale, '选中不能突然放大视频容器')
  assert.deepEqual([node.width, node.height], [800, 450], '视图缩放不能改变视频尺寸')
  for (const scale of [0.5, 1, 2.06, 4]) {
    await React.act(async () => navigationProps.onView(fitted.offset, scale, 'custom'))
    const world = container.querySelector<HTMLElement>('.design-canvas-world')!
    for (const [property, screenSize] of [['--placeholder-icon-size', 24], ['--placeholder-font-size', 14], ['--placeholder-hint-font-size', 12], ['--placeholder-gap', 8]] as const) {
      assert.ok(Math.abs(Number.parseFloat(world.style.getPropertyValue(property)) * scale - screenSize) < 1e-8, `${property} 应保持固定屏幕尺寸`)
    }
  }
  await React.act(async () => navigationProps.onView(fitted.offset, fitted.scale, 'fit'))

  const color = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '调色') as HTMLButtonElement
  assert.equal(color.disabled, false)
  await React.act(async () => color.click())
  assert.ok(container.querySelector('[data-color-dialog]'))
  await React.act(async () => (container.querySelector('[aria-label="取消测试调色"]') as HTMLButtonElement).click())
  assert.equal(operations.length, 0)
  await React.act(async () => color.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试调色"]') as HTMLButtonElement).click())
  assert.deepEqual(structuredClone(operations[0]), { type: 'node.update', nodeId: node.id, patch: { type: 'video', colorGrading: { brightness: 25 } } })
  assert.equal(container.querySelector('[data-color-dialog]'), null)
  operations.length = 0

  const attachedAudio = { id: 'music', source: 'assets/audio/music.wav', startMs: 0, sourceStartMs: 500, sourceEndMs: 3_500, sourceDurationMs: 5_000, volume: 1 }
  state.documents.s = { nodes: [{ ...node, audioTracks: [attachedAudio] }], updatedAt: 4 }
  const renderAudioState = () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo }))
  window.HTMLMediaElement.prototype.pause = () => {}
  await React.act(async () => renderAudioState())
  const audioTool = () => [...container.querySelectorAll<HTMLButtonElement>('[aria-label="视频容器工具"] button')].find(item => item.textContent === '音轨')!
  await React.act(async () => audioTool().click())
  assert.ok(container.querySelector('[aria-labelledby="video-audio-title"]'))
  const audioVolume = container.querySelector<HTMLInputElement>('[aria-label="音轨 1 · 音量（%）"]')!
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(audioVolume, '140')
  await React.act(async () => audioVolume.dispatchEvent(new window.Event('input', { bubbles: true })))
  const applyAudio = () => [...container.querySelectorAll<HTMLButtonElement>('.video-audio-dialog button')].find(item => item.textContent === '应用音轨')!
  await React.act(async () => applyAudio().click())
  assert.deepEqual(structuredClone(operations[0]), { type: 'node.update', nodeId: node.id, patch: { type: 'video', audioTracks: [{ ...attachedAudio, volume: 1.4 }] } })
  assert.equal(container.querySelector('[aria-labelledby="video-audio-title"]'), null)
  operations.length = 0
  await React.act(async () => audioTool().click())
  state.documents.s = { nodes: [{ ...node, audioTracks: [{ ...attachedAudio, volume: .2 }] }], updatedAt: 5 }
  await React.act(async () => renderAudioState())
  await React.act(async () => applyAudio().click())
  assert.match(container.querySelector('.video-audio-validation')?.textContent ?? '', /其他位置修改/)
  assert.equal(operations.length, 0, '过期草稿不能覆盖另一处保存的音轨')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="关闭音轨设置"]')!.click())
  state.documents.s = { nodes: [node], updatedAt: 6 }
  await React.act(async () => renderAudioState())
  window.HTMLMediaElement.prototype.pause = originalMediaPause

  const watermark = [...container.querySelectorAll('.design-video-history-menu button')].find(item => item.textContent === '水印') as HTMLButtonElement
  const watermarkComposer = container.querySelector('.design-video-composer-position') as HTMLElement
  const prompt = container.querySelector('[aria-label="测试视频生成描述"]') as HTMLInputElement
  prompt.value = '保留已输入的视频描述'
  const matchMedia = window.matchMedia
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query === '(prefers-reduced-motion: reduce)' })
  await React.act(async () => watermark.click())
  const watermarkPanel = container.querySelector('[data-watermark-dialog]') as HTMLElement
  assert.ok(watermarkPanel)
  assert.equal(watermarkComposer.hidden, true, '水印配置打开时隐藏对应生成输入框')
  const watermarkVideoRight = navigationProps.offset.x + (node.x + node.width) * navigationProps.scale
  assert.equal(Number.parseFloat(watermarkPanel.style.left), watermarkVideoRight + 16, '水印配置默认在视频右侧')
  assert.equal(Number.parseFloat(watermarkPanel.style.top), navigationProps.offset.y + node.y * navigationProps.scale, '水印面板上边缘与视频对齐')
  assert.equal(Number.parseFloat(watermarkPanel.style.height), node.height * navigationProps.scale, '水印面板与视频等高')
  assert.ok(Number.parseFloat(watermarkPanel.style.height) <= 640 * 2 / 3, '目标高度缩短到原来的 2/3，空间不足时一起缩小')
  assert.ok(Number.parseFloat(watermarkPanel.style.left) + Number.parseFloat(watermarkPanel.style.width) <= viewportSize.width - 16)
  assert.ok(Number.parseFloat(watermarkPanel.style.top) + Number.parseFloat(watermarkPanel.style.height) <= viewportSize.height - 16)
  const watermarkVideoLeft = navigationProps.offset.x + node.x * navigationProps.scale
  assert.ok(Math.abs((watermarkVideoLeft + Number.parseFloat(watermarkPanel.style.left) + Number.parseFloat(watermarkPanel.style.width)) / 2 - viewportSize.width / 2) < 1e-8, '视频与水印面板作为整体水平居中')
  assert.ok(Math.abs(Number.parseFloat(watermarkPanel.style.top) + Number.parseFloat(watermarkPanel.style.height) / 2 - viewportSize.height / 2) < 1e-8, '视频与水印面板作为整体垂直居中')
  assert.equal(container.querySelector('.design-video-composer-position'), watermarkComposer, '隐藏不能卸载生成输入框')
  assert.equal(container.querySelector('[aria-label="测试视频生成描述"]'), prompt)
  assert.equal(prompt.value, '保留已输入的视频描述')
  await React.act(async () => (container.querySelector('[aria-label="关闭测试水印"]') as HTMLButtonElement).click())
  assert.equal(watermarkComposer.hidden, false, '关闭水印配置恢复输入框')
  assert.equal(prompt.value, '保留已输入的视频描述')
  assert.equal(operations.length, 0, '取消水印配置不应保存')
  await React.act(async () => watermark.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试水印"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[data-watermark-dialog]'), null)
  assert.equal(watermarkComposer.hidden, false, '应用水印后恢复输入框')
  assert.deepEqual({ ...operations[0], patch: { ...operations[0].patch } }, { type: 'node.update', nodeId: node.id, patch: { type: 'video', watermark: { text: '测试水印' } } })
  operations.length = 0

  const subtitle = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '字幕') as HTMLButtonElement
  const generationComposer = container.querySelector('.design-video-composer-position') as HTMLElement
  await React.act(async () => subtitle.click())
  const subtitlePanel = container.querySelector('[aria-label="字幕设置"]') as HTMLElement
  assert.ok(subtitlePanel)
  const subtitleTimeline = container.querySelector('[aria-label="字幕时间轴"]') as HTMLElement
  assert.ok(subtitleTimeline, '字幕编辑态必须显示专用时间轴')
  assert.equal(subtitlePanel.querySelector('footer'), null, '右侧参数面板不再提供取消/应用')
  assert.equal(Number.parseFloat(subtitleTimeline.style.height), 308, '默认仅一条字幕时，也应预留五条完整字幕的高度')
  const videoLeft = navigationProps.offset.x + node.x * navigationProps.scale
  const videoTop = navigationProps.offset.y + node.y * navigationProps.scale
  const videoRight = videoLeft + node.width * navigationProps.scale
  assert.equal(Number.parseFloat(subtitleTimeline.style.top), videoTop + node.height * navigationProps.scale + 16, '字幕时间轴锚定在视频下方')
  assert.ok(Math.abs(Number.parseFloat(subtitleTimeline.style.left) + Number.parseFloat(subtitleTimeline.style.width) / 2 - (videoLeft + videoRight) / 2) < 1e-8, '字幕时间轴相对容器居中')
  assert.equal(Number.parseFloat(subtitlePanel.style.left), videoRight + 16, '字幕设置必须锚定到视频右侧')
  assert.equal(Number.parseFloat(subtitlePanel.style.top), videoTop, '参数面板顶部应位于工具栏下方，而不是从时间轴顶部开始')
  assert.ok(Math.abs(Number.parseFloat(subtitlePanel.style.top) + Number.parseFloat(subtitlePanel.style.height) - Number.parseFloat(subtitleTimeline.style.top) - Number.parseFloat(subtitleTimeline.style.height)) < 1e-8, '参数面板底边与时间轴底边对齐')
  assert.ok(Number.parseFloat(subtitlePanel.style.height) > Number.parseFloat(subtitleTimeline.style.height), '参数面板不能被压缩为时间轴同高')
  const subtitleToolbar = container.querySelector('[aria-label="视频容器工具"]') as HTMLElement
  assert.equal(subtitleToolbar.classList.contains('is-below'), false, '字幕编辑态工具栏不能落到面板高度范围内')
  assert.equal(Number.parseFloat(subtitleToolbar.style.top), videoTop)
  assert.ok(Math.abs((videoLeft + Number.parseFloat(subtitlePanel.style.left) + Number.parseFloat(subtitlePanel.style.width)) / 2 - 812 / 2) < 1e-8)
  assert.ok(Math.abs((videoTop + Number.parseFloat(subtitlePanel.style.top) + Number.parseFloat(subtitlePanel.style.height)) / 2 - 855 / 2) < 1e-8)
  await dom.settle()
  const subtitleFit = fitSubtitleEditorView(node, viewportSize)
  assert.equal(navigationProps.scale, subtitleFit.scale, '打开字幕仍应自动适配组合布局')
  assert.deepEqual(navigationProps.offset, subtitleFit.offset)
  const resizeView = { scale: navigationProps.scale, offset: { ...navigationProps.offset } }
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  viewport.hasPointerCapture = () => false
  const dispatchResize = (element: Element, type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  }
  const resizeHandle = container.querySelector('.design-canvas-resize')!
  const resizeX = videoRight + node.width * resizeView.scale
  const resizeY = videoTop + node.height * resizeView.scale * 2
  await React.act(async () => dispatchResize(resizeHandle, 'pointerdown', videoRight, videoTop + node.height * resizeView.scale))
  await React.act(async () => dispatchResize(viewport, 'pointermove', resizeX, resizeY))
  assert.equal(navigationProps.scale, resizeView.scale, '拖动过程中不能自动缩放镜头')
  const previewWidth = Number.parseFloat((container.querySelector('[data-canvas-node="video-1"]') as HTMLElement).style.width)
  assert.ok(Math.abs(previewWidth - 1600) < 1e-6)
  await React.act(async () => dispatchResize(viewport, 'pointerup', resizeX, resizeY))
  assert.equal(navigationProps.scale, resizeView.scale, '松手不能重新适配而抵消手动拉大效果')
  assert.deepEqual(navigationProps.offset, resizeView.offset)
  assert.equal(operations.length, 1, '缩放只提交一次尺寸更新')
  const resizeOperation = operations.pop().operations[0]
  assert.equal(resizeOperation.type, 'node.resize')
  assert.ok(Math.abs(resizeOperation.width - 1600) < 1e-6)
  assert.ok(Math.abs(resizeOperation.height - 900) < 1e-6)
  const enlarged = { ...node, width: resizeOperation.width, height: resizeOperation.height }
  state.documents.s = { nodes: [enlarged], updatedAt: 5 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  await dom.settle()
  assert.equal(navigationProps.scale, resizeView.scale, '尺寸保存回传后也不能缩小镜头，造成视觉回弹')
  assert.deepEqual(navigationProps.offset, resizeView.offset)
  const enlargedTop = resizeView.offset.y + enlarged.y * resizeView.scale
  const enlargedBottom = enlargedTop + enlarged.height * resizeView.scale
  const enlargedTimeline = container.querySelector('[aria-label="字幕时间轴"]') as HTMLElement
  const enlargedPanel = container.querySelector('[aria-label="字幕设置"]') as HTMLElement
  assert.ok(Number.parseFloat(enlargedTimeline.style.top) >= enlargedBottom + 16 - 1e-6, '放大容器后时间轴仍跟随视频底部，不能压住视频')
  assert.ok(Number.parseFloat(enlargedPanel.style.left) >= Number.parseFloat(enlargedTimeline.style.left) + Number.parseFloat(enlargedTimeline.style.width) + 16 - 1e-6, '参数面板不能压住时间轴')
  state.documents.s = { nodes: [node], updatedAt: 6 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.equal(navigationProps.scale, resizeView.scale, '缩小容器也不应触发反向自动放大')
  assert.deepEqual(navigationProps.offset, resizeView.offset)
  assert.equal(generationComposer.hidden, true, '字幕编辑时收起生成输入框，避免破坏组合布局')
  assert.equal(container.querySelector('.design-video-composer-position'), generationComposer, '收起不能卸载输入框并丢失已输入的描述')
  assert.equal(operations.length, 0, '添加字幕先预览，不应立即改写视频')
  const subtitleInput = container.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement
  await React.act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(subtitleInput, '欢迎使用 MonkeyAI'); subtitleInput.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => ([...container.querySelectorAll('[aria-label="字幕时间轴"] footer button')].find(item => item.textContent === '取消') as HTMLButtonElement).click())
  assert.equal(operations.length, 0, '取消应丢弃草稿')
  assert.equal(container.querySelector('[aria-label="字幕时间轴"]'), null, '退出字幕编辑收起时间轴')
  assert.equal(generationComposer.hidden, false, '退出字幕编辑恢复生成输入框')
  await React.act(async () => subtitle.click())
  assert.equal((container.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement).value, '输入字幕')
  await React.act(async () => ([...container.querySelectorAll('[aria-label="字幕时间轴"] footer button')].find(item => item.textContent === '应用') as HTMLButtonElement).click())
  assert.equal(operations[0].patch.subtitles.length, 1)
  assert.deepEqual([operations[0].patch.subtitles[0].x, operations[0].patch.subtitles[0].y], [.5, .85])
  assert.equal(operations[0].patch.source, undefined, '字幕保存不能覆盖原视频')
  assert.equal(container.querySelector('[aria-label="字幕设置"]'), null)
  assert.equal(container.querySelector('[aria-label="字幕时间轴"]'), null)
  const savedSubtitles = structuredClone(operations[0].patch.subtitles)
  state.documents.s = { nodes: [{ ...node, subtitles: savedSubtitles }], updatedAt: 4 }
  operations.length = 0
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  await React.act(async () => subtitle.click())
  const clearSubtitles = () => [...container.querySelectorAll<HTMLButtonElement>('[aria-label="字幕设置"] button')].find(item => item.textContent === '清空已添加的字幕')!
  assert.equal(clearSubtitles().disabled, false)
  assert.match(container.querySelector('[aria-label="字幕设置"]')!.textContent!, /点击「应用」后保存。原视频中的字幕会保留。/)
  await React.act(async () => clearSubtitles().click())
  assert.equal(container.querySelectorAll('.video-subtitle-track').length, 0)
  assert.equal(container.querySelector('[aria-label="字幕内容"]'), null, '清空后同步取消字幕选择')
  assert.equal(clearSubtitles().disabled, true, '没有字幕时禁用一键去除')
  assert.equal(operations.length, 0, '一键去除只修改草稿')
  assert.deepEqual(state.documents.s.nodes[0].subtitles, savedSubtitles)
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('[aria-label="字幕时间轴"] footer button')].find(item => item.textContent === '取消')!).click())
  await React.act(async () => subtitle.click())
  assert.equal(container.querySelectorAll('.video-subtitle-track').length, savedSubtitles.length, '取消后重新打开恢复已保存字幕')
  await React.act(async () => clearSubtitles().click())
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('[aria-label="字幕时间轴"] footer button')].find(item => item.textContent === '应用')!).click())
  assert.deepEqual(structuredClone(operations), [{ type: 'node.update', nodeId: node.id, patch: { type: 'video', subtitles: null } }], '应用只清空字幕，不修改原片或其它编辑设置')
  assert.equal(container.querySelector('[aria-label="字幕设置"]'), null)
  state.documents.s = { nodes: [node], updatedAt: 5 }
  operations.length = 0
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))

  const trim = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '剪辑') as HTMLButtonElement
  await React.act(async () => trim.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试剪辑"]') as HTMLButtonElement).click())
  assert.equal(operations.length, 1)
  assert.deepEqual(operations[0].patch.trimStartMs, 1000)
  assert.deepEqual(operations[0].patch.trimEndMs, 4500)
  assert.equal(operations[0].patch.versions.length, 1)
  assert.equal(operations[0].patch.versions[0].source, node.source)

  const toolButton = (label: string) => [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === label) as HTMLButtonElement
  const reducedMotion = window.matchMedia
  window.matchMedia = (query: string) => ({ ...reducedMotion(query), matches: query === '(prefers-reduced-motion: reduce)' })
  await React.act(async () => toolButton('字幕').click())
  assert.ok(container.querySelector('[aria-label="字幕设置"]'))
  await React.act(async () => toolButton('水印').click())
  assert.equal(container.querySelector('[aria-label="字幕设置"]'), null, '打开水印应关闭字幕参数，不能叠在一起')
  assert.equal(container.querySelector('[aria-label="字幕时间轴"]'), null)
  assert.ok(container.querySelector('[data-watermark-dialog]'))
  await React.act(async () => toolButton('调色').click())
  assert.equal(container.querySelector('[data-watermark-dialog]'), null, '打开调色应关闭水印参数')
  assert.ok(container.querySelector('[data-color-dialog]'))
  await React.act(async () => (container.querySelector('[aria-label="取消测试调色"]') as HTMLButtonElement).click())
  await React.act(async () => toolButton('水印').click())
  await React.act(async () => toolButton('剪辑').click())
  assert.equal(container.querySelector('[data-watermark-dialog]'), null, '打开剪辑应关闭水印参数')
  assert.ok(container.querySelector('[aria-label="应用测试剪辑"]'))
  await React.act(async () => toolButton('字幕').click())
  assert.equal(container.querySelector('[aria-label="应用测试剪辑"]'), null, '打开字幕应关闭剪辑弹窗')
  await React.act(async () => ([...container.querySelectorAll('[aria-label="字幕时间轴"] footer button')].find(item => item.textContent === '取消') as HTMLButtonElement).click())
  window.matchMedia = matchMedia

  const separate = [...container.querySelectorAll('[aria-label="视频容器工具"] > button')].find(item => item.textContent === '音频分离') as HTMLButtonElement
  await React.act(async () => { separate.click(); await separationDone; await Promise.resolve() })
  assert.deepEqual(mediaImports.map(item => item.kind), ['video', 'audio'])
  assert.equal(mediaImports[0]?.input.name, '产品视频-无声.mp4')
  assert.equal(mediaImports[0]?.input.uploadId, 'upload:产品视频-无声.mp4')
  assert.equal(mediaImports[1]?.input.uploadId, 'upload:产品视频-音频.wav')
  assert.equal(mediaImports[0]?.input.dataUrl, undefined)
  assert.equal(mediaImports[1]?.input.dataUrl, undefined)
  assert.equal(mediaImports[0]?.input.x, node.x + node.width + 96)
  assert.equal(mediaImports[0]?.input.y, node.y)
  assert.equal(mediaImports[1]?.input.name, '产品视频-音频.wav')
  assert.equal(mediaImports[1]?.input.x, node.x + node.width + 96)
  assert.equal(mediaImports[1]?.input.y, node.y + node.height + 96)
  assert.equal(operations.length, 1, '音频分离不应删除或修改原视频容器')

  const clips = [{ id: 'image-1', source: 'assets/images/frame.png', title: '帧 1', startMs: 0, durationMs: 2000 }]
  state.documents.s = { nodes: [{ ...node, source: undefined, clips, durationMs: 2000 }], updatedAt: 4 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.equal([...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '调色'), undefined, '图片序列不展示真实视频的调色入口')
  assert.equal([...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '字幕'), undefined, '图片序列不展示真实视频的字幕入口')
  assert.equal(container.querySelector('.design-video-composer-position'), null, '图片序列不展示 AI 视频生成输入框')
  assert.ok(container.querySelector('[aria-label="导出 GIF"]'), '主下载入口随序列切换为 GIF 导出')
  const timelineFrameEntry = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '截帧') as HTMLButtonElement
  assert.equal(timelineFrameEntry.disabled, true, '图片时间轴没有可截取的原视频画面')
  assert.equal(timelineFrameEntry.title, '图片时间轴没有视频画面，可导出 GIF')
  const timelineTrim = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '编辑序列') as HTMLButtonElement
  await React.act(async () => timelineTrim.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试时间轴"]') as HTMLButtonElement).click())
  assert.equal(operations[1].patch.clips[0].startMs, 500)
  assert.equal(operations[1].patch.durationMs, 2500)
  assert.ok([...container.querySelectorAll('button')].some(button => button.textContent === '导出 GIF'), '图片时间轴应提供 GIF 导出')

  state.documents.s = { nodes: [node], updatedAt: 5 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  await React.act(async () => (container.querySelector('[aria-label="测试切换竖屏"]') as HTMLButtonElement).click())
  assert.deepEqual(operations[2], { type: 'node.batch', operations: [
    { type: 'node.move', nodeId: 'video-1', x: 195, y: -145 },
    { type: 'node.resize', nodeId: 'video-1', width: 450, height: 800 },
    { type: 'node.update', nodeId: 'video-1', patch: { type: 'video', parameters: { ...node.parameters, aspectRatio: '9:16' } } },
  ] })
  const generatingComposer = container.querySelector<HTMLElement>('.design-video-composer-position')!
  const generatingPrompt = generatingComposer.querySelector<HTMLInputElement>('input')!
  generatingPrompt.value = '生成时保留这份描述'
  await React.act(async () => (container.querySelector('[aria-label="测试生成视频"]') as HTMLButtonElement).click())
  assert.equal(generatingComposer.hidden, true, '开始生成后立即收起输入框')
  assert.equal(container.querySelector('.design-video-composer-position'), generatingComposer, '收起时保留组件和草稿')
  assert.equal(container.querySelector('.design-video-generation-feedback strong')?.textContent, '视频生成中')
  assert.equal(container.querySelector('[data-video-content]'), null, '生成期间应以动效覆盖空视频容器')
  await React.act(async () => { finishGeneration() })
  assert.equal(container.querySelector('[data-slot="image-generation"]'), null, '直接生成完成后无需等待 Agent 状态变化就应退出生成动效')
  assert.equal(generatingComposer.hidden, false, '生成结束后恢复输入框，便于继续调整')
  assert.equal(generatingPrompt.value, '生成时保留这份描述')
  assert.ok(container.querySelector('[data-video-content]'))

  const emptyVideo = { ...node, empty: true, source: undefined }
  state.documents.s = { nodes: [emptyVideo], updatedAt: 5 }
  state.documents.other = { nodes: [emptyVideo], updatedAt: 1 }
  state.selected.other = { nodeIds: ['video-1'], focusedNodeId: 'video-1' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  await React.act(async () => (container.querySelector('[aria-label="测试生成视频"]') as HTMLButtonElement).click())
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 'other', designPath: '.monkeyai/design/other', designType: 'video' })))
  assert.equal(container.querySelector('[data-slot="image-generation"]'), null, '生成状态不能串到另一个含同名节点的会话')
  assert.ok(container.querySelector('[data-video-content]'))
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.equal(container.querySelector('.design-video-generation-feedback strong')?.textContent, '视频生成中', '切回会话后应从共享状态恢复生成动效')
  assert.equal(container.querySelector('[data-video-content]'), null, '生成中的视频不能退回空白视频容器')
  assert.equal(container.querySelector<HTMLElement>('.design-video-composer-position')?.hidden, true, '切回会话后生成中的输入框仍应收起')
  await React.act(async () => root.render(null))
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.equal(container.querySelector('.design-video-generation-feedback strong')?.textContent, '视频生成中', '重新挂载画布也应恢复生成动效')
  const composer = container.querySelector('[data-video-composer]') as HTMLElement
  assert.equal(composer.dataset.disabled, 'true', '恢复的生成任务应继续禁用提交')
  assert.equal(container.querySelector<HTMLElement>('.design-video-composer-position')?.hidden, true, '重新挂载后也应收起生成中的输入框')
  await React.act(async () => { finishGeneration() })
  state.documents.s = { nodes: [{ ...node, source: 'generated.mp4' }], updatedAt: 6 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: regenerateVideo })))
  assert.equal(container.querySelector('[data-slot="image-generation"]'), null)
  assert.ok(container.querySelector('[data-video-content]'), '完成后应正常展示生成的视频')
  assert.equal(container.querySelector<HTMLElement>('[data-video-composer]')?.dataset.disabled, 'false')
  assert.equal(container.querySelector<HTMLElement>('.design-video-composer-position')?.hidden, false)

  let retried: string[] | undefined
  state.retryVideoGeneration = async (...args: string[]) => { retried = args }
  state.videoGenerationTasks = { s: { 'video-1': { status: 'failed', error: 'upstream_error: 供应商超时 <script>不可执行</script>' } } }
  const renderSession = async (sessionId = 's') => React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId, designPath: `.monkeyai/design/${sessionId}`, designType: 'video' })))
  await renderSession()
  const failure = container.querySelector('[data-canvas-node="video-1"] [role="alert"]')!
  assert.match(failure.textContent ?? '', /视频生成失败.*供应商超时/)
  assert.equal(failure.querySelector('script'), null, '供应商错误必须以纯文本展示')
  await React.act(async () => (failure.querySelector('button') as HTMLButtonElement).click())
  assert.deepEqual(retried, ['s', 'video-1'])
  await renderSession('other')
  assert.equal(container.querySelector('.design-video-generation-feedback'), null, '失败原因不能串到其他会话')
  await renderSession()
  assert.ok(container.querySelector('[role="alert"]'), '切回会话保留容器失败原因')
  state.documents.s = { ...state.documents.s, nodes: [{ ...state.documents.s.nodes[0], locked: true }] }
  await renderSession()
  assert.equal(container.querySelector<HTMLButtonElement>('.design-video-generation-feedback button')?.disabled, true)
  state.videoGenerationTasks.s['video-1'] = { status: 'running', progress: { kind: 'retryProgress', current: 1, total: 2, reason: '供应商超时' } }
  state.generating.s = { 'video-1': true }
  await renderSession()
  assert.equal(container.querySelector('[role="alert"]'), null)
  assert.match(container.querySelector('.design-video-generation-feedback[role="status"]')?.textContent ?? '', /正在重试 1\/2：供应商超时/)

  const pendingRequest = state.videoGenerationTasks.s['video-1']
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.match(container.querySelector('.design-video-generation-feedback[role="status"]')!.textContent!, /المحاولة .*供应商超时/u)
  assert.equal(state.videoGenerationTasks.s['video-1'], pendingRequest)
  await React.act(async () => { await i18n.changeLanguage('zh-CN') })

  state.videoGenerationTasks.s['video-1'] = { status: 'checking', progress: 'backendRunning' }
  await renderSession()
  assert.equal(container.querySelector('[data-slot="image-generation"] [aria-live]'), null, '视频展示组件不再渲染自带文字，避免与任务进度重叠')
  assert.equal(container.querySelectorAll('.design-video-generation-feedback[role="status"]').length, 1, '视频只保留一个状态区')
  assert.equal(container.querySelector('.design-video-generation-feedback p')?.textContent, '后端任务处理中')
  assert.equal(container.querySelector('.design-video-generation-feedback strong')?.textContent, '正在查询视频状态')
  state.videoGenerationTasks.s['video-1'] = { status: 'waiting', progress: { kind: 'waitOriginal', seconds: 30 } }
  await renderSession()
  assert.equal(container.querySelector('.design-video-generation-feedback strong')?.textContent, '视频状态查询超时')
  assert.equal(container.querySelector('[role="alert"]'), null, '查询超时不能误报生成失败')
  assert.match(container.querySelector('.design-video-generation-feedback[role="status"]')?.textContent ?? '', /继续查询原任务/)
  state.generating.s = {}
  state.videoGenerationTasks.s['video-1'] = { status: 'unconfirmed', error: 'fetch failed' }
  await renderSession()
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /暂未确认生成结果/)
  assert.equal(container.querySelector('.design-video-generation-feedback button')?.textContent, '继续查询')

  state.documents.s.nodes.push(
    { id: 'script', type: 'text', title: '分镜脚本', content: '镜头推进到产品', x: 0, y: 0, width: 200, height: 100, zIndex: 1 },
    { id: 'blank-text', type: 'text', content: '  ', x: 0, y: 0, width: 200, height: 100, zIndex: 2 },
    { id: 'photo', type: 'image', title: '产品图', source: 'assets/photo.png', x: 0, y: 0, width: 200, height: 100, zIndex: 3 },
    { id: 'blank-image', type: 'image', empty: true, source: '', x: 0, y: 0, width: 200, height: 100, zIndex: 4 },
  )
  await renderSession()
  const materialComposer = container.querySelector<HTMLElement>('[data-video-composer]')!
  assert.deepEqual(JSON.parse(materialComposer.dataset.textOptions!), [{ id: 'script', title: '分镜脚本', content: '镜头推进到产品' }], '画布传入非空文本容器的实际内容')
  assert.deepEqual(JSON.parse(materialComposer.dataset.frameOptions!), [{ id: 'photo', title: '产品图', sourcePath: '.monkeyai/design/s/assets/photo.png' }], '画布图片容器继续作为图片素材，排除空容器；路径要带上画布目录，视频参考图才是工作区可读的相对路径')
})

test('video prompt composer state is scoped to the selected video node', () => {
  const source = readFileSync(new URL('../src/features/design-canvas/DesignCanvas.tsx', import.meta.url), 'utf8')
  assert.match(source, /<VideoPromptComposer key=\{selectedCanvasVideo\.id\} sessionId=\{sessionId\} node=\{selectedCanvasVideo\}/, '切换视频容器必须重新挂载输入框，不能复用另一个容器的草稿或附件状态')
})

test('video placeholder uses zoom-compensated icon, title and hint sizes', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.design-canvas-video-placeholder\s*\{[^}]*gap:var\(--placeholder-gap,8px\)[^}]*font-size:var\(--placeholder-hint-font-size,12px\)/)
  assert.match(css, /\.design-canvas-video-placeholder strong\s*\{[^}]*font-size:var\(--placeholder-font-size,14px\)/)
  assert.match(css, /\.design-video-placeholder-icon\s*\{[^}]*width:var\(--placeholder-icon-size,24px\); height:var\(--placeholder-icon-size,24px\)/)
})

test('video content stays hit-testable before selection so hovering still plays the preview', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.design-canvas-node\.is-video \.design-canvas-node-content\s*\{[^}]*pointer-events:auto/, '悬浮事件必须落在视频内容层上，否则未选中的容器不会显示播放条也不会进入静音预览')
  assert.doesNotMatch(css, /\.design-canvas-node\.is-video\.is-selected \.design-canvas-node-content\s*\{/, '视频内容层的可命中状态不能只对选中容器开放')
})

test('video controls only appear on container hover or keyboard focus, including subtitle and graded previews', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let pauses = 0
  window.HTMLVideoElement.prototype.play = () => Promise.resolve()
  window.HTMLVideoElement.prototype.pause = () => { pauses++ }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/video.mp4' }) }) },
    '@/services/design': { designCall: async () => ({}) },
    './VideoSubtitleTools': { VideoSubtitleOverlay: () => React.createElement('div', { 'data-subtitle-overlay': true }) },
    './VideoColorTools': { ColorGradedVideo: ({ controlsVisible }: any) => React.createElement('div', null, React.createElement('video'), React.createElement('div', { 'data-graded-controls': true, hidden: !controlsVisible })) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoNodeContent } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'video-hover', type: 'video', source: 'assets/videos/product.mp4', durationMs: 6000 }
  for (const mode of ['normal', 'subtitles', 'graded']) {
    await React.act(async () => root.render(React.createElement(VideoNodeContent, {
      key: mode, sessionId: 's', designPath: '.monkeyai/design/s', path: node.source,
      node: { ...node, colorGrading: mode === 'graded' ? { exposure: 20 } : undefined },
      subtitleEditor: mode === 'subtitles' ? { subtitles: [], onSelect() {}, onChange() {} } : undefined,
    })))
    const video = host.querySelector('video')!, picture = host.firstElementChild!
    const visible = () => mode === 'graded' ? !(host.querySelector('[data-graded-controls]') as HTMLElement).hidden : !(host.querySelector('.video-playback-controls') as HTMLElement).hidden
    assert.equal(visible(), false, `${mode}: 未悬浮时隐藏播放控件`)
    await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
    assert.equal(visible(), true, `${mode}: 悬浮容器时显示播放控件`)
    if (mode === 'subtitles') {
      await React.act(async () => video.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true, relatedTarget: host.querySelector('[data-subtitle-overlay]') })))
      assert.equal(visible(), true, '移动到画面字幕上仍然属于悬浮视频容器')
    }
    video.dataset.userPlayback = 'true'
    const previousPauses = pauses
    await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true })))
    assert.equal(visible(), false, `${mode}: 移出后即使视频仍在播放也隐藏控件`)
    assert.equal(pauses, previousPauses, '隐藏控件不能打断用户主动播放')
    const focusTarget = mode === 'graded' ? picture : video
    const matches = focusTarget.matches.bind(focusTarget)
    Object.defineProperty(focusTarget, 'matches', { value: (selector: string) => selector === ':focus-visible' || matches(selector) })
    await React.act(async () => focusTarget.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true })))
    assert.equal(visible(), true, `${mode}: 键盘聚焦时允许使用控件`)
    await React.act(async () => focusTarget.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })))
    assert.equal(visible(), false, `${mode}: 焦点离开后收起控件`)
  }
})

test('shared video playback controls preserve trim, hover handoff, sound and composited fullscreen', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const playing = new WeakSet<HTMLVideoElement>()
  const idleTimers = new Map<number, () => void>()
  let nextTimer = 0
  t.mock.method(window, 'setTimeout', (callback: () => void) => { const id = ++nextTimer; idleTimers.set(id, callback); return id })
  t.mock.method(window, 'clearTimeout', (id: number) => { idleTimers.delete(id) })
  const expireIdle = async () => React.act(async () => {
    const callbacks = [...idleTimers.values()]
    idleTimers.clear()
    callbacks.forEach(callback => callback())
  })
  Object.defineProperties(window.HTMLVideoElement.prototype, {
    paused: { configurable: true, get() { return !playing.has(this) } },
    duration: { configurable: true, get: () => 10 },
    readyState: { configurable: true, get: () => 2 },
    videoWidth: { configurable: true, get: () => 640 },
    videoHeight: { configurable: true, get: () => 360 },
    play: { configurable: true, value() { playing.add(this); this.dispatchEvent(new window.Event('play')); return Promise.resolve() } },
    pause: { configurable: true, value() { playing.delete(this); this.dispatchEvent(new window.Event('pause')) } },
  })
  let fullscreenTarget: HTMLElement | null = null
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenTarget })
  Object.defineProperty(window.HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: async function () { fullscreenTarget = this; document.dispatchEvent(new window.Event('fullscreenchange')) } })
  document.exitFullscreen = async () => { fullscreenTarget = null; document.dispatchEvent(new window.Event('fullscreenchange')) }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/video.mp4' }) }) },
    '@/services/design': { designCall: async () => ({}) },
    './VideoSubtitleTools': { VideoSubtitleOverlay: () => React.createElement('div', { 'data-subtitle-overlay': true }) },
    './color-grading-renderer': { ColorGradingRenderer: class { render() {} dispose() {} } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoNodeContent } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const host = document.createElement('div'), root = createRoot(host)
  let bubbledPointerDowns = 0
  host.addEventListener('pointerdown', () => { bubbledPointerDowns++ })
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  for (const graded of [false, true]) {
    await React.act(async () => root.render(React.createElement(VideoNodeContent, {
      key: String(graded), sessionId: 's', designPath: '.monkeyai/design/s', path: 'clip.mp4',
      node: { id: 'v1', type: 'video', source: 'clip.mp4', trimStartMs: 1000, trimEndMs: 5000, durationMs: 10000, colorGrading: graded ? { brightness: 5 } : undefined, subtitles: [{ text: '字幕' }], watermark: { text: '水印', fontWeight: 'regular', layout: 'single' } },
    })))
    const media = host.querySelector('video')!, picture = host.firstElementChild!
    const previousPointerDowns = bubbledPointerDowns
    await React.act(async () => media.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })))
    assert.equal(bubbledPointerDowns, previousPointerDowns + 1, '视频画面按下事件应冒泡给画布容器以启动拖拽')
    assert.equal(media.controls, false, '普通视频和调色视频都不再显示浏览器原生控件')
    assert.equal(media.preload, 'auto', '画布视频需预加载画面数据，避免仅加载元数据时显示黑色容器')
    await React.act(async () => media.dispatchEvent(new window.Event('loadedmetadata')))
    assert.equal(media.currentTime, 1, '初始画面应定位到裁剪起点')
    await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
    assert.equal(media.muted, true)
    await React.act(async () => (host.querySelector('[aria-label="暂停视频"]') as HTMLButtonElement).click())
    assert.equal(media.paused, true, '悬浮预览中首次点击暂停就应立即暂停')
    assert.equal(media.muted, false, '暂停悬浮预览时恢复原来的静音状态')
    assert.equal(media.dataset.hoverPreviewSuppressed, 'true')
    await React.act(async () => media.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true })))
    assert.equal(media.paused, true, '用户暂停后，当前悬浮期间移动鼠标不能重新播放')
    await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true })))
    await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
    assert.equal(media.paused, false, '移出后再次移入应重新触发悬浮播放')
    await React.act(async () => (host.querySelector('[aria-label="暂停视频"]') as HTMLButtonElement).click())
    assert.equal(media.paused, true, '重新悬浮播放后也应单击一次即可暂停')
    await React.act(async () => (host.querySelector('[aria-label="播放视频"]') as HTMLButtonElement).click())
    assert.equal(media.paused, false)
    assert.equal(media.muted, false, '主动播放时恢复声音')
    assert.equal(media.dataset.userPlayback, 'true')
    const range = host.querySelector<HTMLInputElement>('[aria-label="视频播放位置"]')!
    assert.deepEqual([range.min, range.max], ['1', '5'])
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(range, '3')
      range.dispatchEvent(new window.Event('input', { bubbles: true }))
      range.dispatchEvent(new window.Event('pointerup', { bubbles: true }))
    })
    assert.equal(media.currentTime, 3)
    assert.equal(host.querySelector('.video-playback-time')!.textContent, '00:02 / 00:04')
    assert.equal(range.style.getPropertyValue('--video-progress'), '50%')
    await React.act(async () => (host.querySelector('[aria-label="静音"]') as HTMLButtonElement).click())
    assert.equal(media.muted, true)
    await React.act(async () => (host.querySelector('[aria-label="开启声音"]') as HTMLButtonElement).click())
    assert.equal(media.muted, false)
    const controls = host.querySelector<HTMLElement>('.video-playback-controls')!
    await expireIdle()
    assert.equal(controls.hidden, true, '播放时静止后隐藏播放条，避免挡住字幕')
    await React.act(async () => media.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true })))
    assert.equal(controls.hidden, false, '移动鼠标重新显示播放条')
    const pause = host.querySelector<HTMLButtonElement>('[aria-label="暂停视频"]')!
    const matches = pause.matches.bind(pause)
    Object.defineProperty(pause, 'matches', { value: (selector: string) => selector === ':focus-visible' || matches(selector) })
    await React.act(async () => pause.focus())
    await expireIdle()
    assert.equal(controls.hidden, false, '键盘聚焦控件时不能自动隐藏')
    await React.act(async () => pause.blur())
    await expireIdle()
    assert.equal(controls.hidden, true)
    await React.act(async () => media.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true })))
    await React.act(async () => pause.click())
    await expireIdle()
    assert.equal(controls.hidden, false, '暂停时保留控件')
    await React.act(async () => (host.querySelector('[aria-label="播放视频"]') as HTMLButtonElement).click())
    await React.act(async () => (host.querySelector('[aria-label="全屏播放"]') as HTMLButtonElement).click())
    assert.ok(fullscreenTarget!.contains(host.querySelector('[data-subtitle-overlay]')))
    assert.ok(fullscreenTarget!.contains(host.querySelector('.design-video-watermark')), '全屏不能丢失字幕或水印')
    await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true })))
    assert.equal(host.querySelector<HTMLElement>('.video-playback-controls')!.hidden, false, '全屏时控件仍可用')
    assert.equal(media.paused, false, '移出容器不能停止用户主动播放')
    await expireIdle()
    assert.equal(controls.hidden, true, '全屏播放时也自动隐藏，保留字幕可读性')
    await React.act(async () => media.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true })))
    assert.equal(controls.hidden, false)
    await React.act(async () => (host.querySelector('[aria-label="退出全屏"]') as HTMLButtonElement).click())
    assert.equal(fullscreenTarget, null)
  }
})

test('video hover preview resumes at playback boundaries without reloading the source', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const playing = new WeakSet<HTMLVideoElement>()
  let plays = 0, links = 0
  Object.defineProperties(window.HTMLVideoElement.prototype, {
    paused: { configurable: true, get() { return !playing.has(this) } },
    duration: { configurable: true, get: () => 6 },
    play: { configurable: true, value() { plays++; playing.add(this); this.dispatchEvent(new window.Event('play')); return Promise.resolve() } },
    pause: { configurable: true, value() { playing.delete(this); this.dispatchEvent(new window.Event('pause')) } },
  })
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => { links++; return { url: 'https://media.example/video.mp4' } } }) },
    './VideoSubtitleTools': { VideoSubtitleOverlay: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoNodeContent } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoNodeContent, {
    sessionId: 's', designPath: '.monkeyai/design/s', path: 'clip.mp4',
    node: { id: 'v', type: 'video', source: 'clip.mp4', trimStartMs: 1000, durationMs: 6200 },
  })))
  const media = host.querySelector('video')!, picture = host.firstElementChild!
  await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
  const source = media.src
  assert.equal(media.paused, false)

  // The browser pauses at the actual file end even if the stored duration is longer.
  playing.delete(media)
  media.currentTime = 6
  await React.act(async () => {
    media.dispatchEvent(new window.Event('pause'))
    media.dispatchEvent(new window.Event('timeupdate'))
    media.dispatchEvent(new window.Event('ended'))
  })
  assert.equal(media.currentTime, 1, '原生结束后回到裁剪起点')
  assert.equal(media.paused, false, '悬浮不动时也应继续循环，不能依赖再次移动鼠标')
  assert.equal(media.muted, true)

  // A terminal timeupdate may rewind the media before an ended event is delivered.
  playing.delete(media)
  media.currentTime = 6.2
  await React.act(async () => media.dispatchEvent(new window.Event('timeupdate')))
  assert.equal(media.currentTime, 1)
  assert.equal(media.paused, false, '末尾 timeupdate 已发生暂停时也要恢复悬浮播放')
  assert.equal(host.querySelector('video'), media, '循环不能重建播放器')
  assert.equal(media.src, source)
  assert.equal(links, 1, '循环不能重新请求视频链接')

  await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true })))
  const previousPlays = plays
  await React.act(async () => media.dispatchEvent(new window.Event('ended')))
  assert.equal(plays, previousPlays, '移出后迟到的结束事件不能重启播放')
  media.dataset.userPlayback = 'true'
  await React.act(async () => media.dispatchEvent(new window.Event('ended')))
  assert.equal(plays, previousPlays, '用户主动播放结束后不应自动循环')
})

test('video hover preview plays muted and pauses on leave', () => {
  const dom = createMarkdownDom()
  try {
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/design': { designCall: async () => ({}) },
      '@/features/settings/store': { useSettings: () => ({}) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
      '@monkeyai/ui/components/button': { Button: () => null },
    })
    const { startVideoHoverPreview, stopVideoHoverPreview } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
    const video = document.createElement('video')
    let plays = 0, pauses = 0
    Object.defineProperties(video, {
      play: { value: () => { plays++; return Promise.resolve() } },
      pause: { value: () => { pauses++ } },
    })

    video.muted = false
    startVideoHoverPreview(video)
    assert.equal(plays, 1)
    assert.equal(video.muted, true, '悬浮预览应静音，避免浏览器阻止自动播放')
    stopVideoHoverPreview(video)
    assert.equal(pauses, 1)
    assert.equal(video.muted, false, '移出后应恢复用户原来的静音状态')
  } finally { dom.close() }
})

test('video hover preview retries when media becomes playable and cancels retry after leave', async () => {
  const dom = createMarkdownDom()
  try {
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
      '@/features/settings/store': { useSettings: () => ({}) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
      '@monkeyai/ui/components/button': { Button: () => null },
    })
    const { startVideoHoverPreview, stopVideoHoverPreview } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
    const video = document.createElement('video')
    let plays = 0
    Object.defineProperties(video, {
      play: { value: () => { plays++; return plays === 1 ? Promise.reject(new Error('not ready')) : Promise.resolve() } },
      pause: { value: () => {} },
    })

    startVideoHoverPreview(video)
    await Promise.resolve()
    await Promise.resolve()
    video.dispatchEvent(new window.Event('canplay'))
    assert.equal(plays, 2, '首次播放失败后应在视频可播放时重试')

    await Promise.resolve()
    stopVideoHoverPreview(video)
    video.dispatchEvent(new window.Event('canplay'))
    assert.equal(plays, 2, '鼠标移出后不应继续重试播放')
  } finally { dom.close() }
})

test('an interrupted hover play request cannot clear a newer pending request', async t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { startVideoHoverPreview, stopVideoHoverPreview } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const media = document.createElement('video')
  const requests: Array<{ resolve(): void; reject(error: Error): void }> = []
  Object.defineProperties(media, {
    play: { value: () => new Promise<void>((resolve, reject) => { requests.push({ resolve, reject }) }) },
    pause: { value: () => {} },
  })
  startVideoHoverPreview(media)
  stopVideoHoverPreview(media)
  startVideoHoverPreview(media)
  assert.equal(requests.length, 2)
  requests[0].reject(new Error('play interrupted by pause'))
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(media.dataset.hoverPreviewStarting, 'true', '旧请求失败不能清除新请求的加载状态')
  media.dispatchEvent(new window.Event('canplay'))
  startVideoHoverPreview(media)
  assert.equal(requests.length, 2, '视频仍在准备播放时不能重复提交 play 请求')
  requests[1].resolve()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(media.dataset.hoverPreviewStarting, undefined)
  stopVideoHoverPreview(media)
})

test('video control handoff keeps playback after hover preview', () => {
  const dom = createMarkdownDom()
  try {
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
      '@/services/design': { designCall: async () => ({}) },
      '@/features/settings/store': { useSettings: () => ({}) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
      '@monkeyai/ui/components/button': { Button: () => null },
    })
    const { startVideoHoverPreview, stopVideoHoverPreview, handoffVideoHoverPreview, videoPlaybackBounds } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
    const video = document.createElement('video')
    let plays = 0, pauses = 0
    Object.defineProperties(video, {
      play: { value: () => { plays++; return Promise.resolve() } },
      pause: { value: () => { pauses++ } },
    })
    video.muted = false
    startVideoHoverPreview(video)
    handoffVideoHoverPreview(video)
    assert.equal(pauses, 1, '交给原生控件前应先停下悬浮预览，避免播放键被当成暂停')
    assert.equal(video.muted, false, '接管后应恢复声音')
    stopVideoHoverPreview(video)
    assert.equal(pauses, 1, '用户开始播放后，移出容器不应再自动暂停')
    startVideoHoverPreview(video)
    assert.equal(plays, 1, '用户播放期间不应再被悬浮预览抢走')
    assert.deepEqual(videoPlaybackBounds({ duration: 5.2 }, 0, 5, 5), { start: 0, end: 5.2 })
    assert.deepEqual(videoPlaybackBounds({ duration: 5.2 }, 0, 800, 5200), { start: 0, end: 0.8 })
  } finally { dom.close() }
})

test('video timeline frame capture enables CORS before loading the source', async () => {
  const dom = createMarkdownDom()
  const originalCreateElement = document.createElement.bind(document)
  let crossOriginAtLoad = ''
  const drawCalls: unknown[][] = []
  const video: any = {
    crossOrigin: '', muted: false, preload: '', videoWidth: 90, videoHeight: 160, onloadedmetadata: null, onseeked: null, onerror: null,
    set src(_value: string) { crossOriginAtLoad = this.crossOrigin; queueMicrotask(() => this.onloadedmetadata?.()) },
    set currentTime(_value: number) { queueMicrotask(() => this.onseeked?.()) },
    removeAttribute: () => {}, load: () => {},
  }
  const canvas: any = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (...args: unknown[]) => { drawCalls.push(args) } }),
    toDataURL: () => `data:image/jpeg;base64,frame-${drawCalls.length}`,
  }
  ;(document as any).createElement = (tag: string) => tag === 'video' ? video : tag === 'canvas' ? canvas : originalCreateElement(tag)
  try {
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/design': { designCall: async () => ({}) },
      '@/features/settings/store': { useSettings: () => ({}) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': { Cancel01Icon: {}, Maximize01Icon: {}, Minimize01Icon: {} },
      '@monkeyai/ui/components/button': { Button: () => null },
    })
    const { captureFrames } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
    const frames = await captureFrames('https://media.example/video.mp4', 2, 2)
    assert.equal(crossOriginAtLoad, 'anonymous')
    assert.equal(drawCalls.length, 2)
    assert.deepEqual(drawCalls[0]?.slice(1), [0, 54.6875, 90, 50.625, 0, 0, 160, 90], '竖屏帧应等比居中裁切，不能横向拉伸')
    assert.deepEqual(frames, ['data:image/jpeg;base64,frame-1', 'data:image/jpeg;base64,frame-2'])
  } finally {
    ;(document as any).createElement = originalCreateElement
    dom.close()
  }
})

test('capturing a frame inside a group keeps the new image in that group', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const video = { id: 'video-1', type: 'video', title: '产品视频', source: 'assets/videos/product.mp4', groupId: 'group-1', x: 20, y: 30, width: 512, height: 288, zIndex: 1, durationMs: 6000, trimStartMs: 0, trimEndMs: 6000 }
  const group = { id: 'group-1', type: 'group', title: '第一组', x: 0, y: 0, width: 900, height: 520, zIndex: 0 }
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get() { return (this as HTMLElement).classList.contains('design-canvas-viewport') ? 812 : 0 } },
    clientHeight: { configurable: true, get() { return (this as HTMLElement).classList.contains('design-canvas-viewport') ? 855 : 0 } },
  })
  const imports: any[] = []
  const state: any = {
    documents: { s: { nodes: [group, video], updatedAt: 1 } }, loading: {}, processing: {}, generating: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['video-1'], focusedNodeId: 'video-1' } },
    load: async () => {}, apply: async () => {}, importImage: async (_sessionId: string, input: any) => { imports.push(input) }, select: () => {}, syncSelection: async () => {}, media: async () => {}, split: async () => {}, undo: async () => {}, redo: async () => {},
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, title: rest.title, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/product.mp4' }) }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {}, info: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CanvasGroupCard': { CanvasGroupCard: ({ onEnter }: any) => React.createElement('button', { 'aria-label': '进入测试分组', onClick: onEnter }) },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => ({}) },
    './VideoColorTools': { VideoColorDialog: () => null },
    './VideoTools': {
      VideoNodeContent: () => React.createElement('div'),
      VideoPromptComposer: () => React.createElement('div'),
      VideoTrimDialog: () => null,
      VideoTimelineDialog: () => null,
      VideoWatermarkDialog: () => null,
      DEFAULT_VIDEO_WATERMARK: { text: 'Watermark' },
      VideoFrameDialog: ({ onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试截帧', onClick: () => onConfirm(1200) }, '确认截帧'),
      captureVideoFrame: async () => 'data:image/jpeg;base64,captured-frame',
    },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: ({ children, className }: any) => React.createElement('div', { role: 'menu', className }, children), DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video' })))
  await React.act(async () => (container.querySelector('[aria-label="进入测试分组"]') as HTMLButtonElement).click())
  assert.ok(container.querySelector('[data-canvas-node="video-1"]'), '进入分组后仍能看到组内视频容器')
  await React.act(async () => ([...container.querySelectorAll('button')].find(item => item.textContent === '截帧') as HTMLButtonElement).click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试截帧"]') as HTMLButtonElement).click())
  await React.act(async () => { await Promise.resolve() })
  assert.deepEqual(structuredClone(imports), [{ groupId: 'group-1', name: '产品视频-截帧.jpg', dataUrl: 'data:image/jpeg;base64,captured-frame', x: 628, y: 30, width: 512, height: 288 }], '组内截帧必须带上 groupId，新图片容器沿用视频容器当时的宽高，否则新图片会被分组视图过滤掉或换一个大小')
})

test('video frame capture keeps the whole picture at the playhead and releases the decoder', async () => {
  const dom = createMarkdownDom()
  const originalCreateElement = document.createElement.bind(document)
  const frameSource = (options: { duration: number; width: number; height: number }) => {
    let crossOriginAtLoad = ''
    const seeks: number[] = []
    const draws: unknown[][] = []
    let loads = 0
    const video: any = {
      crossOrigin: '', muted: false, preload: '', readyState: 2, onloadedmetadata: null, onseeked: null, onerror: null,
      duration: options.duration, videoWidth: options.width, videoHeight: options.height,
      set src(_value: string) { crossOriginAtLoad = this.crossOrigin; queueMicrotask(() => this.onloadedmetadata?.()) },
      removeAttribute: () => {}, load: () => { loads++ },
    }
    Object.defineProperty(video, 'currentTime', { get: () => seeks.at(-1) ?? 0, set(value: number) { seeks.push(value); queueMicrotask(() => video.onseeked?.()) } })
    const canvas: any = {
      width: 0, height: 0,
      getContext: () => ({ drawImage: (...args: unknown[]) => { draws.push(args) } }),
      toDataURL: (_type: string, quality: number) => `data:image/jpeg;base64,frame@${quality}`,
    }
    ;(document as any).createElement = (tag: string) => tag === 'video' ? video : tag === 'canvas' ? canvas : originalCreateElement(tag)
    return { video, canvas, draws, seeks, loads: () => loads, crossOrigin: () => crossOriginAtLoad }
  }
  try {
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
      '@/services/design': { designCall: async () => ({}) },
      '@/features/settings/store': { useSettings: () => ({}) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': { Cancel01Icon: {}, Maximize01Icon: {}, Minimize01Icon: {} },
      '@monkeyai/ui/components/button': { Button: () => null },
    })
    const { captureVideoFrame } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
    const source = frameSource({ duration: 10, width: 1920, height: 1080 })
    const frame = await captureVideoFrame('https://media.example/video.mp4', 4200)
    assert.equal(source.crossOrigin(), 'anonymous', '取帧要读像素，必须先声明 CORS，否则画布被污染')
    assert.deepEqual(source.seeks, [4.2], '按播放头定位到对应时间点')
    assert.deepEqual([source.canvas.width, source.canvas.height], [1920, 1080], '不超过上限时保留原始分辨率')
    assert.deepEqual(source.draws[0], [source.video, 0, 0, 1920, 1080], '整帧等比绘制，既不裁剪也不拉伸')
    assert.equal(frame, 'data:image/jpeg;base64,frame@0.92')
    assert.equal(source.loads(), 1, '取帧后应释放解码器')
    const large = frameSource({ duration: 60, width: 3840, height: 2160 })
    await captureVideoFrame('https://media.example/video.mp4', 60_000, 1280)
    assert.deepEqual([large.canvas.width, large.canvas.height], [1280, 720], '超出上限时按长边等比缩小')
    assert.deepEqual(large.seeks, [59.95], '时间超出原片时截取最后一帧而不是报错')
  } finally {
    ;(document as any).createElement = originalCreateElement
    dom.close()
  }
})

test('frame capture waits for the media with a timeout instead of hanging on a stalled source', async (t) => {
  const dom = createMarkdownDom()
  const originalSetTimeout = globalThis.setTimeout
  const timers: Array<{ delay: number; fire: () => void }> = []
  ;(globalThis as any).setTimeout = (callback: (...args: any[]) => void, delay?: number) => {
    const entry = { delay: Number(delay), fire: () => callback() }
    timers.push(entry)
    return entry as unknown as number
  }
  try {
    const loader = createSourceLoader({
      '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
      '@/services/design': { designCall: async () => ({}) },
      '@/features/settings/store': { useSettings: () => ({}) },
      '@hugeicons/react': { HugeiconsIcon: () => null },
      '@hugeicons/core-free-icons': { Cancel01Icon: {}, Maximize01Icon: {}, Minimize01Icon: {} },
      '@monkeyai/ui/components/button': { Button: () => null },
    })
    const { captureVideoFrame } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
    // 连接停住时既不报错也不推进：必须靠超时自己结束，否则 Promise 永远不 settle。
    const video: any = { crossOrigin: '', muted: false, preload: '', readyState: 1, currentTime: 0, duration: 8, videoWidth: 640, videoHeight: 360, onerror: null, removeAttribute: () => {}, load: () => {} }
    const originalCreateElement = document.createElement.bind(document)
    ;(document as any).createElement = (tag: string) => tag === 'video' ? video : originalCreateElement(tag)
    try {
      const outcome = captureVideoFrame('https://media.example/video.mp4', 0).then(() => 'resolved', (error: Error) => error.message)
      assert.equal(timers.length, 1, '加载元数据就应有超时兜底')
      assert.equal(timers[0]!.delay, 30_000)
      timers[0]!.fire()
      assert.equal(await outcome, '取帧超时，请重试', '超时后应报可读错误，而不是永远挂着')
      assert.equal(video.onloadedmetadata, null, '超时后要摘掉残留回调')
      assert.equal(video.onerror, null)
    } finally { (document as any).createElement = originalCreateElement }
  } finally { (globalThis as any).setTimeout = originalSetTimeout; dom.close() }
})

test('watermark settings focus without scrolling and preview draft changes without applying them', async (t) => {
  const i18n = await initTestI18n('zh-CN', 'ar')
  t.after(async () => { await i18n.changeLanguage('zh-CN') })
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const focusCalls: Array<{ element: HTMLElement; options?: FocusOptions }> = []
  const originalFocus = window.HTMLElement.prototype.focus
  window.HTMLElement.prototype.focus = function (options?: FocusOptions) {
    focusCalls.push({ element: this, options })
    originalFocus.call(this, options)
  }
  t.after(() => { window.HTMLElement.prototype.focus = originalFocus })
  const previews: any[] = []
  let closed = false
  let confirmed: any
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/features/settings/store': { useSettings: () => ({}) },
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': { Cancel01Icon: {}, Maximize01Icon: {}, Minimize01Icon: {} },
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoWatermarkDialog } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'video-watermark', type: 'video', title: '视频', source: 'video.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0, versions: [] }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })

  const props = { node, onPreview: (watermark: any) => previews.push(watermark), onClose: () => { closed = true }, onConfirm: (watermark: any) => { confirmed = watermark }, onRemove: () => {} }
  await React.act(async () => root.render(React.createElement(VideoWatermarkDialog, props)))
  assert.equal(previews.at(-1)?.text, '水印')
  assert.equal(container.querySelectorAll('select').length, 0, '水印设置不应使用原生下拉框')
  assert.equal(container.querySelectorAll('.video-watermark-select-trigger').length, 3)
  const input = container.querySelector('input[placeholder="输入水印内容"]') as HTMLInputElement
  assert.equal(document.activeElement, input, '打开水印仍自动聚焦文字输入框')
  assert.deepEqual(focusCalls.filter(call => call.element === input).map(call => call.options), [{ preventScroll: true }], '聚焦不能滚动画布或祖先容器，否则镜头居中会被原生滚动抵消')
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setValue.call(input, '实时水印'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(previews.at(-1)?.text, '实时水印')
  assert.equal('watermark' in node, false, '预览不应直接写回视频节点')
  const layout = container.querySelector('[aria-label="水印布局"]')!
  const single = [...layout.querySelectorAll('button')].find(button => button.textContent === '单个')!
  const tiled = [...layout.querySelectorAll('button')].find(button => button.textContent === '平铺')!
  assert.equal(container.querySelector('[aria-label="水印位置"]'), null, '平铺时不显示九宫格')
  assert.ok(container.querySelector('[aria-label="平铺间距"]'))
  await React.act(async () => single.click())
  assert.equal(container.querySelectorAll('.video-watermark-position-grid button').length, 9)
  assert.equal(container.querySelector('[aria-label="平铺间距"]'), null)
  assert.equal(container.querySelector('[aria-label="居中"]')?.getAttribute('aria-pressed'), 'true', '旧水印未设置位置时默认居中')
  const positions = ['top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']
  for (const [index, button] of [...container.querySelectorAll<HTMLButtonElement>('.video-watermark-position-grid button')].entries()) {
    await React.act(async () => button.click())
    assert.equal(previews.at(-1)?.position, positions[index])
    assert.equal(button.getAttribute('aria-pressed'), 'true')
    assert.equal(container.querySelectorAll('.video-watermark-position-grid [aria-pressed="true"]').length, 1)
  }
  await React.act(async () => tiled.click())
  const spacing = container.querySelector('[aria-label="平铺间距"]') as HTMLInputElement
  await React.act(async () => { setValue.call(spacing, '120'); spacing.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(previews.at(-1)?.spacing, 120)
  assert.equal(spacing.getAttribute('aria-valuetext'), '120 像素')
  assert.equal(container.querySelector('[aria-label="水印位置"]'), null)
  await React.act(async () => single.click())
  assert.equal(container.querySelector('[aria-label="右下"]')?.getAttribute('aria-pressed'), 'true', '模式切换保留位置')
  await React.act(async () => { await i18n.changeLanguage('ar') })
  const grid = container.querySelector<HTMLElement>('.video-watermark-position-grid')!
  assert.equal(grid.dir, 'ltr')
  assert.equal(grid.querySelector('[aria-pressed="true"]')?.getAttribute('aria-label'), i18n.t('videoEdit.watermark.bottom-right'))
  assert.equal(input.value, '实时水印')
  assert.equal(container.querySelector('input[dir="auto"]'), input)
  await React.act(async () => (container.querySelector('footer .is-primary') as HTMLButtonElement).click())
  assert.equal(confirmed.position, 'bottom-right')
  assert.equal(confirmed.layout, 'single')
  assert.equal(confirmed.spacing, 120)
  assert.equal('watermark' in node, false, '应用前后由调用方保存，不直接修改节点')
  await React.act(async () => { await i18n.changeLanguage('zh-CN') })
  await React.act(async () => root.render(React.createElement(VideoWatermarkDialog, { ...props, key: 'reopened', node: { ...node, watermark: confirmed } })))
  assert.equal(container.querySelector('[aria-label="右下"]')?.getAttribute('aria-pressed'), 'true', '重新打开恢复保存的位置')
  let bubbledWheels = 0
  document.body.addEventListener('wheel', () => { bubbledWheels += 1 })
  container.querySelector('.video-watermark-dialog')!.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 120 }))
  assert.equal(bubbledWheels, 0, '参数面板滚轮事件不能冒泡到画布')
  await React.act(async () => (container.querySelector('[aria-label="关闭水印设置"]') as HTMLButtonElement).click())
  assert.equal(closed, true)
})

test('watermark style settings combine color and opacity, preview edits and keep labeled typography', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoWatermarkDialog } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'watermark-style', type: 'video', source: 'video.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0 }
  let latest: any, saved: any
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); host.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoWatermarkDialog, { node, onPreview: (draft: any) => { latest = draft }, onConfirm: (draft: any) => { saved = draft }, onClose() {}, onRemove() {} })))
  const style = host.querySelector('.video-watermark-style')!
  assert.equal(style.querySelector('h3')?.textContent, '样式设置')
  assert.match(style.querySelector('[aria-label="水印字体"]')!.textContent!, /Arial/)
  assert.match(style.querySelector('[aria-label="水印字重"]')!.textContent!, /常规/)
  assert.match(style.querySelector('[aria-label="水印字号"]')!.textContent!, /48 像素/)
  assert.ok(style.querySelector('.video-watermark-font [aria-label="水印字体"]'))
  const choose = async (label: string, text: string) => {
    await React.act(async () => (style.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement).click())
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === text)!
    assert.ok(option)
    await React.act(async () => { option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); option.click() })
  }
  await choose('水印字体', 'Inter')
  await choose('水印字重', '加粗')
  await choose('水印字号', '64 像素')
  assert.equal(latest.fontFamily, 'Inter')
  assert.equal(latest.fontWeight, 'bold')
  assert.equal(latest.fontSize, 64)
  const input = (label: string) => style.querySelector(`[aria-label="${label}"]`) as HTMLInputElement
  const type = async (label: string, value: string) => React.act(async () => {
    const element = input(label)
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const color = style.querySelector('.video-watermark-color')!
  assert.ok(color.contains(input('水印不透明度')), '颜色和百分比编辑在同一行')
  assert.equal(input('水印不透明度').type, 'number')
  assert.equal(input('水印不透明度').value, '72', '仅调整布局，不改变已有默认值')
  const hex = await openColorField(style, '水印颜色')
  const typeHex = async (value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(hex, value)
    hex.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await typeHex('')
  await typeHex('12')
  assert.equal(hex.value, '12', '允许输入不完整的颜色草稿')
  assert.equal(latest.color, '#ffffff')
  await typeHex('12ab34')
  assert.equal(latest.color, '#12ab34')
  await React.act(async () => hex.blur())
  await React.act(async () => style.querySelector<HTMLButtonElement>('button[data-color-picker-trigger]')!.click())
  await setColorField(style, '水印颜色', '#000000')
  assert.equal(latest.color, '#000000', '统一调色盘写回水印草稿')
  for (const percent of ['0', '100', '35']) {
    await type('水印不透明度', percent)
    assert.equal(latest.opacity, Number(percent) / 100)
  }
  await React.act(async () => input('水印不透明度').focus())
  for (const invalid of ['', '-1', '101']) {
    await type('水印不透明度', invalid)
    assert.equal(latest.opacity, .35, '空值或越界百分比不能破坏水印草稿')
  }
  await React.act(async () => input('水印不透明度').blur())
  assert.equal(input('水印不透明度').value, '35')
  await type('水印旋转', '0')
  assert.equal(latest.rotation, 0)
  assert.equal(input('水印旋转').getAttribute('aria-valuetext'), '0°')
  assert.equal(style.querySelector('.video-watermark-rotation b')?.textContent, '0°')
  assert.equal(style.querySelectorAll('input[type="range"]').length, 1, '样式区仅保留旋转滑块')
  assert.equal('watermark' in node, false)
  await React.act(async () => (host.querySelector('footer .is-primary') as HTMLButtonElement).click())
  assert.deepEqual({ fontFamily: saved.fontFamily, fontWeight: saved.fontWeight, fontSize: saved.fontSize, color: saved.color, opacity: saved.opacity, rotation: saved.rotation }, { fontFamily: 'Inter', fontWeight: 'bold', fontSize: 64, color: '#000000', opacity: .35, rotation: 0 })
})

test('single watermark preview uses all nine alignments and defaults old watermarks to center', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/video.mp4' }) }) },
    './VideoColorTools': { ColorGradedVideo: ({ children }: any) => React.createElement('div', null, children) },
    './VideoSubtitleTools': { VideoSubtitleOverlay: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoNodeContent, DEFAULT_VIDEO_WATERMARK } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'watermark-preview', type: 'video', source: 'video.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0 }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const positions = [undefined, 'top-left', 'top-center', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']
  for (const graded of [false, true]) {
    for (const position of positions) {
      const watermark = { ...DEFAULT_VIDEO_WATERMARK, layout: 'single', position }
      await React.act(async () => root.render(React.createElement(VideoNodeContent, { sessionId: 's', designPath: '.monkeyai/design/s', path: 'video.mp4', node: { ...node, watermark, ...(graded ? { colorGrading: { brightness: 10 } } : {}) } })))
      const overlay = container.querySelector<HTMLElement>('.design-video-watermark.is-single')!
      const mark = overlay.querySelector('span')!
      const column = position?.endsWith('-left') ? 0 : position?.endsWith('-right') ? 2 : 1
      const row = position?.startsWith('top-') ? 0 : position?.startsWith('bottom-') ? 2 : 1
      assert.equal(mark.style.left, `${column / 3 * 100}%`, '水印锚在对应九分区域的左上角')
      assert.equal(mark.style.top, `${row / 3 * 100}%`)
    }
  }
})

test('tiled watermarks repeat measured rotated text with real gaps instead of fixed overlapping columns', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let measured = { x: 2, y: -36, width: 288, height: 48 }
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { configurable: true, value: () => measured })
  const fonts = Object.assign(document.createElement('div'), { ready: Promise.resolve() })
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/video.mp4' }) }) },
    './VideoColorTools': { ColorGradedVideo: ({ children }: any) => React.createElement('div', null, children) },
    './VideoSubtitleTools': { VideoSubtitleOverlay: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: () => null },
  })
  const { VideoNodeContent, DEFAULT_VIDEO_WATERMARK } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'watermark-tiles', type: 'video', source: 'video.mp4', x: 0, y: 0, width: 180, height: 180, zIndex: 0 }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); host.remove(); dom.close() })
  let latest: any
  const render = async (patch = {}, graded = false) => {
    latest = { ...DEFAULT_VIDEO_WATERMARK, ...patch }
    await React.act(async () => root.render(React.createElement(VideoNodeContent, { sessionId: 's', designPath: '.monkeyai/design/s', path: 'video.mp4', node: { ...node, ...(graded ? { colorGrading: { brightness: 10 } } : {}) }, previewWatermark: latest })))
  }
  for (const graded of [false, true]) {
    for (const rotation of [0, 30, -30, 90, 180]) {
      for (const spacing of [0, 72, 240]) {
        await render({ fontFamily: 'Courier New', rotation, spacing }, graded)
        const overlay = host.querySelector('.design-video-watermark.is-tiled')!
        const pattern = overlay.querySelector('pattern')!
        assert.equal((overlay as HTMLElement).style.fontSize, '48px', '严格使用设置的字号，不为铺满画面而自动缩小')
        assert.equal(overlay.querySelector('svg')?.getAttribute('viewBox'), null, '不使用固定 1080 基准对水印额外缩放')
        const radians = rotation * Math.PI / 180
        assert.equal(pattern.getAttribute('patternUnits'), 'userSpaceOnUse')
        assert.equal(Number(pattern.getAttribute('width')), Math.ceil(Math.abs(measured.width * Math.cos(radians)) + Math.abs(measured.height * Math.sin(radians)) + spacing))
        assert.equal(Number(pattern.getAttribute('height')), Math.ceil(Math.abs(measured.width * Math.sin(radians)) + Math.abs(measured.height * Math.cos(radians)) + spacing))
        assert.equal(overlay.querySelector('rect')?.getAttribute('fill'), `url(#${pattern.id})`)
        assert.equal(overlay.querySelector('rect')?.getAttribute('width'), '100%', '图案随画面尺寸重复填充，不固定数量')
        assert.equal(overlay.querySelectorAll('span').length, 0)
        assert.ok(overlay.querySelector('g')?.getAttribute('transform')?.endsWith('translate(-146 12)'), '按实测字形中心旋转，而不是用基线定位')
      }
    }
  }
  measured = { x: -2, y: -72, width: 800, height: 96 }
  await render({ text: '中文及更长的水印文字', fontSize: 96, fontWeight: 'bold', rotation: 0, spacing: 20 })
  assert.equal((host.querySelector('.design-video-watermark') as HTMLElement).style.fontSize, '96px', '修改字号按设置值生效')
  assert.equal(host.querySelector('pattern')?.getAttribute('width'), '820', '修改文本与字体后重新测量')
  measured = { ...measured, width: 900 }
  await React.act(async () => { fonts.dispatchEvent(new window.Event('loadingdone')) })
  assert.equal(host.querySelector('pattern')?.getAttribute('width'), '920', '异步字体加载完成后重新测量')
  await render({ rotation: 0, spacing: 20, shadow: true })
  assert.equal(host.querySelector('pattern')?.getAttribute('width'), '930', '阴影也需要预留空间，避免被图案单元裁切')
  await React.act(async () => root.render(React.createElement(React.Fragment, null,
    ...['#ffffff', '#000000'].map((color, index) => React.createElement(VideoNodeContent, { key: index, sessionId: 's', designPath: '.monkeyai/design/s', path: 'video.mp4', node, previewWatermark: { ...latest, color } })),
  )))
  const patterns = [...host.querySelectorAll('pattern')]
  assert.equal(patterns.length, 2)
  assert.equal(new Set(patterns.map(pattern => pattern.id)).size, 2, '不同视频水印不能共用图案 ID')
  assert.equal('watermark' in node, false)
})

test('video prompt composer uses the large canvas layout and submits visible generation options', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const submissions: Array<{ prompt: string; parameters: Record<string, unknown>; generation?: Record<string, unknown> }> = []
  const ratioChanges: string[] = []
  const settings: any = { config: { models: { all: [{
    id: 'minimax', model: 'MiniMax-H3', display_name: 'MiniMax H3', kind: 'video', ready: true,
    video_config: {
      modes: ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'], defaults: {},
      params: [
        { name: 'resolution', type: 'string', choices: ['768P', '2K'] },
        { name: 'aspect_ratio', type: 'string', choices: ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] },
        { name: 'duration_seconds', type: 'integer', min: 4, max: 15, step: 1 },
      ],
      param_rules: [
        { when: { modes: ['text_to_video'] }, name: 'aspect_ratio', choices: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] },
        { when: { modes: ['image_to_video', 'last_frame_to_video', 'first_last_to_video'] }, name: 'aspect_ratio', choices: ['adaptive'] },
      ], references: [], reference_modes: [], prompt_max_characters: 2000,
    },
  }] } }, load: async () => {} }
  const useSettings = (selector: (state: any) => unknown) => React.useSyncExternalStore(
    () => () => {},
    () => selector(settings),
    () => selector(settings),
  )
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (method: string) => method === '_monkeyai/workspace/link' ? { url: 'canvas-asset://first.png' } : {} }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/features/settings/store': { useSettings },
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': { Maximize01Icon: {}, Minimize01Icon: {} },
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { VideoPromptComposer, videoAspectRatios, videoParameterConstraint } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const grok = { id: 'grok', model: 'grok-imagine-video-1.5', display_name: 'Grok Video 1.5', kind: 'video', ready: true, video_config: {
    modes: ['text_to_video', 'image_to_video', 'reference_image_to_video'], defaults: {},
    params: [
      { name: 'resolution', type: 'string', choices: ['480p', '720p', '1080p'] },
      { name: 'aspect_ratio', type: 'string', choices: ['adaptive', '16:9', '9:16'] },
    ],
    param_rules: [
      { when: { modes: ['text_to_video', 'reference_image_to_video'] }, name: 'aspect_ratio', choices: ['16:9', '9:16'] },
      { when: { modes: ['reference_image_to_video'] }, name: 'resolution', choices: ['480p', '720p'] },
      { when: { modes: ['image_to_video'] }, name: 'aspect_ratio', choices: ['adaptive'] },
    ], references: [], reference_modes: [], prompt_max_characters: 2000,
  } }
  assert.deepEqual(videoAspectRatios(grok, 'reference_image_to_video'), ['16:9', '9:16'])
  assert.deepEqual(videoAspectRatios(grok, 'image_to_video'), ['adaptive'])
  assert.deepEqual(videoAspectRatios(grok, 'first_last_to_video'), [])
  assert.deepEqual(videoParameterConstraint(grok, 'reference_image_to_video', 'resolution')?.choices, ['480p', '720p'])
  settings.config.models.all.push(grok)
  const node = { id: 'video-2', type: 'video', title: '视频', x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { model: 'minimax', aspectRatio: '16:9', resolution: '2K', durationSeconds: 5 } }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const frameOptions = [{ id: 'first', title: '首图', sourcePath: 'assets/first.png' }, { id: 'last', title: '尾图', sourcePath: 'assets/last.png' }]
  const square = { id: 'video-square', type: 'video', title: '视频容器', empty: true, x: 0, y: 0, width: 400, height: 400, zIndex: 0, parameters: { durationSeconds: 6 } }
  let canvasWheels = 0
  await React.act(async () => root.render(React.createElement('div', { onWheel: (event: React.WheelEvent) => { canvasWheels++; event.preventDefault() } },
    React.createElement(VideoPromptComposer, { sessionId: 'session', node: square, models: settings.config.models.all, frameOptions, onAspectRatioChange: (ratio: string) => ratioChanges.push(ratio), onSubmit: async () => {} }),
  )))
  assert.equal(ratioChanges.length, 0, '默认方形容器不应被模型默认比例改掉')
  await React.act(async () => root.render(React.createElement('div', { onWheel: (event: React.WheelEvent) => { canvasWheels++; event.preventDefault() } },
    React.createElement(VideoPromptComposer, { sessionId: 'session', node: square, models: [], frameOptions, onAspectRatioChange: (ratio: string) => ratioChanges.push(ratio), onSubmit: async () => {} }),
  )))
  assert.equal(container.querySelector('.design-video-model'), null, '目录里没有视频模型时不摆模型入口，也不写「默认视频模型」')
  assert.equal(container.querySelector('.design-video-divider'), null, '模型入口不显示时分隔线一并收起')
  assert.ok(container.querySelector('.design-video-settings-trigger'), '比例、清晰度等参数入口照常显示')
  await React.act(async () => root.render(React.createElement('div', { onWheel: (event: React.WheelEvent) => { canvasWheels++; event.preventDefault() } },
    React.createElement(VideoPromptComposer, { sessionId: 'session', node, models: settings.config.models.all, frameOptions, onAspectRatioChange: (ratio: string) => ratioChanges.push(ratio), onSubmit: async (prompt: string, parameters: Record<string, unknown>, generation?: Record<string, unknown>) => { submissions.push({ prompt, parameters, generation }) } }),
  )))

  const form = container.querySelector('.design-video-composer') as HTMLFormElement
  const textarea = container.querySelector('[aria-label="视频生成描述"]') as HTMLTextAreaElement
  assert.ok(form.querySelector('.design-video-composer-body'))
  for (const target of [textarea, form.querySelector('.design-video-composer-controls')!]) {
    for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
      const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 20, deltaY: 100, ...modifiers })
      await React.act(async () => { target.dispatchEvent(wheel) })
      assert.equal(canvasWheels, 0, '输入面板内的滚轮不能触发画布平移或缩放')
      assert.equal(wheel.defaultPrevented, false, '保留输入框及面板的原生滚动')
    }
  }
  assert.equal(textarea.maxLength, 2000)
  assert.equal(container.querySelector('.design-video-model')?.textContent?.includes('MiniMax H3'), true)
  assert.equal(container.querySelector('.design-video-cost'), null, '视频输入框不展示积分')
  assert.equal(form.textContent?.includes('7000'), false)
  assert.equal(form.textContent?.includes('× 1'), false)
  assert.equal(container.querySelector('[role="dialog"]'), null, '弹窗默认关闭')
  assert.equal(container.querySelectorAll('.design-video-settings-trigger').length, 1, '参数摘要整体应为一个按钮')
  await React.act(async () => (container.querySelector('.design-video-model') as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('.design-video-model-options button').length, 2)
  assert.match((container.querySelector('.design-video-model') as HTMLButtonElement).title, /视频模型：MiniMax H3/, '入口悬浮提示说明这是视频模型入口和当前值')
  assert.equal(container.querySelector('.design-video-model-options button')?.querySelector('svg') !== null, true, '当前模型这一行带对勾')
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-video-model-options button')].find(item => item.textContent === 'Grok Video 1.5')!).click())
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  assert.ok(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), '点击参数应展示统一设置弹窗')
  assert.equal(container.querySelector('.design-video-settings .design-video-model-options'), null, '参数配置不应重复显示模型')
  assert.deepEqual([...container.querySelectorAll('[role="tab"]')].map(item => item.textContent), ['全能参考', '首帧'], '只展示参考与当前模型可用的关键帧入口')
  assert.deepEqual([...container.querySelectorAll('.design-video-resolution-options button')].map(item => item.textContent), ['480p', '720p', '1080p'], '文生视频使用自身参数范围')
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考') as HTMLButtonElement).click())
  assert.deepEqual([...container.querySelectorAll('.design-video-resolution-options button')].map(item => item.textContent), ['480p', '720p'], '参考图模式使用自身参数范围')
  await React.act(async () => (container.querySelector('.design-video-model') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-video-model-options button')].find(item => item.textContent === 'MiniMax H3')!).click())
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  assert.deepEqual([...container.querySelectorAll('[role="tab"]')].map(item => item.textContent), ['全能参考', '首尾帧'])
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(textarea, '纯文字生成'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('button.composer-send[type="submit"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions[0]?.generation, { mode: 'text_to_video', references: [] }, '文生视频也显式提交模式，不交给 Agent 猜测')
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '首尾帧') as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('.design-video-ratio-grid button').length, 1, '首尾帧仅展示自适应比例')
  assert.equal(container.querySelectorAll('.design-video-frame-slot').length, 2)
  await React.act(async () => (container.querySelector('[aria-label="配置首帧"]') as HTMLButtonElement).click())
  assert.equal(document.querySelector('.design-video-frame-picker [role="listbox"]')?.hasAttribute('aria-multiselectable'), false, '首尾帧图片列表保持单选语义')
  await React.act(async () => ([...document.querySelectorAll<HTMLButtonElement>('.design-video-frame-picker [role="option"]')].find(item => item.getAttribute('aria-label') === '首图')!).click())
  await React.act(async () => (container.querySelector('[aria-label="配置尾帧"]') as HTMLButtonElement).click())
  await React.act(async () => ([...document.querySelectorAll<HTMLButtonElement>('.design-video-frame-picker [role="option"]')].find(item => item.getAttribute('aria-label') === '尾图')!).click())
  assert.deepEqual([...container.querySelectorAll<HTMLButtonElement>('.design-video-frame-slot')].map(slot => slot.textContent), ['首帧 · 首图', '尾帧 · 尾图'], '首尾帧使用单行附件标题，不再叠在缩略图上')
  assert.deepEqual([...container.querySelectorAll<HTMLButtonElement>('.design-video-frame-slot')].map(slot => slot.getAttribute('title')), ['首图', '尾图'], '首尾帧容器名只放在悬浮提示里')
  assert.deepEqual(ratioChanges, [])
  assert.equal(container.querySelector('[aria-label="视频生成设置"]'), null, '选择素材时关闭参数面板，避免遮挡')
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll('.design-video-resolution-options button')].find(item => item.textContent === '768P') as HTMLButtonElement).click())
  await React.act(async () => (container.querySelector('[aria-label="增加视频时长"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[role="switch"]'), null, '后端未声明声音参数时不应展示声音开关')
  assert.ok(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), '点击弹窗内部不应关闭')
  await React.act(async () => document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })))
  assert.equal(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), null, '点击弹窗外部应关闭')

  await React.act(async () => (container.querySelector('[aria-label="展开输入框"]') as HTMLButtonElement).click())
  assert.equal(form.classList.contains('is-expanded'), true)
  await React.act(async () => { setter?.call(textarea, '小猫在摘菜'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(container.querySelector('.design-video-composer-meta')?.textContent?.includes('5 / ' + (2000).toLocaleString('zh-CN')), true)
  await React.act(async () => (container.querySelector('button.composer-send[type="submit"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions[1], { prompt: '小猫在摘菜', parameters: { model: 'minimax', aspectRatio: 'adaptive', resolution: '768P', durationSeconds: 6 }, generation: { mode: 'first_last_to_video', references: [{ role: 'first_frame', sourcePath: 'assets/first.png' }, { role: 'last_frame', sourcePath: 'assets/last.png' }] } })

  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考') as HTMLButtonElement).click())
  await React.act(async () => { setter?.call(textarea, '参考图片生成'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal((container.querySelector('button.composer-send[type="submit"]') as HTMLButtonElement).disabled, true, '参考模式未选择图片不能提交')
  await React.act(async () => (container.querySelector('[aria-label="添加参考素材"]') as HTMLButtonElement).click())
  await React.act(async () => ([...document.querySelectorAll<HTMLButtonElement>('.design-video-frame-picker [role="option"]')].find(item => item.getAttribute('aria-label') === '首图')!).click())
  await React.act(async () => (container.querySelector('button.composer-send[type="submit"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions[2].generation, { mode: 'reference_image_to_video', references: [{ role: 'reference_image', sourcePath: 'assets/first.png' }] })
  await React.act(async () => {})
  const referenceChip = container.querySelector<HTMLButtonElement>('.design-video-frame-slot.has-frame')!
  assert.equal(referenceChip.querySelector('img')?.getAttribute('src'), 'canvas-asset://first.png', '参考图卡片直接展示图片容器的缩略图')
  assert.equal(referenceChip.querySelector('.attachment-card-title')?.textContent, '首图', '参考图标题与缩略图并排，不叠在图上')
  assert.ok(referenceChip.matches('.attachment-card'))
  assert.equal(referenceChip.getAttribute('title'), '首图', '图片容器的名字只放在悬浮提示和无障碍标签里')
  assert.equal(referenceChip.getAttribute('aria-label'), '移除参考图 首图')

  await React.act(async () => root.render(React.createElement('div', { onWheel: (event: React.WheelEvent) => { canvasWheels++; event.preventDefault() } },
    React.createElement(VideoPromptComposer, { sessionId: 'session', node, models: [grok], frameOptions, onSubmit: async () => {} }),
  )))
  await React.act(async () => { setter?.call(textarea, '模型已下架'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal((container.querySelector('button.composer-send[type="submit"]') as HTMLButtonElement).disabled, true, '选定模型消失时不能自动改用另一个模型')
  await React.act(async () => (container.querySelector('.design-video-model') as HTMLButtonElement).click())
  await React.act(async () => (container.querySelector('.design-video-model-options button') as HTMLButtonElement).click())
  assert.equal((container.querySelector('button.composer-send[type="submit"]') as HTMLButtonElement).disabled, false, '用户可以明确改选唯一剩余的模型')
})

test('video composer keeps canvas images that the next model can still use and drops the rest', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const videoConfig = (modes: string[]) => ({ modes, defaults: {}, params: [], references: [], reference_modes: [], prompt_max_characters: 2000 })
  const settings: any = { config: { models: { all: [
    { id: 'full-ref', model: 'FullRef', display_name: '全能参考模型', kind: 'video', ready: true, video_config: videoConfig(['text_to_video', 'reference_image_to_video']) },
    { id: 'other-ref', model: 'OtherRef', display_name: '另一个全能参考模型', kind: 'video', ready: true, video_config: videoConfig(['text_to_video', 'reference_image_to_video']) },
    { id: 'text-only', model: 'TextOnly', display_name: '纯文生视频模型', kind: 'video', ready: true, video_config: videoConfig(['text_to_video']) },
  ] } }, load: async () => {} }
  const useSettings = (selector: (state: any) => unknown) => React.useSyncExternalStore(
    () => () => {},
    () => selector(settings),
    () => selector(settings),
  )
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (method: string) => method === '_monkeyai/workspace/link' ? { url: 'canvas-asset://photo.png' } : {} }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/features/settings/store': { useSettings },
    '@hugeicons/react': { HugeiconsIcon: ({ icon: _icon, ...props }: any) => React.createElement('svg', props) },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { VideoPromptComposer } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'video', type: 'video', title: '视频', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { model: 'full-ref', durationSeconds: 6 } }
  const frameOptions = [{ id: 'photo', title: '产品图', sourcePath: '.monkeyai/design/s/assets/photo.png' }]
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoPromptComposer, { sessionId: 's', node, models: settings.config.models.all, frameOptions, onSubmit: async () => {} })))
  const chip = () => container.querySelector('.design-video-frame-slot.has-frame')
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考') as HTMLButtonElement).click())
  await React.act(async () => (container.querySelector('[aria-label="添加参考素材"]') as HTMLButtonElement).click())
  await React.act(async () => ([...document.querySelectorAll<HTMLButtonElement>('.design-video-frame-picker [role="option"]')].find(item => item.getAttribute('aria-label') === '产品图')!).click())
  assert.equal(chip()?.getAttribute('title'), '产品图')
  const switchModel = async (name: string) => {
    await React.act(async () => (container.querySelector('.design-video-model') as HTMLButtonElement).click())
    await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-video-model-options button')].find(item => item.textContent === name)!).click())
  }
  await switchModel('另一个全能参考模型')
  assert.equal(chip()?.getAttribute('title'), '产品图', '新模型也支持全能参考时，已选的图片容器要留在输入框里')
  await switchModel('纯文生视频模型')
  assert.equal(chip(), null, '新模型不支持当前生成方式时丢掉画面选择，不能带着无效参考图提交')
})

test('video material picker attaches canvas scripts and combines them with supplementary text and images', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: any) => React.createElement('button', props, children) },
  })
  const { VideoPromptComposer } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'video', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0 }
  const model = { id: 'video-model', kind: 'video', ready: true, display_name: '视频模型', video_config: { modes: ['text_to_video', 'reference_image_to_video', 'first_last_to_video'], params: [], defaults: {}, prompt_max_characters: 40 } }
  const textOptions = [{ id: 'script', title: '分镜脚本', content: '镜头推进\n展示产品细节' }, { id: 'long', title: '超长脚本', content: '长'.repeat(41) }]
  const frameOptions = Array.from({ length: 10 }, (_, i) => ({ id: `photo-${i}`, title: `产品图 ${i}`, sourcePath: `assets/photo-${i}.png` }))
  const submissions: any[] = []
  let finishSubmit: (() => void) | undefined
  const onSubmit = async (...args: any[]) => { submissions.push(args); if (submissions.length > 1) await new Promise<void>(resolve => { finishSubmit = resolve }) }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const render = async (overrides = {}) => React.act(async () => root.render(React.createElement(VideoPromptComposer, { sessionId: 'session', node, models: [model], textOptions, frameOptions, onSubmit, ...overrides })))
  await render()
  const click = async (selector: string) => React.act(async () => container.querySelector<HTMLButtonElement>(selector)!.click())
  const add = () => click('[aria-label="添加参考素材"]')
  const option = (title: string) => [...document.querySelectorAll<HTMLButtonElement>('.design-video-frame-picker [role="option"]')].find(button => button.getAttribute('aria-label') === title)!
  const choose = async (title: string) => React.act(async () => option(title).click())
  const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
  const input = async (value: string) => React.act(async () => { setter.call(textarea, value); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })

  await input('电影质感')
  await add()
  assert.match(container.querySelector('.design-video-settings-trigger')!.textContent!, /文生视频/, '打开选择器不应切换生成模式')
  const popup = document.querySelector<HTMLElement>('.design-video-frame-picker')!
  assert.ok(popup, '素材选择器使用真实共享 Popover')
  assert.equal(container.contains(popup), false, '浮层挂载到 Portal，脱离输入框的滚动裁切区域')
  assert.equal(popup.querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable'), 'true', '文本与参考图素材列表暴露多选语义')
  assert.ok(popup.querySelector('[role="group"][aria-label="文本容器"]'))
  assert.ok(popup.querySelector('[role="group"][aria-label="图片容器"]'))
  assert.equal(option('分镜脚本').querySelector('small')?.textContent, '镜头推进 展示产品细节')
  assert.ok(option('产品图 0').querySelector('.design-video-material-thumb svg'), '缺少预览图时保留图片图标')
  await React.act(async () => popup.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true })))
  assert.ok(document.activeElement === option('产品图 9'), '键盘可到达长列表末项')
  await React.act(async () => popup.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  assert.ok(document.activeElement === option('分镜脚本'))
  await choose('分镜脚本')
  assert.equal(textarea.value, '电影质感', '选择脚本只添加附件，不把正文粘贴到补充说明')
  assert.equal(container.querySelector('.design-video-text-attachment > .attachment-card-title')?.textContent, '分镜脚本')
  assert.match(textarea.placeholder, /补充说明（可选）/)
  assert.equal(document.activeElement, textarea, '添加附件后聚焦输入框继续填写补充说明')
  await add()
  assert.equal(option('分镜脚本').getAttribute('aria-selected'), 'true', '素材列表标识已选文本')
  await choose('分镜脚本')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 0, '重复选择取消附件，不重复追加正文')
  assert.equal(textarea.value, '电影质感')
  await add()
  await choose('分镜脚本')
  await click('[aria-label="移除文本附件 分镜脚本"]')
  assert.equal(textarea.value, '电影质感', '移除附件保留补充说明')
  await add()
  await choose('分镜脚本')
  await input('补'.repeat(40))
  assert.match(container.querySelector('[role="alert"]')!.textContent!, /脚本附件与补充说明共.*超过当前模型 40 字上限/)
  assert.equal(container.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled, true)
  await React.act(async () => container.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.equal(submissions.length, 0, '合并内容超限时直接提交表单也被阻止')
  await input('电影质感')
  assert.equal(container.querySelector('.design-video-composer-meta')!.textContent!.includes(`${`电影质感\n\n${textOptions[0].content}`.length} / 40`), true, '计数包含附件正文与分隔符')
  await click('button.composer-send[type="submit"]')
  assert.deepEqual(submissions[0], [`电影质感\n\n${textOptions[0].content}`, { model: model.id }, { mode: 'text_to_video', references: [] }])
  assert.equal(textarea.value, '')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 0, '成功提交后清空附件与补充说明')

  await input('保留草稿')
  await add()
  await choose('超长脚本')
  assert.match(document.querySelector('.design-video-frame-picker [role="alert"]')!.textContent!, /超过当前模型 40 字上限/)
  assert.equal(textarea.value, '保留草稿', '超长脚本不能截断或覆盖草稿')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 0, '超限附件不能悄悄添加')
  await choose('产品图 0')
  assert.equal(textarea.value, '保留草稿')
  assert.match(container.querySelector('.design-video-settings-trigger')!.textContent!, /全能参考/)
  await add()
  await choose('分镜脚本')
  await click('button.composer-send[type="submit"]')
  assert.deepEqual(submissions[1][2], { mode: 'reference_image_to_video', references: [{ role: 'reference_image', sourcePath: 'assets/photo-0.png' }] })
  assert.equal(submissions[1][0], `保留草稿\n\n${textOptions[0].content}`)
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="添加参考素材"]')!.disabled, true, '提交中不能修改素材')
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="移除文本附件 分镜脚本"]')!.disabled, true, '提交中不能移除文本附件')
  await React.act(async () => finishSubmit!())

  for (let i = 1; i < 9; i++) { await add(); await choose(`产品图 ${i}`) }
  await add()
  assert.equal(option('产品图 9').disabled, true, '参考图上限继续生效')
  assert.equal(option('分镜脚本').disabled, false, '参考图满额仍可添加脚本')
  await choose('分镜脚本')
  assert.equal(textarea.value, '', '参考图满额时脚本仍独立显示为附件')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 1)
  await add()
  await React.act(async () => textarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.ok(!document.querySelector('.design-video-frame-picker [role="listbox"]'), 'Escape 关闭浮层')
  await add()
  await React.act(async () => {
    document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }))
    document.body.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }))
    document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
  })
  assert.ok(!document.querySelector('.design-video-frame-picker [role="listbox"]'), '点击外部关闭素材选择器')

  await click('[aria-label="移除文本附件 分镜脚本"]')
  await click('.design-video-settings-trigger')
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === '首尾帧')!.click())
  await add()
  await choose('分镜脚本')
  assert.match(container.querySelector('.design-video-settings-trigger')!.textContent!, /首尾帧/, '首尾帧模式也可添加脚本，不切换模式')
  await click('[aria-label="配置尾帧"]')
  await choose('产品图 1')
  assert.equal(container.querySelector('[aria-label="配置尾帧"]')!.getAttribute('title'), '产品图 1', '未选首帧时配置尾帧不能写入首帧')
  assert.equal(container.querySelector('[aria-label="配置首帧"]')!.getAttribute('title'), null)
  await add()
  await choose('产品图 0')
  assert.equal(container.querySelector('[aria-label="配置首帧"]')!.getAttribute('title'), '产品图 0', '通用素材入口填入缺失的首帧')

  await render({ models: [{ ...model, video_config: { ...model.video_config, modes: ['text_to_video'] } }] })
  await input('')
  await click('[aria-label="移除文本附件 分镜脚本"]')
  await add()
  assert.equal(option('产品图 0').disabled, true)
  await choose('分镜脚本')
  assert.equal(textarea.value, '', '纯文生模型选择文本也不写入输入框')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 1, '纯文生模型也可以选择文本附件')
  await render({ textOptions: [
    { id: 'default', title: '文本容器', content: '\n# **第一锅糖**\n镜头从灶台推向人物' },
    { id: 'blank-title', title: ' ', content: '正文首行作为名称\n下一段内容' },
    { id: 'named', title: '自定义剧本名称', content: '# 正文中的不同标题' },
  ] })
  await add()
  assert.ok(option('第一锅糖'), '默认容器名用去除 Markdown 标记的正文首行兜底')
  assert.ok(option('正文首行作为名称'), '空标题也读取正文首行')
  assert.ok(option('自定义剧本名称'), '不覆盖用户已有自定义名称')
  await choose('第一锅糖')
  assert.equal(textarea.value, '', '多个文本附件不占用补充说明输入框')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 2)
  assert.equal(container.querySelectorAll('.design-video-text-attachment > .attachment-card-title')[1]?.textContent, '第一锅糖', '附件标签复用默认标题兜底')
  await render()
  await add()
  await render({ disabled: true })
  assert.equal(option('分镜脚本').disabled, true, '选择器已打开时锁定也禁止修改脚本')
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="添加参考素材"]')!.disabled, true)
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="移除文本附件 分镜脚本"]')!.disabled, true, '锁定后不能移除附件')
  const expectedPrompt = `${textOptions[0].content}\n\n# **第一锅糖**\n镜头从灶台推向人物`
  await render({ models: [{ ...model, video_config: { ...model.video_config, modes: ['text_to_video'], prompt_max_characters: 10 } }] })
  assert.equal(container.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled, true, '更小的模型上限也校验附件总长度')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 2, '切换模型不丢失脚本附件')
  await render({ onSubmit: async (prompt: string) => { submissions.push(prompt); throw new Error('生成失败') } })
  await click('button.composer-send[type="submit"]')
  assert.equal(submissions[2], expectedPrompt, '只有附件也能提交，并保留选择时的 Markdown 原文快照')
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 2, '失败时保留附件供重试')
  await render({ onSubmit: async (prompt: string) => { submissions.push(prompt) } })
  await click('button.composer-send[type="submit"]')
  assert.equal(submissions[3], expectedPrompt)
  assert.equal(container.querySelectorAll('.design-video-text-attachment').length, 0)
})
