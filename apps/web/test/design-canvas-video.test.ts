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
  const state: any = {
    documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['video-1'], focusedNodeId: 'video-1' } },
    load: async () => {}, apply: async (_sessionId: string, operation: any) => { operations.push(operation) }, createVideo: async () => 'video-1', importImage: async () => {}, media: async () => {}, split: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {}, syncSelection: async () => {},
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {}, info: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './VideoTools': {
      VideoNodeContent: () => React.createElement('div', { 'data-video-content': true }),
      VideoPromptComposer: () => React.createElement('div', { 'data-video-composer': true }),
      VideoTrimDialog: ({ onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试剪辑', onClick: () => onConfirm(1000, 4500) }, '确认剪辑'),
    },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'video' })))

  const toolbar = container.querySelector('[aria-label="视频容器工具"]') as HTMLElement
  assert.ok(toolbar)
  for (const label of ['剪辑', '水印', '高清&&补帧', '字幕生成', '字幕消除', '调色']) assert.ok([...toolbar.querySelectorAll('button')].some(item => item.textContent === label), `缺少${label}入口`)
  assert.ok(container.querySelector('[data-video-composer]'), '选中视频后应显示下方生成输入框')

  const trim = [...toolbar.querySelectorAll('button')].find(item => item.textContent === '剪辑') as HTMLButtonElement
  await React.act(async () => trim.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试剪辑"]') as HTMLButtonElement).click())
  assert.equal(operations.length, 1)
  assert.deepEqual(operations[0].patch.trimStartMs, 1000)
  assert.deepEqual(operations[0].patch.trimEndMs, 4500)
  assert.equal(operations[0].patch.versions.length, 1)
  assert.equal(operations[0].patch.versions[0].source, node.source)
})

test('video prompt composer uses the large canvas layout and submits visible generation options', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const submissions: Array<{ prompt: string; parameters: Record<string, unknown> }> = []
  const loader = createSourceLoader({ '@/services/acp': { connect: async () => ({ request: async () => ({}) }) } })
  const { VideoPromptComposer } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node = { id: 'video-2', type: 'video', title: '视频', x: 0, y: 0, width: 800, height: 450, zIndex: 0, parameters: { model: 'MiniMax H3', aspectRatio: '16:9', resolution: '2K', durationSeconds: 5 } }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoPromptComposer, { node, onSubmit: async (prompt: string, parameters: Record<string, unknown>) => { submissions.push({ prompt, parameters }) } })))

  const form = container.querySelector('.design-video-composer') as HTMLFormElement
  const textarea = container.querySelector('[aria-label="视频生成描述"]') as HTMLTextAreaElement
  assert.ok(form.querySelector('.design-video-composer-body'))
  assert.equal(textarea.maxLength, 7000)
  assert.equal(container.querySelector('.design-video-model')?.textContent?.includes('MiniMax H3'), true)
  assert.equal(container.querySelector('.design-video-cost'), null, '视频输入框不展示积分')
  assert.equal(form.textContent?.includes('600'), false)
  assert.equal(container.querySelector('[role="dialog"]'), null, '参数面板默认关闭')
  assert.equal(container.querySelectorAll('.design-video-settings-trigger').length, 1, '参数摘要整体应为一个按钮')
  await React.act(async () => (container.querySelector('.design-video-settings-trigger') as HTMLButtonElement).click())
  assert.ok(container.querySelector('[role="dialog"][aria-label="视频生成设置"]'), '点击参数应展示统一设置弹窗')
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '首尾帧') as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('.design-video-ratio-grid button').length, 1, '首尾帧仅展示自适应比例')
  await React.act(async () => ([...container.querySelectorAll('[role="tab"]')].find(item => item.textContent === '全能参考') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll('.design-video-ratio-grid button')].find(item => item.textContent === '9:16') as HTMLButtonElement).click())
  await React.act(async () => ([...container.querySelectorAll('.design-video-resolution-options button')].find(item => item.textContent === '768P') as HTMLButtonElement).click())
  await React.act(async () => (container.querySelector('[aria-label="增加视频时长"]') as HTMLButtonElement).click())
  const sound = container.querySelector('[role="switch"]') as HTMLButtonElement
  assert.equal(sound.getAttribute('aria-checked'), 'true')
  await React.act(async () => sound.click())
  assert.equal(sound.getAttribute('aria-checked'), 'false')

  await React.act(async () => (container.querySelector('[aria-label="展开输入框"]') as HTMLButtonElement).click())
  assert.equal(form.classList.contains('is-expanded'), true)
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  await React.act(async () => { setter?.call(textarea, '小猫在摘菜'); textarea.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(container.querySelector('.design-video-composer-meta')?.textContent?.includes('5 / 7000'), true)
  await React.act(async () => (container.querySelector('[aria-label="开始重新生成视频"]') as HTMLButtonElement).click())
  assert.deepEqual(submissions, [{ prompt: '小猫在摘菜', parameters: { aspectRatio: '9:16', resolution: '768P', durationSeconds: 6 } }])
})
