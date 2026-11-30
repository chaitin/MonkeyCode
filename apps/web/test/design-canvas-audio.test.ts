/**
 * [INPUT]: 依赖桌面词表、真实音频工具和隔离的画布、文件与媒体接口。
 * [OUTPUT]: 验证音频播放、跨语言的键盘选区与焦点，以及确认时提交的原始毫秒。
 * [POS]: 桌面音频节点的交互回归。素材文件与工程更新独立验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

beforeEach(async () => { await initTestI18n('zh-CN') })

test('audio container exposes waveform editing and saves a non-destructive trim', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const node = { id: 'audio-1', type: 'audio', title: '旁白.m4a', source: 'assets/audio/voice.m4a', x: 20, y: 30, width: 480, height: 112, zIndex: 0, durationMs: 5000 }
  const operations: any[] = []
  const state: any = {
    documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {}, selected: { s: { nodeIds: ['audio-1'], focusedNodeId: 'audio-1' } },
    load: async () => {}, apply: async (_sessionId: string, operation: any) => { operations.push(operation) }, createVideo: async () => 'video-1', importImage: async () => {}, media: async () => {}, split: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {}, syncSelection: async () => {},
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }) },
    '@/services/design': { designCall: async () => ({}) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {}, info: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    './AudioNodeContent': {
      AudioNodeContent: () => React.createElement('div', { 'data-audio-waveform': true }),
      AudioTrimDialog: ({ onConfirm }: any) => React.createElement('button', { 'aria-label': '应用测试音频剪辑', onClick: () => onConfirm(750, 4250) }, '确认剪辑'),
    },
    './VideoTools': { VideoNodeContent: () => null, VideoPromptComposer: () => null, VideoTrimDialog: () => null, VideoTimelineDialog: () => null, VideoWatermarkDialog: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: 'audio' })))

  assert.ok(container.querySelector('[data-audio-waveform]'))
  const toolbar = container.querySelector('[aria-label="音频容器工具"]') as HTMLElement
  assert.ok(toolbar)
  const trim = [...toolbar.querySelectorAll('button')].find(item => item.textContent === '剪辑') as HTMLButtonElement
  assert.ok(trim)
  await React.act(async () => trim.click())
  await React.act(async () => (container.querySelector('[aria-label="应用测试音频剪辑"]') as HTMLButtonElement).click())
  assert.equal(operations.length, 1)
  assert.deepEqual(operations[0], { type: 'node.update', nodeId: 'audio-1', patch: { type: 'audio', trimStartMs: 750, trimEndMs: 4250 } })
})

test('audio playback uses a local blob URL and the play button starts media', { timeout: 10_000 }, async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const originalFetch = globalThis.fetch
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  const originalPlay = window.HTMLMediaElement.prototype.play
  const originalPause = window.HTMLMediaElement.prototype.pause
  let played = 0
  let createdType = ''
  let onObjectUrlCreated!: () => void
  const objectUrlCreated = new Promise<void>(resolve => { onObjectUrlCreated = resolve })
  globalThis.fetch = async () => new Response(new Blob(['audio'], { type: 'application/octet-stream' }), { status: 200 })
  URL.createObjectURL = source => { createdType = (source as Blob).type; onObjectUrlCreated(); return 'blob:audio-test' }
  URL.revokeObjectURL = () => {}
  window.HTMLMediaElement.prototype.play = async function () { played += 1 }
  window.HTMLMediaElement.prototype.pause = function () {}
  const loader = createSourceLoader({ '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/voice.m4a' }) }) }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { AudioNodeContent } = loader.load(loader.source('features/design-canvas/AudioNodeContent.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    globalThis.fetch = originalFetch
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
    window.HTMLMediaElement.prototype.play = originalPlay
    window.HTMLMediaElement.prototype.pause = originalPause
    dom.close()
  })
  await React.act(async () => {
    root.render(React.createElement(AudioNodeContent, { sessionId: 's', path: '.monkeyai/design/s/assets/audio/voice.m4a', node: { id: 'audio-1', type: 'audio', source: 'assets/audio/voice.m4a', x: 0, y: 0, width: 480, height: 112, zIndex: 0, durationMs: 5000 } }))
  })
  await React.act(async () => { await objectUrlCreated })
  assert.equal(createdType, 'audio/mp4')
  assert.equal(container.querySelector('audio')?.getAttribute('src'), 'blob:audio-test')
  const play = container.querySelector('[aria-label="播放音频"]') as HTMLButtonElement
  assert.equal(play.disabled, false)
  await React.act(async () => play.click())
  assert.equal(played, 1)
})

test('audio trim uses the shared modal and restores the opening control after Escape', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: () => new Promise(() => {}) }) },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { AudioTrimDialog } = loader.load(loader.source('features/design-canvas/AudioNodeContent.tsx'))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); host.remove(); dom.close() })
  function Harness() {
    const [open, setOpen] = React.useState(false)
    return React.createElement(React.Fragment, null,
      React.createElement('button', { onClick: () => setOpen(true) }, 'open trim'),
      open && React.createElement(AudioTrimDialog, { sessionId: 's', designPath: 'd', node: { id: 'a', source: 'a.wav', durationMs: 5000 }, onClose: () => setOpen(false), onConfirm() {} }),
    )
  }
  await React.act(async () => root.render(React.createElement(Harness)))
  const opener = host.querySelector('button')!
  opener.focus()
  await React.act(async () => opener.click())
  await dom.settle()
  const dialog = document.querySelector<HTMLElement>('.audio-trim-dialog')!
  assert.equal(dialog.getAttribute('data-slot'), 'dialog-content')
  assert.equal(dialog.getAttribute('role'), 'dialog')
  assert.ok(dialog.contains(document.activeElement))
  assert.ok(document.querySelector('[data-slot="dialog-overlay"]'))
  await React.act(async () => {
    dialog.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await dom.settle()
  assert.equal(document.querySelector('.audio-trim-dialog'), null)
  assert.ok(document.activeElement === opener, '关闭后焦点回到打开按钮')
})

test('剪辑期间切换日语和阿语保留键盘选区、音频来源以及确认时的毫秒值', async t => {
  const i18n = await initTestI18n('ja-JP', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let reads = 0
  const confirmed: number[][] = []
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({}) },
    '@/services/acp/files': { clientFiles: { readBlob: async () => { reads++; return new Blob([], { type: 'audio/wav' }) } } },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { AudioTrimDialog } = loader.load(loader.source('features/design-canvas/AudioNodeContent.tsx'))
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  window.HTMLMediaElement.prototype.pause = () => {}
  t.after(async () => { await React.act(async () => root.unmount()); mount.remove(); dom.close() })
  const node = { id: 'voice', title: '京都 · صوت.wav', source: 'voice.wav', durationMs: 7000, trimStartMs: 1000, trimEndMs: 4500 }
  await React.act(async () => root.render(React.createElement(AudioTrimDialog, {
    sessionId: 's', designPath: 'd', node, onClose() {}, onConfirm: (...bounds: number[]) => confirmed.push(bounds),
  })))
  const dialog = document.querySelector<HTMLElement>('.audio-trim-dialog')!
  const handle = dialog.querySelector<HTMLElement>('.audio-trim-handle.is-start')!
  const move = async (key: string, shiftKey = false) => React.act(async () => {
    handle.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })
  assert.equal(handle.getAttribute('aria-label'), 'トリミングの開始位置')
  handle.focus()
  await move('ArrowRight')
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.equal(document.activeElement, handle)
  assert.equal(dialog.querySelector('bdi')!.textContent, node.title)
  assert.equal(dialog.querySelector('.audio-trim-scroll')!.getAttribute('dir'), 'ltr')
  assert.equal(handle.getAttribute('aria-label'), 'بداية المقطع')
  assert.equal(handle.getAttribute('aria-valuenow'), '1100')
  await move('ArrowRight', true)
  const seconds = new Intl.NumberFormat('ar', { style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2 })
  assert.equal(handle.getAttribute('aria-valuetext'), seconds.format(1.11))
  assert.deepEqual(confirmed, [])
  assert.equal(dialog.querySelector('.audio-trim-duration strong')!.textContent, seconds.format(3.39))
  const apply = dialog.querySelector<HTMLButtonElement>('footer .is-primary')!
  assert.equal(apply.textContent, 'تطبيق القص')
  await React.act(async () => apply.click())
  assert.deepEqual(confirmed, [[1110, 4500]])
  assert.equal(reads, 1)
})
