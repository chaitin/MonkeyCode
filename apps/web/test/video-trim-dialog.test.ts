/**
 * [INPUT]: 使用真实桌面词表、可控媒体事件和指针输入。
 * [OUTPUT]: 验证剪辑弹窗的播放、键盘与指针定位、语言切换及确认行为。
 * [POS]: 桌面视频时间轴的交互回归。测试读取显示值与实际提交的毫秒数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { VideoCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

test('video dialogs stay within the canvas grid and portalled audio dialogs stay within the host viewport', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const audio = css.match(/\.audio-trim-dialog\[data-slot='dialog-content'\] \{([^}]+)\}/)![1]!
  assert.match(audio, /width:min\(720px,calc\(100vw - 32px\)\)/)
  assert.match(audio, /max-height:calc\(100svh - var\(--titlebar-height\) - 32px\)/)
  assert.match(audio, /overflow:auto/)
  for (const kind of ['video']) {
    const backdrop = css.match(new RegExp(`\\.${kind}-trim-backdrop \\{([^}]+)\\}`))![1]!
    assert.match(backdrop, /grid-template-rows:minmax\(0,1fr\)/)
    assert.match(backdrop, /grid-template-columns:minmax\(0,1fr\)/)
    const rules = [...css.matchAll(new RegExp(`\\.${kind}-trim-dialog \\{([^}]+)\\}`, 'g'))]
    for (const rule of rules) assert.doesNotMatch(rule[1]!, /100v[wh]/)
    assert.match(rules[0]![1]!, /max-height:100%/)
    assert.match(rules[0]![1]!, /overflow:auto/)
  }
})

async function setup(t: TestContext, patch: Partial<VideoCanvasNode> = {}, actualDuration = 6) {
  const i18n = await initTestI18n('zh-CN', 'ar', 'fr-FR')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/trim.mp4' }) }) },
    './VideoColorTools': {}, './VideoSubtitleTools': {}, '@/shared/ui/VideoPlaybackControls': {},
    '@hugeicons/react': {}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': {}, '@monkeyai/ui/components/select': {},
  })
  const { VideoTrimDialog } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node: VideoCanvasNode = { id: 'trim', type: 'video', source: 'video.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 6000, ...patch }
  const host = document.createElement('div')
  const opener = document.createElement('button')
  document.body.append(opener, host)
  opener.focus()
  const root = createRoot(host)
  let confirmed: number[] | undefined, closed = 0
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoTrimDialog, {
    sessionId: 's', designPath: '.monkeyai/design/s', node,
    onClose: () => { closed++ }, onConfirm: (start: number, end: number) => { confirmed = [start, end] },
  })))
  const video = host.querySelector('video')!
  let paused = true, rejectPlay = false
  Object.defineProperties(video, {
    duration: { get: () => actualDuration }, paused: { get: () => paused },
    pause: { value: () => { paused = true; video.dispatchEvent(new window.Event('pause')) } },
    play: { value: () => {
      if (rejectPlay) return Promise.reject(new Error('play failed'))
      paused = false; video.dispatchEvent(new window.Event('play')); return Promise.resolve()
    } },
  })
  const captures = new WeakMap<HTMLElement, number>()
  Object.assign(window.HTMLElement.prototype, {
    setPointerCapture(this: HTMLElement, id: number) { captures.set(this, id) },
    hasPointerCapture(this: HTMLElement, id: number) { return captures.get(this) === id },
    releasePointerCapture(this: HTMLElement) { captures.delete(this) },
  })
  const timeline = host.querySelector<HTMLElement>('.video-trim-timeline')!
  timeline.getBoundingClientRect = () => ({ x: 100, y: 0, left: 100, right: 700, top: 0, bottom: 102, width: 600, height: 102, toJSON() {} })
  const find = <T extends HTMLElement = HTMLButtonElement>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)!
  const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent === text)!
  const key = async (element: HTMLElement, key: string, shiftKey = false) => React.act(async () => {
    element.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })
  const pointer = async (element: HTMLElement, type: string, clientX: number) => React.act(async () => {
    const event = new window.MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    element.dispatchEvent(event)
  })
  const click = async (element: HTMLButtonElement) => React.act(async () => element.click())
  const metadata = async () => React.act(async () => video.dispatchEvent(new window.Event('loadedmetadata')))
  const edit = async (label: string, value: string) => {
    const input = find<HTMLInputElement>(label)
    await React.act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await key(input, 'Enter')
  }
  const boundary = (edge: '开始' | '结束') => Number(find(edge === '开始' ? '剪辑起点' : '剪辑终点').getAttribute('aria-valuenow'))
  return { host, root, i18n, opener, video, timeline, find, button, key, pointer, click, metadata, edit, boundary,
    confirmed: () => confirmed, closed: () => closed, rejectPlay: () => { rejectPlay = true } }
}

test('trim uses visible wide handles with relative dragging, constrained boundaries and live preview', async t => {
  const f = await setup(t, { trimStartMs: 1000, trimEndMs: 4000 })
  assert.equal(f.button('确认剪辑').disabled, true, '元数据加载前不保存可能过期的范围')
  await f.metadata()
  const start = f.find('剪辑起点'), end = f.find('剪辑终点')
  assert.ok(start.classList.contains('video-trim-handle'))
  assert.ok(end.classList.contains('video-trim-handle'))
  assert.equal(f.host.querySelectorAll('.video-trim-mask').length, 2)
  assert.equal(f.host.querySelectorAll('.video-trim-timeline input[type="range"]').length, 0, '不再依赖透明滑块')

  await f.pointer(end, 'pointerdown', 500)
  assert.equal(f.boundary('结束'), 4000, '抓住边界时不能跳动')
  await f.pointer(end, 'pointermove', 650)
  assert.equal(f.boundary('结束'), 5500)
  assert.equal(f.video.currentTime, 5.5, '延长结束时间后预览新尾帧，而不是被旧范围限制')
  await f.pointer(end, 'pointerup', 650)
  await f.pointer(end, 'pointermove', 700)
  assert.equal(f.boundary('结束'), 5500, '释放指针后停止裁剪')

  await f.pointer(start, 'pointerdown', 200)
  await f.pointer(start, 'pointermove', 0)
  assert.equal(f.boundary('开始'), 0)
  await f.pointer(start, 'pointermove', 900)
  assert.equal(f.boundary('开始'), 5400, '两端不能交叉，至少保留 100ms')
  await f.pointer(start, 'pointercancel', 900)
  await f.pointer(start, 'pointermove', 300)
  assert.equal(f.boundary('开始'), 5400)
  await f.key(start, 'ArrowLeft', true)
  assert.equal(f.boundary('开始'), 5390, 'Shift 方向键以 10ms 精调')
  await f.key(start, 'Home')
  assert.equal(f.boundary('开始'), 0)
  await f.click(f.button('确认剪辑'))
  assert.deepEqual(f.confirmed(), [0, 5500])

  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.video-trim-handle \{[^}]*width:28px/)
  assert.match(css, /\.video-trim-handle::before \{[^}]*background:#18181b/)
  assert.match(css, /\.video-clip-dialog \.video-trim-selection \{[^}]*border:3px solid #18181b/)
})

test('trim keeps only time fields and duration, scrubs the full source and edits exact seconds without saving', async t => {
  const f = await setup(t, { trimStartMs: 1000, trimEndMs: 4000 })
  await f.metadata()
  await f.pointer(f.timeline, 'pointerdown', 600)
  assert.equal(f.video.currentTime, 5, '可查看选区之外的原片')
  await f.pointer(f.timeline, 'pointerup', 600)
  assert.equal(f.host.querySelector('.video-trim-range-fields button'), null, '不显示设为起点、设为终点和重置按钮')
  assert.deepEqual([f.boundary('开始'), f.boundary('结束')], [1000, 4000], '查看原片不改变选区')
  await f.edit('开始时间', '2.35')
  assert.equal(f.boundary('开始'), 2350)
  assert.equal(f.video.currentTime, 2.35)
  await f.edit('结束时间', '1')
  assert.equal(f.boundary('结束'), 2450, '输入越界时维持最短选区')
  await f.edit('开始时间', '')
  assert.equal(f.boundary('开始'), 2350, '空输入恢复原值，不跳到零')
  assert.equal(f.host.querySelector('.video-trim-duration strong')?.textContent, new Intl.NumberFormat('zh-CN', { style: 'unit', unit: 'second', minimumFractionDigits: 2 }).format(0.1), '保留时长随输入更新')
  assert.equal(f.confirmed(), undefined, '所有编辑都是草稿')
  await f.click(f.button('确认剪辑'))
  assert.deepEqual(f.confirmed(), [2350, 2450])
})

test('trim preview has reactive playback state, stops on the endpoint and contains keyboard focus', async t => {
  const f = await setup(t, { trimStartMs: 1000, trimEndMs: 4000 })
  await f.metadata()
  await f.pointer(f.timeline, 'pointerdown', 650)
  await f.pointer(f.timeline, 'pointerup', 650)
  await f.click(f.find('播放选中片段'))
  assert.equal(f.video.currentTime, 1, '从选区外播放时回到起点')
  assert.ok(f.find('暂停选中片段'))
  await React.act(async () => { f.video.currentTime = 4.1; f.video.dispatchEvent(new window.Event('timeupdate')) })
  assert.equal(f.video.paused, true)
  assert.equal(f.video.currentTime, 4, '停止后保留尾帧，不跳回起点')
  assert.ok(f.find('播放选中片段'))
  const dialog = f.host.querySelector<HTMLElement>('[role="dialog"]')!
  await f.key(dialog, ' ')
  assert.equal(f.video.paused, false)
  await f.key(dialog, ' ')
  assert.equal(f.video.paused, true)
  f.rejectPlay()
  await f.click(f.find('播放选中片段'))
  assert.match(f.host.querySelector('[role="alert"]')?.textContent ?? '', /预览播放失败/)
  assert.ok(f.find('播放选中片段'))

  const first = f.find('关闭剪辑'), last = f.button('确认剪辑')
  last.focus(); await f.key(last, 'Tab')
  assert.equal(document.activeElement, first)
  await f.key(first, 'Tab', true)
  assert.equal(document.activeElement, last)
  let leaked = 0
  window.addEventListener('keydown', () => { leaked++ })
  await f.key(dialog, 'Escape')
  assert.equal(f.closed(), 1)
  assert.equal(leaked, 0, '剪辑快捷键不能传给底层画布')
  await React.act(async () => f.root.unmount())
  assert.equal(document.activeElement, f.opener, '关闭后恢复打开前的焦点')
})

test('trim uses an icon-only playback button and enables sound for button and keyboard playback', async t => {
  const f = await setup(t)
  const play = f.find('播放选中片段')
  assert.equal(play.disabled, true)
  assert.equal(play.textContent, '', '播放按钮不显示文字')
  assert.equal(play.querySelector('svg')?.getAttribute('aria-hidden'), 'true')
  assert.ok(play.querySelector('path'), '暂停时显示播放图标')
  assert.equal(f.video.muted, false, '预览默认不静音')
  await f.metadata()
  f.video.muted = true
  f.video.defaultMuted = true
  f.video.volume = 0
  await f.click(play)
  assert.equal(f.video.paused, false)
  assert.equal(f.video.muted, false, '主动播放明确恢复声音')
  assert.equal(f.video.defaultMuted, false)
  assert.equal(f.video.volume, 1)
  const pause = f.find('暂停选中片段')
  assert.equal(pause.textContent, '', '暂停按钮不显示文字')
  assert.equal(pause.querySelectorAll('rect').length, 2, '播放时显示暂停双竖线')
  await f.click(pause)
  assert.equal(f.video.paused, true)
  assert.ok(f.find('播放选中片段').querySelector('path'))
  f.video.muted = true
  f.video.volume = 0
  await f.key(f.host.querySelector<HTMLElement>('[role="dialog"]')!, ' ')
  assert.equal(f.video.paused, false)
  assert.equal(f.video.muted, false, '空格播放同样恢复声音')
  assert.equal(f.video.volume, 1)
})

test('trim reconciles actual source duration, bounds ruler density and disables failed media', async t => {
  const f = await setup(t, { durationMs: 6000, trimStartMs: 0, trimEndMs: 6000 }, 3600)
  await f.metadata()
  assert.equal(f.boundary('结束'), 3600000, '未裁剪视频采用实际原片时长')
  assert.equal(f.host.querySelectorAll('.video-trim-ruler span').length, 6, '长视频不能逐秒渲染刻度')
  await f.click(f.find('放大时间轴'))
  assert.equal(f.timeline.style.width, '200%')
  assert.equal(f.host.querySelectorAll('.video-trim-ruler span').length, 11)
  await React.act(async () => f.video.dispatchEvent(new window.Event('error')))
  assert.equal(f.button('确认剪辑').disabled, true)
  assert.match(f.host.querySelector('[role="alert"]')?.textContent ?? '', /视频加载失败/)
})

test('切换阿语后保留正在拖动的剪辑手柄与实际毫秒数', async t => {
  const f = await setup(t, { trimStartMs: 1000, trimEndMs: 4000 })
  await f.metadata()
  const end = f.find('剪辑终点')
  await f.pointer(end, 'pointerdown', 500)
  await React.act(async () => { await f.i18n.changeLanguage('ar') })
  assert.equal(f.find(f.i18n.t('videoEdit.endHandle')), end)
  assert.equal(document.activeElement, end)
  assert.equal(f.timeline.parentElement?.dir, 'ltr')
  await f.pointer(end, 'pointermove', 550)
  await f.pointer(end, 'pointerup', 550)
  await f.key(end, 'ArrowLeft', true)
  assert.equal(end.getAttribute('aria-valuenow'), '4490')
  const format = new Intl.NumberFormat('ar', { style: 'unit', unit: 'second', minimumFractionDigits: 2, maximumFractionDigits: 2 })
  assert.equal(end.getAttribute('aria-valuetext'), format.format(4.49))
  await f.click(f.button(f.i18n.t('videoEdit.applyTrim')))
  assert.deepEqual(f.confirmed(), [1000, 4490])
})
