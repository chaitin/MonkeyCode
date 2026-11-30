/**
 * [INPUT]: 使用真实桌面词表、可控媒体事件和指针输入。
 * [OUTPUT]: 验证截帧弹窗的播放、键盘与指针定位、语言切换及确认行为。
 * [POS]: 桌面视频时间轴的交互回归。测试读取显示值与实际提交的毫秒数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { VideoCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

async function setup(t: TestContext, patch: Partial<VideoCanvasNode> = {}, actualDuration = 6) {
  const i18n = await initTestI18n('zh-CN', 'ar', 'fr-FR')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/frame.mp4' }) }) },
    './VideoColorTools': {}, './VideoSubtitleTools': {}, '@/shared/ui/VideoPlaybackControls': {},
    '@hugeicons/react': {}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': {}, '@monkeyai/ui/components/select': {},
  })
  const { VideoFrameDialog } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node: VideoCanvasNode = { id: 'frame', type: 'video', source: 'video.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 6000, ...patch }
  const host = document.createElement('div')
  const opener = document.createElement('button')
  document.body.append(opener, host)
  opener.focus()
  const root = createRoot(host)
  let confirmed: number | undefined, closed = 0
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = (override: Record<string, unknown> = {}) => React.act(async () => root.render(React.createElement(VideoFrameDialog, {
    sessionId: 's', designPath: '.monkeyai/design/s', node,
    onClose: () => { closed++ }, onConfirm: (timeMs: number) => { confirmed = timeMs },
    ...override,
  })))
  await render()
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
  const playhead = () => Number(find('截帧时间').getAttribute('aria-valuenow'))
  return { host, root, i18n, opener, video, timeline, find, button, key, pointer, click, metadata, playhead, render,
    confirmed: () => confirmed, closed: () => closed, rejectPlay: () => { rejectPlay = true } }
}

test('frame dialog picks the playhead time with the timeline and without trim handles', async t => {
  const f = await setup(t, { trimStartMs: 1000 })
  assert.equal(f.button('截帧').disabled, true, '元数据加载前不知道可选范围，不能截帧')
  assert.deepEqual([...f.host.querySelectorAll('.video-trim-handle')].length, 0, '截帧只有播放头，没有裁剪手柄')
  assert.deepEqual([...f.host.querySelectorAll('.video-trim-mask')].length, 0, '截帧不遮挡未选片段')
  assert.deepEqual([...f.host.querySelectorAll('.video-trim-range-fields')].length, 0, '截帧不出现起止时间与保留时长')
  await f.metadata()
  assert.equal(f.playhead(), 1000, '打开时停在上次裁剪的起点')
  assert.equal(f.video.currentTime, 1)

  await f.pointer(f.timeline, 'pointerdown', 400)
  assert.equal(f.video.currentTime, 3, '点击时间轴定位到对应时间')
  assert.equal(f.playhead(), 3000)
  await f.pointer(f.timeline, 'pointerup', 400)
  await f.pointer(f.timeline, 'pointermove', 500)
  assert.equal(f.playhead(), 3000, '释放指针后不再跟随移动')

  const head = f.find('截帧时间')
  await f.pointer(head, 'pointerdown', 500)
  assert.equal(f.playhead(), 3000, '抓住播放头时不能跳动')
  await f.pointer(head, 'pointermove', 700)
  assert.equal(f.playhead(), 5000)
  await f.pointer(head, 'pointerup', 700)
  await f.key(head, 'ArrowRight')
  assert.equal(f.playhead(), 5100)
  await f.key(head, 'ArrowLeft', true)
  assert.equal(f.playhead(), 5090, 'Shift 方向键以 10ms 精调')
  await f.key(head, 'End')
  assert.equal(f.playhead(), 6000)
  await f.key(head, 'ArrowRight')
  assert.equal(f.playhead(), 6000, '播放头不能越过原片结尾')
  await f.key(head, 'Home')
  assert.equal(f.playhead(), 0)
  assert.equal(f.confirmed(), undefined, '选画面属于草稿，不直接落盘')
  await f.click(f.button('截帧'))
  assert.equal(f.confirmed(), 0)
})

test('frame dialog disables its confirm button while the capture is in flight', async t => {
  const f = await setup(t)
  await f.metadata()
  assert.equal(f.button('截帧').disabled, false)
  await f.render({ busy: true })
  const confirm = f.button('截帧中…')
  assert.equal(confirm.disabled, true, '取帧期间不能重复提交')
  assert.equal(f.button('取消').disabled, false, '取帧期间仍可取消，不把用户困在弹窗里')
  assert.equal(f.find('关闭截帧').disabled, false)
})

test('frame dialog previews playback, stops at the end and contains keyboard focus', async t => {
  const f = await setup(t, { trimStartMs: 1000 })
  await f.metadata()
  await f.pointer(f.timeline, 'pointerdown', 650)
  await f.pointer(f.timeline, 'pointerup', 650)
  assert.equal(f.video.currentTime, 5.5, '可以查看任意位置的原片')
  await f.click(f.find('播放视频'))
  assert.equal(f.video.muted, false, '预览默认开启声音')
  assert.equal(f.video.volume, 1)
  assert.ok(f.find('暂停视频'))
  await React.act(async () => { f.video.currentTime = 6.2; f.video.dispatchEvent(new window.Event('timeupdate')) })
  assert.equal(f.video.paused, true)
  assert.equal(f.video.currentTime, 6, '播放到原片结尾停住并保留尾帧')
  assert.ok(f.find('播放视频'))

  const dialog = f.host.querySelector<HTMLElement>('[role="dialog"]')!
  await f.key(dialog, ' ')
  assert.equal(f.video.paused, false)
  await f.key(dialog, ' ')
  assert.equal(f.video.paused, true)
  f.rejectPlay()
  await f.click(f.find('播放视频'))
  assert.match(f.host.querySelector('[role="alert"]')?.textContent ?? '', /预览播放失败/)

  const first = f.find('关闭截帧'), last = f.button('截帧')
  last.focus(); await f.key(last, 'Tab')
  assert.equal(document.activeElement, first)
  await f.key(first, 'Tab', true)
  assert.equal(document.activeElement, last)
  let leaked = 0
  window.addEventListener('keydown', () => { leaked++ })
  await f.key(dialog, 'Escape')
  assert.equal(f.closed(), 1)
  assert.equal(leaked, 0, '截帧快捷键不能传给底层画布')
  await React.act(async () => f.root.unmount())
  assert.equal(document.activeElement, f.opener, '关闭后恢复打开前的焦点')
})

test('frame dialog reconciles the real duration, zooms the timeline and disables failed media', async t => {
  const f = await setup(t, { durationMs: 6000, trimStartMs: 0 }, 5.55)
  await f.metadata()
  assert.equal(f.host.querySelectorAll('.video-trim-ruler span').length, 6, '刻度随时长有限渲染')
  await f.click(f.find('放大时间轴'))
  assert.equal(f.timeline.style.width, '200%')
  assert.equal(f.host.querySelectorAll('.video-trim-ruler span').length, 11)
  await f.click(f.find('缩小时间轴'))
  assert.equal(f.timeline.style.width, '100%')
  assert.equal(f.playhead(), 0)
  await React.act(async () => f.video.dispatchEvent(new window.Event('error')))
  assert.equal(f.button('截帧').disabled, true)
  assert.match(f.host.querySelector('[role="alert"]')?.textContent ?? '', /视频加载失败/)
})

test('截帧失败后切换语言会更新恢复提示，播放头仍指向原帧', async t => {
  const f = await setup(t, { trimStartMs: 1200 })
  await f.metadata()
  const head = f.find('截帧时间')
  await f.key(head, 'ArrowRight')
  f.rejectPlay()
  await f.click(f.find('播放视频'))
  assert.match(f.host.querySelector('[role="alert"]')!.textContent!, /预览播放失败/)
  await React.act(async () => { await f.i18n.changeLanguage('fr-FR') })
  assert.equal(f.host.querySelector('[role="alert"]')!.textContent, f.i18n.t('videoEdit.playFailed'))
  assert.equal(f.find(f.i18n.t('videoEdit.frameTime')), head)
  assert.equal(f.host.querySelector('video'), f.video)
  assert.match(head.getAttribute('aria-valuetext')!, /1,30/)
  await f.click(f.button(f.i18n.t('videoEdit.frame')))
  assert.equal(f.confirmed(), 1300)
})
