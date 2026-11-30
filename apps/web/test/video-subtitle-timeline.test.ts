/**
 * [INPUT]: 使用真实视频时间轴、播放器与本地语言资源。
 * [OUTPUT]: 验证按物理坐标剪辑、预览、排序与切换语言后的保存错误。
 * [POS]: 设计画布的视频字幕交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

test('subtitle timeline playhead is one hairline with a triangle, not a native slider', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/video-subtitles.css', import.meta.url), 'utf8')
  const playhead = css.match(/\.video-subtitle-playhead\s*\{([^}]+)\}/)![1]
  assert.match(playhead, /width:1px/)
  assert.match(playhead, /pointer-events:none/)
  assert.match(css, /\.video-subtitle-playhead::before\s*\{[^}]*border-top:5px solid var\(--foreground\)/)
  assert.doesNotMatch(css, /accent-color|video-subtitle-track-playhead/)
})

test('subtitle timeline clips use neutral colors, a thin selection border and discoverable resize grips', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/video-subtitles.css', import.meta.url), 'utf8')
  const clip = css.match(/\.video-subtitle-clip\s*\{([^}]+)\}/)![1]
  const selected = css.match(/\.video-subtitle-clip\.is-selected\s*\{([^}]+)\}/)![1]
  const label = css.match(/\.video-subtitle-clip \.video-subtitle-clip-label\s*\{([^}]+)\}/)![1]
  const edge = css.match(/\.video-subtitle-clip \.video-subtitle-edge\s*\{([^}]+)\}/)![1]
  assert.match(clip, /border:1px solid color-mix\(in srgb,var\(--foreground\)/)
  assert.match(clip, /background:color-mix\(in srgb,var\(--foreground\) 8%,var\(--card\)\)/)
  assert.match(selected, /border-color:var\(--foreground\)/)
  assert.doesNotMatch(selected, /box-shadow/)
  assert.match(label, /color:var\(--foreground\)/)
  assert.match(edge, /width:7px/)
  assert.match(edge, /opacity:0/)
  assert.doesNotMatch(edge, /display:none|visibility:hidden/)
  assert.match(css, /\.video-subtitle-clip:hover \.video-subtitle-edge, \.video-subtitle-clip\.is-selected \.video-subtitle-edge, \.video-subtitle-clip:focus-within \.video-subtitle-edge\s*\{\s*opacity:1;/)
})

test('subtitle timeline moves and resizes source-time cues, seeks trimmed video and adds timed subtitles', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLVideoElement.prototype.pause = () => {}
  window.HTMLElement.prototype.setPointerCapture = () => {}
  const loader = createSourceLoader({})
  const { VideoSubtitleTimeline } = loader.load(loader.source('features/design-canvas/VideoSubtitleTimeline.tsx'))
  const { createVideoSubtitle, SubtitleSaveError } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const locale = await initTestI18n('zh-CN', 'ar', 'ja-JP')
  const original = { ...createVideoSubtitle('مرحلة 2 · <take A>'), startMs: 2000, endMs: 3000 }
  let latest: any[], selected: string | undefined, preview = false, setDisabled!: (value: boolean) => void
  let cancelled = 0, applied = 0, conflict = false
  function Harness() {
    const videoRoot = React.useRef<HTMLDivElement>(null)
    const [subtitles, onChange] = React.useState([original])
    const [selectedId, onSelect] = React.useState<string>()
    const [disabled, changeDisabled] = React.useState(false)
    latest = subtitles; selected = selectedId; setDisabled = changeDisabled
    return React.createElement('div', { ref: videoRoot },
      React.createElement('div', { 'data-canvas-node': 'target' }, React.createElement('video')),
      React.createElement(VideoSubtitleTimeline, { node: { id: 'target', source: 'video.mp4', durationMs: 8000, trimStartMs: 1000, trimEndMs: 5000 }, editor: { subtitles, selectedId, disabled, onSelect, onChange, onPreview: (value: boolean) => { preview = value } }, videoRoot, onClose: () => { cancelled++ }, onConfirm: async () => { if (conflict) throw new SubtitleSaveError('conflict'); applied++ } }),
    )
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  const lane = host.querySelector('.video-subtitle-track-lane') as HTMLElement
  lane.getBoundingClientRect = () => ({ width: 400, height: 26, left: 0, top: 0, right: 400, bottom: 26, x: 0, y: 0, toJSON() {} })
  const pointer = async (target: Element, type: string, x: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    await React.act(async () => target.dispatchEvent(event))
  }
  const clip = () => host.querySelector('.video-subtitle-clip')!
  await pointer(clip(), 'pointerdown', 100)
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(host.querySelector('.video-subtitle-stage')!.getAttribute('dir'), 'ltr')
  assert.equal(host.querySelector('.video-subtitle-timeline')!.getAttribute('aria-label'), 'المخطط الزمني للترجمة')
  assert.equal(host.querySelector('.video-subtitle-clip-label')!.textContent, original.text)
  await pointer(clip(), 'pointermove', 140)
  await pointer(clip(), 'pointerup', 140)
  assert.deepEqual([latest![0].startMs, latest![0].endMs], [2400, 3400])
  assert.equal(selected, original.id)
  assert.equal(preview, true)
  assert.equal(host.querySelector('video')!.currentTime, 2.4)
  assert.deepEqual([original.startMs, original.endMs], [2000, 3000], '草稿操作不能改写已保存字幕')
  await pointer(host.querySelector('[data-subtitle-edge="start"]')!, 'pointerdown', 140)
  await pointer(clip(), 'pointermove', 160)
  await pointer(clip(), 'pointerup', 160)
  assert.deepEqual([latest![0].startMs, latest![0].endMs], [2600, 3400])
  await pointer(host.querySelector('[data-subtitle-edge="end"]')!, 'pointerdown', 200)
  await pointer(clip(), 'pointermove', 1000)
  await pointer(clip(), 'pointerup', 1000)
  assert.deepEqual([latest![0].startMs, latest![0].endMs], [2600, 5000], '结束边界不能越过裁剪终点')
  await pointer(host.querySelector('[data-subtitle-edge="start"]')!, 'pointerdown', 0)
  await pointer(clip(), 'pointermove', 1000)
  await pointer(clip(), 'pointerup', 1000)
  assert.deepEqual([latest![0].startMs, latest![0].endMs], [4900, 5000], '起点不能穿过终点')
  const scrubber = host.querySelector('.video-subtitle-scrubber') as HTMLInputElement
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(scrubber, '1200')
    scrubber.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.equal(host.querySelector('video')!.currentTime, 2.2, '播放位置用相对裁剪的时间输入')
  await React.act(async () => (host.querySelector('.video-subtitle-timeline-add') as HTMLButtonElement).click())
  assert.equal(latest!.length, 2)
  assert.deepEqual([latest![1].startMs, latest![1].endMs], [2200, 4200])
  assert.equal(selected, latest![1].id)
  assert.equal(latest![1].text, 'أدخل نص الترجمة')
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  assert.equal(latest![1].text, 'أدخل نص الترجمة')
  const footer = host.querySelector('.video-subtitle-timeline > footer')!
  const apply = [...footer.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '应用')!
  const cancel = [...footer.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '取消')!
  assert.equal(applied, 0, '编辑时间轴不能自动应用草稿')
  await React.act(async () => apply.click())
  assert.equal(applied, 1)
  conflict = true
  await React.act(async () => apply.click())
  assert.equal(footer.querySelector('[role="alert"]')!.textContent, '字幕已在其它位置修改，请重新打开字幕设置')
  await React.act(async () => { await locale.changeLanguage('ja-JP') })
  assert.equal(footer.querySelector('[role="alert"]')!.textContent, '別の場所で字幕が変更されました。字幕設定を開き直してください。')
  assert.equal(latest![0].text, original.text)
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  await React.act(async () => cancel.click())
  assert.equal(cancelled, 1, '时间轴取消按钮应调用整个编辑会话的关闭操作')
  const before = structuredClone(latest!)
  await React.act(async () => setDisabled(true))
  assert.equal(apply.disabled, true)
  assert.equal(cancel.disabled, true)
  await pointer(clip(), 'pointerdown', 100)
  await pointer(clip(), 'pointermove', 200)
  await pointer(clip(), 'pointerup', 200)
  assert.deepEqual(latest!, before, '锁定或保存期间不能改动字幕')
  assert.equal((host.querySelector('.video-subtitle-timeline-add') as HTMLButtonElement).disabled, true)
  await React.act(async () => { apply.click(); cancel.click() })
  assert.deepEqual([applied, cancelled], [1, 1], '保存或锁定时不能重复应用或取消')
})

test('subtitle timeline binds videos loaded later and discovers duration without node metadata', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLVideoElement.prototype.pause = () => {}
  const loader = createSourceLoader({})
  const { VideoSubtitleTimeline } = loader.load(loader.source('features/design-canvas/VideoSubtitleTimeline.tsx'))
  let load!: () => void
  function Harness() {
    const videoRoot = React.useRef<HTMLDivElement>(null)
    const [loaded, setLoaded] = React.useState(false)
    load = () => setLoaded(true)
    return React.createElement('div', { ref: videoRoot },
      React.createElement('div', { 'data-canvas-node': 'target' }, loaded ? React.createElement('video') : null),
      React.createElement(VideoSubtitleTimeline, { node: { id: 'target', source: 'video.mp4' }, editor: { subtitles: [], onSelect() {}, onChange() {} }, videoRoot, onClose() {}, onConfirm: async () => {} }),
    )
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  assert.equal(host.querySelector('[aria-label="字幕预览位置"]'), null)
  await React.act(async () => load())
  const video = host.querySelector('video')!
  Object.defineProperty(video, 'duration', { value: 6 })
  await React.act(async () => video.dispatchEvent(new window.Event('loadedmetadata')))
  assert.equal((host.querySelector('[aria-label="字幕预览位置"]') as HTMLInputElement).max, '6000')
})

test('subtitle list scrolls only its tracks to fully reveal selected and newly added cues', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLVideoElement.prototype.pause = () => {}
  Object.defineProperties(window.HTMLElement.prototype, {
    clientHeight: { configurable: true, get() { return this.classList.contains('video-subtitle-tracks') ? 102 : 0 } },
    offsetHeight: { configurable: true, get() { return this.classList.contains('video-subtitle-track') ? 30 : 0 } },
    offsetTop: { configurable: true, get() { return this.classList.contains('video-subtitle-track') ? Array.from(this.parentElement.children).indexOf(this) * 34 : 0 } },
  })
  const loader = createSourceLoader({})
  const { VideoSubtitleTimeline } = loader.load(loader.source('features/design-canvas/VideoSubtitleTimeline.tsx'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const cues = Array.from({ length: 6 }, () => ({ ...createVideoSubtitle(), startMs: 0, endMs: 2000 }))
  let select!: (id: string) => void
  function Harness() {
    const videoRoot = React.useRef<HTMLDivElement>(null)
    const [subtitles, onChange] = React.useState(cues)
    const [selectedId, onSelect] = React.useState(cues[0].id)
    select = onSelect
    return React.createElement('div', { ref: videoRoot },
      React.createElement('div', { 'data-canvas-node': 'target' }, React.createElement('video')),
      React.createElement(VideoSubtitleTimeline, { node: { id: 'target', source: 'video.mp4', durationMs: 6000 }, editor: { subtitles, selectedId, onSelect, onChange }, videoRoot, onClose() {}, onConfirm: async () => {}, style: { height: 240 } }),
    )
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  const tracks = host.querySelector('[aria-label="字幕片段列表"]') as HTMLElement
  assert.equal(tracks.scrollTop, 0)
  await React.act(async () => select(cues[5].id))
  assert.equal(tracks.scrollTop, 98, '最后一条字幕必须完整显示，底边不能被提示区域截掉')
  await React.act(async () => select(cues[0].id))
  assert.equal(tracks.scrollTop, 0, '选回首条时轨道区域向上定位')
  await React.act(async () => (host.querySelector('.video-subtitle-timeline-add') as HTMLButtonElement).click())
  assert.equal(tracks.querySelectorAll('.video-subtitle-track').length, 7)
  assert.equal(tracks.scrollTop, 132, '新增字幕超出可见区域时自动完整滚入视野')
})
