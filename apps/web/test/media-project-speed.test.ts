/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证速度参数、曲线积分、素材时间映射，以及热切换语言后的关键帧交互。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@/services/acp': { connect: async () => ({}) }, './color-grading-renderer': { ColorGradingRenderer: class {} } })
const require = createRequire(import.meta.url)
let i18n: Awaited<ReturnType<typeof initTestI18n>>
before(async () => { i18n = await initTestI18n('zh-CN', 'ja-JP', 'ar') })

const { SPEED_PRESETS, SPEED_CURVE_PRESETS, MediaProjectSpeedEngine, mediaProjectSpeedData, updateMediaProjectSpeed, mediaProjectPlaybackRate } = loader.load(loader.source('features/design-canvas/media-project-speed.ts')) as any
const { sliceMediaProjectSpeedClip } = loader.load(loader.source('features/design-canvas/media-project-speed-slice.ts')) as any
const { mediaProjectClipSourceTime } = loader.load(loader.source('features/design-canvas/media-project-transitions.ts')) as any
const { trimMediaProjectClip, mediaProjectTrimRange } = loader.load(loader.source('features/design-canvas/media-project-trim.ts')) as any
const { serializeMediaProjectFcpxml } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as any
const { mediaProjectPreparedSourceTime } = loader.load(loader.source('features/design-canvas/media-project-local-media.ts')) as any
const clip: MediaProjectMediaClip = { id: 'v', kind: 'video', source: 'assets/videos/a.mp4', startMs: 1000, durationMs: 4000, sourceStartMs: 500, sourceEndMs: 4500 }

test('原版九档速度及0.1–100倍自定义改变时长，不改变素材窗口', () => {
  assert.deepEqual(SPEED_PRESETS, [.25, .5, .75, 1, 1.25, 1.5, 2, 3, 5])
  for (const speed of [.1, .25, .5, 1, 2, 5, 20, 100]) {
    const next = updateMediaProjectSpeed(clip, { speed })
    assert.equal(next.durationMs, Math.round(4000 / speed))
    assert.equal(next.sourceStartMs, 500)
    assert.equal(next.sourceEndMs, 4500)
    assert.equal(new MediaProjectSpeedEngine(next).getSourceTimeAtPlaybackTime(1 / speed), 1)
    assert.equal(mediaProjectPlaybackRate(next, next.startMs), speed)
  }
  assert.equal(clip.speed, undefined)
  const reset = updateMediaProjectSpeed(updateMediaProjectSpeed(clip, { speed: 2, reversed: true }), { speed: 1, reversed: false })
  assert.equal(reset.durationMs, clip.durationMs)
  assert.equal(mediaProjectSpeedData(reset).pitchCorrection, true)
})

test('原版六种曲线预设保留时间比例、速度、缓动及数值积分映射', () => {
  assert.deepEqual(SPEED_CURVE_PRESETS.map((preset: any) => preset.id), ['flash', 'smooth-slow-mo', 'jump-cut', 'montage', 'hero-moment', 'bullet-time'])
  const next = updateMediaProjectSpeed(clip, {}, { keyframes: [{ id: 'a', time: 0, speed: 1, easing: 'linear' }, { id: 'b', time: 4, speed: 2, easing: 'linear' }] })
  const engine = new MediaProjectSpeedEngine(next)
  assert.ok(Math.abs(engine.getEffectiveDuration() - 4 * Math.log(2)) < .005)
  assert.ok(Math.abs(engine.getSourceTimeAtPlaybackTime(4 * Math.log(1.5)) - 2) < .005)
  const reversed = new MediaProjectSpeedEngine({ ...next, reversed: true })
  assert.equal(reversed.getSourceTimeAtPlaybackTime(0), 4)
  assert.ok(Math.abs(reversed.getSourceTimeAtPlaybackTime(4 * Math.log(1.5)) - 2) < .005)
  assert.equal(reversed.getSourceTimeAtPlaybackTime(engine.getEffectiveDuration()), 0)
})

test('定格实际保持两秒、计入时间轴并在结束后继续原进度', () => {
  const next = updateMediaProjectSpeed(clip, { speed: 2 }, { freezeFrames: [{ id: 'f', sourceTime: 1, startTime: .5, duration: 2 }] })
  const engine = new MediaProjectSpeedEngine(next)
  assert.equal(next.durationMs, 4000)
  assert.equal(engine.getSourceTimeAtPlaybackTime(.6), 1)
  assert.equal(engine.getSourceTimeAtPlaybackTime(2.4), 1)
  assert.equal(engine.getSourceTimeAtPlaybackTime(3), 2)
  assert.equal(mediaProjectPlaybackRate(next, 2000), 0)
})

test('预览、转场和本地倒放/高速处理采用同一素材时间映射', () => {
  const next = updateMediaProjectSpeed(clip, { speed: 2 })
  assert.equal(mediaProjectClipSourceTime(next, 1500), 1500)
  const reverse = updateMediaProjectSpeed(clip, { speed: 2, reversed: true })
  assert.equal(mediaProjectClipSourceTime(reverse, 1500), 3500)
  assert.equal(mediaProjectPreparedSourceTime(reverse, 3.5, { trimmed: true, reversed: true }), 1)
  assert.equal(mediaProjectPreparedSourceTime(reverse, 3.5, { trimmed: true, reversed: true, retimedSpeed: 100 }), .01)
})

test('变速及倒放后的分割保留正确素材入出点', () => {
  const fast = updateMediaProjectSpeed(clip, { speed: 2 })
  const left = sliceMediaProjectSpeedClip(fast, 0, 1000), right = sliceMediaProjectSpeedClip(fast, 1000, 2000, 'right')
  assert.equal(left.sourceEndMs, 2500)
  assert.equal(right.sourceStartMs, 2500)
  assert.equal(right.sourceEndMs, 4500)
  const reverse = updateMediaProjectSpeed(clip, { speed: 2, reversed: true })
  const reversedLeft = sliceMediaProjectSpeedClip(reverse, 0, 1000), reversedRight = sliceMediaProjectSpeedClip(reverse, 1000, 2000, 'reverse-right')
  assert.equal(reversedLeft.sourceStartMs, 2500)
  assert.equal(reversedLeft.sourceEndMs, 4500)
  assert.equal(reversedRight.sourceStartMs, 500)
  assert.equal(reversedRight.sourceEndMs, 2500)
})

test('变速裁剪按素材速度换算，倒放正确裁剪另一端，并允许短于100毫秒的高速片段', () => {
  const fast = updateMediaProjectSpeed(clip, { speed: 2 })
  const trim = (value: MediaProjectMediaClip, edge: 'start' | 'end', boundaryMs: number) => trimMediaProjectClip([{ id: 't', kind: 'video', name: '视频', clips: [value] }], { trackId: 't', clipId: value.id, edge, boundaryMs, sourceDurationMs: 10000 })[0].clips[0]
  const head = trim(fast, 'start', 1500), tail = trim(fast, 'end', 2000)
  assert.equal(head.sourceStartMs, 1500); assert.equal(head.sourceEndMs, 4500); assert.equal(head.durationMs, 1500)
  assert.equal(head.speedRamp.originalDuration, 3)
  assert.equal(tail.sourceStartMs, 500); assert.equal(tail.sourceEndMs, 2500); assert.equal(tail.durationMs, 1000)
  const reverse = updateMediaProjectSpeed(clip, { speed: 2, reversed: true })
  const reverseHead = trim(reverse, 'start', 1500), reverseTail = trim(reverse, 'end', 2000)
  assert.equal(reverseHead.sourceStartMs, 500); assert.equal(reverseHead.sourceEndMs, 3500)
  assert.equal(reverseTail.sourceStartMs, 2500); assert.equal(reverseTail.sourceEndMs, 4500)
  assert.deepEqual(mediaProjectTrimRange(fast, 'end', 10000), { min: 1100, max: 5750 })
  assert.deepEqual(mediaProjectTrimRange(reverse, 'end', 10000), { min: 1100, max: 3250 })
  const short = updateMediaProjectSpeed(clip, { speed: 100 })
  assert.deepEqual(mediaProjectTrimRange(short, 'end', 4500), { min: 1040, max: 1040 })
})

test('FCPXML 导出保留素材原始长度和倍速/倒放时间映射，不静默丢失速度', () => {
  const fast = updateMediaProjectSpeed(clip, { speed: 2 })
  const xml = serializeMediaProjectFcpxml([{ id: 't', kind: 'video', name: '视频', clips: [fast] }], { title: '速度', width: 640, height: 360 })
  assert.match(xml, /<asset [^>]*duration="4.5s"/)
  assert.match(xml, /<timeMap frameSampling="floor" preservesPitch="1">/)
  assert.match(xml, /<timept time="0s" value="0.5s"/)
  assert.match(xml, /<timept time="2s" value="4.5s"/)
  const reverse = serializeMediaProjectFcpxml([{ id: 't', kind: 'video', name: '视频', clips: [{ ...fast, reversed: true }] }], { title: '倒放', width: 640, height: 360 })
  assert.match(reverse, /<timept time="0s" value="4.5s"/)
  assert.match(reverse, /<timept time="2s" value="0.5s"/)
})

test('倒放或高速素材准备和解码期间播放头等待，首帧就绪后才推进', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  window.HTMLMediaElement.prototype.play = async function () {}
  const frames = new Map<number, FrameRequestCallback>(); let frameId = 0
  globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId }
  globalThis.cancelAnimationFrame = id => { frames.delete(id) }
  const previewLoader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/a.mp4' }) }) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
    './use-media-project-processed-source': { useMediaProjectProcessedSource: () => ({ url: 'https://media.example/prepared.mp4', trimmed: true, reversed: false, retimedSpeed: 5 }) },
  })
  const { MediaProjectNodeContent } = previewLoader.load(previewLoader.source('features/design-canvas/MediaProjectTools.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const value = { ...clip, startMs: 0, durationMs: 800, speed: 5 }
  await React.act(async () => root.render(React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: 'd', node: { id: 'p', projectKind: 'video', width: 640, height: 360, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [value] }] } })))
  const position = () => Number(host.querySelector<HTMLInputElement>('[aria-label="媒体工程播放位置"]')!.value)
  const flush = async () => React.act(async () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(performance.now() + 400)) })
  await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="播放媒体工程"]')!.click())
  await flush()
  assert.equal(position(), 0, '没有已解码的首帧时不能消耗片段时间')
  await React.act(async () => host.querySelector('video')!.dispatchEvent(new window.Event('loadeddata')))
  await flush()
  assert.ok(position() > 0, '首帧就绪后从等待位置继续播放')
})

test('图片速度面板不展示无效的倒放与音高控制，但仍能调整展示时长', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectSpeedPanel } = loader.load(loader.source('features/design-canvas/MediaProjectSpeedPanel.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let current: MediaProjectMediaClip = { id: 'image', kind: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 4000, reversed: true }
  const render = async () => React.act(async () => root.render(React.createElement(MediaProjectSpeedPanel, { clip: current, disabled: false, currentMs: 0, onChange(update: (clip: MediaProjectMediaClip) => MediaProjectMediaClip) { current = update(current) } })))
  await render()
  assert.equal(host.querySelector('[aria-label="倒放素材"]'), null)
  assert.ok(![...host.querySelectorAll('button')].some(button => ['倒放', '音高修正'].includes(button.textContent ?? '')))
  assert.doesNotMatch(host.textContent!, /已倒放|防抖|光流插帧|暂未支持/)
  await React.act(async () => host.querySelector<HTMLButtonElement>('[aria-label="速度 2×"]')!.click())
  await render()
  assert.equal(current.durationMs, 2000)
  assert.doesNotMatch(host.textContent!, /已倒放/)
})

test('速度面板保留实际变速能力，不显示未实现的防抖和光流开关', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLCanvasElement.prototype.getContext = (() => null) as any
  const { MediaProjectSpeedPanel } = loader.load(loader.source('features/design-canvas/MediaProjectSpeedPanel.tsx')) as any
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let current = clip, locked = false
  const render = async () => React.act(async () => root.render(React.createElement(MediaProjectSpeedPanel, { clip: current, disabled: locked, currentMs: 1000, getCurrentMs: () => 1500, onChange(update: (clip: MediaProjectMediaClip) => MediaProjectMediaClip) { current = update(current) } })))
  const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes(text))!
  const click = async (text: string) => { await React.act(async () => button(text).click()); await render() }
  await render()
  assert.equal(host.querySelector('[aria-label="Stabilize"]'), null)
  assert.doesNotMatch(host.textContent!, /防抖|暂未支持/)
  await click('2×')
  assert.equal(current.speed, 2); assert.equal(current.durationMs, 2000)
  await click('倒放素材')
  assert.equal(current.reversed, true)
  await click('蒙太奇')
  assert.equal(current.speedRamp!.keyframes.length, 3)
  assert.deepEqual(current.speedRamp!.keyframes.map(frame => frame.time), [0, 2, 4])
  await click('在播放头处添加定格')
  assert.equal(current.speedRamp!.freezeFrames[0]!.startTime, .5, '读取实时播放头，而不是过时的渲染快照')
  assert.equal(current.speedRamp!.freezeFrames[0]!.duration, 2)
  await click('重置速度与效果')
  assert.equal(current.speed, 1); assert.equal(current.reversed, false)
  assert.equal(current.speedRamp!.keyframes.length, 0); assert.equal(current.speedRamp!.freezeFrames.length, 0)
  assert.equal(current.durationMs, 4000)
  await click('0.5×')
  assert.equal(host.querySelector('[aria-label="平滑慢动作"]'), null)
  assert.doesNotMatch(host.textContent!, /光流插帧/)
  locked = true; await render()
  assert.ok([...host.querySelectorAll<HTMLButtonElement>('.media-project-speed-presets button')].every(button => button.disabled))
})

test('日语切换到阿语后保持曲线、播放位置与编辑中的关键帧', async t => {
  const dom = createMarkdownDom()
  const root = require('react-dom/client').createRoot(document.body.appendChild(document.createElement('div')))
  const { MediaProjectSpeedPanel } = loader.load(loader.source('features/design-canvas/MediaProjectSpeedPanel.tsx'))
  const seek = 1500
  let current = clip, writes = 0
  t.after(async () => {
    await React.act(async () => root.unmount())
    await i18n.changeLanguage('zh-CN')
    dom.close()
  })
  const render = () => React.act(async () => root.render(React.createElement(MediaProjectSpeedPanel, {
    clip: current, currentMs: seek, disabled: false, onChange(update: (value: MediaProjectMediaClip) => MediaProjectMediaClip) {
      current = update(current)
      writes++
    },
  })))
  await i18n.changeLanguage('ja-JP')
  await render()
  const preset = [...document.querySelectorAll('button')].find(button => button.textContent === 'モンタージュ')!
  await React.act(async () => preset.click())
  await render()
  assert.deepEqual(current.speedRamp!.keyframes.map(frame => frame.time), [0, 2, 4])
  const graph = document.querySelector('canvas')!
  assert.equal(graph.getAttribute('aria-label'), '速度カーブのキーフレーム')
  const beforeSwitch = current
  document.documentElement.dir = 'rtl'
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.strictEqual(current, beforeSwitch)
  assert.equal(writes, 1)
  assert.equal(document.querySelector('canvas'), graph)
  assert.equal(graph.dir, 'ltr')
  assert.equal(graph.getAttribute('aria-label'), 'الإطارات الرئيسية لمنحنى السرعة')
  assert.equal(document.querySelector('.media-project-speed-disclosure')?.getAttribute('aria-expanded'), 'true')
  const halfSpeed = new Intl.NumberFormat('ar').format(.5) + '×'
  assert.ok([...document.querySelectorAll('button')].some(button => button.getAttribute('aria-label') === 'سرعة التشغيل ' + halfSpeed))
  graph.getBoundingClientRect = () => ({ left: 0, top: 0, width: 280, height: 120 }) as DOMRect
  const pointer = (type: string, x: number) => React.act(async () => {
    graph.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 50 }))
  })
  await pointer('pointerdown', 80)
  await pointer('pointerup', 80)
  await render()
  const added = current.speedRamp!.keyframes.find(frame => frame.time === 1)!
  assert.ok(added, '横轴左侧四分之一仍对应源素材的第一秒')
  await pointer('pointerdown', 80)
  await pointer('pointermove', 200)
  await pointer('pointerup', 200)
  assert.equal(current.speedRamp!.keyframes.find(frame => frame.id === added.id)?.time, 3)
  await render()
  const freeze = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('إضافة إطار تجميد عند مؤشر التشغيل'))!
  await React.act(async () => freeze.click())
  assert.equal(current.speedRamp!.freezeFrames[0]!.startTime, .5)
})
