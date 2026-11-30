/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证工程编辑、轨道移动和媒体操作。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { MediaProjectTrack, MediaProjectMediaClip } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const waveformWindows: Array<{ sourceStartMs?: number; durationMs?: number }> = []
const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
  '@hugeicons/react': { HugeiconsIcon: () => null },
  '@hugeicons/core-free-icons': {},
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
  './AudioNodeContent': { AudioClipWaveform: (props: { sourceStartMs?: number; durationMs?: number }) => { waveformWindows.push(props); return null } },
  '@/services/design': { designCall: async () => ({ source: 'assets/images/imported.png' }) },
})
const { activeProjectClips, splitMediaProjectClip, fittedMediaProjectStage, mediaProjectRatioMarkSize, MediaProjectNodeContent, MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as {
  activeProjectClips(tracks: MediaProjectTrack[], currentMs: number): Array<{ track: MediaProjectTrack; clip: MediaProjectTrack['clips'][number] }>
  splitMediaProjectClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, atMs: number, createId?: () => string): MediaProjectTrack[]
  fittedMediaProjectStage(size: { width: number; height: number }, available: { width: number; height: number }): { width: number; height: number } | undefined
  mediaProjectRatioMarkSize(width: number, height: number, maxWidth?: number, maxHeight?: number): { width: number; height: number }
  MediaProjectNodeContent(props: Record<string, unknown>): React.ReactNode
  MediaProjectEditor(props: Record<string, unknown>): React.ReactNode
  parseMediaProjectSrt(input: string): Array<{ startMs: number; durationMs: number; text: string }>
  serializeMediaProjectSrt(tracks: MediaProjectTrack[]): string
}
const { mediaProjectTrimRange, trimMediaProjectClip } = loader.load(loader.source('features/design-canvas/media-project-trim.ts')) as {
  mediaProjectTrimRange(clip: MediaProjectTrack['clips'][number], edge: 'start' | 'end', sourceDurationMs?: number): { min: number; max: number }
  trimMediaProjectClip(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string; edge: 'start' | 'end'; boundaryMs: number; sourceDurationMs?: number }): MediaProjectTrack[]
}
const { arrangeMediaProjectClips, moveMediaProjectClip, moveMediaProjectClipToTrack, mediaProjectClipGapStart, closeMediaProjectClipGap } = loader.load(loader.source('features/design-canvas/media-project-arrange.ts')) as {
  mediaProjectClipGapStart(track: MediaProjectTrack, clipId: string): number | undefined
  closeMediaProjectClipGap(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string }): MediaProjectTrack[]
  arrangeMediaProjectClips(clips: MediaProjectTrack['clips'], clipId: string, startMs: number): MediaProjectTrack['clips']
  moveMediaProjectClip(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string; startMs: number }): MediaProjectTrack[]
  moveMediaProjectClipToTrack(tracks: MediaProjectTrack[], options: { trackId: string; targetTrackId: string; clipId: string; startMs: number }): MediaProjectTrack[]
}

const { audioPeaksInRange } = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@/services/acp': { connect: async () => ({ request: async () => ({}) }) }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} }).load(loader.source('features/design-canvas/AudioNodeContent.tsx')) as {
  audioPeaksInRange(peaks: number[], sourceDurationMs: number, fromMs: number, durationMs: number, bars: number): number[]
}

test('ratio menu examples preserve each option’s actual aspect ratio', () => {
  const mark = (width: number, height: number) => mediaProjectRatioMarkSize(width, height)
  const landscape = mark(1920, 1080)
  assert.equal(landscape.width, 28)
  assert.ok(Math.abs(landscape.width / landscape.height - 16 / 9) < 0.001)
  const square = mark(1080, 1080)
  assert.equal(square.width, square.height)
  const portrait = mark(1080, 1920)
  assert.equal(portrait.height, 26)
  assert.ok(Math.abs(portrait.width / portrait.height - 9 / 16) < 0.001)
})

test('dragging a clip between compatible tracks removes it from the source track', () => {
  const source: MediaProjectTrack = { id: 'source', kind: 'video', name: '视频 1', clips: [{ id: 'clip', kind: 'video', source: 'one.mp4', startMs: 0, durationMs: 1_000 }] }
  const target: MediaProjectTrack = { id: 'target', kind: 'video', name: '视频 2', clips: [] }
  const moved = moveMediaProjectClipToTrack([source, target], { trackId: 'source', targetTrackId: 'target', clipId: 'clip', startMs: 2_000 })
  assert.equal(moved[0]!.clips.length, 0)
  assert.equal(moved[1]!.clips[0]!.startMs, 2_000)
})

const tracks = (): MediaProjectTrack[] => [
  { id: 'video-1', kind: 'video', name: '视频', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/one.mp4', startMs: 1_000, durationMs: 4_000, sourceStartMs: 100, sourceEndMs: 4_100 }] },
  { id: 'audio-1', kind: 'audio', name: '音频', clips: [{ id: 'clip-2', kind: 'audio', source: 'assets/audio/music.wav', startMs: 0, durationMs: 6_000, volume: .8 }] },
  { id: 'subtitle-1', kind: 'subtitle', name: '字幕', clips: [{ id: 'clip-3', kind: 'text', text: '标题', startMs: 2_000, durationMs: 1_500, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0 } }] },
]



test('拖转场到两个片段接缝时高亮并应用，支持撤销与重做', async t => {
  const dom = createMarkdownDom()
  window.HTMLMediaElement.prototype.pause = function () {}
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const track: MediaProjectTrack = { id: 'v', name: '视频', kind: 'video', clips: [
    { id: 'a', kind: 'image', source: 'a.png', startMs: 0, durationMs: 4_000 },
    { id: 'b', kind: 'image', source: 'b.png', startMs: 4_000, durationMs: 4_000 },
  ] }
  let saved: MediaProjectTrack[] = []
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [track] }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
  await React.act(async () => button('转场').click())
  const card = button('转场 擦除')
  assert.equal(card.draggable, true)
  const values = new Map<string, string>()
  const transfer = { types: ['application/x-monkeyai-media-transition'], setData: (type: string, value: string) => values.set(type, value), getData: (type: string) => values.get(type) ?? '', effectAllowed: '', dropEffect: '' }
  const drag = async (target: Element, type: string, clientX = 200) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    await React.act(async () => target.dispatchEvent(event))
  }
  await drag(card, 'dragstart')
  const lane = container.querySelector<HTMLElement>('[data-track-id="v"]')!
  Object.defineProperty(lane, 'getBoundingClientRect', { value: () => ({ left: 0, width: 1000 }) })
  // 时间轴包含 10 秒尾部空白，总跨度 20 秒，接缝位于 200px。
  await drag(lane, 'dragover', 500)
  assert.equal(transfer.dropEffect, 'none', '片段外不是落点')
  await drag(lane, 'dragover', 150)
  assert.equal(transfer.dropEffect, 'copy', '前片段右半区可直接应用，不需要瞄准接缝')
  assert.ok(lane.querySelector('.is-transition-drop-end'))
  assert.ok(lane.querySelector('.is-drop-target'))
  await drag(lane, 'dragover', 250)
  assert.ok(lane.querySelector('.is-transition-drop-start'), '后片段左半区选择同一接缝')
  await drag(lane, 'drop', 250)
  assert.ok(lane.querySelector('.media-project-transition-boundary.is-applied'))
  assert.equal(container.querySelectorAll('.is-drop-target').length, 0)
  await React.act(async () => button('撤销').click())
  assert.equal(lane.querySelector('.media-project-transition-boundary.is-applied'), null)
  await React.act(async () => button('重做').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  assert.deepEqual((saved[0]!.clips[1] as { transition?: unknown }).transition, { kind: 'wipe', durationMs: 1_000 })
})

for (const offset of [.5, 20, -20]) test(`第二个视频边界差 ${offset}ms 时可拖拽应用所有转场`, async t => {
  const dom = createMarkdownDom()
  window.HTMLMediaElement.prototype.pause = function () {}
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const first = { id: 'a', kind: 'video' as const, title: '第一个视频', source: 'one.mp4', startMs: 0, durationMs: 4_400 }
  const second = { id: 'b', kind: 'video' as const, title: '第二个视频', source: 'two.mp4', startMs: 4_400 + offset, durationMs: 4_000 }
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [first, second] }] }
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => button('选择片段 第二个视频').click())
  await React.act(async () => button('转场').click())
  const lane = container.querySelector<HTMLElement>('[data-track-id="v"]')!
  Object.defineProperty(lane, 'getBoundingClientRect', { value: () => ({ left: 0, width: 1000 }) })
  for (const [label, kind] of [['交叉淡化', 'cross-dissolve'], ['淡入黑场', 'fade-black'], ['淡入白场', 'fade-white'], ['擦除', 'wipe'], ['滑动', 'slide'], ['推动', 'push'], ['缩放', 'zoom']]) {
    const card = button(`转场 ${label}`)
    await React.act(async () => card.click())
    const transfer = { types: ['application/x-monkeyai-media-transition'], getData: () => kind }
    const drop = new window.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 275 })
    Object.defineProperty(drop, 'dataTransfer', { value: transfer })
    await React.act(async () => lane.dispatchEvent(drop))
    assert.ok(button(`编辑 ${label}`))
    assert.equal(button('选择片段 第二个视频').getAttribute('aria-pressed'), 'false', '转场与片段独立选中')
  }
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  assert.deepEqual((saved[0]!.clips[1] as { transition?: unknown }).transition, { kind: 'zoom', durationMs: 1_000 })
  assert.equal(saved[0]!.clips[0]!.durationMs, first.durationMs, '容差不能悄悄改变原片段时长')
  assert.equal(saved[0]!.clips[1]!.startMs, second.startMs, '容差不能悄悄移动片段或改变工程时长')
})

test('media project canvas hint uses the same zoom-compensated size as blank webpages', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-player\.is-compact \.media-project-player-empty\s*\{[^}]*padding:var\(--image-placeholder-padding,12px\)[^}]*font-size:var\(--image-placeholder-hint-font-size,16px\)/)
})

test('media project editor fills the viewport with a persistent library and independently scrolling timeline', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-page\s*\{[^}]*position:fixed[^}]*inset:var\(--titlebar-height,0px\) 0 0/)
  assert.match(css, /\.media-project-editor\s*\{[^}]*width:100%[^}]*height:100%/)
  assert.doesNotMatch(css, /\.media-project-backdrop/)
  assert.match(css, /\.media-project-library\s*\{[^}]*display:flex/)
  assert.match(css, /\.media-project-tracks\s*\{[^}]*position:relative[^}]*z-index:0[^}]*overscroll-behavior:contain/)
  assert.match(css, /\.media-project-source-list\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)[^}]*overscroll-behavior:contain/)
  assert.match(css, /\.media-project-track-head\s*\{[^}]*position:sticky[^}]*left:0/)
})

test('时间轴标尺和轨道内容独立分层，播放头及转场不能盖过固定标题', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  for (const selector of ['media-project-ruler-track', 'media-project-track-lane']) {
    const rule = css.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
    assert.match(rule, /position:relative/)
    assert.match(rule, /z-index:0/, `${selector} 约束内部高层级控件，不越过左侧标题`)
  }
  for (const selector of ['media-project-ruler-label', 'media-project-track-head']) {
    const rule = css.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
    assert.match(rule, /position:sticky/)
    assert.match(rule, /left:0/)
    assert.match(rule, /z-index:[1-9]\d*/)
    assert.match(rule, /background:var\(--card\)/, '标题区域使用实底遮住滚入的内容')
  }
})

test('media project workspace uses the app theme instead of carrying its own dark palette', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  // 媒体工程样式是文件最后一段，从播放器规则切到结尾即可拿到整套工作台样式。
  const block = css.slice(css.indexOf('\n.media-project-player {'))
  assert.doesNotMatch(block, /color-scheme:\s*dark/, '不再把工作台锁成深色')
  assert.doesNotMatch(block, /#(141518|17181c|16171a|191a1e|1c1d21|202125|202022|34353b)\b/, '不再留着原来那套深色底色')
  assert.match(block, /\.media-project-page\s*\{[^}]*background:var\(--background\)[^}]*color:var\(--foreground\)/)
  assert.match(block, /\.media-project-editor\s*\{[^}]*color:var\(--foreground\)[^}]*background:var\(--background\)/)
  assert.match(block, /\.media-project-library\s*\{[^}]*border-right:1px solid var\(--border\)[^}]*background:var\(--card\)/)
  assert.match(block, /\.media-project-timeline\s*\{[^}]*background:var\(--background\)/)
  assert.match(block, /\.media-project-editor button\.is-primary\s*\{[^}]*background:var\(--primary\)/)
})

test('standalone media project editor keeps the library visible and native scrolling enabled', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 0, tracks: [] }
  let closed = 0
  await React.act(async () => {
    root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() { closed++ }, onConfirm() {} }))
  })
  assert.ok(container.querySelector('.media-project-library .media-project-source-browser'), '素材库无需点击按钮即常驻左侧')
  assert.deepEqual([...container.querySelectorAll('.media-project-library-tools button span')].map(item => item.textContent), ['媒体', '文字', '图片', '效果', '转场', '调整'], '音频并入媒体，末尾留一个调整页签')
  const transitionTab = container.querySelector<HTMLButtonElement>('.media-project-library-tools [aria-label="转场"]')!
  assert.equal(transitionTab.querySelector('img'), null, '不能把含黑底和文字的截图当作图标')
  assert.equal(transitionTab.querySelector('svg')?.getAttribute('stroke'), 'currentColor', '转场图标跟随工具栏主题颜色')
  assert.equal(transitionTab.querySelector('svg')?.getAttribute('width'), '19', '图标与其他工具保持相同尺寸')
  assert.match(transitionTab.querySelector('path')?.getAttribute('d') ?? '', /M3 7h3c6 0 6 10/, '只替换成参考图的交叉箭头图标')
  assert.equal(transitionTab.className, '', '按钮不再使用截图专属样式')
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="调整"]')!.disabled, false, '调整面板可用')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="调整"]')!.click())
  assert.match(container.querySelector('.media-project-adjust-empty-state')!.textContent ?? '', /未选中.*选择一个片段以查看其属性/)
  assert.match(container.querySelector('.media-project-source-empty')!.textContent ?? '', /尚未导入媒体拖拽文件到此处或点击导入导入媒体/)
  assert.ok(container.querySelector('.media-project-preview .media-project-player'))
  assert.ok(container.querySelector('.media-project-timeline .media-project-tracks'))
  assert.equal(container.querySelector<HTMLElement>('.media-project-timeline-content')!.style.width, '200%', '时间轴尾部空白扩展宽度，不压缩原有时间刻度')
  assert.equal(container.querySelector('.media-project-ruler-track > span:last-of-type')!.textContent, '00:20', '初始时间轴包含 10 秒基础跨度和 10 秒尾部空白')
  assert.ok(container.querySelector('.media-project-topbar-actions'))
  const projectName = container.querySelector('.media-project-project-name')!
  const back = container.querySelector<HTMLButtonElement>('[aria-label="返回画布"]')!
  assert.equal(back.title, '返回画布', '纯图标按钮仍保留悬浮说明和无障碍名称')
  assert.equal(back.textContent, '', '返回入口不再显示文字')
  assert.equal(back.querySelector('svg')?.getAttribute('width'), '18')
  assert.equal(back.nextElementSibling, projectName, '标题直接跟随图标，不再插入竖分隔线')
  assert.equal(projectName.querySelector('h2')?.textContent, '视频剪辑', '视频工程顶栏显示为视频剪辑')
  assert.equal(projectName.querySelector('span')?.textContent, '修改已保存', '保存状态紧贴显示在标题旁')
  assert.equal(container.querySelector('.media-project-editor-badge'), null, '不再显示独立的编辑类型标签')
  assert.equal(container.querySelector('[role="dialog"]'), null, '独立页面不再使用模态弹窗语义或焦点圈闭')
  for (const selector of ['.media-project-editor', '.media-project-source-browser', '.media-project-source-list', '.media-project-tracks']) {
    const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 })
    container.querySelector(selector)!.dispatchEvent(wheel)
    assert.equal(wheel.defaultPrevented, false, '编辑器内列表仍可原生滚动')
  }
  await React.act(async () => container.querySelector('.media-project-player')!.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.ok(container.querySelector('.media-project-source-browser'), '点击预览不会关闭常驻素材库')
  await React.act(async () => back.click())
  assert.equal(closed, 1, '图标按钮仍然触发返回画布')
})

test('返回画布采用无边框轻量图标按钮，保留足够点击区域', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-editor \.media-project-back-button\s*\{[^}]*width:32px[^}]*height:32px[^}]*padding:0[^}]*border:0[^}]*border-radius:8px[^}]*background:transparent/)
  assert.match(css, /\.media-project-editor \.media-project-back-button:hover:not\(:disabled\)\s*\{[^}]*color:var\(--foreground\)/)
  assert.match(css, /\.media-project-topbar\s*\{[^}]*padding:12px 24px 12px 12px/, '顶栏左侧与素材页签统一为 12px，右侧仍保留原间距')
  assert.match(css, /\.media-project-library-tools\s*\{[^}]*padding:8px 12px/)
})

test('音量按喇叭加滑轨顺序原位横向展开，不弹窗或覆盖设置，支持键盘聚焦', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-player-volume\s*\{[^}]*position:relative/)
  const reveal = css.match(/\.media-project-player-volume-reveal\s*\{([^}]*)\}/)![1]!
  assert.match(reveal, /display:flex[^}]*flex:none[^}]*justify-content:flex-start[^}]*width:0[^}]*overflow:hidden[^}]*visibility:hidden[^}]*pointer-events:none[^}]*transition:width/)
  assert.doesNotMatch(reveal, /position:absolute|right:100%|translate/, '滑轨在喇叭右侧参与布局，不盖住后面的设置')
  assert.match(css, /\.media-project-player-volume:hover \.media-project-player-volume-reveal,\.media-project-player-volume:focus-within \.media-project-player-volume-reveal\s*\{[^}]*width:136px[^}]*visibility:visible[^}]*pointer-events:auto/)
  assert.match(css, /\.media-project-player-volume-panel\s*\{[^}]*height:36px[^}]*border:0[^}]*box-shadow:none/)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)[^}]*\.media-project-player-volume-reveal\s*\{[^}]*transition:none/)
  assert.doesNotMatch(css, /\.media-project-player-volume-popover/)
})

test('预览音量采用细滑轨与独立命中区，不显示粗胶囊背景', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-player-controls\.is-detailed \.media-project-player-volume-panel input\s*\{[^}]*height:20px[^}]*appearance:none[^}]*background:transparent/)
  for (const track of ['webkit-slider-runnable-track', 'moz-range-track']) {
    const rule = css.match(new RegExp(`volume-panel input::-${track}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
    assert.match(rule, /height:3px/)
    assert.match(rule, /linear-gradient/)
    assert.match(rule, /--media-volume-progress/)
  }
})

test('预览音量面板调节实际音量并保留静音前的音量，不修改工程片段', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let saved: MediaProjectTrack[] = []
  const original = tracks()
  const node = { id: 'project-volume', projectKind: 'video', width: 640, height: 360, tracks: original }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const panel = container.querySelector('.media-project-player-volume-panel')!
  assert.equal(panel.parentElement!.className, 'media-project-player-volume-reveal', '滑轨与原音量按钮同组，不再使用上方弹窗')
  assert.equal(panel.parentElement!.previousElementSibling?.getAttribute('aria-label'), '静音预览', '视觉与 DOM 顺序均为喇叭在前、音量条在后')
  assert.equal(container.querySelector('.media-project-player-volume-popover'), null)
  const slider = panel.querySelector<HTMLInputElement>('[aria-label="预览音量"]')!
  const audio = container.querySelector('audio')!
  const mute = container.querySelector<HTMLButtonElement>('[aria-label="静音预览"]')!
  assert.equal(slider.value, '1')
  assert.equal(slider.style.getPropertyValue('--media-volume-progress'), '100%')
  assert.equal(panel.querySelector('span')!.textContent, '100%')
  const changeVolume = async (value: string) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(slider, value)
    await React.act(async () => slider.dispatchEvent(new window.Event('input', { bubbles: true })))
  }
  await changeVolume('0.5')
  assert.equal(panel.querySelector('span')!.textContent, '50%')
  assert.equal(slider.getAttribute('aria-valuetext'), '50%')
  assert.equal(slider.style.getPropertyValue('--media-volume-progress'), '50%')
  assert.equal(audio.volume, .4, '预览音量乘以片段自身的 80% 音量')
  await React.act(async () => mute.click())
  assert.equal(audio.muted, true)
  assert.equal(slider.value, '0')
  assert.equal(slider.style.getPropertyValue('--media-volume-progress'), '0%')
  assert.equal(panel.querySelector('span')!.textContent, '0%')
  await React.act(async () => mute.click())
  assert.equal(audio.muted, false)
  assert.equal(slider.value, '0.5', '取消静音恢复原音量')
  assert.equal(slider.style.getPropertyValue('--media-volume-progress'), '50%')
  await React.act(async () => mute.click())
  await changeVolume('0.75')
  assert.equal(audio.muted, false, '静音时拖动到非零音量自动取消静音')
  assert.ok(Math.abs(audio.volume - .6) < .001)
  await React.act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '保存')!.click())
  assert.deepEqual(saved, original, '预览音量不写入工程和导出属性')
})

test('选中轨道片段自动打开调整，切换类型更新属性，取消选择恢复原页签', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const projectTracks: MediaProjectTrack[] = [...tracks(),
    { id: 'images', kind: 'video', name: '图片', locked: true, clips: [{ id: 'image', kind: 'image', title: '图片', source: 'assets/images/a.png', startMs: 0, durationMs: 3000 }] },
    { id: 'text', kind: 'text', name: '文字', clips: [{ id: 'text-clip', kind: 'text', text: '正文', startMs: 0, durationMs: 3000, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 400, color: '#ffffff', textAlign: 'left', lineHeight: 1.2, letterSpacing: 0 } }] },
  ]
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: projectTracks }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => button('文字').click())
  for (const [label, expectedTabs] of [
    ['视频', ['变换', '颜色', '效果', '音频', '速度']],
    ['图片', ['变换', '颜色', '效果', '速度']],
    ['音频', ['音频']],
    ['标题', ['样式']],
    ['正文', ['变换', '样式']],
  ] as const) {
    await React.act(async () => button(`选择片段 ${label}`).click())
    assert.equal(button('调整').getAttribute('aria-pressed'), 'true', `${label}片段自动打开调整，不需要手动点页签`)
    assert.deepEqual([...container.querySelectorAll('.media-project-adjust-tabs [role="tab"]')].map(tab => tab.textContent), expectedTabs)
    if (label === '图片') assert.ok([...container.querySelectorAll<HTMLInputElement>('.media-project-adjust-panel input')].every(input => input.disabled), '锁定片段仍可查看属性，但不能修改')
  }
  assert.equal(container.querySelector('.media-project-adjust-heading strong')!.textContent, '正文')
  await React.act(async () => button('媒体').click())
  await React.act(async () => button('选择片段 正文').click())
  assert.equal(button('调整').getAttribute('aria-pressed'), 'true', '再次点击同一个已选片段也会回到调整')
  await React.act(async () => container.querySelector<HTMLElement>('[data-track-id="text"]')!.click())
  assert.equal(button('文字').getAttribute('aria-pressed'), 'true', '取消选择后恢复选中片段前的页签')
  assert.equal(button('选择片段 正文').getAttribute('aria-pressed'), 'false')
  assert.equal(button('撤销').disabled, true, '选择与页签切换不写入编辑历史')
  await React.act(async () => button('选择片段 视频').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  assert.equal(button('调整').getAttribute('aria-pressed'), 'true', '右键选中同样打开调整')
})

test('音频工程选中片段自动打开音频属性', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'audio-p', projectKind: 'audio', width: 640, height: 360, tracks: tracks().filter(track => track.kind === 'audio') }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm() {} })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择片段 音频"]')!.click())
  assert.equal(container.querySelector('[aria-label="调整"]')!.getAttribute('aria-pressed'), 'true')
  assert.deepEqual([...container.querySelectorAll('.media-project-adjust-tabs [role="tab"]')].map(tab => tab.textContent), ['音频'])
  assert.ok(container.querySelector('.media-project-adjust-panel [aria-label="音量"]'))
})

test('基础变速同步关联音频、更新轨道时长，并支持一步撤销重做与保存', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const video = { id: 'speed-video', kind: 'video' as const, title: '变速视频', source: 'assets/videos/a.mp4', startMs: 1000, durationMs: 4000, sourceStartMs: 500, sourceEndMs: 4500 }
  const linked = { ...video, id: 'speed-audio', kind: 'audio' as const, title: '关联音频' }
  const other = { ...linked, id: 'other-audio', title: '无关音频', source: 'assets/audio/other.wav' }
  const input: MediaProjectTrack[] = [{ id: 'v', kind: 'video', name: '视频', clips: [video] }, { id: 'a', kind: 'audio', name: '音频', clips: [linked, other] }]
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node: { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: input }, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const width = (label: string) => parseFloat(button(`选择片段 ${label}`).style.width)
  const initialWidth = width('变速视频')
  const videoElement = container.querySelector<HTMLVideoElement>('video')!
  await React.act(async () => button('选择片段 变速视频').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === '速度')!.click())
  assert.equal(container.querySelector<HTMLInputElement>('[aria-label="应用速度到音频"]')!.checked, true)
  await React.act(async () => button('速度 2×').click())
  assert.equal(width('变速视频'), initialWidth / 2)
  assert.equal(width('关联音频'), initialWidth / 2)
  assert.equal(width('无关音频'), initialWidth)
  assert.equal(container.querySelector('video'), videoElement, '基础倍速不重建视频解码元素')
  assert.equal(videoElement.playbackRate, 2, '预览确实改变媒体播放率，不只是修改面板数值')
  assert.equal(container.querySelector<HTMLInputElement>('[aria-label="自定义速度"]')!.value, '2', '改变片段后保持当前速度页签')
  await React.act(async () => button('撤销').click())
  assert.equal(width('变速视频'), initialWidth); assert.equal(width('关联音频'), initialWidth)
  assert.equal(videoElement.playbackRate, 1)
  assert.equal(button('撤销').disabled, true)
  await React.act(async () => button('重做').click())
  await React.act(async () => container.querySelector<HTMLInputElement>('[aria-label="应用速度到音频"]')!.click())
  await React.act(async () => button('速度 0.5×').click())
  assert.equal(width('变速视频'), initialWidth * 2)
  assert.equal(width('关联音频'), initialWidth / 2, '关闭同步后不改变关联音频')
  await React.act(async () => button('撤销').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存')!.click())
  assert.equal((saved[0]!.clips[0] as MediaProjectMediaClip).speed, 2)
  assert.equal((saved[1]!.clips[0] as MediaProjectMediaClip).speed, 2)
  assert.equal(saved[0]!.clips[0]!.durationMs, 2000)
  assert.equal((saved[0]!.clips[0] as MediaProjectMediaClip).sourceEndMs, 4500)
  assert.equal(video.durationMs, 4000); assert.equal((video as MediaProjectMediaClip).speed, undefined)
})

test('adjust panel edits selected media clip volume with type-specific tabs', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let saved: MediaProjectTrack[] = []
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => button('调整').click())
  await React.act(async () => button('选择片段 视频').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-adjust-tabs button')].find(item => item.textContent === '音频')!.click())
  const volume = container.querySelector<HTMLInputElement>('[aria-label="音量"]')!
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(volume, '50')
  await React.act(async () => volume.dispatchEvent(new window.Event('input', { bubbles: true })))
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-adjust-tabs button')].find(item => item.textContent === '效果')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('[data-section-id="video-effects"] > button')!.click())
  assert.match(container.querySelector('.media-project-adjust-panel')!.textContent ?? '', /尚未应用效果/)
  assert.ok(container.querySelector('[data-section-id="pip"]'))
  await React.act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '保存')!.click())
  const video = saved[0]!.clips[0]!
  assert.equal(video.kind === 'video' && video.volume, .5)
  assert.deepEqual(video.kind === 'video' && video.effects, undefined)
})

test('editor splits, deletes and saves the selected clip from the toolbar', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let saved: MediaProjectTrack[] = []
  let savedDuration = 0
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', title: '我的剪辑', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[], duration: number) { saved = value; savedDuration = duration } })))
  assert.equal(container.querySelector('.media-project-topbar-actions .canvas-select-trigger'), null, '顶栏不再显示视频导出格式下拉按钮')
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  assert.equal(container.querySelector('.media-project-inspector'), null, '工作台不再有右侧片段属性面板')
  assert.equal(container.querySelector('.media-project-clip input'), null, '片段内不再挤入编辑表单')
  await React.act(async () => button('选择片段 视频').click())
  assert.equal(button('选择片段 视频').getAttribute('aria-pressed'), 'true', '选中片段')
  assert.match(container.querySelector('.media-project-timeline-duration')!.textContent ?? '', /^00:01\.0/, '选中片段把播放头带到片段起点')
  const ruler = container.querySelector('[aria-label="时间轴播放头"]')!
  await React.act(async () => ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(button('在播放头处分割片段').disabled, false)
  await React.act(async () => button('在播放头处分割片段').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 2)
  await React.act(async () => button('删除片段').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 1)
  await React.act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '保存')!.click())
  assert.equal(savedDuration, 6_000)
  const video = saved[0]!.clips[0]!
  assert.equal(video.startMs, 1_100)
  assert.equal(video.kind === 'video' && video.sourceStartMs, 200)
  assert.deepEqual(node.tracks, tracks(), '取消或保存前不修改传入的工程对象')
})

test('向前合并空隙仅移动目标，保留小数接缝、裁剪和其他片段', () => {
  const track: MediaProjectTrack = { id: 'v', name: '视频', kind: 'video', clips: [
    { id: 'b', kind: 'video', source: 'b.mp4', startMs: 6_100, durationMs: 2_000, sourceStartMs: 500, sourceEndMs: 2_500, volume: .5, effects: [{ kind: 'blur', intensity: .3 }], transition: { kind: 'wipe', durationMs: 600 } },
    { id: 'later', kind: 'image', source: 'later.png', startMs: 11_000, durationMs: 2_000 },
    { id: 'a', kind: 'video', source: 'a.mp4', startMs: 0, durationMs: 4_383.333333333333 },
  ] }
  const other = tracks()[1]!
  const result = closeMediaProjectClipGap([track, other], { trackId: 'v', clipId: 'b' })
  assert.equal(mediaProjectClipGapStart(track, 'b'), track.clips[2]!.durationMs, '按时间判断，不依赖数组顺序')
  assert.deepEqual(result[0]!.clips[0], { ...track.clips[0], startMs: track.clips[2]!.durationMs })
  assert.equal(result[0]!.clips[1], track.clips[1], '后面的片段不连带前移')
  assert.equal(result[0]!.clips[2], track.clips[2], '前面的片段不修改')
  assert.equal(result[1], other, '其他轨道不修改')
  assert.equal(track.clips[0]!.startMs, 6_100, '原始轨道不修改')
})

test('首个片段可合并到零点，视频、音频和字幕通用', () => {
  for (const track of tracks()) {
    const clip = { ...track.clips[0]!, startMs: 1_000 }
    const single = { ...track, clips: [clip] }
    assert.equal(mediaProjectClipGapStart(single, clip.id), 0)
    assert.deepEqual(closeMediaProjectClipGap([single], { trackId: track.id, clipId: clip.id })[0]!.clips[0], { ...clip, startMs: 0 })
  }
})

test('没有空隙、已重叠或锁定的片段不能合并，不创建无效历史', () => {
  const track = tracks()[0]!
  for (const invalid of [
    { ...track, locked: true },
    { ...track, clips: track.clips.map(clip => ({ ...clip, startMs: 0 })) },
    { ...track, clips: [...track.clips, { id: 'before', kind: 'image' as const, source: 'a.png', startMs: 0, durationMs: 1_000 }] },
    { ...track, clips: [...track.clips, { id: 'overlap', kind: 'image' as const, source: 'a.png', startMs: 500, durationMs: 1_000 }] },
    { ...track, clips: [...track.clips, { id: 'same-start', kind: 'image' as const, source: 'a.png', startMs: 1_000, durationMs: 1_000 }] },
  ]) {
    const original = [invalid]
    assert.equal(mediaProjectClipGapStart(invalid, 'clip-1'), undefined)
    assert.equal(closeMediaProjectClipGap(original, { trackId: track.id, clipId: 'clip-1' }), original)
  }
  const original = [track]
  assert.equal(closeMediaProjectClipGap(original, { trackId: 'missing', clipId: 'clip-1' }), original)
  assert.equal(closeMediaProjectClipGap(original, { trackId: track.id, clipId: 'missing' }), original)
  const covered: MediaProjectTrack = { id: 'v', kind: 'video', name: '视频', clips: [
    { id: 'long', kind: 'image', source: 'long.png', startMs: 0, durationMs: 6_000 },
    { id: 'short', kind: 'image', source: 'short.png', startMs: 3_000, durationMs: 1_000 },
    { id: 'target', kind: 'image', source: 'target.png', startMs: 5_000, durationMs: 1_000 },
  ] }
  assert.equal(mediaProjectClipGapStart(covered, 'target'), undefined, '较长的前方片段仍覆盖接缝时不能伪造空隙')
})

test('右键向前合并空隙后转场可用，支持一步撤销和重做', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const track: MediaProjectTrack = { id: 'v', kind: 'video', name: '视频', clips: [
    { id: 'a', kind: 'video', title: '第一个视频', source: 'a.mp4', startMs: 0, durationMs: 4_400 },
    { id: 'b', kind: 'video', title: '第二个视频', source: 'b.mp4', startMs: 5_000, durationMs: 4_000, sourceStartMs: 100, sourceEndMs: 4_100 },
    { id: 'later', kind: 'image', title: '后方片段', source: 'later.png', startMs: 10_000, durationMs: 1_000 },
  ] }
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [track] }
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const openMenu = async () => React.act(async () => button('选择片段 第二个视频').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })))
  await openMenu()
  assert.equal(button('向前合并空隙').disabled, false)
  await React.act(async () => button('向前合并空隙').click())
  assert.equal(container.querySelector('[aria-label="片段工具"]'), null)
  assert.equal(button('选择片段 第二个视频').getAttribute('aria-pressed'), 'true')
  assert.equal(button('选择片段 第二个视频').style.left, `${4_400 / 21_000 * 100}%`)
  assert.equal(container.querySelector('[aria-label="时间轴播放头"]')!.getAttribute('aria-valuenow'), '4400')
  await React.act(async () => button('转场').click())
  assert.equal(button('转场 擦除').getAttribute('aria-disabled'), 'false')
  await openMenu()
  assert.equal(button('向前合并空隙').disabled, true, '已贴合时不能重复合并')
  await React.act(async () => button('撤销').click())
  assert.equal(button('选择片段 第二个视频').style.left, `${5_000 / 21_000 * 100}%`)
  assert.equal(button('撤销').disabled, true, '合并只记录一条历史')
  await React.act(async () => button('转场').click())
  assert.equal(button('转场 擦除').draggable, true, '素材卡片不因选中片段缺少相邻接缝而禁用')
  assert.match(container.querySelector('.media-project-transition-panel')!.textContent ?? '', /添加相邻片段预览/)
  await React.act(async () => button('重做').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  assert.deepEqual(saved[0]!.clips[1], { ...track.clips[1], startMs: 4_400 })
  assert.deepEqual(saved[0]!.clips[2], track.clips[2])
  assert.equal(track.clips[1]!.startMs, 5_000)
})

test('右键菜单对锁定轨道或工程禁用向前合并空隙', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  for (const lock of ['track', 'project']) {
    const node = { id: 'p', projectKind: 'video', locked: lock === 'project', width: 640, height: 360, tracks: tracks().map(track => ({ ...track, locked: lock === 'track' })) }
    await React.act(async () => root.render(React.createElement(MediaProjectEditor, { key: lock, sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm() {} })))
    await React.act(async () => container.querySelector('[aria-label="选择片段 视频"]')!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    const close = container.querySelector<HTMLButtonElement>('[aria-label="向前合并空隙"]')!
    assert.equal(close.disabled, true)
    await React.act(async () => close.click())
    assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, true)
  }
})

for (const volume of [undefined, .35, 0]) test(`audio separation preserves volume ${volume} and silences the original in one undo step`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const clip: MediaProjectMediaClip = { id: 'clip', kind: 'video', source: 'one.mp4', title: '原声视频', startMs: 0, durationMs: 4_000, sourceStartMs: 500, sourceEndMs: 4_500, ...(volume === undefined ? {} : { volume }) }
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [clip] }] }
  let saved: MediaProjectTrack[] = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
  const save = async () => React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  await React.act(async () => button('选择片段 原声视频').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  await React.act(async () => button('分离音频').click())
  await save()
  assert.equal((saved[0]!.clips[0] as MediaProjectMediaClip).volume, 0)
  const audio = saved[1]!.clips[0] as MediaProjectMediaClip
  assert.equal(audio.volume, volume ?? 1)
  assert.equal(audio.source, clip.source)
  assert.equal(audio.sourceStartMs, clip.sourceStartMs)
  assert.equal(audio.sourceEndMs, clip.sourceEndMs)
  assert.equal(container.querySelector<HTMLVideoElement>('.media-project-player video')!.volume, 0)
  assert.equal(container.querySelector<HTMLAudioElement>('.media-project-player audio')!.volume, volume ?? 1)
  await React.act(async () => button('撤销').click())
  assert.equal(button('撤销').disabled, true)
  await save()
  assert.deepEqual(saved, node.tracks)
  await React.act(async () => button('重做').click())
  await save()
  assert.equal((saved[0]!.clips[0] as MediaProjectMediaClip).volume, 0)
  assert.equal((saved[1]!.clips[0] as MediaProjectMediaClip).volume, volume ?? 1)
})

test('locked projects disable editing while retaining selection and playback', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  window.HTMLMediaElement.prototype.play = async function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let dirty = false, saves = 0
  const node = { id: 'p', projectKind: 'video', locked: true, width: 640, height: 360, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm() { saves++ }, onDirtyChange(value: boolean) { dirty = value } })))
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
  for (const name of ['添加轨道', '工程分辨率', '隐藏视频', '将视频静音', '锁定视频', '删除视频', '添加 视频 到时间线']) {
    assert.equal(button(name).disabled, true, `${name} 必须禁用`)
    await React.act(async () => button(name).click())
  }
  await React.act(async () => button('文字').click())
  for (const name of ['添加文本', '添加字幕']) {
    const add = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === name)!
    assert.equal(add.disabled, true)
    await React.act(async () => add.click())
  }
  await React.act(async () => button('选择片段 视频').click())
  const ruler = container.querySelector<HTMLElement>('[aria-label="时间轴播放头"]')!
  await React.act(async () => ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(button('在播放头处分割片段').disabled, true)
  assert.equal(container.querySelector('.media-project-trim-handle'), null)
  for (const key of ['s', 'Delete']) await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  await React.act(async () => button('选择片段 视频').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  for (const name of ['向前合并空隙', '分离音频', '删除片段']) assert.equal(container.querySelector<HTMLButtonElement>(`.media-project-clip-context-menu [aria-label="${name}"]`)!.disabled, true)
  assert.equal(dirty, false)
  assert.equal(saves, 0)
  await React.act(async () => button('播放媒体工程').click())
  assert.ok(button('暂停媒体工程'))
})

test('a project locked during subtitle reading rejects the late import', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: tracks() }
  let dirty = false, finish!: (value: string) => void
  const content = new Promise<string>(resolve => { finish = resolve })
  const props = { sessionId: 's', designPath: 'd', nodes: [], onClose() {}, onConfirm() {}, onDirtyChange(value: boolean) { dirty = value } }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { ...props, node })))
  const input = container.querySelector<HTMLInputElement>('[aria-label="导入字幕文件"]')!
  Object.defineProperty(input, 'files', { value: [{ text: () => content }] })
  await React.act(async () => input.dispatchEvent(new window.Event('change', { bubbles: true })))
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { ...props, node: { ...node, locked: true } })))
  await React.act(async () => finish('1\n00:00:01,000 --> 00:00:02,000\n迟到字幕'))
  assert.equal(container.querySelector('[aria-label="选择片段 迟到字幕"]'), null)
  assert.equal(dirty, false)
})

test('right-clicking a clip opens tools and deletes that clip', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const clip = container.querySelector<HTMLButtonElement>('[data-kind="video"] .media-project-clip')!
  const contextMenu = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })
  await React.act(async () => clip.dispatchEvent(contextMenu))
  assert.equal(contextMenu.defaultPrevented, true, '右键片段不弹浏览器原生菜单')
  assert.ok(container.querySelector('.media-project-clip-context-menu'), '右键片段打开工具列表')
  assert.equal(clip.getAttribute('aria-pressed'), 'true', '右键片段同时选中片段')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-clip-context-menu [aria-label="分离音频"]')!.click())
  assert.equal(container.querySelectorAll('[data-kind="audio"] .media-project-clip').length, 2, '视频片段分离出对齐的音频片段')
  assert.ok(container.querySelector('[aria-label="选择片段 视频（音频）"]'), '分离后的音频片段保留来源名称')
  const videoClip = container.querySelector<HTMLButtonElement>('[data-kind="video"] .media-project-clip')!
  await React.act(async () => videoClip.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 80 })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-clip-context-menu [aria-label="删除片段"]')!.click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 0, '工具列表里的删除移除选中片段')
  assert.equal(container.querySelector('.media-project-clip-context-menu'), null, '删除后关闭工具列表')
})

test('timeline video clips plan one filmstrip frame per second and keep a still until the frames arrive', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', title: '我的剪辑', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const filmstrip = container.querySelector<HTMLElement>('[data-kind="video"] .media-project-filmstrip')!
  assert.ok(filmstrip, '视频片段铺胶片条而不是只摆一张封面')
  assert.equal(filmstrip.dataset.frames, '4', '4 秒的片段按每秒一帧排 4 格')
  assert.ok(filmstrip.querySelector('.media-project-thumbnail'), '取帧回来之前先显示单张缩略图，片段不会先空一块')
  assert.equal(container.querySelector('[data-kind="audio"] .media-project-filmstrip'), null, '音频片段仍走波形')
})

test('text panel separates text tracks from imported subtitle tracks', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let closed = 0
  let saved: MediaProjectTrack[] = []
  const locked = tracks().map(track => ({ ...track, locked: track.kind === 'video' }))
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: locked }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() { closed++ }, onConfirm(value: MediaProjectTrack[]) { saved = value } })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => button('选择片段 视频').click())
  assert.equal(button('删除片段').disabled, true)
  assert.equal(container.querySelectorAll('.media-project-trim-handle').length, 0, '锁定轨道不给裁剪手柄')
  await React.act(async () => [...container.querySelectorAll('.media-project-library-tools button')].find(item => item.textContent === '文字')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  const presets = () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-text-preset')]
  assert.deepEqual(presets().map(item => item.textContent), ['添加文本', '添加字幕'])
  // 面板移除后，预设样式直接读画面上渲染出来的字幕内联样式：
  const styleOf = () => { const subtitles = container.querySelectorAll<HTMLElement>('.media-project-player-subtitle'); const subtitle = subtitles[subtitles.length - 1]!; return { text: subtitle.textContent, align: subtitle.style.textAlign, size: subtitle.style.fontSize, color: subtitle.style.color, background: subtitle.style.backgroundColor } }
  await React.act(async () => presets()[0]!.click())
  assert.equal(container.querySelectorAll('[data-kind="text"] .media-project-clip').length, 1)
  // 前面选中视频片段把播放头带到了 1000ms，新文本按播放头插入独立的文本轨道。
  assert.equal(container.querySelector<HTMLElement>('[data-kind="text"] .media-project-clip')!.style.left, '5%', '文本插入在播放头位置，时间轴包含尾部空白')
  assert.deepEqual(styleOf(), { text: '输入文本', align: 'center', size: '48px', color: 'rgb(255, 255, 255)', background: '' }, '按原版 k5 默认样式使用 48px、居中且无底色的文本')
  const overlay = container.querySelector<HTMLElement>('.media-project-player-subtitle[data-clip-id]')!
  await React.act(async () => overlay.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  const editingOverlay = container.querySelector<HTMLElement>('.media-project-player-subtitle[data-clip-id]')!
  assert.equal(editingOverlay.getAttribute('contenteditable'), 'true', '双击预览文字进入直接编辑')
  await React.act(async () => {
    editingOverlay.textContent = '窗口内编辑的文本'
    editingOverlay.dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: '窗口内编辑的文本' }))
    editingOverlay.blur()
  })
  assert.equal(container.querySelector<HTMLElement>('.media-project-player-subtitle[data-clip-id]')!.textContent, '窗口内编辑的文本')
  assert.ok(container.querySelector('[aria-label="拖动左上角调整文字大小"]'), '选中文本显示缩放控制点')
  assert.ok(container.querySelector('[aria-label="旋转文本"]'), '选中文本显示旋转手柄')
  await React.act(async () => container.querySelector('.media-project-player-stage')!.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true })))
  assert.equal(container.querySelector('.media-project-text-selection-box'), null, '点击预览舞台其他区域后取消文本选中状态')
  // 添加字幕入口只负责打开字幕文件选择器，不再创建文本片段；实际导入由 SRT 文件变更处理。
  const subtitleFile = container.querySelector<HTMLInputElement>('[aria-label="导入字幕文件"]')!
  let filePickerOpened = 0
  subtitleFile.click = () => { filePickerOpened++ }
  await React.act(async () => button('文字').click())
  await React.act(async () => presets()[1]!.click())
  assert.equal(filePickerOpened, 1, '添加字幕打开文件选择器')
  assert.equal(container.querySelectorAll('[data-kind="text"] .media-project-clip').length, 1)
  assert.equal(container.querySelectorAll('[data-kind="subtitle"] .media-project-clip').length, 1)
  await React.act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '保存')!.click())
  assert.equal(saved.find(track => track.kind === 'text')!.clips.length, 1, '添加文本只写进文本轨道')
  assert.equal(saved.find(track => track.kind === 'subtitle')!.clips.length, 1, '未导入文件时字幕轨道保持原状')
  assert.deepEqual(node.tracks, locked, '编辑只改草稿，不写回传入的工程对象')
  await React.act(async () => (container.querySelector('.media-project-back-button') as HTMLButtonElement).click())
  assert.equal(closed, 1)
})

test('toolbar undoes and redoes destructive edits with a single history source', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  assert.equal(button('撤销').disabled, true, '没有改动时撤销不可用')
  assert.equal(button('重做').disabled, true)
  await React.act(async () => button('选择片段 视频').click())
  await React.act(async () => button('删除片段').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 0)
  await React.act(async () => button('撤销').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 1)
  await React.act(async () => button('重做').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 0)
  await React.act(async () => button('撤销').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 1)
  assert.deepEqual(node.tracks, tracks(), '撤销重做只改草稿，不写回传入的工程对象')
})

test('track headers expose delete controls and remove unlocked tracks', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const projectTracks = tracks().map(track => track.kind === 'audio' ? { ...track, locked: true } : track)
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: projectTracks }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const deleteButtons = () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-track-delete')]
  assert.deepEqual(deleteButtons().map(button => button.getAttribute('aria-label')), ['删除视频', '删除音频', '删除字幕'])
  assert.equal(deleteButtons()[1]!.disabled, true, '锁定轨道不可删除')
  await React.act(async () => deleteButtons()[0]!.click())
  assert.equal(container.querySelector('[data-kind="video"]'), null, '删除按钮移除整条轨道及其片段')
  assert.equal(container.querySelectorAll('.media-project-track-delete').length, 2)
})

test('toolbar add-track menu creates exactly one track and closes itself', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const add = container.querySelector<HTMLButtonElement>('[aria-label="添加轨道"]')!
  assert.equal(container.querySelector('.media-project-track-menu'), null)
  await React.act(async () => add.click())
  const menu = container.querySelector('.media-project-track-menu')!
  assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent), ['视频轨道', '音频轨道', '文本轨道'])
  await React.act(async () => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '文本轨道')!.click())
  assert.equal(container.querySelector('.media-project-track-menu'), null, '选择后菜单收起')
  assert.equal(container.querySelectorAll('[data-kind="text"]').length, 1)
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, false)
})

test('toolbar carries an icon-only snap toggle and a two-step track density switch', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const snap = container.querySelector<HTMLButtonElement>('.media-project-snap-toggle')!
  assert.equal(snap.textContent, '', '吸附按设计稿只留磁铁图标，不再写「吸附」二字')
  assert.match(snap.querySelector('path')!.getAttribute('d') ?? '', /^m6 15-4-4/, '吸附用的是磁铁图标')
  assert.equal(snap.getAttribute('aria-pressed'), 'true', '默认开启吸附')
  await React.act(async () => snap.click())
  assert.equal(snap.getAttribute('aria-label'), '开启吸附', '纯图标按钮靠 aria-label 说明开关状态')
  await React.act(async () => snap.click())
  assert.equal(snap.getAttribute('aria-pressed'), 'true', '再点一下回到开启')
  const density = () => [...container.querySelectorAll<HTMLButtonElement>('.media-project-track-density button')]
  assert.deepEqual(density().map(item => item.getAttribute('aria-label')), ['大轨道', '紧凑轨道'])
  const tracksBox = () => container.querySelector<HTMLElement>('.media-project-tracks')!
  assert.deepEqual(density().map(item => item.getAttribute('aria-pressed')), ['true', 'false'], '默认大轨道')
  assert.equal(tracksBox().classList.contains('is-track-compact'), false)
  await React.act(async () => density()[1]!.click())
  assert.deepEqual(density().map(item => item.getAttribute('aria-pressed')), ['false', 'true'], '两档互斥')
  assert.ok(tracksBox().classList.contains('is-track-compact'), '紧凑档只给时间轴容器挂类名')
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 1, '换档不动轨道与片段')
  await React.act(async () => density()[0]!.click())
  assert.equal(tracksBox().classList.contains('is-track-compact'), false, '切回大轨道')
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-tracks\.is-track-compact \.media-project-track\s*\{[^}]*height:48px/, '紧凑档把轨道压矮')
  assert.match(css, /\.media-project-tracks\.is-track-compact button\.media-project-clip\s*\{[^}]*height:38px/, '片段跟着一起压矮')
  assert.match(css, /\.media-project-tracks\.is-track-compact \.media-project-trim-handle\s*\{[^}]*height:38px/, '裁剪手柄与片段同高')
  // 吸附仍然按设计稿留在时间轴工具栏右侧，且不再重复出现在别处。
  assert.equal(container.querySelectorAll('.media-project-snap-toggle').length, 1)
})

test('dragging a clip follows the pointer within the timeline', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  // 时间轴包含 10 秒尾部空白，总长 20 秒对应 2000px，即 1px = 10ms，方便直接读毫秒。
  container.querySelector<HTMLElement>('[data-kind="audio"] .media-project-track-lane')!.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 2000, top: 0, bottom: 68, width: 2000, height: 68, toJSON() {} })
  const audioClip = () => container.querySelector<HTMLElement>('[data-kind="audio"] .media-project-clip')!
  const audioStart = () => Math.round(Number(audioClip().style.left.replace('%', '')) / 100 * 20_000)
  const pointer = async (element: HTMLElement, type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  })
  assert.equal(audioStart(), 0)
  // 片段在拖动中就跟随指针移动，不等松手，也不被旧的位置槽锁住。
  await pointer(audioClip(), 'pointerdown', 0)
  await pointer(audioClip(), 'pointermove', 96)
  assert.equal(audioStart(), 1000, '拖动中片段实时跟随指针')
  await pointer(audioClip(), 'pointerup', 96)
  await React.act(async () => button('关闭吸附').click())
  // 关闭吸附后仍然自由落位，只是不再靠近锚点时自动对齐。
  await pointer(audioClip(), 'pointerdown', 100)
  await pointer(audioClip(), 'pointermove', 196)
  assert.equal(audioStart(), 1960, '关闭吸附后仍实时跟随指针')
  await pointer(audioClip(), 'pointerup', 196)
})

test('toolbar shortcuts split, delete and toggle playback without touching focused fields', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.play = async function () {}
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => button('选择片段 视频').click())
  const ruler = container.querySelector('[aria-label="时间轴播放头"]')!
  await React.act(async () => ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  const key = (init: KeyboardEventInit) => React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
  await key({ key: ' ' })
  assert.ok(container.querySelector('[aria-label="暂停媒体工程"]'), '空格开始播放')
  await key({ key: ' ' })
  assert.ok(container.querySelector('[aria-label="播放媒体工程"]'), '空格再次暂停')
  await key({ key: 's' })
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 2, 'S 在播放头分割')
  await key({ key: 'z', metaKey: true })
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 1, '⌘Z 撤销分割')
  await key({ key: 'Delete' })
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 0, 'Delete 删除选中片段')
})

test('toolbar shortcuts ignore keys typed into library fields', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择片段 标题"]')!.click())
  const search = container.querySelector<HTMLInputElement>('[aria-label="搜索素材"]')!
  search.focus()
  // 素材库搜索框是工作台里剩下的普通输入框：里面的 Delete 与空格不能落到片段和播放上。
  await React.act(async () => search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })))
  assert.equal(container.querySelectorAll('[data-kind="subtitle"] .media-project-clip').length, 1, '输入框内 Delete 不删除片段')
  await React.act(async () => search.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
  assert.ok(container.querySelector('[aria-label="播放媒体工程"]'), '输入框内空格不触发播放')
  const exportButton = container.querySelector<HTMLButtonElement>('[aria-label="导出"]')!
  exportButton.focus()
  const space = new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
  await React.act(async () => exportButton.dispatchEvent(space))
  assert.equal(space.defaultPrevented, false, '保留按钮的原生空格激活行为')
  assert.ok(container.querySelector('[aria-label="播放媒体工程"]'), '按钮内空格不抢成播放')
  const handled = new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })
  handled.preventDefault()
  await React.act(async () => container.dispatchEvent(handled))
  assert.equal(container.querySelectorAll('[data-kind="subtitle"] .media-project-clip').length, 1, '已由局部组件处理的按键不能再次删除片段')
})

test('toolbar keeps timeline zoom and exposes track, layer and subtitle menus without shortcuts', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.media', node, nodes: [], onClose() {}, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)
  assert.equal(button('缩小时间轴')!.disabled, true)
  assert.equal(button('快捷键说明'), null)
  await React.act(async () => button('轨道图层')!.click())
  assert.deepEqual([...container.querySelectorAll('.media-project-layer-popover [role="menuitem"]')].map(item => item.textContent), ['视频', '音频', '字幕'])
  await React.act(async () => button('字幕工具')!.click())
  assert.deepEqual([...container.querySelectorAll('.media-project-subtitle-popover [role="menuitem"]')].map(item => item.textContent), ['导入字幕文件…', '导出为 SRT'])
  assert.equal(button('字幕工具')!.getAttribute('aria-expanded'), 'true')
  await React.act(async () => button('添加轨道')!.click())
  assert.ok(container.querySelector('.media-project-track-menu'))
})

test('FCPXML export serializes media sources and timeline offsets', () => {
  const { serializeMediaProjectFcpxml } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as { serializeMediaProjectFcpxml(tracks: MediaProjectTrack[], options: { title: string; width: number; height: number; designPath?: string }): string }
  const content = serializeMediaProjectFcpxml(tracks(), { title: '剪辑 & 片段', width: 1920, height: 1080, designPath: '.media' })
  assert.match(content, /<fcpxml version="1.10">/)
  assert.match(content, /event name="剪辑 &amp; 片段"/)
  assert.match(content, /offset="1s"/)
  assert.match(content, /lane="-1"/)
  assert.match(content, /src="file:\/\/localhost\/.media\/assets\/videos\/one\.mp4"/)
})

test('SRT subtitles parse and serialize with millisecond precision', () => {
  const { parseMediaProjectSrt, serializeMediaProjectSrt } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as { parseMediaProjectSrt(input: string): Array<{ startMs: number; durationMs: number; text: string }>; serializeMediaProjectSrt(tracks: MediaProjectTrack[]): string }
  assert.deepEqual(parseMediaProjectSrt('1\n00:00:01,250 --> 00:00:03.500\n第一行\n第二行'), [{ startMs: 1_250, durationMs: 2_250, text: '第一行\n第二行' }])
  const subtitleTracks = [{ id: 'subtitle-1', kind: 'subtitle', name: '字幕', clips: [{ id: 'caption-1', kind: 'text', text: '你好', startMs: 1_250, durationMs: 2_250, style: {} as never }] }] as MediaProjectTrack[]
  assert.equal(serializeMediaProjectSrt(subtitleTracks), '1\n00:00:01,250 --> 00:00:03,500\n你好')
})

test('the preview stage keeps the project aspect ratio inside the viewport', () => {
  // 1920x1080 装进 960x600：按短边缩到 960x540，量不到可视区时不设尺寸，舞台照旧铺满。
  assert.deepEqual(fittedMediaProjectStage({ width: 1_920, height: 1_080 }, { width: 960, height: 600 }), { width: 960, height: 540 })
  assert.deepEqual(fittedMediaProjectStage({ width: 1_080, height: 1_920 }, { width: 960, height: 600 }), { width: 337, height: 600 }, '竖屏工程按高度装进可视区')
  assert.deepEqual(fittedMediaProjectStage({ width: 2_000, height: 1_000 }, { width: 700, height: 900 }), { width: 700, height: 350 })
  assert.equal(fittedMediaProjectStage({ width: 1_920, height: 1_080 }, { width: 0, height: 600 }), undefined, '还没量到可视区')
  assert.equal(fittedMediaProjectStage({ width: 0, height: 0 }, { width: 960, height: 600 }), undefined, '工程还没有尺寸')
})

test('media project player selects all visible clips at the shared playhead', () => {
  assert.deepEqual(activeProjectClips(tracks(), 2_500).map(item => item.clip.id), ['clip-1', 'clip-2', 'clip-3'])
  assert.deepEqual(activeProjectClips(tracks(), 5_500).map(item => item.clip.id), ['clip-2'])
  const hidden = tracks()
  hidden[1] = { ...hidden[1]!, hidden: true }
  assert.deepEqual(activeProjectClips(hidden, 2_500).map(item => item.clip.id), ['clip-1', 'clip-3'])
})

test('media clips split at the playhead while preserving source offsets', () => {
  const split = splitMediaProjectClip(tracks(), 'video-1', 'clip-1', 2_500, () => 'clip-split')
  const clips = split[0]!.clips
  assert.deepEqual(clips.map(clip => [clip.id, clip.startMs, clip.durationMs]), [['clip-1', 1_000, 1_500], ['clip-split', 2_500, 2_500]])
  assert.equal(clips[0]?.kind === 'video' && clips[0].sourceEndMs, 1_600)
  assert.equal(clips[1]?.kind === 'video' && clips[1].sourceStartMs, 1_600)
  assert.equal(splitMediaProjectClip(tracks(), 'video-1', 'clip-1', 1_000, () => 'unused')[0]!.clips.length, 1)
})

for (const projectKind of ['video', 'audio'] as const) test(`media project node plays active ${projectKind} clips and renders its preview`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let played = 0
  window.HTMLMediaElement.prototype.play = async function () { played += 1 }
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const projectTracks = tracks().filter(track => projectKind === 'video' || track.kind === 'audio').map(track => ({ ...track, clips: track.clips.map(clip => ({ ...clip, startMs: 0 })) }))
  await React.act(async () => {
    root.render(React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'project-1', type: 'media-project', projectKind, x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 6_000, tracks: projectTracks } }))
    await Promise.resolve()
  })
  if (projectKind === 'video') assert.match(container.textContent ?? '', /标题/)
  if (projectKind === 'audio') {
    const start = container.querySelector<HTMLButtonElement>('[aria-label="跳至工程开头"]')!
    assert.equal(start.title, '跳至工程开头', '音频播放器保留跳转与悬浮名称')
  } else {
    assert.ok(container.querySelector('.video-playback-controls'), '视频工程复用画布视频悬浮控制')
    assert.ok(container.querySelector('[aria-label="媒体工程播放位置"]'), '进度条保留定位能力')
  }
  const play = container.querySelector<HTMLButtonElement>('[aria-label="播放媒体工程"]')!
  assert.equal(play.getAttribute('aria-label'), '播放媒体工程', '播放按钮保留无障碍名称')
  await React.act(async () => { play.click(); await Promise.resolve() })
  assert.ok(container.querySelector<HTMLButtonElement>('[aria-label="暂停媒体工程"]'), '播放后更新暂停操作名称')
  assert.ok(played >= 1)
  if (projectKind === 'audio') assert.ok(container.querySelector('audio'), '音频片段不受画面转场影响，必须始终挂载并播放')
})

test('media clips trim from either edge without leaving the source range', () => {
  const head = trimMediaProjectClip(tracks(), { trackId: 'video-1', clipId: 'clip-1', edge: 'start', boundaryMs: 2_000 })[0]!.clips[0]!
  assert.deepEqual([head.startMs, head.durationMs], [2_000, 3_000])
  assert.equal(head.kind === 'video' && head.sourceStartMs, 1_100, '掐头时素材入点跟着右移')
  assert.equal(head.kind === 'video' && head.sourceEndMs, 4_100, '出点不动，掐掉的是素材开头')
  const tail = trimMediaProjectClip(tracks(), { trackId: 'video-1', clipId: 'clip-1', edge: 'end', boundaryMs: 6_000, sourceDurationMs: 8_000 })[0]!.clips[0]!
  assert.deepEqual([tail.startMs, tail.durationMs], [1_000, 5_000])
  assert.equal(tail.kind === 'video' && tail.sourceStartMs, 100, '去尾不动入点')
  assert.equal(tail.kind === 'video' && tail.sourceEndMs, 5_100, '去尾把出点推到素材 5.1 秒处')
  // 素材首尾是硬边界：往前最多回到素材开头，往后最多到素材结尾。
  const stretched = trimMediaProjectClip(tracks(), { trackId: 'video-1', clipId: 'clip-1', edge: 'start', boundaryMs: 0 })[0]!.clips[0]!
  assert.deepEqual([stretched.startMs, stretched.durationMs], [900, 4_100])
  assert.equal(stretched.kind === 'video' && stretched.sourceStartMs, 0)
  const capped = trimMediaProjectClip(tracks(), { trackId: 'video-1', clipId: 'clip-1', edge: 'end', boundaryMs: 60_000, sourceDurationMs: 8_000 })[0]!.clips[0]!
  assert.deepEqual([capped.startMs, capped.durationMs], [1_000, 7_900], '拖过素材结尾就停在素材结尾')
  assert.equal(capped.kind === 'video' && capped.sourceEndMs, 8_000)
  // 最短 100ms，两端不能交叉。
  const squashed = trimMediaProjectClip(tracks(), { trackId: 'video-1', clipId: 'clip-1', edge: 'end', boundaryMs: 1_000 })[0]!.clips[0]!
  assert.equal(squashed.durationMs, 100)
  assert.equal(trimMediaProjectClip(tracks(), { trackId: 'video-1', clipId: 'clip-1', edge: 'start', boundaryMs: 9_000 })[0]!.clips[0]!.durationMs, 100)
  // 时长未知时右边界不延长，锁定轨道一动手都不动。
  const untouched = tracks()
  assert.equal(trimMediaProjectClip(untouched, { trackId: 'video-1', clipId: 'clip-1', edge: 'end', boundaryMs: 6_000 }), untouched, '读不到素材时长时拖不长')
  const locked = tracks().map(track => ({ ...track, locked: track.kind === 'video' }))
  assert.equal(trimMediaProjectClip(locked, { trackId: 'video-1', clipId: 'clip-1', edge: 'end', boundaryMs: 3_000 }), locked)
  assert.deepEqual(untouched, tracks(), '裁剪只产出新数组，不改动传入的轨道')
})

test('image and text clips trim freely while keeping their own fields', () => {
  const image: MediaProjectTrack[] = [{ id: 'video-1', kind: 'video', name: '视频', clips: [{ id: 'image-1', kind: 'image', source: 'assets/images/poster.png', title: '海报', startMs: 0, durationMs: 3_000 }] }]
  assert.equal(mediaProjectTrimRange(image[0]!.clips[0]!, 'end').max, Number.POSITIVE_INFINITY, '静帧没有素材内时间，时长自由')
  const still = trimMediaProjectClip(image, { trackId: 'video-1', clipId: 'image-1', edge: 'end', boundaryMs: 30_000 })[0]!.clips[0]!
  assert.equal(still.durationMs, 30_000)
  assert.equal('sourceStartMs' in still, false, '静帧不写素材入点')
  const text = tracks()[2]!.clips[0]!
  assert.equal(mediaProjectTrimRange(text, 'end').max, Number.POSITIVE_INFINITY)
  const subtitle = trimMediaProjectClip(tracks(), { trackId: 'subtitle-1', clipId: 'clip-3', edge: 'start', boundaryMs: 2_400 })[2]!.clips[0]!
  assert.deepEqual([subtitle.startMs, subtitle.durationMs], [2_400, 1_100])
})

test('the waveform slices peaks by the clip source window', () => {
  const peaks = Array.from({ length: 100 }, (_, index) => (index + 1) / 100)
  // 10 秒素材里取第 2–4 秒：切片正好落在 20–40 号桶上，再重采到 4 条。
  assert.deepEqual(audioPeaksInRange(peaks, 10_000, 2_000, 2_000, 4), [0.21, 0.26, 0.31, 0.36])
  assert.deepEqual(audioPeaksInRange(peaks, 10_000, 0, 10_000, 5), [0.01, 0.21, 0.41, 0.61, 0.81], '未裁剪的片段看整段波形')
  assert.deepEqual(audioPeaksInRange(peaks, 10_000, 9_000, 5_000, 2), [0.91, 0.96], '区间超出素材右端就夹在素材结尾')
  assert.deepEqual(audioPeaksInRange(peaks, 10_000, 1_000, 10, 3), [0.11, 0.11, 0.11], '区间不足一格也要保住波形，不能空掉')
  assert.deepEqual(audioPeaksInRange(peaks, 0, 0, 1_000, 4), [])
  assert.deepEqual(audioPeaksInRange([], 10_000, 0, 1_000, 4), [])
})

test('timeline audio clips hand the waveform their own trimmed source window', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  window.HTMLMediaElement.prototype.load = function () {}
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const lane = container.querySelector<HTMLElement>('[data-kind="audio"] .media-project-track-lane')!
  // 时间轴包含 10 秒尾部空白，总长 20 秒对应 2000px，即 1px = 10ms。
  lane.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 2000, top: 0, bottom: 68, width: 2000, height: 68, toJSON() {} })
  const handle = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  const pointer = async (element: HTMLElement, type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  })
  const window_ = () => { const props = waveformWindows.at(-1); return props && { sourceStartMs: props.sourceStartMs, durationMs: props.durationMs } }
  await React.act(async () => (container.querySelector('[aria-label="选择片段 音频"]') as HTMLButtonElement).click())
  // 波形是懒挂载的：露出来之后才会拿到片段区间。
  await dom.reveal()
  assert.deepEqual(window_(), { sourceStartMs: 0, durationMs: 6_000 }, '未裁剪的音频片段看整段素材')
  const end = handle('调整 音频 的结束时间')
  await pointer(end, 'pointerdown', 600)
  await pointer(end, 'pointermove', 500)
  await pointer(end, 'pointerup', 500)
  assert.deepEqual(window_(), { sourceStartMs: 0, durationMs: 5_000 }, '去尾后波形只画到新的尾点')
  const start = handle('调整 音频 的开始时间')
  await pointer(start, 'pointerdown', 0)
  await pointer(start, 'pointermove', 150)
  await pointer(start, 'pointerup', 150)
  assert.deepEqual(window_(), { sourceStartMs: 1_500, durationMs: 3_500 }, '掉头后波形从新的素材入点开始，跟听到的一致')
})

test('trim handles sit inside the lane with a horizontal resize cursor', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.media-project-trim-handle\s*\{[^}]*position:absolute[^}]*cursor:ew-resize/)
  assert.match(css, /\.media-project-trim-handle\.is-end\s*\{[^}]*transform:translateX\(-100%\)/)
})

test('dragging a selected clip edge trims it and leaves a single undo step', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  window.HTMLMediaElement.prototype.load = function () {}
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  // 探针用的媒体元素在函数内部创建，只能在 createElement 这层截住它，再补一次元数据。
  const probes: HTMLMediaElement[] = []
  const createElement = document.createElement.bind(document)
  document.createElement = ((name: string) => { const element = createElement(name); if (name === 'video' || name === 'audio') probes.push(element as HTMLMediaElement); return element }) as typeof document.createElement
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks() }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const handle = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  const value = (label: string) => Number(handle(label).getAttribute('aria-valuenow'))
  const clipWidth = () => container.querySelector<HTMLElement>('[data-kind="video"] .media-project-clip')!.style.width
  const lane = container.querySelector<HTMLElement>('[data-kind="video"] .media-project-track-lane')!
  // 时间轴包含 10 秒尾部空白，总长 20 秒对应 2000px，即 1px = 10ms，方便直接读毫秒。
  lane.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 2000, top: 0, bottom: 68, width: 2000, height: 68, toJSON() {} })
  const pointer = async (element: HTMLElement, type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  })
  assert.equal(container.querySelector('.media-project-trim-handle'), null, '未选中的片段没有手柄')
  await React.act(async () => button('选择片段 视频').click())
  assert.equal(container.querySelectorAll('.media-project-trim-handle').length, 2)
  assert.equal(value('调整 视频 的开始时间'), 1_000)
  assert.equal(value('调整 视频 的结束时间'), 5_000)
  assert.equal(handle('调整 视频 的结束时间').getAttribute('aria-valuemax'), '5000', '素材时长还没读到时右边界就是当前出点')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const probe = probes.at(-1)
  assert.ok(probe, '选中音视频片段后会读一次源文件时长')
  Object.defineProperty(probe, 'duration', { value: 8 })
  await React.act(async () => probe.dispatchEvent(new window.Event('loadedmetadata')))
  assert.equal(handle('调整 视频 的结束时间').getAttribute('aria-valuemax'), '8900', '读到素材时长后最多拖到素材结尾')
  const end = handle('调整 视频 的结束时间')
  await pointer(end, 'pointerdown', 500)
  assert.equal(value('调整 视频 的结束时间'), 5_000, '按住手柄时边界不跳')
  await pointer(end, 'pointermove', 450)
  assert.equal(value('调整 视频 的结束时间'), 4_500, '向左拖 50px 就是裁掉 0.5 秒')
  assert.equal(clipWidth(), '17.5%')
  assert.equal(value('调整 视频 的开始时间'), 1_000, '去尾不动开始时间')
  await pointer(end, 'pointermove', 900)
  assert.equal(value('调整 视频 的结束时间'), 8_900, '向右拖到素材结尾就停下')
  await pointer(end, 'pointerup', 900)
  await pointer(end, 'pointermove', 700)
  assert.equal(value('调整 视频 的结束时间'), 8_900, '松手后不再跟随指针')
  await React.act(async () => button('撤销').click())
  assert.equal(clipWidth(), '20%')
  assert.equal(value('调整 视频 的开始时间'), 1_000)
  assert.equal(button('撤销').disabled, true, '一次拖动只留一条历史')
  const start = handle('调整 视频 的开始时间')
  await pointer(start, 'pointerdown', 100)
  await pointer(start, 'pointermove', 200)
  assert.equal(value('调整 视频 的开始时间'), 2_000, '掐头只移动开始边界')
  assert.equal(clipWidth(), '15%')
  await pointer(start, 'pointermove', -100)
  assert.equal(value('调整 视频 的开始时间'), 900, '最多拉回素材开头')
  await pointer(start, 'pointerup', -100)
  await pointer(start, 'pointermove', 400)
  assert.equal(value('调整 视频 的开始时间'), 900, '松开后停止裁剪')
  // 播放头停在开始边界上时，Shift 微调不能被吸附回原位。
  await React.act(async () => button('撤销').click())
  const fine = handle('调整 视频 的开始时间')
  await React.act(async () => fine.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true })))
  assert.equal(value('调整 视频 的开始时间'), 1_010)
})

const arrangeClips = (): MediaProjectTrack['clips'] => [
  { id: 'a', kind: 'video', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 2_000 },
  { id: 'b', kind: 'video', source: 'assets/videos/b.mp4', startMs: 2_000, durationMs: 4_000 },
  { id: 'c', kind: 'video', source: 'assets/videos/c.mp4', startMs: 6_000, durationMs: 1_000 },
]
const layoutOf = (clips: MediaProjectTrack['clips']) => clips.map(clip => `${clip.id}:${clip.startMs}`)

test('selected clips expose bright edge handles like the timeline reference', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /button\.media-project-clip\.is-selected::before[^{]*\{[^}]*width:5px[^}]*background:var\(--primary-text\)/)
  assert.match(css, /button\.media-project-clip\.is-selected::after[^{]*\{[^}]*right:-1px/)
})

test('dragging a clip freely fills gaps and swaps overlapping clips', () => {
  const timeline = (clips: MediaProjectTrack['clips']) => layoutOf([...clips].sort((left, right) => left.startMs - right.startMs))
  const movedToFront = arrangeMediaProjectClips(arrangeClips(), 'b', 0)
  assert.deepEqual(timeline(movedToFront), ['b:0', 'a:4000', 'c:6000'], '拖到第一段位置发生重叠时交换双方位置')
  assert.deepEqual(layoutOf(movedToFront), ['a:4000', 'b:0', 'c:6000'], '交换时间轴位置不重排素材库使用的片段数组顺序')
  const movedToGap = arrangeMediaProjectClips(arrangeClips(), 'a', 8_000)
  assert.deepEqual(timeline(movedToGap), ['b:2000', 'c:6000', 'a:8000'], '拖到空白区域时落在指针对应的准确时间点')
  assert.deepEqual(timeline(arrangeMediaProjectClips(arrangeClips(), 'c', 3_000)), ['a:0', 'c:2000', 'b:3000'], '拖到第二段上发生重叠时交换位置')
  assert.deepEqual(timeline(arrangeMediaProjectClips(arrangeClips(), 'c', 0)), ['c:0', 'b:1000', 'a:5000'], '换位时按长度差平移中间片段，不覆盖任何片段')
})

test('unequal clip swaps preserve durations, gaps and array order without overlap', () => {
  const clips: MediaProjectTrack['clips'] = [
    { id: 'a', kind: 'image', source: 'a.png', startMs: 500, durationMs: 2_000 },
    { id: 'b', kind: 'image', source: 'b.png', startMs: 3_000, durationMs: 4_000 },
    { id: 'c', kind: 'image', source: 'c.png', startMs: 8_000, durationMs: 1_000 },
  ]
  for (const dragged of clips) for (const target of clips) {
    if (dragged === target) continue
    const moved = arrangeMediaProjectClips(clips, dragged.id, target.startMs)
    const sorted = [...moved].sort((a, b) => a.startMs - b.startMs)
    assert.deepEqual(moved.map(clip => [clip.id, clip.durationMs, clip.kind === 'text' ? clip.text : clip.source]), clips.map(clip => [clip.id, clip.durationMs, clip.kind === 'text' ? clip.text : clip.source]))
    assert.equal(sorted[0]!.startMs, 500)
    assert.equal(sorted.at(-1)!.startMs + sorted.at(-1)!.durationMs, 9_000)
    for (let index = 1; index < sorted.length; index++) assert.ok(sorted[index]!.startMs >= sorted[index - 1]!.startMs + sorted[index - 1]!.durationMs)
  }
  const tracks: MediaProjectTrack[] = [{ id: 'v', kind: 'video', name: '视频', clips }]
  assert.equal(moveMediaProjectClip(tracks, { trackId: 'v', clipId: 'a', startMs: 500 }), tracks, '原位落下不新增历史')
})

for (const [clipId, startMs] of [['b', 0], ['a', 2_000]] as const) test(`裁剪后换位 ${clipId} 保持非负起点并顺延冲突片段`, () => {
  const original: MediaProjectTrack[] = [{ id: 'v', kind: 'video', name: '视频', clips: [
    { id: 'a', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 2_000 },
    { id: 'b', kind: 'image', source: 'assets/images/b.png', startMs: 2_000, durationMs: 1_000 },
    { id: 'c', kind: 'image', source: 'assets/images/c.png', startMs: 3_000, durationMs: 1_000 },
    { id: 'far', kind: 'image', source: 'assets/images/far.png', startMs: 20_000, durationMs: 1_000 },
  ] }, tracks()[1]!]
  const trimmed = trimMediaProjectClip(original, { trackId: 'v', clipId: 'a', edge: 'end', boundaryMs: 6_000 })
  const before = structuredClone(trimmed)
  const moved = moveMediaProjectClip(trimmed, { trackId: 'v', clipId, startMs })
  assert.deepEqual(layoutOf(moved[0]!.clips), ['a:1000', 'b:0', 'c:7000', 'far:20000'])
  assert.deepEqual(moved[0]!.clips.map(({ startMs: _, ...clip }) => clip), trimmed[0]!.clips.map(({ startMs: _, ...clip }) => clip), '素材、完整时长和数组顺序不变')
  assert.deepEqual(trimmed, before, '不修改输入草稿')
  assert.equal(moved[1], trimmed[1], '不移动其他轨道')
})

test('已有嵌套重叠的换位避开前方片段，支持无序数组和同起点片段', () => {
  const clips: MediaProjectTrack['clips'] = [
    { id: 'far', kind: 'image', source: 'far.png', startMs: 20_000, durationMs: 1_000 },
    { id: 'b', kind: 'image', source: 'b.png', startMs: 4_000, durationMs: 2_000 },
    { id: 'mid', kind: 'image', source: 'mid.png', startMs: 3_000, durationMs: 1_000 },
    { id: 'a', kind: 'image', source: 'a.png', startMs: 2_000, durationMs: 6_000 },
    { id: 'prefix', kind: 'image', source: 'prefix.png', startMs: 0, durationMs: 4_000 },
    { id: 'c', kind: 'image', source: 'c.png', startMs: 6_000, durationMs: 1_000 },
  ]
  assert.deepEqual(layoutOf(arrangeMediaProjectClips(clips, 'b', 2_000)), ['far:20000', 'b:4000', 'mid:6000', 'a:7000', 'prefix:0', 'c:13000'])
  const sameStart: MediaProjectTrack['clips'] = [
    { id: 'a', kind: 'image', source: 'a.png', startMs: 0, durationMs: 6_000 },
    { id: 'b', kind: 'image', source: 'b.png', startMs: 0, durationMs: 1_000 },
    { id: 'c', kind: 'image', source: 'c.png', startMs: 2_000, durationMs: 2_000 },
  ]
  assert.deepEqual(layoutOf(arrangeMediaProjectClips(sameStart, 'b', 1_000)), ['a:1000', 'b:0', 'c:7000'])
})

for (const startMs of [0, 1_000]) test(`cross-track drop at ${startMs}ms inserts before occupied clips without overlap`, () => {
  const clip = { id: 'a', kind: 'image' as const, source: 'a.png', startMs: 6_000, durationMs: 3_000 }
  const tracks: MediaProjectTrack[] = [
    { id: 'source', kind: 'video', name: '视频 1', clips: [clip] },
    { id: 'target', kind: 'video', name: '视频 2', clips: [
      { id: 'b', kind: 'image', source: 'b.png', startMs: 0, durationMs: 2_000 },
      { id: 'c', kind: 'image', source: 'c.png', startMs: 2_500, durationMs: 1_000 },
      { id: 'd', kind: 'image', source: 'd.png', startMs: 10_000, durationMs: 1_000 },
    ] },
  ]
  const moved = moveMediaProjectClipToTrack(tracks, { trackId: 'source', targetTrackId: 'target', clipId: 'a', startMs })
  assert.deepEqual(moved[0]!.clips, [])
  assert.deepEqual(layoutOf(moved[1]!.clips), ['b:3000', 'c:5000', 'd:10000', 'a:0'])
  assert.deepEqual(moved[1]!.clips.at(-1), { ...clip, startMs: 0 })
  assert.deepEqual(layoutOf(tracks[1]!.clips), ['b:0', 'c:2500', 'd:10000'], '不修改输入轨道')
  for (const lock of ['source', 'target']) {
    const lockedTracks = tracks.map(track => ({ ...track, locked: track.id === lock }))
    assert.equal(moveMediaProjectClipToTrack(lockedTracks, { trackId: 'source', targetTrackId: 'target', clipId: 'a', startMs }), lockedTracks)
  }
})

test('dragging a clip keeps free positions and locked tracks bounded', () => {
  const spaced: MediaProjectTrack['clips'] = [
    { id: 'a', kind: 'video', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 2_000 },
    { id: 'b', kind: 'video', source: 'assets/videos/b.mp4', startMs: 5_000, durationMs: 2_000 },
  ]
  assert.deepEqual(layoutOf(arrangeMediaProjectClips(spaced, 'b', 3_000)), ['a:0', 'b:3000'], '拖动到空隙时自由落位')
  assert.deepEqual(layoutOf(arrangeMediaProjectClips([spaced[0]!], 'a', 5_000)), ['a:5000'], '轨道里只有一段时也能自由落位')
  const tracks: MediaProjectTrack[] = [{ id: 'video-1', kind: 'video', name: '视频', locked: true, clips: spaced }]
  assert.equal(moveMediaProjectClip(tracks, { trackId: 'video-1', clipId: 'a', startMs: 4_000 }), tracks, '锁定轨道不接受拖动')
  assert.equal(moveMediaProjectClip(tracks.map(track => ({ ...track, locked: false })), { trackId: 'video-1', clipId: 'missing', startMs: 4_000 }).length, 1)
})

test('dragging the timeline playhead updates the black line and readout before release', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = {
    id: 'project-playhead', type: 'media-project' as const, projectKind: 'video' as const, durationMs: 6_000, tracks: [{
      id: 'video-1', kind: 'video' as const, name: '视频', clips: [{ id: 'clip-1', kind: 'video' as const, source: 'assets/videos/one.mp4', title: '第一段', startMs: 0, durationMs: 6_000 }],
    }],
  }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  const lane = container.querySelector<HTMLElement>('.media-project-track-lane')!
  lane.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 2_000, top: 0, bottom: 68, width: 2_000, height: 68, toJSON() {} })
  const playhead = container.querySelector<HTMLElement>('.media-project-playhead')!
  const flag = container.querySelector<HTMLElement>('.media-project-playhead-flag')!
  const ruler = container.querySelector<HTMLElement>('[aria-label="时间轴播放头"]')!
  assert.match(flag.textContent ?? '', /^00:00/, '播放头在起点也显示可拖动手柄')
  const pointer = async (type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    playhead.dispatchEvent(event)
  })
  await pointer('pointerdown', 100)
  assert.equal(playhead.style.left, '5%', '按下就把播放头带到指针位置')
  assert.equal(ruler.getAttribute('aria-valuenow'), '1000')
  await pointer('pointermove', 300)
  assert.equal(playhead.style.left, '15%', '拖动中黑色播放头实时跟随指针')
  assert.match(container.querySelector('.media-project-timeline-duration')!.textContent ?? '', /^00:03\.0/, '拖动中时间读数实时刷新')
  await pointer('pointerup', 300)
  assert.equal(ruler.getAttribute('aria-valuenow'), '3000', '松手后保留最终位置')
})

for (const selector of ['.media-project-playhead', '.media-project-playhead-flag']) {
  for (const endEvent of ['pointerup', 'pointercancel', 'lostpointercapture']) test(`播放中拖动 ${selector} 立即暂停，${endEvent} 后保持用户位置`, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = createRequire(import.meta.url)('react-dom/client')
    window.HTMLMediaElement.prototype.pause = function () {}
    window.HTMLMediaElement.prototype.play = async function () {}
    const frames = new Map<number, FrameRequestCallback>()
    let frameId = 0
    globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId }
    globalThis.cancelAnimationFrame = id => { frames.delete(id) }
    const now = t.mock.method(performance, 'now', () => 10_000)
    const captures = new WeakMap<HTMLElement, number>()
    Object.assign(window.HTMLElement.prototype, {
      setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
      hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
      releasePointerCapture(this: HTMLElement) { captures.delete(this) },
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    t.after(async () => { await React.act(async () => root.unmount()); now.mock.restore(); dom.close() })
    const node = { id: 'project-scrub', projectKind: 'video', width: 640, height: 360, tracks: tracks() }
    await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm() {} })))
    const ruler = container.querySelector<HTMLElement>('[aria-label="时间轴播放头"]')!
    const lane = container.querySelector<HTMLElement>('.media-project-track-lane')!
    const rect = () => ({ x: 0, y: 0, left: 0, right: 2_000, top: 0, bottom: 68, width: 2_000, height: 68, toJSON() {} })
    ruler.getBoundingClientRect = rect
    lane.getBoundingClientRect = rect
    const handle = container.querySelector<HTMLElement>(selector)!
    const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
    const position = () => Number(ruler.getAttribute('aria-valuenow'))
    const advance = async (time: number) => React.act(async () => {
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach(callback => callback(time))
    })
    const pointer = async (type: string, clientX: number, button = 0) => React.act(async () => {
      const event = new window.MouseEvent(type, { clientX, button, bubbles: true, cancelable: true })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      handle.dispatchEvent(event)
    })
    await React.act(async () => button('播放媒体工程').click())
    await advance(10_500)
    assert.equal(position(), 500, '拖动前播放时钟正常推进')
    await pointer('pointerdown', 100, 2)
    assert.ok(button('暂停媒体工程'), '右键不会触发拖动或暂停')
    await pointer('pointerdown', 100)
    assert.ok(button('播放媒体工程'), '按下播放头立即暂停，不等移动或松手')
    assert.equal(position(), 1_000)
    await pointer('pointermove', 300)
    assert.equal(position(), 3_000, '拖动中以用户位置为准')
    await advance(11_000)
    assert.equal(position(), 3_000, '旧播放循环不能覆盖拖动位置')
    await pointer(endEvent, 300)
    await advance(11_500)
    assert.ok(button('播放媒体工程'), '结束拖动后不会自动恢复播放')
    assert.equal(position(), 3_000, '松手、取消或丢失捕获均保留用户位置')
    await React.act(async () => button('播放媒体工程').click())
    await advance(10_100)
    assert.equal(position(), 3_100, '再次播放从用户选定的位置继续')
  })
}

for (const selector of ['.media-project-playhead', '.media-project-playhead-flag']) {
  for (const endEvent of ['pointerup', 'pointercancel', 'lostpointercapture', 'unmount']) test(`拖动 ${selector} 到左右边缘持续滚动，${endEvent} 后停止`, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = createRequire(import.meta.url)('react-dom/client')
    window.HTMLMediaElement.prototype.pause = function () {}
    const frames = new Map<number, FrameRequestCallback>()
    let frameId = 0
    globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId }
    globalThis.cancelAnimationFrame = id => { frames.delete(id) }
    const captures = new WeakMap<HTMLElement, number>()
    Object.assign(window.HTMLElement.prototype, {
      setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
      hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
      releasePointerCapture(this: HTMLElement) { captures.delete(this) },
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    const node = { id: 'project-scroll', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [{ id: 'c', kind: 'image', source: 'one.png', startMs: 0, durationMs: 60_000 }] }] }
    await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm() {} })))
    const viewport = container.querySelector<HTMLElement>('.media-project-tracks')!
    const ruler = container.querySelector<HTMLElement>('[aria-label="时间轴播放头"]')!
    const lane = container.querySelector<HTMLElement>('.media-project-track-lane')!
    const rect = (left: number, width: number) => ({ x: left, y: 0, left, right: left + width, top: 0, bottom: 68, width, height: 68, toJSON() {} })
    viewport.getBoundingClientRect = () => rect(100, 1_000)
    container.querySelector<HTMLElement>('.media-project-ruler-label')!.getBoundingClientRect = () => rect(100, 200)
    Object.defineProperties(viewport, { clientWidth: { value: 1_000 }, scrollWidth: { value: 7_200 } })
    lane.getBoundingClientRect = ruler.getBoundingClientRect = () => rect(300 - viewport.scrollLeft, 7_000)
    viewport.scrollLeft = 1_000
    const handle = container.querySelector<HTMLElement>(selector)!
    const position = () => Number(ruler.getAttribute('aria-valuenow'))
    const advance = async () => React.act(async () => {
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach(callback => callback(performance.now()))
    })
    const pointer = async (type: string, clientX: number) => React.act(async () => {
      const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      handle.dispatchEvent(event)
    })
    await pointer('pointerdown', 600)
    await advance()
    assert.equal(viewport.scrollLeft, 1_000, '视图中间拖动不滚动')
    await pointer('pointermove', 1_150)
    assert.equal(position(), Math.round((1_100 - (300 - viewport.scrollLeft)) * 10), '拖出右侧时播放头留在可见时间轴右边缘')
    await advance()
    const rightScroll = viewport.scrollLeft
    const rightTime = position()
    assert.ok(rightScroll > 1_000, '拖出右侧视图自动右滚')
    await advance()
    assert.ok(viewport.scrollLeft > rightScroll, '指针不移动也持续滚动')
    assert.equal(position() - rightTime, Math.round((viewport.scrollLeft - rightScroll) * 10), '滚动量只换算一次，播放头同步跟随')
    await pointer('pointermove', 320)
    const beforeLeft = viewport.scrollLeft
    const beforeLeftTime = position()
    await advance()
    assert.ok(viewport.scrollLeft < beforeLeft, '左边缘按固定轨道标题右侧判断，不必拖进标题栏')
    assert.equal(beforeLeftTime - position(), Math.round((beforeLeft - viewport.scrollLeft) * 10))
    await pointer('pointermove', 80)
    assert.equal(position(), Math.round(viewport.scrollLeft * 10), '拖进固定标题或视图左侧时播放头留在内容左边缘')
    const outsideLeft = viewport.scrollLeft
    await advance()
    assert.ok(viewport.scrollLeft < outsideLeft, '拖出左侧视图也自动左滚')
    viewport.scrollLeft = 0
    await pointer('pointermove', 80)
    await advance()
    await advance()
    assert.equal(viewport.scrollLeft, 0, '到达起点后不再向左越界')
    assert.equal(position(), 0, '播放位置不小于零')
    assert.equal(frames.size, 0, '起点不能继续滚动时停止动画循环')
    assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, true, '定位与滚动不修改轨道历史')
    await pointer('pointermove', 600)
    const middleScroll = viewport.scrollLeft
    await advance()
    await advance()
    assert.equal(viewport.scrollLeft, middleScroll, '回到中间立即停止自动滚动')
    await pointer('pointermove', 1_150)
    await advance()
    if (endEvent === 'unmount') await React.act(async () => root.unmount())
    else await pointer(endEvent, 1_150)
    const finalScroll = viewport.scrollLeft
    const finalTime = position()
    await advance()
    await advance()
    assert.equal(viewport.scrollLeft, finalScroll, '结束拖动或卸载后停止滚动')
    assert.equal(position(), finalTime, '结束后保持用户选择的位置')
    assert.equal(frames.size, 0, '没有遗留的自动滚动动画帧')
    if (endEvent !== 'unmount') assert.ok(container.querySelector('[aria-label="播放媒体工程"]'), '自动滚动不恢复播放')
  })
}

test('dragging a clip body moves it along the track in a single undo step', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  window.HTMLMediaElement.prototype.load = function () {}
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = {
    id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: [{
      id: 'video-1', kind: 'video', name: '视频', clips: [
        { id: 'clip-1', kind: 'video', source: 'assets/videos/one.mp4', title: '第一段', startMs: 0, durationMs: 2_000 },
        { id: 'clip-2', kind: 'video', source: 'assets/videos/two.mp4', title: '第二段', startMs: 2_000, durationMs: 4_000 },
      ],
    }] as MediaProjectTrack[],
  }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  // 时间轴包含 10 秒尾部空白，总长 20 秒对应 2000px，即 1px = 10ms，方便直接读毫秒。
  container.querySelector<HTMLElement>('[data-kind="video"] .media-project-track-lane')!.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 2000, top: 0, bottom: 68, width: 2000, height: 68, toJSON() {} })
  const segment = (name: string) => container.querySelector<HTMLElement>(`[aria-label="选择片段 ${name}"]`)!
  const layout = () => [...container.querySelectorAll<HTMLElement>('[data-kind="video"] .media-project-clip')].map(clip => `${clip.getAttribute('aria-label')}:${clip.style.left}`)
  const libraryOrder = () => [...container.querySelectorAll<HTMLElement>('.media-project-source-card > strong')].map(item => item.textContent)
  const playhead = () => container.querySelector<HTMLElement>('.media-project-playhead')!.style.left
  const pointer = async (element: HTMLElement, type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  })
  assert.deepEqual(layout(), ['选择片段 第一段:0%', '选择片段 第二段:10%'])
  assert.deepEqual(libraryOrder(), ['第一段', '第二段'], '素材库初始顺序按导入顺序展示')
  // 位移不到阈值当点击：片段不动，也不写历史。
  await pointer(segment('第二段'), 'pointerdown', 200)
  await pointer(segment('第二段'), 'pointermove', 202)
  assert.deepEqual(layout(), ['选择片段 第一段:0%', '选择片段 第二段:10%'], '位移不足阈值不挪片段')
  await pointer(segment('第二段'), 'pointerup', 202)
  assert.equal(container.querySelector('.media-project-clip.is-dragging'), null)
  // 把第二段拖到最前面：拖动中只显示浮层，松手后第二段填入第一段位置。
  const second = segment('第二段')
  await pointer(second, 'pointerdown', 200)
  await pointer(second, 'pointermove', 100)
  assert.ok(second.classList.contains('is-dragging'), '拖动中的片段会浮到最上层')
  await pointer(second, 'pointermove', 0)
  assert.deepEqual(layout(), ['选择片段 第一段:0%', '选择片段 第二段:0%'], '拖动中只移动当前片段，邻居保持原位')
  assert.ok(container.querySelector('.media-project-clip-placeholder'), '拖动中保留原位置占位')
  assert.deepEqual(libraryOrder(), ['第一段', '第二段'], '拖动视频轨道片段不改变素材库顺序')
  await pointer(second, 'pointerup', 0)
  assert.deepEqual(layout(), ['选择片段 第一段:20%', '选择片段 第二段:0%'], '松手后按完整片段时长换位，不让长片段覆盖短片段')
  assert.equal(container.querySelector('.media-project-clip.is-dragging'), null, '松手后不再标记拖动中')
  assert.equal(playhead(), '0%', '松手不把播放头搬到片段开头')
  await pointer(second, 'pointermove', 500)
  assert.deepEqual(layout(), ['选择片段 第一段:20%', '选择片段 第二段:0%'], '松手后不再跟随指针')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.click())
  assert.deepEqual(layout(), ['选择片段 第一段:0%', '选择片段 第二段:10%'], '一次拖动只留一条历史')
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="撤销"]')!.disabled, true)
})

test('先裁剪再换位可以保存完整片段，并逐步撤销和重做', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [
    { id: 'a', kind: 'image', source: 'assets/images/a.png', title: '图片A', startMs: 0, durationMs: 2_000 },
    { id: 'b', kind: 'image', source: 'assets/images/b.png', title: '图片B', startMs: 2_000, durationMs: 1_000 },
  ] }] as MediaProjectTrack[] }
  const saves: Array<{ clips: MediaProjectTrack['clips']; durationMs: number }> = []
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [], onClose() {}, onConfirm(value: MediaProjectTrack[], durationMs: number) {
    assert.ok(value.every(track => track.clips.every(clip => clip.startMs >= 0)), '保存不能收到负起点')
    saves.push({ clips: value[0]!.clips, durationMs })
  } })))
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
  const pointer = async (element: HTMLElement, type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  })
  const save = async () => {
    const count = saves.length
    await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
    assert.equal(saves.length, count + 1, '保存成功调用确认')
    return saves.at(-1)!
  }
  container.querySelector<HTMLElement>('[data-track-id="v"]')!.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 2000, top: 0, bottom: 68, width: 2000, height: 68, toJSON() {} })
  await React.act(async () => button('选择片段 图片A').click())
  const handle = container.querySelector<HTMLElement>('[aria-label="调整 图片A 的结束时间"]')!
  await pointer(handle, 'pointerdown', 200)
  await pointer(handle, 'pointermove', 600)
  await pointer(handle, 'pointerup', 600)
  const trimmed = await save()
  assert.deepEqual(trimmed.clips.map(clip => [clip.id, clip.startMs, clip.durationMs]), [['a', 0, 6_000], ['b', 2_000, 1_000]])
  const second = button('选择片段 图片B')
  await pointer(second, 'pointerdown', 200)
  await pointer(second, 'pointermove', 0)
  await pointer(second, 'pointerup', 0)
  const moved = await save()
  assert.deepEqual(moved.clips.map(clip => [clip.id, clip.startMs, clip.durationMs]), [['a', 1_000, 6_000], ['b', 0, 1_000]])
  assert.equal(moved.durationMs, 7_000)
  await React.act(async () => button('撤销').click())
  assert.deepEqual(await save(), trimmed, '一次撤销只回退换位，保留裁剪')
  await React.act(async () => button('撤销').click())
  assert.deepEqual((await save()).clips, node.tracks[0]!.clips, '第二次撤销回退裁剪')
  assert.equal(button('撤销').disabled, true)
  for (let index = 0; index < 2; index++) await React.act(async () => button('重做').click())
  assert.deepEqual(await save(), moved, '重做恢复完整且可保存的换位结果')
})

test('the editor leaves blank and canvas containers out of the library until they are picked', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project' as const, projectKind: 'video' as const, x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 0, tracks: [] }
  const nodes = [
    { id: 'image-blank', type: 'image' as const, title: '图片容器', source: '.monkeyai/media/generated/blank.png', empty: true, x: 0, y: 0, width: 400, height: 400, zIndex: 1 },
    { id: 'image-filled', type: 'image' as const, title: '海报', source: '.monkeyai/media/generated/poster.png', x: 0, y: 0, width: 400, height: 400, zIndex: 2 },
    { id: 'video-blank', type: 'video' as const, title: '视频容器', empty: true, x: 0, y: 0, width: 400, height: 400, zIndex: 3 },
  ]
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes, onClose() {}, onConfirm() {} })))
  assert.equal(container.querySelector('.media-project-source-card'), null, '打开工程不会把画布素材铺进素材库')
  assert.match(container.querySelector('.media-project-source-list')!.textContent ?? '', /尚未导入媒体/)
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  const dialog = container.querySelector('.media-project-media-dialog')!
  assert.match(dialog.textContent ?? '', /海报/)
  assert.doesNotMatch(dialog.textContent ?? '', /图片容器|视频容器/, '空白容器没有可用画面，弹窗里也不列')
  await React.act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="选择素材 海报"]')!.click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click())
  // 导入只把素材放进素材库：确认后卡片进库，但要再点卡片上的加号才会生成时间轴片段。
  assert.doesNotMatch(container.querySelector('.media-project-tracks')!.textContent ?? '', /海报/, '确认导入不直接落片段')
  assert.match(container.querySelector('.media-project-source-list')!.textContent ?? '', /海报/, '导入的素材出现在素材库里')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="添加 海报 到时间线"]')!.click())
  assert.match(container.querySelector('.media-project-tracks')!.textContent ?? '', /海报/, '点卡片上的加号才落到时间轴')
})

test('图片页可将画布图片导入视频时间线并保存，支持撤销重做', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'p', type: 'media-project', projectKind: 'video', width: 640, height: 360, durationMs: 0, tracks: [] }
  const image = { id: 'image', type: 'image', title: '画布海报', source: 'assets/images/poster.png', width: 640, height: 360 }
  const blank = { ...image, id: 'blank', title: '空白图片', empty: true }
  let saved: MediaProjectTrack[] = [], duration = 0
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: 'd', node, nodes: [image, blank], onClose() {}, onConfirm(value: MediaProjectTrack[], ms: number) { saved = value; duration = ms } })))
  const button = (name: string) => container.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!
  await React.act(async () => button('图片').click())
  assert.match(container.querySelector('.media-project-source-empty')!.textContent ?? '', /从画布选择图片/)
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-add-media')!.click())
  assert.equal(container.querySelector('[aria-label="选择素材 空白图片"]'), null)
  await React.act(async () => button('选择素材 画布海报').click())
  await React.act(async () => container.querySelector<HTMLButtonElement>('.media-project-media-confirm')!.click())
  assert.equal(container.querySelectorAll('.media-project-clip').length, 0)
  await React.act(async () => button('添加 画布海报 到时间线').click())
  assert.match(container.querySelector('.media-project-tracks')!.textContent ?? '', /画布海报/)
  await React.act(async () => button('撤销').click())
  assert.doesNotMatch(container.querySelector('.media-project-tracks')!.textContent ?? '', /画布海报/)
  await React.act(async () => button('重做').click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '保存')!.click())
  assert.equal(saved[0]!.kind, 'video')
  const clip = saved[0]!.clips[0] as MediaProjectMediaClip
  assert.deepEqual([clip.kind, clip.source, clip.startMs, clip.durationMs], ['image', image.source, 0, 3000])
  assert.equal(duration, 3000)
})

test('the playback clock wakes frame subscribers every tick and the editor only on discrete seeks', () => {
  const { MediaProjectClock } = loader.load(loader.source('features/design-canvas/media-project-clock.ts')) as {
    MediaProjectClock: new () => { value: number; tick(value: number): void; commit(value: number): void; subscribeFrame(listener: () => void): () => void; subscribeCommit(listener: () => void): () => void }
  }
  const clock = new MediaProjectClock()
  let frames = 0, commits = 0
  clock.subscribeFrame(() => { frames += 1 })
  clock.subscribeCommit(() => { commits += 1 })
  clock.tick(16)
  clock.tick(33)
  clock.tick(33)
  assert.equal(clock.value, 33)
  assert.equal(frames, 2, '播放推进只通知播放头、读数与画面，重复的值不再通知')
  assert.equal(commits, 0, '播放推进不能让编辑器整树重渲染')
  clock.commit(1_000)
  assert.equal(frames, 3)
  assert.equal(commits, 1, '定位要让编辑器跟上')
  clock.commit(1_000)
  assert.equal(commits, 2, '值没变也要重渲染一次：暂停后分割可用性要跟上最新位置')
})

test('a clip boundary keeps both media elements mounted instead of reloading the next clip', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = {
    id: 'project-mount', type: 'media-project' as const, projectKind: 'video' as const, x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 4_000,
    tracks: [{ id: 'video-1', kind: 'video' as const, name: '视频', clips: [
      { id: 'clip-1', kind: 'video' as const, source: 'assets/videos/one.mp4', startMs: 0, durationMs: 2_000 },
      { id: 'clip-2', kind: 'video' as const, source: 'assets/videos/two.mp4', startMs: 2_000, durationMs: 2_000 },
    ] }],
  }
  await React.act(async () => {
    root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} }))
    await Promise.resolve()
  })
  const mounted = [...container.querySelectorAll('.media-project-player-stage video')]
  assert.equal(mounted.length, 2, '播放头附近的片段提前挂载：切点不必重新取地址、重新填缓冲')
  const hidden = (index: number) => [...container.querySelectorAll<HTMLElement>('.media-project-player-layer-wrap')][index]!.style.visibility
  assert.equal(hidden(1), 'hidden', '预加载的片段留在 DOM 里缓冲，但不参与画面')
  const ruler = container.querySelector('[aria-label="时间轴播放头"]')!
  await React.act(async () => {
    for (let step = 0; step < 25; step += 1) ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
  const after = [...container.querySelectorAll('.media-project-player-stage video')]
  assert.equal(after.length, 2, '播放头离开的片段仍在窗口里，不会在切点被拆掉')
  assert.equal(after[0], mounted[0], '切点不能重建媒体元素')
  assert.equal(after[1], mounted[1], '下一个片段在播放头进入前就已经挂载')
  assert.equal(hidden(1), '', '第二个片段接上画面')
  assert.equal(hidden(0), 'hidden', '上一个片段转为离屏保留')
})

test('workspace media links are requested once per session and path', async () => {
  let requests = 0
  const linkLoader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@/services/acp': { connect: async () => ({ request: async () => { requests += 1; return { url: 'https://media.example/cached.mp4' } } }) } })
  const { workspaceMediaLink } = linkLoader.load(linkLoader.source('features/design-canvas/MediaProjectVisuals.tsx')) as { workspaceMediaLink(sessionId: string, path: string): Promise<string | undefined> }
  const both = await Promise.all([workspaceMediaLink('session-cache', 'assets/videos/cached.mp4'), workspaceMediaLink('session-cache', 'assets/videos/cached.mp4')])
  assert.deepEqual(both, ['https://media.example/cached.mp4', 'https://media.example/cached.mp4'])
  assert.equal(requests, 1, '同一会话同一路径并发取地址只走一次 IPC')
  await workspaceMediaLink('session-cache', 'assets/videos/cached.mp4')
  assert.equal(requests, 1, '片段反复挂载复用缓存地址')
  await workspaceMediaLink('session-cache', 'assets/videos/other.mp4')
  assert.equal(requests, 2, '换路径才重新取地址')
  await workspaceMediaLink('session-other', 'assets/videos/cached.mp4')
  assert.equal(requests, 3, '换会话不共用地址')
})
