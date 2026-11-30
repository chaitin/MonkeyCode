/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证转场目录、绑定条件和时间规则。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
  '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { path: string }) => ({ url: params.path }) }) },
  './video-frame-source': { captureVideoFrames: async (url: string, times: number[], options: { onFrame(index: number, url: string): void }) => { options.onFrame(0, `data:image/jpeg;base64,${url}-${times[0]}`) } },
  '@/services/design': { designCall: async () => ({}) },
  './AudioNodeContent': { AudioClipWaveform: () => null },
})
const {
  mediaProjectTransitionEntries, MEDIA_PROJECT_TRANSITIONS, MEDIA_PROJECT_TRANSITION_DEFAULT_MS, setMediaProjectTransition,
  mediaProjectClipSourceTime, mediaProjectTransitionDuration, mediaProjectTransitionExit, mediaProjectTransitionExitTransform, updateMediaProjectTransition, mediaProjectTransitionPreviewPair, mediaProjectTransitionPreviewTime, previousAdjacentClip, mediaProjectTransitionPhase, mediaProjectTransitionFade, mediaProjectTransitionEnter, mediaProjectTransitionRender,
  MEDIA_PROJECT_TRANSITION_DRAG_TYPE, mediaProjectTransitionDropTarget, applyMediaProjectTransitionAtBoundary, isMediaProjectTransitionKind,
} = loader.load(loader.source('features/design-canvas/media-project-transitions.ts')) as any
const { MediaProjectTransitionPanel } = loader.load(loader.source('features/design-canvas/MediaProjectTransitionPanel.tsx')) as { MediaProjectTransitionPanel(props: Record<string, unknown>): React.ReactNode }

const clip = (id: string, startMs: number, durationMs: number, transition?: { kind: string; durationMs: number }) => ({ id, kind: 'video' as const, source: `assets/videos/${id}.mp4`, startMs, durationMs, ...(transition ? { transition } : {}) })

test('transition catalogue matches the reference list with unique kinds', async () => {
  const i18n = await initTestI18n('zh-CN')
  const entries = mediaProjectTransitionEntries(i18n.t)
  assert.deepEqual(entries.map((item: { label: string }) => item.label), ['交叉淡化', '淡入黑场', '淡入白场', '擦除', '滑动', '推动', '缩放'])
  const kinds = MEDIA_PROJECT_TRANSITIONS.map((item: { kind: string }) => item.kind)
  assert.equal(new Set(kinds).size, kinds.length)
  for (const item of entries) assert.ok(item.description.trim())
  assert.deepEqual(setMediaProjectTransition(undefined, 'wipe'), { kind: 'wipe', durationMs: MEDIA_PROJECT_TRANSITION_DEFAULT_MS })
  // 切换转场类型要保留已经调过的时长。
  assert.deepEqual(setMediaProjectTransition({ kind: 'wipe', durationMs: 1_200 }, 'zoom'), { kind: 'zoom', durationMs: 1_200 })
  assert.equal(setMediaProjectTransition({ kind: 'wipe', durationMs: 1_200 }, undefined), undefined)
})

test('transitions only bind to an immediately preceding clip in the same track', () => {
  const first = clip('a', 0, 4_000), second = clip('b', 4_000, 4_000), gap = clip('c', 9_000, 1_000)
  assert.equal(previousAdjacentClip([first, second], second)?.id, 'a')
  // 中间有空隙时不算相邻，否则转场会跨越空白强行混叠。
  assert.equal(previousAdjacentClip([first, gap], gap), undefined)
  assert.equal(previousAdjacentClip([first], first), undefined)
})

test('邻接判定容忍一帧内的时间差，并按时间而不是数组顺序找前一片段', () => {
  const first = clip('a', 0, 4_400)
  for (const offset of [.000001, .5, 20, -20, 1000 / 30, -1000 / 30]) {
    const second = clip('b', 4_400 + offset, 4_000, { kind: 'wipe', durationMs: 600 })
    assert.equal(previousAdjacentClip([second, first], second), first, `边界差 ${offset}ms 应算相邻`)
    const track = { id: 'v', kind: 'video', clips: [second, first] }
    assert.equal(mediaProjectTransitionDropTarget(track, second.startMs), second, '拖拽使用同一邻接判定')
    const result = applyMediaProjectTransitionAtBoundary([track], 'v', 'b', 'push')
    assert.equal(result[0].clips[0].transition.kind, 'push')
    const render = mediaProjectTransitionRender([first, second], first.startMs + first.durationMs)
    assert.equal(render.enter(second)?.wipe, 50, '预览和导出的共享渲染仍执行转场')
    assert.equal(render.visible(first), true)
  }
  for (const offset of [34, -34, 200, -200]) {
    const second = clip('b', 4_400 + offset, 4_000)
    assert.equal(previousAdjacentClip([first, second], second), undefined, '明显空隙或重叠不能当作接缝')
  }
  const second = clip('b', 4_400, 4_000)
  assert.equal(previousAdjacentClip([clip('future', 4_400, .5), second], second), undefined, '同起点或未来片段不是前一片段')
  assert.equal(previousAdjacentClip([first, clip('between', 4_000, 100), second], second), undefined, '不能越过真正的前一片段')
})

test('共享渲染的前一片段必须来自当前视频轨道', () => {
  const other = clip('other', 0, 4_400)
  const second = clip('b', 4_420, 4_000, { kind: 'wipe', durationMs: 600 })
  const tracks = [{ id: 'other', kind: 'video', clips: [other] }, { id: 'current', kind: 'video', clips: [second] }]
  assert.equal(mediaProjectTransitionRender([other, second], 4_400, tracks).enter(second), undefined)
  const first = clip('a', 0, 4_400)
  tracks[1]!.clips.push(first)
  const render = mediaProjectTransitionRender([other, first, second], 4_400, tracks)
  assert.equal(render.enter(second)?.wipe, 50)
  assert.equal(render.exit(first), 0, '擦除不额外淡出旧画面')
  assert.equal(render.exit(other), undefined, '其他轨道不会被错误延长或淡出')
})

test('转场卡片只预览选中片段同轨相邻接缝，取裁剪后的尾帧与首帧', () => {
  const first = { ...clip('a', 0, 4_000), sourceStartMs: 2_000, sourceEndMs: 6_000 }
  const second = { ...clip('b', 4_000, 3_000), sourceStartMs: 8_000 }
  const third = clip('c', 7_000, 2_000)
  const track = { id: 'v', kind: 'video', clips: [third, second, first] }
  const tracks = [track]
  assert.deepEqual(mediaProjectTransitionPreviewPair(tracks, second), { outgoing: first, incoming: second })
  assert.deepEqual(mediaProjectTransitionPreviewPair(tracks, first), { outgoing: first, incoming: second })
  assert.deepEqual(mediaProjectTransitionPreviewPair(tracks, third), { outgoing: second, incoming: third })
  assert.deepEqual(mediaProjectTransitionPreviewPair(tracks), { outgoing: first, incoming: second })
  assert.equal(mediaProjectTransitionPreviewPair([{ ...track, hidden: true }], second), undefined)
  assert.equal(mediaProjectTransitionPreviewPair([{ ...track, clips: [first] }, { ...track, id: 'v2', clips: [second] }], second), undefined)
  assert.equal(mediaProjectTransitionPreviewPair([{ ...track, clips: [first, { ...second, startMs: 5_000 }] }], first), undefined)
  assert.equal(mediaProjectTransitionPreviewTime(first, 'end'), 6_000 - .001)
  assert.equal(mediaProjectTransitionPreviewTime(second, 'start'), 8_000)
  assert.equal(mediaProjectTransitionPreviewTime({ ...first, sourceEndMs: 5_000 }, 'end'), 5_000 - .001)
  assert.equal(mediaProjectTransitionPreviewTime({ ...first, durationMs: 20 }, 'end'), 2_020 - .001)
})

test('transition phase windows respect the shorter neighbouring clip', () => {
  const first = clip('a', 0, 4_000)
  const second = { ...clip('b', 4_000, 4_000, { kind: 'cross-dissolve', durationMs: 600 }) }
  assert.equal(mediaProjectTransitionPhase(first, undefined, 0), undefined, '没有转场定义的片段不参与')
  assert.equal(mediaProjectTransitionPhase(second, undefined, 4_100), undefined, '没有前一片段不参与')
  assert.equal(mediaProjectTransitionPhase(second, first, 3_699), undefined, '窗口从接缝前半个时长开始')
  assert.deepEqual(mediaProjectTransitionPhase(second, first, 3_700), { kind: 'cross-dissolve', progress: 0 })
  assert.deepEqual(mediaProjectTransitionPhase(second, first, 4_000), { kind: 'cross-dissolve', progress: 0.5 })
  assert.equal(mediaProjectTransitionPhase(second, first, 4_300), undefined, '接缝后半个时长结束')
  const shortFirst = clip('s', 0, 400)
  const shortSecond = { ...clip('t', 400, 4_000, { kind: 'wipe', durationMs: 3_000 }) }
  assert.deepEqual(mediaProjectTransitionPhase(shortSecond, shortFirst, 400), { kind: 'wipe', progress: 0.5 })
  assert.equal(mediaProjectTransitionPhase(shortSecond, shortFirst, 800), undefined)
  assert.equal(mediaProjectTransitionDuration(3_000, shortFirst, shortSecond), 800, '上限为短片段时长的两倍')
})

test('transition curves stay within 0-1 and peak mid-transition for fades', () => {
  for (const item of MEDIA_PROJECT_TRANSITIONS) {
    const start = mediaProjectTransitionEnter(item.kind, 0), end = mediaProjectTransitionEnter(item.kind, 1)
    assert.equal(end.opacity, 1, `${item.kind} 结束时必须完全显示`)
    assert.ok(start.opacity >= 0 && start.opacity <= 1 && end.opacity >= 0 && end.opacity <= 1, `${item.kind} 透明度越界`)
    assert.ok(end.wipe >= 0 && end.wipe <= 100)
    assert.ok(Math.abs(end.translateX) <= 100)
  }
  // 越界输入被夹紧，避免坏数据把画面推出可视区。
  assert.equal(mediaProjectTransitionEnter('slide', 5).translateX, 0)
  assert.equal(mediaProjectTransitionEnter('slide', -2).translateX, 100)
  assert.deepEqual(mediaProjectTransitionFade('fade-black', .5), { color: '#000000', opacity: 1 })
  assert.deepEqual(mediaProjectTransitionFade('fade-white', .25), { color: '#ffffff', opacity: .525 })
  assert.equal(mediaProjectTransitionFade('wipe', .5), undefined, '非淡入淡出类型不产生遮罩')
})

test('transition render keeps the outgoing clip visible and reports fade overlays', () => {
  const clips = [clip('a', 0, 4_000), { ...clip('b', 4_000, 4_000, { kind: 'cross-dissolve', durationMs: 1_000 }) }]
  const during = mediaProjectTransitionRender(clips, 4_000)
  assert.equal(during.visible(clips[0]!), true, '转场期间前一片段要延长显示，否则混叠会露出空白')
  assert.equal(during.visible(clips[1]!), true)
  assert.equal(during.enter(clips[1]!)?.opacity, .5)
  assert.equal(during.exit(clips[0]!), .5)
  const after = mediaProjectTransitionRender(clips, 6_000)
  assert.equal(after.visible(clips[0]!), false)
  assert.equal(after.enter(clips[1]!), undefined)
  const fadeClips = [clip('a', 0, 4_000), { ...clip('b', 4_000, 4_000, { kind: 'fade-black', durationMs: 1_000 }) }]
  const fade = mediaProjectTransitionRender(fadeClips, 4_000)
  assert.deepEqual(fade.fade, { color: '#000000', opacity: 1 })
  assert.equal(fade.exit(fadeClips[0]!), 1, '黑场峰值时旧片段必须隐藏')
  assert.equal(fade.enter(fadeClips[1]!)?.opacity, 0, '黑场峰值时新片段尚未显示')
  const pushClips = [clip('a', 0, 4_000), { ...clip('b', 4_000, 4_000, { kind: 'push', durationMs: 1_000 }) }]
  const push = mediaProjectTransitionRender(pushClips, 4_000)
  assert.equal(push.enter(pushClips[1]!)?.translateX, 50, '推动的新片段从右侧进入')
  assert.equal(push.exitTransform(pushClips[0]!)?.translateX, -50, '推动的旧片段向左退出')
  const idle = mediaProjectTransitionRender(clips, 2_000)
  assert.equal(idle.visible(clips[0]!), true)
  assert.equal(idle.fade, undefined)
})

test('转场卡片仅提示拖拽应用，搜索与锁定状态不依赖片段选择', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const picked: string[] = []
  const render = async (props: Record<string, unknown>) => { await React.act(async () => root.render(React.createElement(MediaProjectTransitionPanel, { sessionId: 's', designPath: 'd', ...props }))) }
  await render({ onSelect: (kind: string) => picked.push(kind) })
  assert.equal(container.querySelectorAll('.media-project-effect-card').length, 7)
  assert.equal(container.querySelector('.media-project-library-hint'), null, '不展示底部常驻操作说明')
  const wipe = container.querySelector<HTMLButtonElement>('[aria-label="转场 擦除"]')!
  assert.equal(wipe.draggable, true)
  await React.act(async () => wipe.click())
  assert.deepEqual(picked, [], '卡片点击永不应用或移除转场')
  assert.match(container.querySelector('[role="status"]')!.textContent ?? '', /转场需要拖拽应用/)
  await render({ transition: { kind: 'wipe', durationMs: 1_000 } })
  assert.equal(container.querySelector('[aria-label="移除转场 擦除"]'), null)
  assert.equal(container.querySelector('[aria-label="转场时长"]'), null, '属性改由时间轴转场弹层编辑')
  const search = container.querySelector<HTMLInputElement>('[aria-label="搜索转场"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(search, '擦除'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(container.querySelectorAll('.media-project-transition-card').length, 1)
  await render({ dragDisabled: true })
  assert.equal(container.querySelector<HTMLButtonElement>('[aria-label="转场 擦除"]')!.draggable, false)
})

test('转场卡片展示画面，悬浮播放并提示拖拽，离开停止动画', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const originalFrame = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  globalThis.requestAnimationFrame = callback => { frames.set(++id, callback); return id }
  globalThis.cancelAnimationFrame = key => { frames.delete(key) }
  t.after(async () => { await React.act(async () => root.unmount()); globalThis.requestAnimationFrame = originalFrame; globalThis.cancelAnimationFrame = originalCancel; dom.close() })
  const props = { sessionId: 'transition-test', designPath: 'design', disabled: true, reason: '先选中片段', onSelect() {}, onDuration() {} }
  await React.act(async () => root.render(React.createElement(MediaProjectTransitionPanel, props)))
  assert.equal(container.querySelectorAll('.media-project-transition-thumb img').length, 0, '没有相邻片段不展示示意图')
  assert.match(container.textContent ?? '', /添加相邻片段预览/)
  await React.act(async () => root.render(React.createElement(MediaProjectTransitionPanel, { ...props, previewPair: { outgoing: { ...clip('a', 0, 4_000), sourceStartMs: 2_000 }, incoming: { ...clip('b', 4_000, 4_000), sourceStartMs: 8_000 } } })))
  assert.equal(container.querySelectorAll('.media-project-transition-thumb img').length, 14)
  const sources = [...container.querySelectorAll<HTMLImageElement>('.media-project-transition-thumb img')].map(image => image.getAttribute('src'))
  assert.equal(new Set(sources).size, 2, '前后片段使用两张真实边界帧，不再镜像同一张图')
  assert.match(sources[0]!, /assets\/videos\/a.mp4-5999\.999/)
  assert.match(sources[1]!, /assets\/videos\/b.mp4-8000/)
  assert.equal(frames.size, 0, '静态卡片不占用动画帧')
  const wipe = container.querySelector<HTMLButtonElement>('[aria-label="转场 擦除"]')!
  await React.act(async () => wipe.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })))
  assert.match(document.querySelector('[role="tooltip"]')!.textContent ?? '', /拖到片段边缘（或两个片段之间）以应用/)
  assert.equal(container.querySelectorAll('.is-previewing').length, 1)
  const tick = async (now: number) => React.act(async () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(now)) })
  await tick(0)
  await tick(750)
  assert.equal(wipe.querySelector<HTMLElement>('.is-incoming')!.style.clipPath, 'inset(0 50% 0 0)')
  await React.act(async () => wipe.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true })))
  assert.equal(frames.size, 0)
  assert.equal(document.querySelector('[role="tooltip"]'), null)

  const data = new Map<string, string>()
  const transfer = { setData: (type: string, value: string) => data.set(type, value), effectAllowed: '' }
  const start = new window.Event('dragstart', { bubbles: true, cancelable: true })
  Object.defineProperty(start, 'dataTransfer', { value: transfer })
  await React.act(async () => wipe.dispatchEvent(start))
  assert.equal(data.get(MEDIA_PROJECT_TRANSITION_DRAG_TYPE), 'wipe')
  assert.equal(transfer.effectAllowed, 'copy')
})

test('转场落点只命中同轨相邻片段接缝，拒绝锁定、空隙和非法类型', () => {
  const track = { id: 'video', name: '视频', kind: 'video', clips: [clip('a', 0, 4_000), clip('b', 4_000, 4_000)] }
  assert.equal(mediaProjectTransitionDropTarget(track, 1_999), undefined, '首片段左半区没有前接缝')
  assert.equal(mediaProjectTransitionDropTarget(track, 2_000)?.id, 'b', '前片段右半区选择后接缝')
  assert.equal(mediaProjectTransitionDropTarget(track, 3_999)?.id, 'b')
  assert.equal(mediaProjectTransitionDropTarget(track, 4_000)?.id, 'b')
  assert.equal(mediaProjectTransitionDropTarget(track, 5_999)?.id, 'b', '后片段左半区选择同一个接缝')
  assert.equal(mediaProjectTransitionDropTarget(track, 6_000), undefined, '末片段右半区没有后接缝')
  assert.equal(mediaProjectTransitionDropTarget(track, 8_000), undefined, '片段外不是落点')
  assert.equal(mediaProjectTransitionDropTarget({ ...track, locked: true }, 4_000), undefined)
  assert.equal(mediaProjectTransitionDropTarget({ ...track, hidden: true }, 4_000), undefined)
  assert.equal(mediaProjectTransitionDropTarget({ ...track, kind: 'audio' }, 4_000), undefined)
  assert.equal(mediaProjectTransitionDropTarget({ ...track, clips: [clip('a', 0, 3_000), clip('b', 4_000, 4_000)] }, 4_000), undefined)
  const result = applyMediaProjectTransitionAtBoundary([track], 'video', 'b', 'push')
  assert.deepEqual(result[0].clips[1].transition, { kind: 'push', durationMs: 1_000 })
  assert.equal(track.clips[1]!.transition, undefined, '不修改原始轨道')
  const locked = [{ ...track, locked: true }]
  assert.equal(applyMediaProjectTransitionAtBoundary(locked, 'video', 'b', 'push'), locked)
  assert.equal(isMediaProjectTransitionKind('wipe'), true)
  assert.equal(isMediaProjectTransitionKind('unknown'), false)
})

test('独立转场修改只改变转场，拖拽替换重置为默认时长，短片段保存有效时长', () => {
  const track = { id: 'v', kind: 'video', clips: [clip('a', 0, 4_000), clip('b', 4_000, 4_000, { kind: 'wipe', durationMs: 1_200 })] }
  const tracks = [track]
  const updated = updateMediaProjectTransition(tracks, 'v', 'b', { kind: 'zoom' })
  assert.deepEqual(updated[0].clips[1].transition, { kind: 'zoom', durationMs: 1_200 })
  assert.equal(updated[0].clips[0], track.clips[0])
  assert.equal(updateMediaProjectTransition(updated, 'v', 'b', { kind: 'zoom' }), updated, '选择当前类型不增加历史')
  const removed = updateMediaProjectTransition(updated, 'v', 'b', undefined)
  assert.equal(removed[0].clips.length, 2)
  assert.equal(removed[0].clips[1].transition, undefined)
  assert.equal(removed[0].clips[1].source, track.clips[1].source)
  const locked = [{ ...track, locked: true }]
  assert.equal(updateMediaProjectTransition(locked, 'v', 'b', undefined), locked)
  const replaced = applyMediaProjectTransitionAtBoundary(tracks, 'v', 'b', 'push')
  assert.equal(replaced[0].clips[1].transition.durationMs, 1_000)
  const short = [{ ...track, clips: [clip('a', 0, 200), clip('b', 200, 4_000)] }]
  assert.equal(applyMediaProjectTransitionAtBoundary(short, 'v', 'b', 'wipe')[0].clips[1].transition.durationMs, 400)
})

test('七种转场在切点两侧均显示真实片段，滑动和擦除不淡出，缩放同时处理两侧', () => {
  for (const item of MEDIA_PROJECT_TRANSITIONS) {
    const outgoing = clip('a', 0, 4_000)
    const incoming = clip('b', 4_000, 4_000, { kind: item.kind, durationMs: 1_000 })
    for (const now of [3_500, 3_750, 4_000, 4_250, 4_499]) {
      const render = mediaProjectTransitionRender([outgoing, incoming], now)
      assert.equal(render.visible(outgoing), true, item.kind)
      assert.equal(render.visible(incoming), true, item.kind)
    }
    assert.equal(mediaProjectTransitionRender([outgoing, incoming], 3_499).visible(incoming), false)
    assert.equal(mediaProjectTransitionRender([outgoing, incoming], 4_500).visible(outgoing), false)
  }
  for (const kind of ['wipe', 'slide', 'push']) assert.equal(mediaProjectTransitionExit(kind, .5), 0)
  assert.deepEqual(mediaProjectTransitionExitTransform('zoom', .5), { translateX: 0, scale: 1.5 })
  assert.equal(mediaProjectTransitionEnter('zoom', .5).scale, .75)
  assert.equal(mediaProjectTransitionEnter('cross-dissolve', .25).opacity, .15625)
  assert.equal(mediaProjectTransitionFade('fade-black', .49).opacity, 1, '黑场保留短暂保持区间')
})

test('前置新片段与延长旧片段采样裁剪边界，跳播和导出不读错帧', () => {
  const incoming = { ...clip('b', 4_000, 2_000), sourceStartMs: 8_000, sourceEndMs: 10_000 }
  assert.equal(mediaProjectClipSourceTime(incoming, 3_500), 8_000)
  assert.equal(mediaProjectClipSourceTime(incoming, 4_250), 8_250)
  assert.equal(mediaProjectClipSourceTime(incoming, 6_250), 10_000 - .001)
})

test('素材区间保留高帧率尾帧，只在出点边界退让一微秒', () => {
  for (const speed of [undefined, 1]) {
    const source = { ...clip('tail', 0, 1000), sourceStartMs: 2000, sourceEndMs: 3000, ...(speed === undefined ? {} : { speed }) }
    for (const frameRate of [24, 30, 60, 120]) {
      const time = 1000 - 1000 / frameRate
      assert.equal(mediaProjectClipSourceTime(source, time), 2000 + time, `${frameRate}fps 的最后一帧不能被提前钳制`)
    }
    assert.equal(mediaProjectClipSourceTime(source, 1000), 3000 - .001)
    assert.equal(mediaProjectClipSourceTime(source, 1500), 3000 - .001)
  }
})
