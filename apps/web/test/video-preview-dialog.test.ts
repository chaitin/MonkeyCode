/**
 * [INPUT]: 加载真实画布组件、视频控件与桌面词表。
 * [OUTPUT]: 验证视频预览弹窗的自动播放、状态与关闭行为。
 * [POS]: 桌面画布媒体预览回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { VideoCanvasNode } from '@monkeyai/protocol'
import { DEFAULT_COLOR_GRADING } from '../src/features/design-canvas/color-grading.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

const mediaUrl = (name: string) => `https://media.example/${name}`

test('preview dialog reuses the canvas dialog backdrop and stays inside the parent container', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const dialog = css.match(/\.video-preview-dialog \{([^}]+)\}/)![1]!
  const stage = css.match(/\.video-preview-stage \{([^}]+)\}/)![1]!
  assert.match(dialog, /width:min\(960px,100%,calc\(min\(480px,58vh\) \* var\(--preview-aspect, 1\.7778\) \+ 32px\)\)/, '弹窗宽度跟着画面比例收缩，竖版视频不留下大片空白')
  assert.match(dialog, /min-width:min\(420px,100%\)/, '窄画面下仍保留可读的最小宽度')
  assert.doesNotMatch(dialog, /100v[wh]/, '弹窗宽度由父容器网格限制，不使用整窗尺寸')
  assert.doesNotMatch(stage, /100v[wh]/, '画面尺寸同样不按整窗定宽高')
  assert.match(stage, /max-width:calc\(100% - 32px\)/, '画面以弹窗宽度收敛')
  assert.match(stage, /height:auto/, '窄父容器下宽高一起缩小，不挤压画面比例')
  assert.match(stage, /aspect-ratio:var\(--preview-aspect, 1\.7778\)/, '画面按容器比例撑开')
})

type MediaStats = { paused: boolean; plays: number; reject: boolean }

/** 只在测试里接管画面的时间长度与播放状态，让弹窗的自动播放可观测。 */
function stubMedia(video: HTMLVideoElement, stats: MediaStats) {
  Object.defineProperties(video, {
    duration: { configurable: true, get: () => 6 },
    paused: { configurable: true, get: () => stats.paused },
    play: { configurable: true, value: () => {
      stats.plays++
      if (stats.reject) return Promise.reject(new Error('autoplay blocked'))
      stats.paused = false; video.dispatchEvent(new window.Event('play')); return Promise.resolve()
    } },
    pause: { configurable: true, value: () => { stats.paused = true; video.dispatchEvent(new window.Event('pause')) } },
  })
}

async function setup(t: TestContext, patch: Partial<VideoCanvasNode> = {}) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const playbackLoader = createSourceLoader({})
  const playback = playbackLoader.load(playbackLoader.source('shared/ui/VideoPlaybackControls.tsx'))
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (_method: unknown, params: { path: string }) => ({ url: mediaUrl(params.path.split('/').pop()!) }) }) },
    './VideoColorTools': { ColorGradedVideo: ({ autoPlay, controlsVisible, children }: any) => React.createElement('div', { 'data-graded-video': true, 'data-autoplay': String(autoPlay), 'data-controls': String(controlsVisible) }, children) },
    './VideoSubtitleTools': { VideoSubtitleOverlay: ({ subtitles }: any) => React.createElement('div', { 'data-subtitle-overlay': true, 'data-count': String(subtitles.length) }) },
    // 播放条组件用替身观察可见性；自动播放与播放范围仍取真实模块，避免测到一份复制品。
    '@/shared/ui/VideoPlaybackControls': {
      autoplayPreviewMedia: playback.autoplayPreviewMedia,
      videoPlaybackBounds: playback.videoPlaybackBounds,
      VideoPlaybackControls: ({ visible, layout }: any) => React.createElement('div', { 'data-playback-controls': true, 'data-visible': String(visible), 'data-layout': layout ?? 'overlay' }),
    },
    '@hugeicons/react': {}, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': {}, '@monkeyai/ui/components/popover': {}, '@monkeyai/ui/components/select': {},
  })
  const { VideoPreviewDialog } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node: VideoCanvasNode = { id: 'preview', type: 'video', source: 'video.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 6000, ...patch }
  const host = document.createElement('div')
  const opener = document.createElement('button')
  document.body.append(opener, host)
  opener.focus()
  const root = createRoot(host)
  const stats: MediaStats = { paused: true, plays: 0, reject: false }
  let closed = 0
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (next: VideoCanvasNode) => React.act(async () => root.render(React.createElement(VideoPreviewDialog, { sessionId: 's', designPath: '.monkeyai/design/s', node: next, onClose: () => { closed++ } })))
  await render(node)
  const video = () => {
    const media = host.querySelector('video')
    if (media) stubMedia(media, stats)
    return media!
  }
  video()
  const key = async (element: HTMLElement, key: string, shiftKey = false) => React.act(async () => {
    element.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
  })
  return { host, root, opener, node, stats, key, render, video,
    dialog: () => host.querySelector<HTMLElement>('[role="dialog"]')!,
    closed: () => closed }
}

test('preview dialog shows the container picture with a visible playback bar and plays automatically once', async t => {
  const f = await setup(t)
  assert.equal(f.video().getAttribute('src'), mediaUrl('video.mp4'), '画面来自容器源文件')
  assert.equal(f.host.querySelector<HTMLElement>('[data-playback-controls]')?.dataset.visible, 'true', '预览不像画布那样等悬浮才显示播放条')
  assert.equal(f.host.querySelector<HTMLElement>('[data-playback-controls]')?.dataset.layout, 'overlay', '沿用画布预览的悬浮布局，而不是调色弹窗的常驻单行布局')
  assert.equal(f.stats.plays, 0, '元数据就绪前不抢先播放')

  await React.act(async () => f.video().dispatchEvent(new window.Event('canplay')))
  assert.equal(f.stats.plays, 1, '画面就绪后自动开始播放')
  assert.equal(f.stats.paused, false)

  await React.act(async () => f.video().pause())
  await React.act(async () => f.video().dispatchEvent(new window.Event('canplay')))
  assert.equal(f.stats.plays, 1, '同一份画面只自动播放一次，用户暂停后不再抢回播放')

  await f.key(f.dialog(), ' ')
  assert.equal(f.stats.paused, false, '空格开始播放')
  await f.key(f.dialog(), ' ')
  assert.equal(f.stats.paused, true, '空格暂停播放')
})

test('preview dialog resumes autoplay after the container gets a new source', async t => {
  const f = await setup(t)
  await React.act(async () => f.video().dispatchEvent(new window.Event('canplay')))
  assert.equal(f.stats.plays, 1)
  await React.act(async () => f.video().pause())
  await f.render({ ...f.node, source: 'video-2.mp4' })
  assert.equal(f.video().getAttribute('src'), mediaUrl('video-2.mp4'), '播放器换成新画面')
  await React.act(async () => f.video().dispatchEvent(new window.Event('canplay')))
  assert.equal(f.stats.plays, 2, '换了源以后重新自动播放，不再被上一份画面的标记挡住')
})

test('preview dialog keeps silent when the browser blocks autoplay', async t => {
  const f = await setup(t)
  f.stats.reject = true
  await React.act(async () => f.video().dispatchEvent(new window.Event('canplay')))
  await React.act(async () => { await Promise.resolve() })
  assert.equal(f.stats.plays, 1, '拒绝自动播放后不再重试')
  assert.equal(f.stats.paused, true, '停在首帧等用户自己点播放')
  assert.equal(f.host.querySelector('[role="alert"]'), null, '自动播放被拒不是错误，不打扰用户')
  const picture = f.host.querySelector<HTMLElement>('.design-video-picture')!
  await React.act(async () => picture.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
  assert.equal(f.video().muted, false, '预览弹窗不再启动画布上的静音悬浮预览')
  assert.equal(f.stats.paused, true, '悬浮不会接管预览弹窗的播放')
})

test('preview dialog contains its keyboard, closes on Escape and hands focus back', async t => {
  const f = await setup(t)
  const close = f.host.querySelector<HTMLButtonElement>('[aria-label="关闭预览"]')!
  const focusables = [...f.dialog().querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')]
  assert.ok(focusables.length > 1, '弹窗里除标题外还有播放条上的控件')
  const last = focusables.at(-1)!
  last.focus()
  await f.key(last, 'Tab')
  assert.equal(document.activeElement, close, 'Tab 从最后一个控件回到弹窗开头，不从末尾跳到画布')
  await f.key(close, 'Tab', true)
  assert.equal(document.activeElement, last, 'Shift+Tab 从开头回到最后一个控件')
  assert.equal(f.host.querySelector('h2')?.textContent, '预览视频', '弹窗标题说明当前是预览')
  let leaked = 0
  window.addEventListener('keydown', () => { leaked++ })
  await f.key(f.dialog(), 'Escape')
  assert.equal(f.closed(), 1)
  assert.equal(leaked, 0, '预览快捷键不能传给底层画布')
  await React.act(async () => f.root.unmount())
  assert.equal(document.activeElement, f.opener, '关闭后恢复打开前的焦点')
})

test('preview dialog plays an image timeline without asking for a video element', async t => {
  const f = await setup(t, { source: undefined, clips: [{ id: 'clip-1', source: 'shot-1.jpg', startMs: 0, durationMs: 2000 }] })
  assert.equal(f.host.querySelector('video'), null, '图片时间轴没有视频元素')
  assert.ok(f.host.querySelector('.design-video-timeline-player'), '时间轴容器照常播放')
  assert.equal(f.host.querySelector('.design-video-timeline-controls button')?.getAttribute('aria-label'), '暂停图片时间轴', '打开即开始播放图片时间轴')
  assert.ok(f.host.querySelector('.design-video-timeline-player.is-docked'), 'GIF 控件放在画面下方，不遮挡画面')
  assert.equal(f.host.querySelector('.image-sequence-player-badge'), null, '预览信息显示在标题里，不覆盖图片')
  assert.equal(f.host.querySelector('h2')?.textContent, '预览 GIF')
  await f.key(f.dialog(), ' ')
  assert.equal(f.host.querySelector('.design-video-timeline-controls button')?.getAttribute('aria-label'), '播放图片时间轴', '空格同样能暂停图片时间轴')
})

test('GIF preview uses the exported canvas aspect, not the resized container', async t => {
  const f = await setup(t, { source: undefined, width: 640, height: 360, sequenceCanvas: { width: 180, height: 240, fit: 'cover', positionX: .25, positionY: .5 }, clips: [{ id: 'a', source: 'shot.jpg', startMs: 0, durationMs: 1000 }] })
  assert.equal(f.dialog().style.getPropertyValue('--preview-aspect'), '0.75')
  assert.equal(f.dialog().style.getPropertyValue('--control-border-width'), '1px', '预览控件不继承画布缩放补偿')
  assert.match(f.host.querySelector('#video-preview-hint')!.textContent!, /180 × 240 px/)
  const image = f.host.querySelector('img')!
  assert.equal(image.style.objectFit, 'cover')
  assert.equal(image.style.objectPosition, '25% 50%')
})

test('preview dialog replays the saved grading, watermark and subtitles', async t => {
  const f = await setup(t, {
    colorGrading: { ...DEFAULT_COLOR_GRADING, brightness: 5 },
    watermark: { text: '水印', fontFamily: 'Inter', fontWeight: 'regular', fontSize: 48, color: '#ffffff', opacity: 0.72, rotation: -30, layout: 'single', spacing: 72, shadow: false },
    subtitles: [{ id: 'sub-1', text: '字幕', x: 0.5, y: 0.8, fontFamily: 'Inter', fontSize: 48, fontWeight: 400, color: '#ffffff', startMs: 0 }],
  })
  const graded = f.host.querySelector<HTMLElement>('[data-graded-video]')!
  assert.equal(graded.dataset.autoplay, 'true', '调色后的画面在预览里同样自动播放')
  assert.equal(graded.dataset.controls, 'true', '调色预览也常显播放条')
  assert.ok(f.host.querySelector('.design-video-watermark'), '水印照常叠加')
  assert.equal(f.host.querySelector<HTMLElement>('[data-subtitle-overlay]')?.dataset.count, '1', '字幕照常叠加')
})
