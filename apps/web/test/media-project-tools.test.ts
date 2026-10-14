import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const loader = createSourceLoader({
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
  './AudioNodeContent': { AudioClipWaveform: () => null },
  '@/services/design': { designCall: async () => ({ source: 'assets/images/imported.png' }) },
})
const { activeProjectClips, splitMediaProjectClip, MediaProjectNodeContent, MediaProjectEditor } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as {
  activeProjectClips(tracks: MediaProjectTrack[], currentMs: number): Array<{ track: MediaProjectTrack; clip: MediaProjectTrack['clips'][number] }>
  splitMediaProjectClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, atMs: number, createId?: () => string): MediaProjectTrack[]
  MediaProjectNodeContent(props: Record<string, unknown>): React.ReactNode
  MediaProjectEditor(props: Record<string, unknown>): React.ReactNode
}

const tracks = (): MediaProjectTrack[] => [
  { id: 'video-1', kind: 'video', name: '视频', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/one.mp4', startMs: 1_000, durationMs: 4_000, sourceStartMs: 100, sourceEndMs: 4_100 }] },
  { id: 'audio-1', kind: 'audio', name: '音频', clips: [{ id: 'clip-2', kind: 'audio', source: 'assets/audio/music.wav', startMs: 0, durationMs: 6_000, volume: .8 }] },
  { id: 'subtitle-1', kind: 'subtitle', name: '字幕', clips: [{ id: 'clip-3', kind: 'text', text: '标题', startMs: 2_000, durationMs: 1_500, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0 } }] },
]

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

test('standalone media project editor keeps the library visible and native scrolling enabled', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 0, tracks: [] }
  await React.act(async () => {
    root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() {}, onConfirm() {} }))
  })
  assert.ok(container.querySelector('.media-project-library .media-project-source-browser'), '素材库无需点击按钮即常驻左侧')
  assert.ok(container.querySelector('.media-project-preview .media-project-player'))
  assert.ok(container.querySelector('.media-project-timeline .media-project-tracks'))
  assert.ok(container.querySelector('.media-project-topbar-actions'))
  assert.equal(container.querySelector('[role="dialog"]'), null, '独立页面不再使用模态弹窗语义或焦点圈闭')
  for (const selector of ['.media-project-editor', '.media-project-source-browser', '.media-project-source-list', '.media-project-tracks']) {
    const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 })
    container.querySelector(selector)!.dispatchEvent(wheel)
    assert.equal(wheel.defaultPrevented, false, '编辑器内列表仍可原生滚动')
  }
  await React.act(async () => container.querySelector('.media-project-player')!.dispatchEvent(new window.Event('pointerdown', { bubbles: true })))
  assert.ok(container.querySelector('.media-project-source-browser'), '点击预览不会关闭常驻素材库')
})

test('editor selects clips into the inspector and keeps split, delete and save working', async t => {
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
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  assert.equal(container.querySelector('.media-project-inspector'), null)
  assert.equal(container.querySelector('.media-project-clip input'), null, '片段内不再挤入编辑表单')
  await React.act(async () => button('选择片段 视频').click())
  assert.ok(container.querySelector('.media-project-inspector'))
  assert.equal((container.querySelector('[aria-label="片段开始时间"]') as HTMLInputElement).value, '1000')
  const ruler = container.querySelector('[aria-label="时间轴播放头"]')!
  await React.act(async () => ruler.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(button('在播放头处分割片段').disabled, false)
  await React.act(async () => button('在播放头处分割片段').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 2)
  await React.act(async () => button('删除片段').click())
  assert.equal(container.querySelectorAll('[data-kind="video"] .media-project-clip').length, 1)
  assert.equal(container.querySelector('.media-project-inspector'), null)
  await React.act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === '保存工程')!.click())
  assert.equal(savedDuration, 6_000)
  const video = saved[0]!.clips[0]!
  assert.equal(video.startMs, 1_100)
  assert.equal(video.kind === 'video' && video.sourceStartMs, 200)
  assert.deepEqual(node.tracks, tracks(), '取消或保存前不修改传入的工程对象')
})

test('text library creates editable subtitles and locked tracks prevent destructive edits', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let closed = 0
  const node = { id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 6_000, tracks: tracks().map(track => ({ ...track, locked: track.kind === 'video' })) }
  await React.act(async () => root.render(React.createElement(MediaProjectEditor, { sessionId: 's', designPath: '.monkeyai/design/s', node, nodes: [], onClose() { closed++ }, onConfirm() {} })))
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await React.act(async () => button('选择片段 视频').click())
  assert.equal((container.querySelector('[aria-label="片段开始时间"]') as HTMLInputElement).disabled, true)
  assert.equal(button('删除片段').disabled, true)
  await React.act(async () => [...container.querySelectorAll('.media-project-library-tools button')].find(item => item.textContent === '文本')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  await React.act(async () => (container.querySelector('.media-project-text-preset') as HTMLButtonElement).click())
  assert.equal(container.querySelectorAll('[data-kind="subtitle"] .media-project-clip').length, 2)
  assert.equal((container.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement).value, '输入字幕')
  const save = [...container.querySelectorAll('button')].find(item => item.textContent === '保存工程')!
  assert.equal(save.disabled, false)
  await React.act(async () => (container.querySelector('.media-project-back-button') as HTMLButtonElement).click())
  assert.equal(closed, 1)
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
  const play = container.querySelector('[aria-label="播放媒体工程"]') as HTMLButtonElement
  await React.act(async () => { play.click(); await Promise.resolve() })
  assert.ok(played >= 1)
})
