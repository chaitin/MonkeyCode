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
