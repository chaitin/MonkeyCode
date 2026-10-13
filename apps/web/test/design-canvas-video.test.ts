import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

test('video container exposes all tools and applies non-destructive trim with history', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const node = { id: 'video-1', type: 'video', title: '产品视频', source: 'assets/videos/product.mp4', x: 20, y: 30, width: 800, height: 450, zIndex: 0, durationMs: 6000, trimStartMs: 0, trimEndMs: 6000, parameters: { aspectRatio: '16:9', durationSeconds: 6 }, versions: [] }
  const operations: any[] = []
  const mediaImports: Array<{ kind: 'video' | 'audio'; input: any }> = []
  let finishSeparation!: () => void
  const separationDone = new Promise<void>(resolve => { finishSeparation = resolve })
  const originalFetch = globalThis.fetch
  const originalFileReader = globalThis.FileReader
  globalThis.fetch = async () => new Response(new Blob(['video'], { type: 'video/mp4' }), { status: 200 })
  globalThis.FileReader = window.FileReader
  const state: any = {
    documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['video-1'], focusedNodeId: 'video-1' } },
    load: async () => {}, apply: async (_sessionId: string, operation: any) => { operations.push(operation) }, createVideo: async () => 'video-1', importImage: async () => {}, importVideo: async (_sessionId: string, input: any) => { mediaImports.push({ kind: 'video', input }) }, importAudio: async (_sessionId: string, input: any) => { mediaImports.push({ kind: 'audio', input }); finishSeparation() }, media: async () => {}, split: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {}, syncSelection: async () => {},
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/product.mp4' }) }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {}, info: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => ({ audioFile: new window.File(['RIFF'], '产品视频-音频.wav', { type: 'audio/wav' }), videoFile: new window.File(['video'], '产品视频-无声.mp4', { type: 'video/mp4' }), durationMs: 6000 }) },
    './VideoTools': {
      VideoNodeContent: () => React.createElement('div', { 'data-video-content': true }),
      VideoPromptComposer: ({ onAspectRatioChange, onSubmit }: any) => React.createElement('div', { 'data-video-composer': true },
        React.createElement('button', { 'aria-label': '测试切换竖屏', onClick: () => onAspectRatioChange('9:16') }),
        React.createElement('button', { 'aria-label': '测试生成视频', onClick: () => { void onSubmit('生成视频', {}) } }),
      ),
      VideoTrimDialog: ({ onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试剪辑', onClick: () => onConfirm(1000, 4500) }, '确认剪辑'),
      VideoTimelineDialog: ({ node: timelineNode, onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试时间轴', onClick: () => onConfirm(timelineNode.clips.map((clip: any) => ({ ...clip, startMs: 500 }))) }, '确认时间轴'),
    },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); globalThis.fetch = originalFetch; globalThis.FileReader = originalFileReader; dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: async () => new Promise<void>(() => {}) })))

  const toolbar = container.querySelector('[aria-label="视频容器工具"]') as HTMLElement
  assert.ok(toolbar)
  for (const label of ['剪辑', '水印', '音频分离', '高清&&补帧', '字幕生成', '字幕消除', '调色']) assert.ok([...toolbar.querySelectorAll('button')].some(item => item.textContent === label), `缺少${label}入口`)
  assert.ok(container.querySelector('[data-video-composer]'), '选中视频后应显示下方生成输入框')
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', agentRunning: true, onRegenerateVideo: async () => new Promise<void>(() => {}) })))
  assert.ok(container.querySelector('[data-video-content]'), 'Agent 处理其它任务时，已生成视频不应被误判为生成中')
  state.documents.s = { nodes: [{ ...node, empty: true }], updatedAt: 2 }
  state.selected.s = { nodeIds: [] }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', agentRunning: true, onRegenerateVideo: async () => new Promise<void>(() => {}) })))
  assert.equal(container.querySelector('.design-canvas-node-thinking strong')?.textContent, '视频生成中', '未选中时唯一的空白视频容器也应显示生成动效')
  state.documents.s = { nodes: [node], updatedAt: 3 }
  state.selected.s = { nodeIds: ['video-1'], focusedNodeId: 'video-1' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: async () => new Promise<void>(() => {}) })))
  assert.ok(container.querySelector('[data-video-content]'))

  const trim = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '剪辑') as HTMLButtonElement
  await React.act(async () => trim.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试剪辑"]') as HTMLButtonElement).click())
  assert.equal(operations.length, 1)
  assert.deepEqual(operations[0].patch.trimStartMs, 1000)
  assert.deepEqual(operations[0].patch.trimEndMs, 4500)
  assert.equal(operations[0].patch.versions.length, 1)
  assert.equal(operations[0].patch.versions[0].source, node.source)

  const separate = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '音频分离') as HTMLButtonElement
  await React.act(async () => { separate.click(); await separationDone; await Promise.resolve() })
  assert.deepEqual(mediaImports.map(item => item.kind), ['video', 'audio'])
  assert.equal(mediaImports[0]?.input.name, '产品视频-无声.mp4')
  assert.equal(mediaImports[0]?.input.x, node.x + node.width + 96)
  assert.equal(mediaImports[0]?.input.y, node.y)
  assert.equal(mediaImports[1]?.input.name, '产品视频-音频.wav')
  assert.equal(mediaImports[1]?.input.x, node.x + node.width + 96)
  assert.equal(mediaImports[1]?.input.y, node.y + node.height + 96)
  assert.equal(operations.length, 1, '音频分离不应删除或修改原视频容器')

  const clips = [{ id: 'image-1', source: 'assets/images/frame.png', title: '帧 1', startMs: 0, durationMs: 2000 }]
  state.documents.s = { nodes: [{ ...node, source: undefined, clips, durationMs: 2000 }], updatedAt: 4 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video', onRegenerateVideo: async () => new Promise<void>(() => {}) })))
  const timelineTrim = [...container.querySelectorAll('[aria-label="视频容器工具"] button')].find(item => item.textContent === '剪辑') as HTMLButtonElement
  await React.act(async () => timelineTrim.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试时间轴"]') as HTMLButtonElement).click())
  assert.equal(operations[1].patch.clips[0].startMs, 500)
  assert.equal(operations[1].patch.durationMs, 2500)
  assert.ok([...container.querySelectorAll('button')].some(button => button.textContent === '导出 GIF'), '图片时间轴应提供 GIF 导出')

  await React.act(async () => (container.querySelector('[aria-label="测试切换竖屏"]') as HTMLButtonElement).click())
  assert.deepEqual(operations[2], { type: 'node.batch', operations: [
    { type: 'node.move', nodeId: 'video-1', x: 195, y: -145 },
    { type: 'node.resize', nodeId: 'video-1', width: 450, height: 800 },
  ] })
  await React.act(async () => (container.querySelector('[aria-label="测试生成视频"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('.design-canvas-node-thinking strong')?.textContent, '视频生成中')
  assert.equal(container.querySelector('[data-video-content]'), null, '生成期间应以动效覆盖空视频容器')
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

test('watermark settings preview draft changes without applying them', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const previews: any[] = []
  let closed = false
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

  await React.act(async () => root.render(React.createElement(VideoWatermarkDialog, { node, onPreview: (watermark: any) => previews.push(watermark), onClose: () => { closed = true }, onConfirm: () => {}, onRemove: () => {} })))
  assert.equal(previews.at(-1)?.text, 'Watermark')
  assert.equal(container.querySelectorAll('select').length, 0, '水印设置不应使用原生下拉框')
  assert.equal(container.querySelectorAll('.video-watermark-select-trigger').length, 3)
  const input = container.querySelector('input[placeholder="输入水印内容"]') as HTMLInputElement
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setValue.call(input, '实时水印'); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(previews.at(-1)?.text, '实时水印')
  assert.equal('watermark' in node, false, '预览不应直接写回视频节点')
  let bubbledWheels = 0
  document.body.addEventListener('wheel', () => { bubbledWheels += 1 })
  container.querySelector('.video-watermark-dialog')!.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 120 }))
  assert.equal(bubbledWheels, 0, '参数面板滚轮事件不能冒泡到画布')
  await React.act(async () => (container.querySelector('[aria-label="关闭水印设置"]') as HTMLButtonElement).click())
  assert.equal(closed, true)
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
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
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
  const frameOptions = [{ id: 'first', title: '首图', sourcePath: 'assets/first.png', preview: 'data:image/png;base64,AA==' }, { id: 'last', title: '尾图', sourcePath: 'assets/last.png', preview: 'data:image/png;base64,AA==' }]
  await React.act(async () => root.render(React.createElement(VideoPromptComposer, { node, models: settings.config.models.all, frameOptions, onAspectRatioChange: (ratio: string) => ratioChanges.push(ratio), onSubmit: async (prompt: string, parameters: Record<string, unknown>, generation?: Record<string, unknown>) => { submissions.push({ prompt, parameters, generation }) } })))

  const form = container.querySelector('.design-video-composer') as HTMLFormElement
  const textarea = container.querySelector('[aria-label="视频生成描述"]') as HTMLTextAreaElement
  assert.ok(form.querySelector('.design-video-composer-body'))
  assert.equal(textarea.maxLength, 2000)
  assert.equal(container.querySelector('.design-video-model')?.textContent?.includes('MiniMax H3'), true)
  assert.equal(container.querySelector('.design-video-cost'), null, '视频输入框不展示积分')
  assert.equal(form.textContent?.includes('7000'), false)
  assert.equal(form.textContent?.includes('× 1'), false)
  assert.equal(container.querySelector('[role="dialog"]'), null, '弹窗默认关闭')
  assert.equal(container.querySelectorAll('.design-video-settings-trigger').length, 1, '参数摘要整体应为一个按钮')
  await React.act(async () => (container.querySelector('.design-video-model') as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('.design-video-model-options button').length, 2)
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-video-model-options button')].find(item => item.textContent === 'Grok Video 1.5')!).click())
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  assert.ok(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), '点击参数应展示统一设置弹窗')
  assert.equal(container.querySelector('.design-video-settings .design-video-model-options'), null, '参数配置不应重复显示模型')
  assert.equal([...container.querySelectorAll('[role="tab"]')].some(item => item.textContent === '首尾帧'), false)
  assert.deepEqual([...container.querySelectorAll('.design-video-resolution-options button')].map(item => item.textContent), ['480p', '720p'])
  await React.act(async () => (container.querySelector('.design-video-model') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('.design-video-model-options button')].find(item => item.textContent === 'MiniMax H3')!).click())
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '首尾帧') as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('.design-video-ratio-grid button').length, 1, '首尾帧仅展示自适应比例')
  assert.equal(container.querySelectorAll('.design-video-frame-slot').length, 2)
  await React.act(async () => (container.querySelector('[aria-label="配置首帧"]') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(item => item.textContent === '首图')!).click())
  await React.act(async () => (container.querySelector('[aria-label="配置尾帧"]') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(item => item.textContent === '尾图')!).click())
  assert.deepEqual(ratioChanges, [])
  await React.act(async () => ([...container.querySelectorAll('.design-video-resolution-options button')].find(item => item.textContent === '768P') as HTMLButtonElement).click())
  await React.act(async () => (container.querySelector('[aria-label="增加视频时长"]') as HTMLButtonElement).click())
  assert.equal(container.querySelector('[role="switch"]'), null, '后端未声明声音参数时不应展示声音开关')
  assert.ok(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), '点击弹窗内部不应关闭')
  await React.act(async () => document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })))
  assert.equal(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), null, '点击弹窗外部应关闭')

  await React.act(async () => (container.querySelector('[aria-label="展开输入框"]') as HTMLButtonElement).click())
  assert.equal(form.classList.contains('is-expanded'), true)
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(textarea, '小猫在摘菜'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(container.querySelector('.design-video-composer-meta')?.textContent?.includes('5 / 2000'), true)
  await React.act(async () => (container.querySelector('[aria-label="开始重新生成视频"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions, [{ prompt: '小猫在摘菜', parameters: { model: 'minimax', aspectRatio: 'adaptive', resolution: '768P', durationSeconds: 6 }, generation: { mode: 'first_last_to_video', references: [{ role: 'first_frame', sourcePath: 'assets/first.png' }, { role: 'last_frame', sourcePath: 'assets/last.png' }] } }])
})
