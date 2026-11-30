/**
 * [INPUT]: 使用真实画布组件、十语词表与可观察的节点操作替身。
 * [OUTPUT]: 验证物件创建、图层工具、视口和选中状态。
 * [POS]: 渲染回归覆盖多图层交互及按创建语言保存默认名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { WORKSPACE_IMAGE_DRAG_TYPE } from '../src/shared/workspace-image-drag.ts'

before(async () => { await initTestI18n('zh-CN') })

test('image failure controls keep compact screen-space typography and dimensions', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const failure = css.match(/\.design-image-failure \{([^}]+)\}/)![1]!
  assert.match(failure, /transform: scale\(var\(--design-failure-inverse-scale/)
  assert.match(failure, /transform-origin: top right/)
  assert.match(failure, /font-size: var\(--text-xs\)/)
  const theme = readFileSync(new URL('../../../packages/ui/src/styles/theme.css', import.meta.url), 'utf8')
  assert.match(theme, /--text-xs:\s*0\.75rem;/, '共用次要字号保持12px基准')
  const button = css.match(/\.design-image-failure button \{([^}]+)\}/)![1]!
  assert.match(button, /height: 24px/)
  assert.match(button, /font: inherit/)
  assert.match(button, /border: 0/)
})

test('image failure feedback compensates zoom and preserves retry and dismiss semantics', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const node = { id: 'flower', type: 'image', source: 'assets/images/flower.png', x: 0, y: 0, width: 120, height: 100, zIndex: 0, locked: false }
  const splits: any[] = [], dismissed: any[] = []
  let navigationProps: any
  const state: any = { documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, selected: {},
    splitting: { s: { flower: { nodeId: 'flower', action: 'remove_background', status: 'failed', prompt: '只要花朵', error: 'media_remove_background_not_isolated' } } },
    load: async () => {}, select: () => {},
    split: async (...args: unknown[]) => { splits.push(args) },
    dismissSplitFailure: (...args: unknown[]) => { dismissed.push(args) },
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigationProps = props; return null } },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './ImageTools': { ImagePromptComposer: () => null },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'image', imageUrl: 'data:image/png;base64,AA==' }) }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: wrapper, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: wrapper, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s' }))
  await React.act(async () => render())
  await t.test('keyboard events targeting window or document do not throw', async () => {
    const errors: unknown[] = []
    const onError = (event: ErrorEvent) => { errors.push(event.error) }
    window.addEventListener('error', onError)
    try {
      await React.act(async () => {
        for (const target of [window, document]) target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Shift', bubbles: true }))
      })
      assert.deepEqual(errors, [])
    } finally { window.removeEventListener('error', onError) }
  })
  for (const zoom of [4, 0.5]) {
    await React.act(async () => navigationProps.onView({ x: 0, y: 0 }, zoom, 'custom'))
    const failure = container.querySelector('.design-image-failure') as HTMLElement
    assert.equal(failure.style.getPropertyValue('--design-failure-inverse-scale'), String(1 / zoom))
    assert.equal(failure.classList.contains('is-compact'), zoom < 1)
    assert.match(failure.textContent ?? '', /主体分离未完成/)
    assert.match(failure.title, /未能把主体与背景可靠分开，图片未替换/)
    assert.equal(failure.getAttribute('aria-label'), failure.title, '紧凑图标模式仍可查看失败原因')
    assert.equal(failure.querySelector('.design-image-failure-close')?.textContent, '')
  }
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="重试图片处理"]')!.click())
  assert.deepEqual(splits, [['s', 'flower', true, 'remove_background', '只要花朵', { resultTitle: '图片 · 去背景', bestEffortTitle: '图片（请检查去背景效果）' }]])
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="关闭图片处理提示"]')!.click())
  assert.deepEqual(dismissed, [['s', 'flower']])
  assert.equal(state.documents.s.nodes.length, 1, '关闭提示不删除图片')
  node.locked = true
  await React.act(async () => render())
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="重试图片处理"]')!.disabled, true)
})

test('asset sidebar uses design-aware labels and hides internal workspace files', () => {
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({ path: '', entries: [], nextOffset: null }) }) },
    '@/entities/image-preview/preview': { loadImagePreview: async () => ({ kind: 'unavailable' }) },
  })
  const { canvasAssetCollection, visibleWorkspaceAssets } = loader.load(loader.source('features/design-canvas/CanvasAssetSidebar.tsx'))
  assert.deepEqual(canvasAssetCollection('slide_deck'), { title: 'presentation', group: 'pages' })
  assert.equal(canvasAssetCollection('prototype').group, 'pages')
  assert.equal(canvasAssetCollection('video').group, 'scenes')
  assert.equal(canvasAssetCollection('image').group, 'layers')
  const entries = [
    { name: '.monkeyai', path: '.monkeyai', kind: 'directory' },
    { name: '参考素材', path: '参考素材', kind: 'directory' },
    { name: 'reference.png', path: 'reference.png', kind: 'file' },
    { name: 'notes.md', path: 'notes.md', kind: 'file' },
    { name: 'link.jpg', path: 'link.jpg', kind: 'symlink' },
  ]
  assert.deepEqual(visibleWorkspaceAssets(entries).map((entry: { name: string }) => entry.name), ['参考素材', 'reference.png'])
})

test('overlapping layers have individual toolbars, drag, download, and delete actions', async (t) => {
  const locale = await initTestI18n('zh-CN', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const nodes = [
    { id: 'background', type: 'image', title: '背景', source: 'assets/images/bg.png', x: 0, y: 0, width: 400, height: 300, zIndex: 0, layerGroupId: 'group', layerKind: 'background', locked: true },
    { id: 'flower', type: 'image', title: '花朵', source: 'assets/images/flower.png', x: 40, y: 30, width: 120, height: 100, zIndex: 1, opacity: 0.4, crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 }, layerGroupId: 'group', layerKind: 'object' },
    { id: 'other', type: 'image', title: '另一容器', source: 'assets/images/other.png', x: 700, y: 0, width: 200, height: 200, zIndex: 2, layerGroupId: 'other-group', layerKind: 'background' },
  ]
  const operations: any[] = [], downloads: any[] = [], selections: any[] = [], imports: any[] = [], images: any[] = [], htmls: any[] = [], videos: any[] = [], projects: any[] = [], texts: any[] = [], splits: any[] = [], gifExpands: any[] = []
  const resultNames: unknown[] = []
  let navigationProps: any
  const state: any = { documents: { s: { nodes, updatedAt: 1 } }, loading: {}, processing: { s: { background: true, other: true } }, errors: {}, splitting: { s: { background: { nodeId: 'background', action: 'upscale', status: 'running' } } }, selected: { s: { nodeIds: ['flower'], focusedNodeId: 'flower' } },
    load: async () => {}, apply: async (_id: string, op: any) => { operations.push(op) }, importImage: async (_id: string, input: any) => { imports.push(input) }, createImage: async (sessionId: string, input: any) => { images.push({ sessionId, input }) }, createHtml: async (sessionId: string, input: any) => { htmls.push({ sessionId, input }) }, createVideo: async (sessionId: string, input: any) => { videos.push({ sessionId, input }) }, createMediaProject: async (sessionId: string, input: any) => { projects.push({ sessionId, input }) }, createText: async (sessionId: string, input: any) => { texts.push({ sessionId, input }); return 'text-1' }, expandGifTimeline: async (sessionId: string, input: any) => { gifExpands.push({ sessionId, input }); return { frameCount: 96, originalFrameCount: 140, durationMs: 10000, sampled: true } }, media: async () => {}, split: async (sessionId: string, nodeId: string, retry: boolean, action: string, prompt?: string, titles?: unknown) => { resultNames.push(titles); splits.push({ sessionId, nodeId, retry, action, ...(prompt ? { prompt } : {}) }) }, undo: async () => {}, redo: async () => {}, select: (_id: string, nodeIds: string[] = [], focusedNodeId?: string) => { selections.push({ nodeIds, focusedNodeId }) } }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: ({ disabled }: { disabled?: boolean }) => React.createElement('textarea', { 'aria-label': '图片生成描述', disabled }) },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'image', imageUrl: 'data:image/png;base64,AA==' }) }) },
    '@/services/design': { designCall: async (name: string) => name === 'canvas_inspect_gif' ? { frameCount: 140, durationMs: 15000, loopCount: 0 } : {} },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { navigationProps = props; return null } },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: (node: any) => node.type === 'image' && node.source.endsWith('.svg'), downloadCanvasImage: async (...args: any[]) => { downloads.push(args) } },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', agentRunning: true, onPreview: () => {} })))
  assert.equal(container.querySelector('.design-canvas-agent-running'), null)
  const createMenuViewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  const viewportRect = createMenuViewport.getBoundingClientRect()
  const doubleClickAt = async (x: number, y: number, target = createMenuViewport) => {
    await React.act(async () => target.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, clientX: viewportRect.left + navigationProps.offset.x + x * navigationProps.scale, clientY: viewportRect.top + navigationProps.offset.y + y * navigationProps.scale })))
  }
  // Pointer capture retargets real browser clicks to the viewport, not the original node.
  for (const node of nodes) {
    await doubleClickAt(node.x + node.width / 2, node.y + node.height / 2)
    assert.equal(container.querySelector('[aria-label="选择容器类型"]'), null, '双击容器范围内不应弹出创建菜单，包括锁定和处理中节点')
  }
  const flowerContent = container.querySelector('[data-canvas-node="flower"] .design-canvas-node-content') as HTMLElement
  await doubleClickAt(100, 80, flowerContent)
  assert.equal(container.querySelector('[aria-label="选择容器类型"]'), null)
  await t.test('double-click creation disables audio projects and enables other container types', async () => {
    await doubleClickAt(500, 400)
    const createOptions = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="选择容器类型"] button')]
    assert.equal(createOptions.length, 6, '保留所有容器类型入口')
    for (const label of ['图片容器', '视频容器', '视频工程', '文本容器', '网页原型容器']) {
      const option = createOptions.find(button => button.querySelector('strong')?.textContent === label)!
      assert.equal(option.disabled, false, `${label}入口应可用`)
      assert.equal(option.title, '', '开放入口不再提示暂不可用')
    }
    const audioOption = createOptions.find(button => button.querySelector('strong')?.textContent === '音频工程')!
    assert.equal(audioOption.disabled, true, '音频工程入口暂时禁用')
    assert.equal(audioOption.title, '暂不可用')
    await React.act(async () => audioOption.click())
    assert.equal(projects.length, 0, '点击禁用的音频工程不触发创建')
    assert.ok(container.querySelector('[aria-label="选择容器类型"]'), '点击禁用项不关闭菜单')
    const clickCreate = async (label: string) => {
      await doubleClickAt(500, 400)
      const option = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="选择容器类型"] button')].find(button => button.textContent?.includes(label))!
      await React.act(async () => option.click())
      assert.equal(container.querySelector('[aria-label="选择容器类型"]'), null, `${label}创建后关闭菜单`)
    }
    await clickCreate('视频容器')
    assert.equal(videos.length, 1, '视频容器入口应触发创建')
    assert.equal(videos[0].input.x !== undefined && videos[0].input.width > 0 && videos[0].input.height > 0, true)
    await clickCreate('视频工程')
    assert.deepEqual(projects.map(project => project.input.projectKind), ['video'], '只创建视频工程')
    for (const project of projects) {
      assert.equal(project.input.x !== undefined && project.input.width > 0 && project.input.height > 0, true)
    }
    await clickCreate('文本容器')
    assert.equal(texts.length, 1, '文本容器入口应触发创建')
    assert.equal(texts[0].input.fontSize > 0, true, '文本容器按当前缩放换算屏幕字号')
    await clickCreate('图片容器')
    assert.equal(images.length, 1, '图片容器入口应触发创建')
    assert.equal(images[0].input.x !== undefined && images[0].input.width > 0 && images[0].input.height > 0, true, '图片容器按双击位置与视口换算创建')
    assert.equal(container.querySelector('[aria-label="选择容器类型"]'), null, '点击图片项后应关闭菜单')
    await clickCreate('网页原型容器')
    assert.equal(htmls.length, 1, '网页原型容器入口应触发 HTML 创建')
    assert.equal(htmls[0].input.x !== undefined && htmls[0].input.width > 0 && htmls[0].input.height > 0, true)
    assert.equal(container.querySelector('[aria-label="选择容器类型"]'), null, '点击网页原型项后应关闭菜单')
    state.documents.s.containerLongEdges = { image: 1200, video: 720, text: 600, 'media-project': 960 }
    await clickCreate('图片容器')
    assert.deepEqual([images.at(-1).input.width, images.at(-1).input.height], [1200, 1200], '可用的图片容器仍沿用自己的尺寸偏好')
    delete state.documents.s.containerLongEdges
    await doubleClickAt(500, 400)
    await React.act(async () => { await locale.changeLanguage('ar') })
    const arabicMenu = container.querySelector('.design-canvas-create-menu')!
    assert.equal(arabicMenu.getAttribute('aria-label'), 'اختيار نوع العنصر')
    const project = [...arabicMenu.querySelectorAll<HTMLButtonElement>('button')].find(item => item.querySelector('strong')?.textContent === locale.t('mediaExport.videoProject'))!
    await React.act(async () => project.click())
    assert.equal(projects.at(-1).input.title, locale.t('mediaExport.videoProject'))
    assert.equal(projects.at(-1).input.initialTrackName, 'مسار الفيديو ' + new Intl.NumberFormat('ar').format(1))
    await React.act(async () => { await locale.changeLanguage('zh-CN') })

    await doubleClickAt(500, 400)
    await React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    assert.equal(container.querySelector('[aria-label="选择容器类型"]'), null, 'Escape 应关闭菜单并继续画布交互')
  })
  assert.deepEqual([...navigationProps.activeNodeIds], ['background'], '小地图只标记实际任务节点，不标记为防止编辑而一起锁定的源节点')
  state.processing.s = { background: true }
  // 重新选中图片，隔离后续工具栏断言。
  state.selected.s = { nodeIds: [] }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', onPreview: () => {} })))
  state.selected.s = { nodeIds: ['flower'], focusedNodeId: 'flower' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', onPreview: () => {} })))
  const imageToolbar = container.querySelector('[aria-label="容器工具"]') as HTMLElement
  assert.ok(container.querySelector('[aria-label="图片生成描述"]'), '单击选中图片容器后应在下方显示生成输入框')
  assert.deepEqual([...imageToolbar.children].filter(child => !child.classList.contains('design-canvas-image-toolbar-divider')).slice(0, 3).map(child => child.textContent), ['花朵', '预览', '完成'], '图片工具栏应从标题开始并提供浏览器预览')
  assert.equal([...imageToolbar.querySelectorAll('button')].some(button => button.textContent === '预览'), true)
  const removeBackground = [...imageToolbar.querySelectorAll('button')].find(button => button.textContent === '消除背景') as HTMLButtonElement
  assert.ok(removeBackground, '图片工具栏应显示带图标的消除背景入口')
  assert.equal(container.querySelector('[aria-label="消除背景主体"]'), null, '只选中容器时不出现消除背景输入框')
  await React.act(async () => removeBackground.click())
  const subject = container.querySelector('[aria-label="消除背景主体"]') as HTMLTextAreaElement
  assert.ok(subject, '点击消除背景后，容器下方才出现主体描述输入框')
  assert.equal(subject.tagName, 'TEXTAREA', '提示应换行展示，不能使用单行输入框')
  assert.match(subject.placeholder, /留空即可自动识别/)
  const composer = subject.closest('form') as HTMLElement
  const position = composer.closest<HTMLElement>('.design-image-composer-position')!
  assert.equal(position.style.left, '100px', '输入框应以容器水平中心为锚点')
  assert.equal(position.style.transform, 'translateX(-50%)', '输入框相对容器居中')
  assert.ok(position.matches('.conversation-composer[data-canvas-layout]'))
  assert.ok(composer.classList.contains('composer-frame'))
  assert.ok(composer.querySelector('.composer-send'), '图片操作复用对话发送按钮')
  assert.deepEqual(splits, [], '点消除背景只打开输入框，不立刻开跑')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(subject, '只要耳机'); subject.dispatchEvent(new window.Event('input', { bubbles: true })) })
  subject.focus()
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(subject, document.activeElement)
  assert.equal(subject.getAttribute('aria-label'), 'العنصر المراد الاحتفاظ به')
  assert.equal(subject.value, '只要耳机')
  const start = composer.querySelector('[aria-label="إزالة الخلفية"]') as HTMLButtonElement
  await React.act(async () => start.click())
  assert.deepEqual(splits, [{ sessionId: 's', nodeId: 'flower', retry: false, action: 'remove_background', prompt: '只要耳机' }])
  assert.deepEqual(resultNames[0], { resultTitle: '花朵 · بدون خلفية', bestEffortTitle: '花朵 (راجع نتيجة إزالة الخلفية)' })
  await React.act(async () => { await locale.changeLanguage('zh-CN') })

  const splitLayers = [...imageToolbar.querySelectorAll('button')].find(button => button.textContent === '图像分层') as HTMLButtonElement
  await React.act(async () => splitLayers.click())
  const layerRequirement = container.querySelector('[aria-label="图像分层要求"]') as HTMLTextAreaElement
  assert.match(layerRequirement.placeholder, /分成 3 层.*留空则由模型决定图层数量/)
  assert.ok(layerRequirement.closest('form')?.matches('.composer-frame'))
  assert.ok(layerRequirement.closest('form')?.querySelector('.composer-send'))
  await React.act(async () => { setter?.call(layerRequirement, '分成 3 层：背景、人物、文字'); layerRequirement.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('[aria-label="开始图像分层"]') as HTMLButtonElement).click())

  const repair = [...imageToolbar.querySelectorAll('button')].find(button => button.textContent === '修复') as HTMLButtonElement
  await React.act(async () => repair.click())
  const repairRequirement = container.querySelector('[aria-label="重点修复区域"]') as HTMLTextAreaElement
  assert.match(repairRequirement.placeholder, /修复人物的面部和手部/)
  assert.ok(repairRequirement.closest('form')?.matches('.composer-frame'))
  assert.ok(repairRequirement.closest('form')?.querySelector('.composer-send'))
  await React.act(async () => { setter?.call(repairRequirement, '重点修复人物面部'); repairRequirement.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('[aria-label="开始修复"]') as HTMLButtonElement).click())
  assert.deepEqual(splits.slice(1), [
    { sessionId: 's', nodeId: 'flower', retry: false, action: 'extract_layers', prompt: '分成 3 层：背景、人物、文字' },
    { sessionId: 's', nodeId: 'flower', retry: false, action: 'repair', prompt: '重点修复人物面部' },
  ])

  nodes[1].source = 'assets/images/animated.GIF?revision=1'
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', onPreview: () => {} })))
  const gifToolbar = container.querySelector('[aria-label="容器工具"]') as HTMLElement
  for (const label of ['橡皮擦', '消除背景', '图像分层', '修复', '高清']) {
    const action = [...gifToolbar.querySelectorAll('button')].find(button => button.textContent === label) as HTMLButtonElement
    assert.equal(action.disabled, true, `GIF 图片的${label}操作应置灰`)
    assert.equal(action.title, '此工具暂不支持 GIF 图片')
  }
  assert.equal((container.querySelector('[aria-label="图片生成描述"]') as HTMLTextAreaElement).disabled, true, 'GIF 图片的修改输入框应置灰')
  const editTimeline = [...gifToolbar.querySelectorAll('button')].find(button => button.textContent === '时间轴编辑') as HTMLButtonElement
  assert.ok(editTimeline, 'GIF 图片应提供时间轴编辑入口')
  await React.act(async () => editTimeline.click())
  const range = container.querySelector('[aria-label="GIF 编辑开始时间"]') as HTMLInputElement
  assert.equal(range.max, '5000', '超过 10 秒的 GIF 应要求选择最多 10 秒区间')
  const rangeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await React.act(async () => { rangeSetter?.call(range, '2000'); range.dispatchEvent(new window.Event('input', { bubbles: true })) })
  await React.act(async () => (container.querySelector('button.is-primary') as HTMLButtonElement).click())
  assert.deepEqual(gifExpands, [{ sessionId: 's', input: { nodeId: 'flower', language: 'zh-CN', startMs: 2000 } }])

  Object.defineProperty(gifToolbar, 'scrollWidth', { configurable: true, value: 500 })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', onPreview: () => {} })))
  const centeredToolbar = container.querySelector('[aria-label="容器工具"]') as HTMLElement
  assert.equal(centeredToolbar.classList.contains('is-below'), true, '贴顶时工具栏应改到容器下方')
  assert.equal(centeredToolbar.style.left, '100px', '容器下方的工具栏应以容器水平中心为锚点')
  // 手势在稳定的 viewport 上捕获指针（节点在预览时会重渲染），jsdom 没有这组 API
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  viewport.hasPointerCapture = () => false
  assert.equal(container.querySelectorAll('.design-canvas-node').length, 3)
  assert.ok(container.querySelector('[aria-label="容器工具"]'))
  const layerPanel = container.querySelector('.design-canvas-layer-panel') as HTMLElement
  assert.ok(layerPanel, '分层容器被选中时应显示跟随容器的图层入口')
  // 画布未平移缩放：入口贴在容器组右边（背景右缘 400）再空 10px，顶部对齐容器组顶部并至少离顶 12px
  assert.equal(layerPanel.style.left, '410px')
  assert.equal(layerPanel.style.top, '12px')
  assert.equal(container.querySelector('.design-canvas-layer-panel-list'), null, '图层列表默认收起')
  const layerTrigger = layerPanel.querySelector('button') as HTMLButtonElement
  assert.equal(layerTrigger.textContent, '图层数：2')
  const selectedNode = container.querySelector('.design-canvas-node.is-selected') as HTMLElement
  assert.equal((selectedNode.querySelector('.design-canvas-node-label') as HTMLElement).hidden, true, '单选工具栏出现时应隐藏容器角标，避免遮挡')
  assert.equal(selectedNode.style.zIndex, '1', '选中容器应保留原有图层顺序')
  assert.equal(selectedNode.style.opacity, '', '透明度不能作用于承载选框和操作控件的容器')
  assert.equal((selectedNode.querySelector('.design-canvas-node-content') as HTMLElement).style.opacity, '0.4', '透明度只作用于当前图像内容')
  const selectedImage = selectedNode.querySelector('img') as HTMLElement
  assert.equal(selectedImage.style.position, 'absolute', '图片应定位在容器内部，避免独立变换层与容器移动不同步')
  assert.equal(selectedImage.style.left, '-50%')
  assert.equal(selectedImage.style.top, '-12.5%')
  assert.equal(selectedImage.style.width, '200%', '图片宽度应相对容器计算，容器缩小时同步缩小')
  assert.equal(selectedImage.style.height, '125%', '图片高度应相对容器计算，容器缩小时同步缩小')
  assert.equal(selectedImage.style.transform, '')
  assert.match(container.textContent ?? '', /正在高清处理/)
  assert.equal(container.querySelector('.design-canvas-overlay'), null, '高清处理只遮罩副本容器，不遮罩整个画布')
  // 工具按钮带快捷键提示（kbd）和菜单勾选标记，按去掉这些之后的文字找；工具下拉的触发器和菜单项文字相同，点菜单项才会切换工具
  const label = (node: Element) => [...node.childNodes].filter(child => !(child instanceof window.HTMLElement && (child.tagName === 'KBD' || child.classList.contains('design-tool-menu-check')))).map(child => child.textContent).join('')
  const click = async (text: string) => {
    const candidates = [...container.querySelectorAll('button')].filter(node => label(node) === text)
    const target = candidates.find(node => node.querySelector('.design-tool-menu-check')) ?? candidates[0]!
    assert.ok(target, text)
    assert.equal(target.disabled, false)
    await React.act(async () => target.click())
  }
  const dispatch = (element: Element, type: string, x: number, y: number, modifiers: MouseEventInit = {}) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, ...modifiers })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  }
  assert.match(container.querySelector('.design-canvas-global-toolbar')?.textContent ?? '', /选择.*移动.*合成图片/)
  assert.equal(container.querySelector('[aria-label="打开图层列表"]'), null, '全局图层菜单已并入画布列表')
  const openCanvas = container.querySelector('[aria-label="画布"]') as HTMLButtonElement
  await React.act(async () => openCanvas.click())
  const globalLayerRows = [...container.querySelectorAll('.design-canvas-layer-row')]
  assert.deepEqual(globalLayerRows.map(row => row.querySelector('.design-canvas-layer-name')?.textContent), ['另一容器', '花朵', '背景'], '画布列表应从上到下展示全部图层')
  const moveFlowerUp = container.querySelector('[aria-label="上移花朵"]') as HTMLButtonElement
  assert.equal(moveFlowerUp.disabled, false)
  await React.act(async () => moveFlowerUp.click())
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [
    { type: 'node.reorder', nodeId: 'flower', zIndex: 2 },
    { type: 'node.reorder', nodeId: 'other', zIndex: 1 },
  ] }, '图层工具应持久调整顺序')
  assert.ok(container.querySelector('.design-canvas-node.is-node-editing'))
  await click('移动')
  assert.equal(container.querySelector('.design-canvas-node.is-node-editing'), null, '移动工具应退出当前编辑模式')
  selectedNode.setPointerCapture = () => {}
  const transformBeforeNodePan = (container.querySelector('.design-canvas-world') as HTMLElement).style.transform
  await React.act(async () => dispatch(selectedNode, 'pointerdown', 108, 101))
  assert.equal(container.querySelector('.design-canvas-node.is-node-editing'), null, '移动画布时点击容器不应进入编辑模式')
  await React.act(async () => dispatch(selectedNode, 'pointermove', 138, 121))
  await React.act(async () => dispatch(selectedNode, 'pointerup', 138, 121))
  assert.notEqual((container.querySelector('.design-canvas-world') as HTMLElement).style.transform, transformBeforeNodePan, '移动工具从容器主体拖动时应平移画布')
  assert.equal(operations.length, 0, '移动工具不应移动容器')
  await React.act(async () => dispatch(selectedNode, 'pointerdown', 138, 121))
  await React.act(async () => dispatch(selectedNode, 'pointermove', 108, 101))
  await React.act(async () => dispatch(selectedNode, 'pointerup', 108, 101))
  assert.equal((container.querySelector('.design-canvas-world') as HTMLElement).style.transform, transformBeforeNodePan, '回归验证后应还原画布位置')
  const backgroundLabel = container.querySelector('.design-canvas-node:not(.is-selected) .design-canvas-node-label') as HTMLElement
  backgroundLabel.setPointerCapture = () => {}
  await React.act(async () => dispatch(backgroundLabel, 'pointerdown', 90, 90))
  assert.equal(container.querySelector('.design-canvas-node.is-node-editing'), null, '移动画布时点击未选中容器的标题也不应进入编辑模式')
  await React.act(async () => dispatch(backgroundLabel, 'pointerup', 90, 90))
  assert.ok(container.querySelector('.design-canvas-viewport.tool-hand'), '移动到容器后应继续保持移动工具')
  await click('选择')
  await click('合成图片')
  const waitingCompose = [...container.querySelectorAll('button')].find(node => node.textContent === '请选择容器') as HTMLButtonElement
  assert.equal(waitingCompose.disabled, true)
  assert.match(container.querySelector('.design-canvas-compose-hint')?.textContent ?? '', /还需要选择一个文字容器.*Esc 取消/)
  await React.act(async () => waitingCompose.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(container.querySelector('.design-canvas-compose-hint'), null, '合成模式聚焦在工具栏按钮时，Esc 也应取消')
  await click('合成图片')
  await click('选择')
  assert.equal(container.querySelector('.design-canvas-compose-hint'), null)
  await click('水平翻转')
  assert.deepEqual(operations.pop(), { type: 'node.update', nodeId: 'flower', patch: { type: 'image', flipX: true } })
  await click('PNG')
  assert.equal(downloads[0][0].id, 'flower')
  assert.deepEqual(downloads[0][1], [])
  const selected = container.querySelector('.is-selected') as HTMLElement
  selected.setPointerCapture = () => {}
  await React.act(async () => dispatch(selected, 'pointerdown', 108, 101, { metaKey: true }))
  assert.deepEqual(selections.pop(), { nodeIds: [], focusedNodeId: undefined }, 'Cmd 点击已选容器应移出选区')
  await React.act(async () => document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  selections.length = 0
  const background = container.querySelector('.design-canvas-node') as HTMLElement
  await React.act(async () => dispatch(background, 'pointerdown', 90, 90, { shiftKey: true }))
  assert.deepEqual(selections.pop(), { nodeIds: ['background'], focusedNodeId: 'background' }, '锁定容器不参与多选，Shift 点击也只选中它自己')
  const other = [...container.querySelectorAll('.design-canvas-node')].at(-1) as HTMLElement
  await React.act(async () => dispatch(other, 'pointerdown', 720, 20, { shiftKey: true }))
  assert.deepEqual(selections.pop(), { nodeIds: ['flower', 'other'], focusedNodeId: 'other' }, 'Shift 点击应追加容器')
  state.selected.s = { nodeIds: ['flower', 'other'], focusedNodeId: 'other' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', onPreview: () => {} })))
  const selectedOther = container.querySelector('[data-canvas-node="other"]') as HTMLElement
  const multiSelectionArea = container.querySelector('.design-canvas-multi-selection') as HTMLElement
  assert.ok(multiSelectionArea, '多选时应渲染联合拖拽区域')
  await React.act(async () => dispatch(multiSelectionArea, 'pointerdown', 400, 150))
  await React.act(async () => dispatch(multiSelectionArea, 'pointermove', 430, 180))
  assert.equal((container.querySelector('[data-canvas-node="flower"]') as HTMLElement).style.left, '70px', '拖动灰色选区时所有选中容器同步预览')
  assert.equal(selectedOther.style.left, '730px', '被选中的其他容器同步预览')
  await React.act(async () => dispatch(multiSelectionArea, 'pointerup', 430, 180))
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [
    { type: 'node.move', nodeId: 'flower', x: 70, y: 60 },
    { type: 'node.move', nodeId: 'other', x: 730, y: 30 },
  ] }, '拖动任一已选容器应批量移动整个选区')
  state.selected.s = { nodeIds: ['flower'], focusedNodeId: 'flower' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', onPreview: () => {} })))
  const transfer = {
    types: [WORKSPACE_IMAGE_DRAG_TYPE], files: [], dropEffect: '',
    getData: (type: string) => type === WORKSPACE_IMAGE_DRAG_TYPE ? JSON.stringify({ sessionId: 's', path: 'outputs/poster.png', name: 'poster.png' }) : '',
  }
  const dispatchDrag = (type: string) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 220, clientY: 150 })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    viewport.dispatchEvent(event)
  }
  await React.act(async () => dispatchDrag('dragover'))
  assert.equal(transfer.dropEffect, 'copy')
  assert.equal(container.querySelector('.design-canvas-drop-hint')?.textContent, locale.t('videoEdit.importFrames.dropMedia'))
  await React.act(async () => dispatchDrag('drop'))
  await dom.settle()
  assert.deepEqual(imports.pop(), { name: 'poster.png', dataUrl: 'data:image/png;base64,AA==', x: 220, y: 150 }, '图片落在指针所在的画布坐标')
  await React.act(async () => dispatch(viewport, 'pointerdown', 70, 70, { shiftKey: true }))
  await React.act(async () => dispatch(viewport, 'pointermove', 400, 300, { shiftKey: true }))
  assert.ok(container.querySelector('.design-canvas-marquee'), '拖动画布空白区域应显示框选框')
  await React.act(async () => dispatch(viewport, 'pointerup', 400, 300, { shiftKey: true }))
  assert.deepEqual(selections.pop(), { nodeIds: ['flower', 'background'], focusedNodeId: 'flower' }, 'Shift 框选应追加命中的容器')
  selections.length = 0
  await React.act(async () => dispatch(viewport, 'pointerdown', 500, 400))
  await React.act(async () => dispatch(viewport, 'pointerup', 500, 400))
  assert.deepEqual(selections.at(-1), { nodeIds: [], focusedNodeId: undefined }, '点击画布空白处应清空选区')
  await React.act(async () => document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.deepEqual(selections.at(-1), { nodeIds: [], focusedNodeId: undefined }, 'Esc 应清空选区')
  const resizeHandle = selected.querySelector('.design-canvas-resize') as HTMLElement
  resizeHandle.setPointerCapture = () => {}
  await React.act(async () => dispatch(resizeHandle, 'pointerdown', 108, 101))
  await React.act(async () => dispatch(selected, 'pointermove', 80, 73))
  assert.equal((container.querySelector('.is-selected') as HTMLElement).style.width, '92px', '尺寸随指针位移变化：120 - 28')
  assert.equal(((container.querySelector('.is-selected img') as HTMLElement).style.width), '200%', '图片保持相对尺寸并随容器缩小')
  await React.act(async () => dispatch(selected, 'pointerup', 80, 73))
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [{ type: 'node.resize', nodeId: 'flower', width: 92, height: 72, userInitiated: true }] })
  await React.act(async () => dispatch(selected, 'pointerdown', 108, 101))
  await React.act(async () => dispatch(selected, 'pointermove', 178, 171))
  assert.equal((container.querySelector('.is-selected') as HTMLElement).style.left, '110px', '位置随指针位移变化：40 + 70')
  assert.equal((container.querySelector('.design-canvas-node') as HTMLElement).style.left, '0px')
  await React.act(async () => dispatch(selected, 'pointerup', 178, 171))
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [
    { type: 'node.move', nodeId: 'flower', x: 110, y: 100 },
  ] }, '拖动容器时应保留原有图层顺序')
  await React.act(async () => dispatch(selected, 'pointerdown', 108, 101))
  await React.act(async () => dispatch(selected, 'pointermove', 148, 141))
  await React.act(async () => dispatch(selected, 'pointercancel', 600, 500))
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [
    { type: 'node.move', nodeId: 'flower', x: 80, y: 70 },
  ] }, '拖拽被浏览器中断时应提交最后一次有效位置，而不是回弹或使用中断坐标')
  await React.act(async () => dispatch(selected, 'pointerdown', 108, 101))
  await React.act(async () => dispatch(selected, 'pointermove', 158, 151))
  await React.act(async () => dispatch(selected, 'pointermove', 700, 500, { buttons: 0 }))
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [
    { type: 'node.move', nodeId: 'flower', x: 90, y: 80 },
  ] }, '松手事件丢失时应提交最后一次按下状态的位置，而不是回弹或跳到后续悬停位置')
  await click('删除')
  assert.deepEqual(operations.pop(), { type: 'node.delete', nodeId: 'flower' })
  await React.act(async () => (container.querySelector('.design-canvas-layer-panel-trigger') as HTMLButtonElement).click())
  const layerList = container.querySelector('.design-canvas-layer-panel-list') as HTMLElement
  assert.match(layerList.textContent ?? '', /花朵/)
  assert.match(layerList.textContent ?? '', /背景/)
  assert.doesNotMatch(layerList.textContent ?? '', /另一容器/, '列表不能混入其他容器的图层')

  state.processing.s = { flower: true }
  state.splitting.s = { flower: { nodeId: 'flower', action: 'upscale', status: 'running' } }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s' })))
  const processingNode = container.querySelector('.design-image-processing.is-running')!.closest('.design-canvas-node') as HTMLElement
  assert.match(processingNode.textContent ?? '', /高清中/)
  assert.ok(processingNode.querySelector('.design-image-processing-pill.is-compact'))
  // 正在处理的容器和锁定容器一样不能拖动：按下只选中它，位置不变，也不写入移动
  operations.length = 0
  processingNode.setPointerCapture = () => {}
  await React.act(async () => dispatch(processingNode.querySelector('.design-image-processing')!, 'pointerdown', 108, 101))
  await React.act(async () => dispatch(processingNode, 'pointermove', 178, 171))
  assert.equal(processingNode.style.left, '40px', '生成中的容器被锁定，拖动不产生预览')
  await React.act(async () => dispatch(processingNode, 'pointerup', 178, 171))
  assert.deepEqual(operations, [], '生成中的容器不能移动')
  assert.deepEqual(selections.at(-1), { nodeIds: ['flower'], focusedNodeId: 'flower' }, '按下生成中的容器仍会选中它')

  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const memory = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) } })
  try {
    Object.defineProperties(viewport, { clientWidth: { configurable: true, value: 800 }, clientHeight: { configurable: true, value: 600 } })
    await React.act(async () => navigationProps.onView({ x: 120, y: 80 }, 0.42, 'custom'))
    state.documents.other = { nodes, updatedAt: 1 }
    await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 'other', designPath: '.monkeyai/design/other' })))
    const savedView = JSON.parse(memory.get('monkeyai.session-ui.s')!).canvasView
    assert.equal(savedView.scale, 0.42, '会话切换应立即保存尚在防抖中的缩放，不能退回默认 100%')
    assert.equal(Math.round(savedView.centerX), 667)
    assert.equal(Math.round(savedView.centerY), 524)
  } finally {
    if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test('web prototype toolbar remains visible while its HTML container is being edited', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const node = { id: 'page', type: 'html', title: '详情页', entry: 'artifacts/page/index.html', preview: 'previews/page.png', x: 0, y: 80, width: 1440, height: 1800, zIndex: 0 }
  let contentAvailable = true
  const state: any = { documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['page'], focusedNodeId: 'page' } },
    load: async () => {}, apply: async () => {}, importImage: async () => {}, media: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {} }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: () => React.createElement('textarea', { 'aria-label': '图片生成描述' }) },
    '@/services/acp': { connect: async () => ({ request: async (_method: string, args: { path: string }) => !contentAvailable ? { kind: 'unavailable', reason: 'missing' } : args.path.endsWith('.png') ? { kind: 'image', imageUrl: 'data:image/png;base64,AA==' } : { kind: 'html', content: '<main>detail</main>' } }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => React.createElement('iframe'), installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'prototype', onPreview: () => {} })))
  assert.ok(container.querySelector('[aria-label="容器工具"]'))
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  viewport.hasPointerCapture = () => false
  const selected = container.querySelector('.design-canvas-node')!
  const dispatch = (element: Element, type: string, buttons: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons, clientX: 20, clientY: 100 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  }
  await React.act(async () => { dispatch(selected, 'pointerdown', 1); dispatch(viewport, 'pointerup', 0) })
  assert.ok(container.querySelector('.design-canvas-node.is-html-editing'))
  const prototypeToolbar = container.querySelector('[aria-label="容器工具"]')!
  assert.ok(prototypeToolbar, '进入网页交互编辑后工具栏仍应显示')
  assert.equal(prototypeToolbar.classList.contains('design-canvas-editing-toolbar'), true, '网页原型与 PPT 应共用工具栏样式')
  assert.deepEqual([...prototypeToolbar.children].filter(child => !child.classList.contains('design-canvas-image-toolbar-divider')).slice(0, 3).map(child => child.textContent), ['详情页', '预览', '完成'], '网页原型工具栏顺序应为标题、预览、完成')
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'image', onPreview: () => {} })))
  assert.equal([...container.querySelectorAll('button')].some(button => button.textContent === '预览'), true, '任意 HTML 容器都应显示浏览器预览')
  assert.equal([...container.querySelectorAll('button')].some(button => button.textContent === '图像分层'), true, '旧海报可从已保存的预览图生成分层副本')
  state.documents.s = { nodes: [{ ...node, passThrough: true }], updatedAt: 2 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'image', onPreview: () => {} })))
  assert.equal([...container.querySelectorAll('button')].some(button => button.textContent === '图像分层'), false, '透明文字层即使有合成预览也不应显示图像分层')
  state.documents.s = { nodes: [
    { id: 'background', type: 'image', title: '海报底图', source: 'assets/background.png', x: 0, y: 80, width: 1080, height: 1440, zIndex: 0 },
    { ...node, id: 'text', title: '文字层', entry: 'artifacts/text/index.html', passThrough: true, x: 0, y: 80, width: 1080, height: 1440, zIndex: 1 },
    { id: 'composite', type: 'image', title: '合成海报', source: 'outputs/composite.png', x: 1128, y: 80, width: 1080, height: 1440, zIndex: 2 },
  ], updatedAt: 3 }
  state.selected.s = { nodeIds: ['composite'], focusedNodeId: 'composite' }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'image', agentRunning: true, onPreview: () => {} })))
  assert.equal(container.querySelectorAll('.design-canvas-node img').length, 2, 'Agent 后续仍在运行时，已生成的底图和合成图都应立即显示')
  assert.equal(container.querySelectorAll('.design-canvas-node iframe').length, 1, '已提交的文字层不应等整轮 Agent 结束后才显示')
  assert.equal(container.querySelectorAll('.design-canvas-node-state.is-loading').length, 0)
  state.documents.s = { nodes: [{ ...node, passThrough: true }], updatedAt: 4 }
  state.selected.s = { nodeIds: ['page'], focusedNodeId: 'page' }
  contentAvailable = false
  state.agentProcessing = { s: { page: true } }
  state.documents.s.updatedAt = 3
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'prototype', agentRunning: true, onPreview: () => {} })))
  assert.equal(container.textContent?.includes('内容不可用'), false)
  assert.ok(container.querySelector('.design-canvas-node-state.is-loading'), '未就绪网页在 Agent 运行时持续显示动态占位')
  assert.equal(container.querySelector('[data-slot="image-generation"] [aria-live]')?.textContent, '正在更新网页')
  assert.equal(container.querySelector('[data-slot="image-generation"]')?.getAttribute('data-state'), 'generating')
  assert.equal(container.querySelector('.design-canvas-node .design-image-processing'), null, '网页容器不重复显示图片处理胶囊')
  state.documents.s = { nodes: [], updatedAt: 3 }
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', agentRunning: true })))
  assert.equal(container.querySelector('.design-canvas-generation-placeholder'), null, '画布还没有容器时不显示生成占位')
  assert.ok(container.querySelector('.design-canvas-create-hint'), 'Agent 运行期间的空画布也提示创建容器，不显示伪造的生成状态')
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'image', agentRunning: true })))
  assert.equal(container.querySelector('.design-canvas-generation-placeholder'), null, '只有设计类型而没有容器时不显示生成占位')
  assert.ok(container.querySelector('.design-canvas-create-hint'))
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'slide_deck', agentRunning: true })))
  assert.equal(container.querySelector('.design-canvas-generation-placeholder'), null, '演示文稿空画布同样不预设占位容器')
  assert.ok(container.querySelector('.design-canvas-create-hint'))
})

test('clicking outside an editing container exits edit mode', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const nodes = [
    { id: 'flower', type: 'image', title: '花朵', source: 'assets/images/flower.png', x: 40, y: 30, width: 120, height: 100, zIndex: 1 },
    { id: 'other', type: 'image', title: '另一容器', source: 'assets/images/other.png', x: 700, y: 0, width: 200, height: 200, zIndex: 2 },
  ]
  const selections: any[] = []
  const state: any = { documents: { s: { nodes, updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['flower'], focusedNodeId: 'flower' } },
    load: async () => {}, apply: async () => {}, importImage: async () => {}, media: async () => {}, undo: async () => {}, redo: async () => {}, select: (_id: string, nodeIds: string[] = [], focusedNodeId?: string) => { selections.push({ nodeIds, focusedNodeId }) } }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: () => React.createElement('textarea', { 'aria-label': '图片生成描述' }) },
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s' })))
  const editing = () => container.querySelector('.design-canvas-node.is-node-editing')
  assert.equal((editing() as HTMLElement | null)?.textContent?.includes('花朵'), true)
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  const dispatch = (element: Element, type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  }
  selections.length = 0
  await React.act(async () => dispatch(viewport, 'pointerdown', 500, 400))
  assert.equal(editing(), null, '点击画布空白处应退出编辑')
  assert.deepEqual(selections.at(-1), { nodeIds: [], focusedNodeId: undefined }, '点击画布空白处应同时取消选中')
  const flower = container.querySelector('.design-canvas-node') as HTMLElement
  flower.setPointerCapture = () => {}
  await React.act(async () => dispatch(flower, 'pointerdown', 50, 40))
  assert.equal((editing() as HTMLElement | null)?.textContent?.includes('花朵'), true, '再次点击容器应重新进入编辑')
  const outside = document.createElement('button')
  document.body.append(outside)
  selections.length = 0
  await React.act(async () => dispatch(outside, 'pointerdown', 1, 1))
  assert.equal(editing(), null, '点击画布以外应退出编辑')
  assert.equal(selections.length, 0, '点击画布以外只退出编辑，保留已选容器')
  await React.act(async () => dispatch(flower, 'pointerdown', 50, 40))
  const other = [...container.querySelectorAll('.design-canvas-node')].find(node => node.textContent?.includes('另一容器')) as HTMLElement
  other.setPointerCapture = () => {}
  await React.act(async () => dispatch(other, 'pointerdown', 720, 20))
  assert.equal((editing() as HTMLElement).textContent?.includes('另一容器'), true, '点击其他容器应退出当前编辑并进入该容器')
})

test('select tool drags a marquee on empty canvas; hand and middle button pan', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const selections: string[][] = []
  const state: any = { documents: { s: { nodes: [], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: [] } },
    load: async () => {}, select: (_id: string, nodeIds: string[] = []) => { selections.push(nodeIds) } }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, ...rest }: any) => React.createElement('button', { onClick, ...rest }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: () => React.createElement('textarea', { 'aria-label': '图片生成描述' }) },
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s' })))
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  viewport.hasPointerCapture = () => false
  const world = () => (container.querySelector('.design-canvas-world') as HTMLElement).style.transform
  const initial = world()
  const dispatch = async (type: string, x: number, y: number, button = 0) => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, button, buttons: type === 'pointerup' ? 0 : button === 1 ? 4 : 1, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    viewport.dispatchEvent(event)
  })
  await dispatch('pointerdown', 20, 20)
  await dispatch('pointermove', 90, 80)
  assert.ok(container.querySelector('.design-canvas-marquee'), '选择工具拖动空白处应框选')
  assert.equal(world(), initial, '框选时画布不应平移')
  await dispatch('pointerup', 90, 80)
  assert.deepEqual(selections.at(-1), [])
  const hand = [...container.querySelectorAll('button')].find(node => node.getAttribute('aria-keyshortcuts') === 'H')!
  await React.act(async () => hand.click())
  await dispatch('pointerdown', 20, 20)
  await dispatch('pointermove', 90, 80)
  assert.notEqual(world(), initial, '移动工具仍可平移画布')
  await dispatch('pointerup', 90, 80)
  const select = [...container.querySelectorAll('button')].find(node => node.getAttribute('aria-keyshortcuts') === 'V')!
  await React.act(async () => select.click())
  const moved = world()
  await dispatch('pointerdown', 20, 20, 1)
  await dispatch('pointermove', 90, 80, 1)
  assert.notEqual(world(), moved, '中键仍可临时平移画布')
  await dispatch('pointerup', 90, 80, 1)
})

test('leaving an editing container does not drag it', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const operations: any[] = []
  const nodes = [
    { id: 'page', type: 'html', title: '页面', entry: 'index.html', x: 40, y: 30, width: 200, height: 120, zIndex: 1 },
  ]
  const state: any = { documents: { s: { nodes, updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['page'], focusedNodeId: 'page' } },
    load: async () => {}, apply: async (_id: string, op: any) => { operations.push(op) }, importImage: async () => {}, media: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {} }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, ...rest }: any) => React.createElement('button', { onClick, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: () => React.createElement('textarea', { 'aria-label': '图片生成描述' }) },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'html', content: '<p>页面</p>' }) }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s' })))
  const node = container.querySelector('.design-canvas-node') as HTMLElement
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  viewport.hasPointerCapture = () => false
  const dispatch = (element: Element, type: string, x: number, y: number, buttons = type === 'pointerup' ? 0 : 1) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, buttons, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  }
  const left = node.style.left
  const top = node.style.top
  await React.act(async () => dispatch(node, 'pointerdown', 80, 60))
  assert.equal(node.classList.contains('is-html-editing'), false, '按下容器时先不进入内容编辑')
  await React.act(async () => dispatch(viewport, 'pointermove', 96, 78, 1))
  assert.notEqual(node.style.left, left, '拖动 PPT/HTML 容器应移动')
  await React.act(async () => dispatch(viewport, 'pointerup', 96, 78, 0))
  assert.equal(node.classList.contains('is-html-editing'), false, '拖动后不应进入内容编辑')
  assert.equal(operations.some(op => op.type === 'node.batch' || op.type === 'node.move'), true, '拖动应写入移动')
  operations.length = 0
  await React.act(async () => dispatch(node, 'pointerdown', 80, 60))
  await React.act(async () => dispatch(viewport, 'pointerup', 81, 61, 0))
  assert.ok(node.classList.contains('is-html-editing'), '单击容器应进入内容编辑')
  const editedLeft = node.style.left
  const editedTop = node.style.top
  await React.act(async () => dispatch(viewport, 'pointermove', 360, 280, 1))
  assert.equal(node.style.left, editedLeft, '进入编辑后离开编辑框不应拖动容器')
  assert.equal(node.style.top, editedTop)
  await React.act(async () => dispatch(viewport, 'pointerup', 360, 280, 0))
  await React.act(async () => dispatch(viewport, 'pointermove', 420, 320, 0))
  assert.equal(node.style.left, editedLeft, '松开后离开编辑框不应让容器跟着鼠标')
  assert.equal(node.style.top, editedTop)
  assert.equal(operations.some(op => op.type === 'node.batch' || op.type === 'node.move'), false, '误跟随后不能写入移动')
  const label = node.querySelector('.design-canvas-node-label') as HTMLElement
  await React.act(async () => dispatch(label, 'pointerdown', 48, 20, 1))
  await React.act(async () => dispatch(viewport, 'pointermove', 148, 80, 1))
  assert.notEqual(node.style.left, editedLeft, '标题仍可拖动容器')
})
