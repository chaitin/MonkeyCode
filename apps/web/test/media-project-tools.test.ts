import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const loader = createSourceLoader({
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) },
  './AudioNodeContent': { AudioClipWaveform: () => null },
})
const { activeProjectClips, splitMediaProjectClip, MediaProjectNodeContent } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as {
  activeProjectClips(tracks: MediaProjectTrack[], currentMs: number): Array<{ track: MediaProjectTrack; clip: MediaProjectTrack['clips'][number] }>
  splitMediaProjectClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, atMs: number, createId?: () => string): MediaProjectTrack[]
  MediaProjectNodeContent(props: Record<string, unknown>): React.ReactNode
}

const tracks = (): MediaProjectTrack[] => [
  { id: 'video-1', kind: 'video', name: '视频', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/one.mp4', startMs: 1_000, durationMs: 4_000, sourceStartMs: 100, sourceEndMs: 4_100 }] },
  { id: 'audio-1', kind: 'audio', name: '音频', clips: [{ id: 'clip-2', kind: 'audio', source: 'assets/audio/music.wav', startMs: 0, durationMs: 6_000, volume: .8 }] },
  { id: 'subtitle-1', kind: 'subtitle', name: '字幕', clips: [{ id: 'clip-3', kind: 'text', text: '标题', startMs: 2_000, durationMs: 1_500, style: { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0 } }] },
]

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

test('media project node plays active video and renders active subtitles', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  let played = 0
  window.HTMLMediaElement.prototype.play = async function () { played += 1 }
  window.HTMLMediaElement.prototype.pause = function () {}
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const projectTracks = tracks().map(track => ({ ...track, clips: track.clips.map(clip => ({ ...clip, startMs: 0 })) }))
  await React.act(async () => {
    root.render(React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: '.monkeyai/design/s', node: { id: 'project-1', type: 'media-project', projectKind: 'video', x: 0, y: 0, width: 640, height: 360, zIndex: 0, durationMs: 6_000, tracks: projectTracks } }))
    await Promise.resolve()
  })
  assert.match(container.textContent ?? '', /标题/)
  const play = container.querySelector('[aria-label="播放媒体工程"]') as HTMLButtonElement
  await React.act(async () => { play.click(); await Promise.resolve() })
  assert.ok(played >= 1)
})
