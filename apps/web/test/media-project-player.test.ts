/**
 * [INPUT]: 依赖真实工程组件、桌面语言资源与隔离 DOM。
 * [OUTPUT]: 验证工程播放、音量、分辨率、全屏与画布悬浮预览。
 * [POS]: 桌面媒体工程交互回归，由宿主替身提供素材与保存结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const source = fileURLToPath(new URL('../src/features/design-canvas/MediaProjectTools.tsx', import.meta.url))

// 下拉必须在 jsdom 全局装好之后再首次 require：@base-ui 在模块初始化时取 document，早了就再也打不开浮层。
const editor = () => createSourceLoader({
  '@hugeicons/react': { HugeiconsIcon: () => null },
  '@hugeicons/core-free-icons': {},
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
  './AudioNodeContent': { AudioClipWaveform: () => null },
  '@/services/design': { designCall: async () => ({ source: 'assets/images/imported.png' }) },
}).load(source) as {
  MediaProjectEditor(props: Record<string, unknown>): React.ReactNode
  MediaProjectNodeContent(props: Record<string, unknown>): React.ReactNode
}

const tracks = (): MediaProjectTrack[] => [
  { id: 'video-1', kind: 'video', name: '视频', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/one.mp4', startMs: 1_000, durationMs: 4_000, sourceStartMs: 100, sourceEndMs: 4_100 }] },
  { id: 'audio-1', kind: 'audio', name: '音频', clips: [{ id: 'clip-2', kind: 'audio', source: 'assets/audio/music.wav', startMs: 0, durationMs: 6_000, volume: .8 }] },
]

/** React 受控输入必须走原生 setter，直接赋值 element.value 不会触发 onChange。 */
const typeInto = async (element: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(element, value); element.dispatchEvent(new window.Event('input', { bubbles: true })) })
}

for (const compact of [true, false]) test(`imported subtitles render in the ${compact ? 'canvas player' : 'project editor'} with source-time visibility`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const drawn: string[] = []
  const context = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {}, measureText: (text: string) => ({ width: text.length * 8 }), fillText(text: string) { drawn.push(text) } }
  window.HTMLCanvasElement.prototype.getContext = (() => context) as never
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const { MediaProjectEditor, MediaProjectNodeContent } = editor()
  const node = { id: 'project-subtitle', type: 'media-project', projectKind: 'video', width: 1080, height: 1920, durationMs: 2_000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [{ id: 'c', kind: 'video', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 2_000, sourceStartMs: 1_000, sourceEndMs: 3_000, subtitles: [{ id: 's', text: '周一的我', x: .5, y: .12, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', backgroundColor: '#000000', startMs: 500, endMs: 1_500 }] }] }] }
  await React.act(async () => root.render(React.createElement(compact ? MediaProjectNodeContent : MediaProjectEditor, { sessionId: 's', designPath: 'design', node, nodes: [], onClose() {}, onConfirm() {} })))
  const overlay = container.querySelector<HTMLCanvasElement>('canvas[aria-label="视频字幕"]')
  assert.ok(overlay, '两种工程预览都必须挂载字幕层')
  assert.ok(overlay.closest('.media-project-media-window'), '字幕跟随素材窗口裁剪和片段变换')
  assert.equal(overlay.style.pointerEvents, 'none')
  assert.ok(drawn.includes('周一的我'), '起始位置对应原视频 1000ms，字幕应该可见')
  drawn.length = 0
  const rail = container.querySelector<HTMLInputElement>('[aria-label="媒体工程播放位置"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(rail, '1000'); rail.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(drawn.includes('周一的我'), false, '原片 2000ms 已超过字幕结束时间')
})

test('the playback bar splits the rail from the transport bar and keeps the readout in sync', async t => {
  const locale = await initTestI18n('zh-CN', 'ar', 'fr-FR')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const { MediaProjectEditor } = editor()
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', width: 1_440, height: 900, durationMs: 6_000, tracks: tracks() }
  const saved: Array<{ durationMs: number; size: { width: number; height: number } }> = []
  let dirty = false
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, {
    sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {},
    onDirtyChange: (value: boolean) => { dirty = value },
    onConfirm: (_tracks: MediaProjectTrack[], durationMs: number, size: { width: number; height: number }) => { saved.push({ durationMs, size }) },
  })))
  await React.act(async () => container.querySelector('.media-project-player')!.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
  assert.ok(container.querySelector('[aria-label="播放媒体工程"]'), '工作台不启用悬浮自动播放')
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const option = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="option"],[role="menuitemradio"]')].find(item => item.textContent?.trim() === text)!
  const choose = async (trigger: HTMLButtonElement, text: string, side?: string) => {
    await React.act(async () => trigger.click())
    const item = option(text)
    if (side) assert.equal(item.closest('[data-slot="select-content"]')!.getAttribute('data-side'), side, '缩放菜单向上展开，不遮挡时间轴')
    // 浮层选项按「按下再点」走一遍：Base UI 用 mousedown/pointerdown 判定这次选择不是误触。
    await React.act(async () => { item.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); item.click() })
  }
  // 进度条独占一行铺满，读数、播放键与画面设置都在下一行。
  const rail = container.querySelector<HTMLInputElement>('.media-project-player-progress [aria-label="媒体工程播放位置"]')!
  assert.ok(rail, '进度条独占一行')
  assert.equal(rail.closest('.media-project-player-bar'), null)
  const bar = container.querySelector('.media-project-player-bar')!
  assert.equal(bar.querySelector('.media-project-player-time')!.textContent, '00:00.0 / 00:06.0')
  assert.deepEqual([...bar.querySelectorAll('.media-project-player-transport button')].map(item => item.getAttribute('aria-label')), ['跳至工程开头', '播放媒体工程', '跳至工程结尾'])
  assert.deepEqual([...bar.querySelectorAll('.media-project-player-transport svg')].map(item => item.getAttribute('width')), ['20', '24', '20'])
  assert.ok(bar.querySelector('.media-project-player-transport .media-project-player-play'), '播放键单独加类，才能带主色底而不被控制条的透明按钮规则盖掉')
  for (const label of ['静音预览', '工程分辨率', '预览缩放', '全屏预览']) assert.ok(container.querySelector(`.media-project-player-extras [aria-label="${label}"]`), `右侧应有「${label}」`)
  assert.deepEqual([...bar.querySelectorAll('.media-project-player-extras button svg')].map(item => item.getAttribute('width')), ['20', '24'])
  assert.ok(container.querySelector('.media-project-player-extras [aria-label="预览音量"]'), '音量条跟着静音按钮一起出现在右侧')
  assert.equal(container.querySelector('[aria-label="全屏预览"]')!.closest('.media-project-actions'), null, '全屏从时间轴工具栏挪到了播放条')
  assert.equal(button('适应窗口').disabled, true, '时间轴缩放到 100% 时「适应」置灰')
  await React.act(async () => button('工程分辨率').click())
  const ratioMenu = document.querySelector<HTMLElement>('.media-project-ratio-menu')!
  assert.ok(ratioMenu, '工程分辨率使用独立比例菜单')
  assert.equal(ratioMenu.querySelectorAll('[data-slot="dropdown-menu-separator"]').length, 2, '比例菜单按参考图分组')
  const beforeSwitch = container.querySelector<HTMLInputElement>('.media-project-player-progress input')!
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(document.querySelector('.media-project-ratio-menu'), ratioMenu)
  assert.ok(ratioMenu.textContent?.includes('استعادة أبعاد المشروع الأصلية'))
  assert.equal(button('موضع تشغيل المشروع'), beforeSwitch)
  assert.equal(beforeSwitch.dir, 'ltr')
  await React.act(async () => { await locale.changeLanguage('fr-FR') })
  assert.ok(ratioMenu.textContent?.includes('Écran de 5,8 pouces'))
  assert.match(beforeSwitch.getAttribute('aria-valuetext')!, /^\d+:\d{2},\d$/)
  assert.equal(dirty, false)
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  assert.deepEqual([...ratioMenu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map(item => item.textContent?.trim()), ['16:9', '4:3', '2.35:1', '2:1', '1.85:1', '9:16', '3:4', '5.8 英寸', '1:1', '1:2'])
  await React.act(async () => button('工程分辨率').click())
  // 读数与播放键共用同一个时钟：跳结尾后进度条与读数一起到头。
  await React.act(async () => button('跳至工程结尾').click())
  assert.equal(rail.value, '6000')
  assert.equal(container.querySelector('.media-project-player-time')!.textContent, '00:06.0 / 00:06.0')
  // 分辨率读数就是容器尺寸，改了就进草稿并随保存落盘。
  assert.match(button('工程分辨率').textContent!, /1440:900/)
  await choose(button('工程分辨率'), '9:16')
  assert.match(button('工程分辨率').textContent!, /1080:1920/)
  assert.equal(dirty, true, '改分辨率跟改片段一样算未保存')
  const saveButton = [...container.querySelectorAll('button')].find(item => item.textContent === '保存')!
  assert.ok(saveButton, '保存入口只显示「保存」')
  assert.equal(saveButton.querySelector('svg path')!.getAttribute('d'), 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2ZM7 3v6h10V3M7 21v-8h10v8', '使用保存图标，不使用对勾')
  await React.act(async () => saveButton.click())
  assert.deepEqual(saved, [{ durationMs: 6_000, size: { width: 1_080, height: 1_920 } }])
  assert.equal(dirty, false, '保存后不再算未保存')
  // 缩放只看画面：舞台整体缩放，可视区负责裁掉溢出。
  await choose(button('预览缩放'), '200%', 'top')
  assert.equal(container.querySelector<HTMLElement>('.media-project-player-stage')!.style.transform, 'scale(2)')
  // 静音与音量只影响这次预览：片段自身的音量不动，导出照旧。
  await React.act(async () => button('静音预览').click())
  assert.ok(container.querySelector('[aria-label="取消静音预览"]'), '再点一次才能取消静音')
  assert.equal(container.querySelector('audio')!.muted, true)
  await React.act(async () => button('取消静音预览').click())
  await typeInto(container.querySelector<HTMLInputElement>('[aria-label="预览音量"]')!, '0.5')
  assert.equal(container.querySelector('audio')!.volume, .4, '预览音量乘上片段音量 0.8')
  assert.equal(container.querySelector('audio')!.muted, false)
})

async function hoverPlayer(t: TestContext, projectKind = 'video', empty = false) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let now = 0, nextFrame = 0
  const frames = new Map<number, FrameRequestCallback>()
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame })
  t.mock.method(globalThis, 'cancelAnimationFrame', (id: number) => { frames.delete(id) })
  const mediaState = new WeakMap<HTMLMediaElement, boolean>()
  Object.defineProperty(window.HTMLMediaElement.prototype, 'paused', { configurable: true, get() { return !mediaState.get(this) } })
  window.HTMLMediaElement.prototype.play = function () { mediaState.set(this, true); return Promise.resolve() }
  window.HTMLMediaElement.prototype.pause = function () { mediaState.set(this, false) }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const { MediaProjectNodeContent } = editor()
  const projectTracks = tracks()
  projectTracks[0]!.clips[0]!.startMs = 0
  const node = { id: 'project-hover', type: 'media-project', projectKind, width: 640, height: 360, tracks: empty ? [] : projectKind === 'audio' ? [projectTracks[1]!] : projectTracks }
  await React.act(async () => root.render(React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: '.monkeyai/design/s', node })))
  const player = container.querySelector<HTMLElement>('.media-project-player')!
  const pointer = (type: string, relatedTarget: EventTarget | null = null, target: Element = player, pointerType = 'mouse') => React.act(async () => {
    const event = new window.MouseEvent(type, { bubbles: true, relatedTarget })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    target.dispatchEvent(event)
  })
  const tick = (milliseconds: number) => React.act(async () => {
    now += milliseconds
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(now))
  })
  const toggle = () => React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="播放媒体工程"], [aria-label="暂停媒体工程"]')!.click())
  const playing = () => Boolean(container.querySelector('[aria-label="暂停媒体工程"]'))
  const slider = () => container.querySelector<HTMLInputElement>('[aria-label="媒体工程播放位置"]')!
  return { container, player, pointer, tick, toggle, playing, slider, frames }
}

test('canvas video projects preview silently on hover, loop, and pause in place on leave', async t => {
  const f = await hoverPlayer(t)
  const video = f.container.querySelector('video')!
  const audio = f.container.querySelector('audio')!
  assert.equal(f.playing(), false)
  await f.pointer('pointerover')
  assert.equal(f.playing(), true)
  assert.equal(video.paused, false)
  assert.equal(video.muted, true)
  assert.equal(audio.paused, false)
  assert.equal(audio.muted, true, '背景音轨也必须静音')
  await f.tick(1_000)
  assert.equal(f.slider().value, '1000')
  await f.pointer('pointerout', f.slider(), video)
  await f.pointer('pointerover', video, f.slider())
  assert.equal(f.playing(), true, '从画面移到控制条仍在同一容器内')
  await f.tick(5_500)
  assert.equal(f.slider().value, '500', '工程结尾自动循环，保留溢出的播放时间')
  assert.equal(f.playing(), true)
  await f.pointer('pointerout', document.body)
  assert.equal(f.playing(), false)
  assert.equal(video.paused, true)
  assert.equal(audio.paused, true)
  assert.equal(f.frames.size, 0)
  await f.tick(500)
  assert.equal(f.slider().value, '500', '离开后播放头停在当前位置')
  await f.pointer('pointerover')
  await f.tick(500)
  assert.equal(f.slider().value, '1000', '重新悬浮从暂停位置继续')
})

test('canvas video projects use the video overlay instead of a layout-consuming footer', async t => {
  const f = await hoverPlayer(t)
  const controls = f.container.querySelector<HTMLElement>('.video-playback-controls')!
  assert.ok(controls)
  assert.equal(controls.hidden, true)
  assert.equal(f.container.querySelector('.media-project-player-controls'), null)
  assert.equal(f.player.tabIndex, 0, '键盘可先聚焦画面再进入播放控件')
  await f.pointer('pointerover')
  assert.equal(controls.hidden, false)
  assert.ok(controls.querySelector('[aria-label="全屏播放"]'))
  assert.ok(f.slider().classList.contains('video-playback-progress'))
  assert.equal(controls.querySelector('.video-playback-time')!.textContent, '00:00 / 00:06')
  await React.act(async () => controls.querySelector<HTMLButtonElement>('[aria-label="开启声音"]')!.click())
  assert.equal(f.playing(), true)
  assert.equal(f.container.querySelector('video')!.muted, false)
  await f.pointer('pointerout', document.body)
  assert.equal(controls.hidden, true)
  assert.equal(f.playing(), true, '开启声音会接管悬浮预览，移开后继续播放')
})

test('manual project playback is audible and survives pointer leave, but manual pause wins over hover', async t => {
  const f = await hoverPlayer(t)
  await f.pointer('pointerover')
  await f.toggle()
  assert.equal(f.playing(), false)
  await f.pointer('pointermove')
  assert.equal(f.playing(), false, '暂停后不因鼠标移动抢回播放')
  await f.toggle()
  assert.equal(f.playing(), true)
  assert.equal(f.container.querySelector('video')!.muted, false)
  assert.equal(f.container.querySelector('audio')!.muted, false)
  await f.pointer('pointerout', document.body)
  assert.equal(f.playing(), true, '用户主动播放不因鼠标离开而暂停')
  await f.pointer('pointerover')
  assert.equal(f.container.querySelector('video')!.muted, false, '重新悬浮不把主动播放切成静音')
  await f.tick(6_100)
  assert.equal(f.playing(), false, '主动播放不循环')
  assert.equal(f.slider().value, '0')
})

for (const kind of ['video', 'audio'] as const) test(`seeking during manual ${kind} project playback continues from the new position`, async t => {
  const f = await hoverPlayer(t, kind)
  await f.toggle()
  await f.tick(1_000)
  await typeInto(f.slider(), '4000')
  await f.tick(100)
  assert.equal(f.slider().value, '4100', '播放推进不能把拖动后的进度拉回旧位置')
  assert.equal(f.playing(), true)
  await typeInto(f.slider(), '500')
  await f.tick(100)
  assert.equal(f.slider().value, '600', '向前回拖也从新位置继续播放')
})

test('seeking stops project hover preview until the next pointer entry', async t => {
  const f = await hoverPlayer(t)
  await f.pointer('pointerover')
  await typeInto(f.slider(), '2500')
  assert.equal(f.playing(), false)
  await f.pointer('pointermove')
  assert.equal(f.playing(), false)
  await f.pointer('pointerout', document.body)
  await f.pointer('pointerover')
  await f.tick(500)
  assert.equal(f.slider().value, '3000')
})

test('empty video projects do not start hover playback', async t => {
  const f = await hoverPlayer(t, 'video', true)
  await f.pointer('pointerover')
  assert.equal(f.playing(), false)
  assert.equal(f.frames.size, 0)
})

test('touch entry does not autoplay video projects', async t => {
  const f = await hoverPlayer(t)
  await f.pointer('pointerover', null, f.player, 'touch')
  assert.equal(f.playing(), false)
  assert.equal(f.frames.size, 0)
})

test('canvas audio projects remain manual-only', async t => {
  const f = await hoverPlayer(t, 'audio')
  await f.pointer('pointerover')
  assert.equal(f.playing(), false)
  await f.toggle()
  await f.pointer('pointerout', document.body)
  assert.equal(f.playing(), true)
  assert.equal(f.container.querySelector('audio')!.muted, false)
})

test('an audio project keeps the transport but drops the picture-only settings', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const { MediaProjectEditor } = editor()
  const node = { id: 'project-1', type: 'media-project', projectKind: 'audio', width: 560, height: 180, durationMs: 6_000, tracks: [tracks()[1]!] }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} })))
  assert.ok(container.querySelector('[aria-label="媒体工程播放位置"]'), '音频工程照旧能播放')
  assert.ok(container.querySelector('[aria-label="静音预览"]'), '音量与全屏跟画面无关，仍然保留')
  assert.ok(container.querySelector('[aria-label="全屏预览"]'))
  assert.equal(container.querySelector('[aria-label="工程分辨率"]'), null, '音频工程没有画面尺寸，不给分辨率入口')
})
