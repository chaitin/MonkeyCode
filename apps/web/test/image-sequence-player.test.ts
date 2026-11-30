/**
 * [INPUT]: 使用本地桌面词表、画布视频序列和可控播放事件。
 * [OUTPUT]: 验证序列中的播放与编辑操作。
 * [POS]: 设计画布测试，使用媒体替身检查操作实际影响的帧与工程状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { VideoCanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

async function setup(t: TestContext, immersive = false) {
  const dom = createMarkdownDom()
  let now = 0, timer: (() => void) | undefined
  t.mock.method(performance, 'now', () => now)
  t.mock.method(window, 'setInterval', (callback: () => void) => { timer = callback; return 1 })
  t.mock.method(window, 'clearInterval', () => { timer = undefined })
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (_name: string, input: any) => ({ url: `https://media.example/${input.path}` }) }) },
    './VideoColorTools': { ColorGradedVideo: () => null }, './VideoSubtitleTools': { VideoSubtitleOverlay: () => null },
    '@hugeicons/react': {}, '@hugeicons/core-free-icons': {}, '@monkeyai/ui/components/button': {}, '@monkeyai/ui/components/popover': {}, '@monkeyai/ui/components/select': {},
  })
  const { VideoNodeContent } = loader.load(loader.source('features/design-canvas/VideoTools.tsx'))
  const node: VideoCanvasNode = { id: 'sequence', type: 'video', x: 0, y: 0, width: 240, height: 320, zIndex: 0, loopCount: 1, durationMs: 200, clips: [{ id: 'a', source: 'assets/images/a.png', startMs: 0, durationMs: 100 }, { id: 'b', source: 'assets/images/b.png', startMs: 100, durationMs: 100 }] }
  const host = document.createElement('div'); document.body.append(host)
  const root = createRequire(import.meta.url)('react-dom/client').createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(VideoNodeContent, { sessionId: 's', designPath: 'canvas', node, immersive })))
  const player = host.querySelector<HTMLElement>('.design-video-timeline-player')!
  const button = () => host.querySelector<HTMLButtonElement>('.design-video-timeline-controls button')!
  const slider = () => host.querySelector<HTMLInputElement>('[aria-label="图片时间轴播放位置"]')!
  const pointer = (type: string, relatedTarget: EventTarget | null = null) => React.act(async () => { player.dispatchEvent(new window.MouseEvent(type, { bubbles: true, relatedTarget })) })
  const tick = (milliseconds: number) => React.act(async () => { now += milliseconds; timer?.() })
  const toggle = () => React.act(async () => button().click())
  const playing = () => button().getAttribute('aria-label') === '暂停图片时间轴'
  return { host, player, button, slider, pointer, tick, toggle, playing }
}

test('image-sequence hover starts before selection, loops and pauses on leave', async t => {
  const f = await setup(t)
  const controls = f.host.querySelector<HTMLElement>('.design-video-timeline-controls')!
  assert.equal(f.playing(), false)
  assert.equal(controls.hidden, true)
  await f.pointer('pointerover')
  assert.equal(f.playing(), true)
  assert.equal(controls.hidden, false)
  await f.tick(250)
  assert.equal(Number(f.slider().value), 50, '悬浮预览循环，即使 GIF 设置只播放一次')
  await f.pointer('pointerout', document.body)
  assert.equal(f.playing(), false)
  assert.equal(controls.hidden, true)
  await f.tick(100)
  assert.equal(Number(f.slider().value), 50, '离开后计时器停止')
  await f.pointer('pointerover')
  await f.tick(100)
  assert.equal(Number(f.slider().value), 150, '重新悬浮从暂停位置继续')
})

test('manual pause is not overridden by pointer movement; leaving and re-entering starts a new hover', async t => {
  const f = await setup(t)
  await f.pointer('pointerover')
  await f.tick(50)
  await f.toggle()
  assert.equal(f.playing(), false)
  await f.pointer('pointermove')
  assert.equal(f.playing(), false, '用户暂停后不能被鼠标移动抢回播放')
  await f.pointer('pointerout', document.body)
  await f.pointer('pointerover')
  assert.equal(f.playing(), true)
})

test('manual playback survives leaving and honors the GIF loop limit', async t => {
  const f = await setup(t)
  await f.pointer('pointerover')
  await f.tick(50)
  await f.toggle()
  await f.toggle()
  await f.pointer('pointerout', document.body)
  assert.equal(f.playing(), true, '主动播放不受离开悬浮区域影响')
  await f.tick(160)
  assert.equal(f.playing(), false, '主动播放遵循只播放一次的设置')
  assert.equal(Number(f.slider().value), 200)
})

test('seeking pauses hover playback and does not resume until a new hover', async t => {
  const f = await setup(t)
  await f.pointer('pointerover')
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(f.slider(), '150')
    f.slider().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(f.playing(), false)
  await f.pointer('pointermove')
  assert.equal(f.playing(), false)
  await f.pointer('pointerout', document.body)
  await f.pointer('pointerover')
  await f.tick(60)
  assert.equal(Number(f.slider().value), 10)
})

test('immersive GIF autoplay is independent of pointer enter/leave and uses docked controls', async t => {
  const f = await setup(t, true)
  assert.equal(f.playing(), true)
  assert.ok(f.player.classList.contains('is-docked'))
  await f.pointer('pointerover')
  await f.pointer('pointerout', document.body)
  assert.equal(f.playing(), true)
  await f.tick(210)
  assert.equal(f.playing(), false)
  await f.pointer('pointerover')
  await f.pointer('pointermove')
  assert.equal(f.playing(), false, '预览弹窗不被悬浮重启')
})
