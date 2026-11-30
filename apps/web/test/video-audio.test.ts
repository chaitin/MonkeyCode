/**
 * [INPUT]: 依赖媒体实现、桌面词表、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证视频附加音轨播放、时间同步、跨语言草稿编辑和原片时间换算。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { VideoAudioTrack, VideoCanvasNode, MediaProjectCanvasNode } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const track: VideoAudioTrack = { id: 'music', source: 'assets/audio/music.wav', title: '配乐', startMs: 500, sourceStartMs: 1_000, sourceEndMs: 5_000, sourceDurationMs: 6_000, volume: 1.5 }
const node: VideoCanvasNode = { id: 'v', type: 'video', source: 'assets/videos/a.mp4', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 8_000, trimStartMs: 1_500, trimEndMs: 4_500, audioTracks: [track] }

test('audio preview follows source time, playback rate, seeking, mute and full 200 percent gain', () => {
  const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@/services/acp': {} })
  const { syncVideoAudio } = loader.load(loader.source('features/design-canvas/VideoAudioOverlay.tsx')) as typeof import('../src/features/design-canvas/VideoAudioOverlay.tsx')
  const video = { currentTime: 2, volume: .8, muted: false, paused: false, ended: false, seeking: false, readyState: 4, playbackRate: 1.5 }
  const audio = { currentTime: 0, playbackRate: 1, paused: false, readyState: 4, pause() { this.paused = true } }
  const gain = { gain: { value: 0 } }
  const sync = (patch: Partial<VideoAudioTrack> = {}) => syncVideoAudio(video as HTMLVideoElement, audio as HTMLAudioElement, { ...track, ...patch }, gain as GainNode)
  assert.equal(sync(), true)
  assert.equal(audio.currentTime, 2.5)
  assert.equal(audio.playbackRate, 1.5)
  assert.ok(Math.abs(gain.gain.value - 1.2) < .000001)
  assert.equal(sync({ volume: 2 }), true)
  assert.equal(gain.gain.value, 1.6)
  assert.equal(sync({ muted: true }), false)
  assert.equal(audio.paused, true)
  video.muted = true; assert.equal(sync(), false); assert.equal(gain.gain.value, 0)
  video.muted = false; video.seeking = true; video.currentTime = 3
  assert.equal(sync(), false); assert.equal(audio.currentTime, 3.5)
  video.seeking = false; video.currentTime = 4.5; assert.equal(sync(), false, '出点不多播一帧')
  video.currentTime = .2; assert.equal(sync(), false, '入点之前不播放')
  video.currentTime = 2; video.paused = true; assert.equal(sync(), false)
})

test('audio dialog edits a private draft, blocks invalid ranges, reports save failures and supports removal', async t => {
  const locale = await initTestI18n('ja-JP', 'ar', 'de-DE', 'fr-FR')
  const label = (key: string) => locale.t('videoEdit.audioTracks.' + key)
  const field = (key: string, index = 1) => locale.t('videoEdit.audioTracks.fieldName', { index, label: label(key) })
  const dom = createMarkdownDom()
  let saved: VideoAudioTrack[] | undefined, rejectSave = true
  const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
    './VideoTools': { VideoNodeContent: () => null },
    './MediaProjectMediaDialog': { MediaProjectMediaDialog: ({ onImport, onClose }: { onImport(sources: unknown[]): void; onClose(): void }) => React.createElement('button', { 'aria-label': '选择测试配乐', onClick() { onImport([{ kind: 'audio', source: track.source, title: '新配乐', durationMs: 6_000, sourceStartMs: 1_000, sourceEndMs: 5_000 }]); onClose() } }) },
  })
  const { VideoAudioDialog, videoAudioDraftError } = loader.load(loader.source('features/design-canvas/VideoAudioDialog.tsx')) as typeof import('../src/features/design-canvas/VideoAudioDialog.tsx')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const draftNode = { ...node, durationMs: 25_000, trimStartMs: 10_000, trimEndMs: 20_000, audioTracks: [{ ...track, startMs: 10_000 }] }
  const before = structuredClone(draftNode)
  const props = { sessionId: 's', designPath: 'd', node: draftNode, sources: [], onClose() {}, async onConfirm(tracks: VideoAudioTrack[]) { if (rejectSave) throw new Error('保存冲突'); saved = tracks } }
  await React.act(async () => root.render(React.createElement(VideoAudioDialog, props)))
  const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label || button.getAttribute('aria-label') === label)!
  const change = async (label: string, value: string) => { const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!; Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value); await React.act(async () => input.dispatchEvent(new window.Event('input', { bubbles: true }))) }
  await change(field('position'), '１.５')
  await change(field('volume'), '200')
  await change(field('inPoint'), '5.5')
  const inPoint = container.querySelector<HTMLInputElement>('[aria-label="' + field('inPoint') + '"]')!
  inPoint.focus()
  assert.equal(container.querySelector('[role="alert"]')?.textContent, label('range'))
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(document.activeElement, inPoint)
  assert.equal(inPoint.getAttribute('aria-label'), field('inPoint'))
  assert.equal(inPoint.value, '5.5')
  assert.equal(container.querySelector('[role="alert"]')?.textContent, label('range'))
  assert.equal(button(label('apply')).disabled, true)
  await change(field('outPoint'), '٦٫٠')
  await change(field('position'), '١٫٥')
  await change(field('inPoint'), '٢٫٠٠١')
  await React.act(async () => { await locale.changeLanguage('fr-FR') })
  await change(field('position'), '1,5')
  await change(field('outPoint'), '1,2,3')
  assert.equal(button(label('apply')).disabled, true)
  await change(field('outPoint'), '6,0')
  await change(field('inPoint'), '2')
  await change(field('outPoint'), '5')
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(button(label('apply')).disabled, false)
  await React.act(async () => button(label('apply')).click())
  assert.match(container.textContent!, /保存冲突/)
  assert.equal(saved, undefined)
  assert.deepEqual(draftNode, before)
  rejectSave = false
  await React.act(async () => button(label('add')).click())
  await React.act(async () => button('选择测试配乐').click())
  await React.act(async () => container.querySelector<HTMLInputElement>('[aria-label="' + field('mute', 2) + '"]')!.click())
  await React.act(async () => button(label('apply')).click())
  assert.equal(saved!.length, 2)
  assert.equal(saved![0]!.volume, 2)
  assert.deepEqual(saved![0], { ...track, volume: 2, startMs: 11_500, sourceStartMs: 2_000, sourceEndMs: 5_000 })
  assert.equal(saved![1]!.startMs, 10_000)
  assert.equal(saved![1]!.sourceStartMs, 1_000)
  assert.equal(saved![1]!.muted, true)
  assert.deepEqual(draftNode, before)
  assert.equal(videoAudioDraftError([{ ...track, startMs: 9_000 }]), '', '裁剪范围之外的音轨保留但不播放')
  await React.act(async () => {
    await locale.changeLanguage('de-DE')
    root.render(React.createElement(VideoAudioDialog, { ...props, key: 'reopened', node: { ...draftNode, audioTracks: structuredClone(saved!) } }))
  })
  assert.deepEqual([...container.querySelectorAll<HTMLInputElement>('fieldset:first-of-type input[role=spinbutton]')].map(input => input.value), ['1,5', '2', '5', '200'])
  await React.act(async () => button(field('remove')).click())
  await React.act(async () => button(field('remove')).click())
  await React.act(async () => button(label('apply')).click())
  assert.deepEqual(saved, [])
})

test('mounted audio preview shares its engine, follows pause and mute, and releases everything on unmount', async t => {
  const dom = createMarkdownDom()
  const locale = await initTestI18n('zh-CN', 'ar')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  const elements: HTMLMediaElement[] = [], gains: Array<{ value: number }> = [], engines: Array<{ closed: boolean }> = []
  const paused = new WeakMap<HTMLMediaElement, boolean>()
  Object.defineProperties(window.HTMLMediaElement.prototype, { readyState: { configurable: true, get: () => 4 }, paused: { configurable: true, get() { return paused.get(this) ?? true } } })
  window.HTMLMediaElement.prototype.play = function () { paused.set(this, false); this.dispatchEvent(new window.Event('play')); return Promise.resolve() }
  window.HTMLMediaElement.prototype.pause = function () { paused.set(this, true); this.dispatchEvent(new window.Event('pause')) }
  const bound = new WeakSet<HTMLMediaElement>()
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: class {
    destination = {}; closed = false
    constructor() { engines.push(this) }
    createMediaElementSource(element: HTMLMediaElement) { assert.equal(bound.has(element), false, '重挂载不能重复绑定同一元素'); bound.add(element); elements.push(element); return { connect() {}, disconnect() {} } }
    createGain() { const gain = { value: 1 }; gains.push(gain); return { gain, connect() {}, disconnect() {} } }
    async resume() { assert.equal(this.closed, false) }
    async close() { this.closed = true }
  } })
  const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/music.wav' }) }) } })
  const { VideoAudioOverlay } = loader.load(loader.source('features/design-canvas/VideoAudioOverlay.tsx')) as typeof import('../src/features/design-canvas/VideoAudioOverlay.tsx')
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  let mounted = true
  t.after(async () => { if (mounted) await React.act(async () => root.unmount()); if (previous) Object.defineProperty(globalThis, 'AudioContext', previous); else Reflect.deleteProperty(globalThis, 'AudioContext'); dom.close() })
  await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement('div', null, React.createElement('video'), React.createElement(VideoAudioOverlay, { sessionId: 's', designPath: 'd', tracks: [track, { ...track, id: 'second', volume: .5 }] })))))
  const video = container.querySelector('video')!
  video.currentTime = 2; video.volume = .8
  await React.act(async () => video.play())
  assert.ok(elements.length >= 2)
  assert.equal(engines.filter(engine => !engine.closed).length, 1)
  assert.ok(elements.slice(-2).every(element => !element.paused && element.currentTime === 2.5))
  assert.ok(Math.abs(gains.at(-2)!.value - 1.2) < .000001)
  assert.equal(gains.at(-1)!.value, .4)
  const engineCount = engines.length
  const elementCount = elements.length
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(engines.length, engineCount)
  assert.equal(elements.length, elementCount)
  assert.ok(elements.slice(-2).every(element => !element.paused && element.currentTime === 2.5))
  video.muted = true
  await React.act(async () => video.dispatchEvent(new window.Event('volumechange')))
  assert.ok(elements.every(element => element.paused))
  assert.equal(gains.at(-1)!.value, 0)
  video.muted = false
  await React.act(async () => video.dispatchEvent(new window.Event('volumechange')))
  await React.act(async () => video.pause())
  assert.ok(elements.every(element => element.paused))
  await React.act(async () => root.unmount()); mounted = false
  assert.ok(engines.every(engine => engine.closed))
  assert.ok(elements.every(element => element.getAttribute('src') === null && element.paused))
})

test('video audio export uses native resolution, original sound, clipped audio and existing visual edits', async t => {
  const original = new Blob(['0000ftypisomdata'], { type: 'video/mp4' })
  const before = structuredClone(node)
  let width = 1920
  let exported: MediaProjectCanvasNode | undefined, options: any
  const revoked: string[] = []
  t.mock.method(URL, 'createObjectURL', () => 'blob:video-audio-test')
  t.mock.method(URL, 'revokeObjectURL', (url: string) => revoked.push(url))
  const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} },
    './media-project-files': { readProjectFileMetadata: async () => ({ width, height: 1080, durationMs: 8_000 }) },
    './media-project-export': { exportMediaProjectVideo: async (_s: string, _p: string, project: MediaProjectCanvasNode, format: string, supplied: unknown) => { exported = project; options = supplied; assert.equal(format, 'mp4'); return new Blob(['mixed'], { type: 'video/mp4' }) } },
  })
  const { exportVideoWithAudio } = loader.load(loader.source('features/design-canvas/video-audio-export.ts')) as typeof import('../src/features/design-canvas/video-audio-export.ts')
  assert.ok((await exportVideoWithAudio('s', 'd', node, original)).size > 0)
  assert.equal(exported!.width, 1920)
  assert.equal(exported!.height, 1080)
  const originalClip = exported!.tracks[0]!.clips[0]!
  assert.ok(originalClip.kind === 'video')
  assert.equal(originalClip.sourceStartMs, 1_500)
  assert.equal(originalClip.sourceEndMs, 4_500)
  assert.equal(originalClip.volume ?? 1, 1, '保留原声并且不重复叠加')
  const audio = exported!.tracks[1]!.clips[0]!
  assert.ok(audio.kind === 'audio')
  assert.deepEqual([audio.startMs, audio.sourceStartMs, audio.sourceEndMs, audio.volume], [0, 2_000, 5_000, 1.5])
  assert.equal(options.sourceBlobs.get(node.source), original)
  assert.deepEqual(revoked, ['blob:video-audio-test'])
  assert.deepEqual(node, before)
  await assert.rejects(exportVideoWithAudio('s', 'd', node, new Blob(['not video'])), { key: 'mediaExport.errors.sourceFormat' })
  await assert.rejects(exportVideoWithAudio('s', 'd', { ...node, source: undefined }, original), { key: 'mediaExport.errors.noSource' })
  width = 0
  await assert.rejects(exportVideoWithAudio('s', 'd', node, original), { key: 'mediaExport.errors.dimensions' })
  assert.deepEqual(revoked, ['blob:video-audio-test', 'blob:video-audio-test'])
  assert.deepEqual(node, before)
})
