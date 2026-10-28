import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({})
const { MEDIA_PROJECT_IMAGE_CLIP_MS, MEDIA_PROJECT_MAX_TRACKS, appendProjectSource, canvasMediaProjectDropTarget, mediaProjectDuration, projectSourceAccepted, projectSourceFromNode } = loader.load(loader.source('features/design-canvas/media-project-sources.ts')) as any

const ids = () => { let index = 0; return () => `generated-${++index}` }
const base = { title: '' as string | undefined, x: 0, y: 0, width: 100, height: 100, zIndex: 0 }

test('video audio imports intersect original time, retain mute and gain, and never partially append', () => {
  const audioTracks = [
    { id: 'music', source: 'assets/audio/music.wav', startMs: 500, sourceStartMs: 1_000, sourceEndMs: 5_000, sourceDurationMs: 6_000, volume: 1.5 },
    { id: 'voice', source: 'assets/audio/voice.wav', startMs: 3_000, sourceStartMs: 0, sourceEndMs: 3_000, sourceDurationMs: 3_000, volume: .4, muted: true },
    { id: 'outside', source: 'assets/audio/outside.wav', startMs: 7_000, sourceStartMs: 0, sourceEndMs: 1_000, sourceDurationMs: 1_000, volume: 1 },
  ]
  const source = projectSourceFromNode({ ...base, id: 'v', type: 'video', source: 'assets/videos/a.mp4', durationMs: 8_000, trimStartMs: 1_500, trimEndMs: 4_500, audioTracks })
  const next = appendProjectSource([], source, ids(), { startMs: 2_500 })
  assert.equal(next.length, 3)
  assert.deepEqual(next.slice(1).map((track: any) => [track.muted, ...track.clips.map((clip: any) => [clip.startMs, clip.durationMs, clip.sourceStartMs, clip.sourceEndMs, clip.volume])]), [[undefined, [2_500, 3_000, 2_000, 5_000, 1.5]], [true, [4_000, 1_500, 0, 1_500, .4]]])
  assert.equal(mediaProjectDuration(next), 5_500)
  assert.notEqual(source.audioTracks, audioTracks)
  assert.notEqual(next[0].clips[0].audioTracks, source.audioTracks)
  const full = Array.from({ length: MEDIA_PROJECT_MAX_TRACKS - 1 }, (_, index) => ({ id: `full-${index}`, kind: 'video', name: '画面', clips: [] }))
  const before = structuredClone(full)
  assert.equal(appendProjectSource(full, source, ids()), full, '容量不足不能只导入画面丢弃声音')
  assert.deepEqual(full, before)
})

test('canvas video containers become clips that honor their trim range', () => {
  const source = projectSourceFromNode({ ...base, id: 'video-1', type: 'video', title: ' 开场 ', source: 'assets/videos/opening.mp4', durationMs: 8_000, trimStartMs: 1_500, trimEndMs: 6_000 })
  assert.deepEqual(source, { id: 'video-1', kind: 'video', source: 'assets/videos/opening.mp4', title: '开场', durationMs: 4_500, sourceStartMs: 1_500, sourceEndMs: 6_000 })
})

test('video imports keep independent subtitle snapshots in original source time', () => {
  const subtitles = [{ id: 's1', text: '周一的我', x: .5, y: .12, fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', backgroundColor: '#000000', startMs: 500, endMs: 4_000 }]
  const node = { ...base, id: 'v', type: 'video', source: 'assets/videos/a.mp4', durationMs: 8_000, trimStartMs: 1_500, trimEndMs: 6_000, subtitles }
  const source = projectSourceFromNode(node)
  const next = appendProjectSource([], source, ids(), { startMs: 3_000 })
  const clip = next[0].clips[0]
  assert.deepEqual(clip.subtitles, subtitles)
  assert.equal(clip.startMs, 3_000)
  assert.equal(clip.sourceStartMs, 1_500)
  assert.notEqual(clip.subtitles, source.subtitles)
  assert.notEqual(source.subtitles, subtitles)
  clip.subtitles[0].text = '工程内修改'
  assert.equal(subtitles[0].text, '周一的我')
  assert.equal(source.subtitles[0].text, '周一的我')
})

test('canvas audio containers keep their duration while images become a still frame', () => {
  const audio = projectSourceFromNode({ ...base, id: 'audio-1', type: 'audio', title: '', source: 'assets/audio/music.wav', durationMs: 12_000 })
  assert.deepEqual(audio, { id: 'audio-1', kind: 'audio', source: 'assets/audio/music.wav', title: '音频', durationMs: 12_000, sourceStartMs: 0, sourceEndMs: 12_000, sourceDurationMs: 12_000 })
  const image = projectSourceFromNode({ ...base, id: 'image-1', type: 'image', source: 'assets/images/frame.png' } as any)
  assert.deepEqual(image, { id: 'image-1', kind: 'image', source: 'assets/images/frame.png', title: '图片', durationMs: MEDIA_PROJECT_IMAGE_CLIP_MS })
})

test('containers without usable media never enter the picker', () => {
  assert.equal(projectSourceFromNode({ ...base, id: 'video-2', type: 'video', empty: true } as any), undefined)
  assert.equal(projectSourceFromNode({ ...base, id: 'video-3', type: 'video', source: 'assets/videos/echo.mp4', durationMs: 0 } as any), undefined)
  assert.equal(projectSourceFromNode({ ...base, id: 'image-blank', type: 'image', title: '图片容器', source: '.monkeyai/media/generated/blank.png', empty: true } as any), undefined, '空白图片容器的源文件是全透明占位图，不进素材库')
  assert.equal(projectSourceFromNode({ ...base, id: 'text-1', type: 'text', content: '大纲' } as any), undefined)
  assert.equal(projectSourceFromNode({ ...base, id: 'project-1', type: 'media-project', projectKind: 'video', durationMs: 0, tracks: [] } as any), undefined)
})

test('audio projects only accept audio, video projects also accept video and still frames', () => {
  const video = projectSourceFromNode({ ...base, id: 'image-1', type: 'image', source: 'assets/images/frame.png' } as any)
  const audio = projectSourceFromNode({ ...base, id: 'audio-1', type: 'audio', source: 'assets/audio/music.wav', durationMs: 1_000 } as any)
  assert.equal(projectSourceAccepted('video', video), true)
  assert.equal(projectSourceAccepted('video', audio), true)
  assert.equal(projectSourceAccepted('audio', video), false)
  assert.equal(projectSourceAccepted('audio', audio), true)
})

test('appending a canvas source lands on the matching unlocked track and extends the project', () => {
  const tracks = [
    { id: 'track-video', kind: 'video', name: '视频轨道 1', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 2_000 }] },
    { id: 'track-locked', kind: 'audio', name: '音频轨道 1', locked: true, clips: [] },
  ]
  const movie = projectSourceFromNode({ ...base, id: 'video-1', type: 'video', source: 'assets/videos/b.mp4', durationMs: 3_000 })
  const next = appendProjectSource(tracks as any, movie, ids())
  assert.equal(next[0].clips.length, 2)
  assert.equal(next[0].clips[1].startMs, 2_000)
  assert.equal(next[0].clips[1].sourceStartMs, 0)
  assert.equal(next[0].clips[1].sourceEndMs, 3_000)
  assert.equal(mediaProjectDuration(next), 5_000)
  // 锁定的音频轨不能被写入，追加音频时要另建一条。
  const audio = projectSourceFromNode({ ...base, id: 'audio-2', type: 'audio', source: 'assets/audio/c.wav', durationMs: 1_000 })
  const withAudio = appendProjectSource(next, audio, ids())
  assert.equal(withAudio.length, 3)
  assert.equal(withAudio[2].kind, 'audio')
  assert.equal(withAudio[2].name, '音频轨道 2')
  assert.equal(withAudio[2].clips[0].volume, 1)
})

test('video sources can be added to separate visual tracks without changing audio append behavior', () => {
  const tracks = [{ id: 'track-video', kind: 'video', name: '视频轨道 1', clips: [{ id: 'clip-1', kind: 'video', source: 'assets/videos/a.mp4', startMs: 0, durationMs: 2_000 }] }]
  const movie = projectSourceFromNode({ ...base, id: 'video-2', type: 'video', source: 'assets/videos/b.mp4', durationMs: 3_000 })
  const next = appendProjectSource(tracks as any, movie, ids(), { separateVideoTrack: true })
  assert.equal(next.length, 2)
  assert.equal(next[0].clips.length, 1)
  assert.equal(next[1].name, '视频轨道 2')
  assert.equal(next[1].clips[0].startMs, 0)
})

test('still frames reuse the image source without a source range and stop at the track limit', () => {
  const image = projectSourceFromNode({ ...base, id: 'image-9', type: 'image', source: 'assets/images/frame.png' } as any)
  const next = appendProjectSource([{ id: 'track-video', kind: 'video', name: '视频轨道 1', clips: [] }] as any, image, ids())
  assert.deepEqual(next[0].clips[0], { id: 'generated-1', kind: 'image', source: 'assets/images/frame.png', title: '图片', startMs: 0, durationMs: MEDIA_PROJECT_IMAGE_CLIP_MS })
  const full = Array.from({ length: MEDIA_PROJECT_MAX_TRACKS }, (_, index) => ({ id: `track-${index}`, kind: 'subtitle', name: `字幕轨道 ${index + 1}`, clips: [] }))
  assert.deepEqual(appendProjectSource(full as any, image, ids()), full)
})

test('canvas container drops hit the frontmost compatible project in the current group', () => {
  const image = { ...base, id: 'image', type: 'image', source: 'assets/images/frame.png' }
  const project = { ...base, id: 'project', type: 'media-project', projectKind: 'video', tracks: [], durationMs: 0 }
  const point = { x: 50, y: 50 }
  const blocked = (node: any) => Boolean(node.locked || node.busy)
  const hit = (nodes: any[], memberIds = ['image'], groupId?: string) => canvasMediaProjectDropTarget(nodes, memberIds, point, blocked, groupId)?.id
  assert.equal(hit([project, image]), 'project', '排除被拖动的素材，不依赖捕获指针的元素')
  assert.equal(hit([project, image, { ...project, id: 'front', zIndex: 2, locked: true }]), undefined, '不穿透锁定的工程')
  assert.equal(hit([project, image, { ...project, id: 'front', zIndex: 2, hidden: true }]), 'project')
  assert.equal(hit([project, image, { ...image, id: 'cover', zIndex: 2 }]), undefined, '不穿透其他容器')
  assert.equal(hit([project, { ...image, busy: true }]), undefined)
  assert.equal(hit([project, { ...image, source: '' }]), undefined)
  assert.equal(hit([project, { ...image, empty: true }]), undefined, '未填充的空白图片容器不能被拖进工程')
  assert.equal(hit([project, image], ['missing']), undefined)
  assert.equal(hit([project, image], ['project']), undefined)
  assert.equal(hit([{ ...project, x: 200 }, image]), undefined)
  assert.equal(hit([{ ...project, groupId: 'g' }, image]), undefined)
  const grouped = [project, image].map(node => ({ ...node, groupId: 'g' }))
  assert.equal(hit(grouped), undefined)
  assert.equal(hit(grouped, ['image'], 'g'), 'project')
  assert.equal(hit([{ ...project, projectKind: 'audio' }, image]), undefined)
  const audio = { ...base, id: 'audio', type: 'audio', source: 'assets/audio/a.wav', durationMs: 1000 }
  assert.equal(hit([{ ...project, projectKind: 'audio' }, audio], ['audio']), 'project')
  const full = Array.from({ length: MEDIA_PROJECT_MAX_TRACKS }, (_, index) => ({ id: `track-${index}`, kind: 'subtitle', clips: [] }))
  assert.equal(hit([{ ...project, tracks: full }, image]), undefined, '不能接受无法完整导入的素材')
  assert.equal(hit([{ ...project, tracks: [...full.slice(1), { id: 'visual', kind: 'video', clips: [] }] }, image]), 'project', '满轨道仍可追加到已有的可写轨道')
  assert.equal(hit([{ ...project, tracks: full.slice(1) }, image, audio], ['image', 'audio']), undefined, '批量导入需要同时容纳视频与音频轨道')
})

test('media project containers keep their content layer hit-testable without stealing presses', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  assert.match(css, /\.design-canvas-node\.is-media-project \.design-canvas-node-content\s*\{[^}]*pointer-events:auto/, '未选中的工程容器也要能点播，按压画面仍然冒泡给节点以支持拖动')
  const player = readFileSync(new URL('../src/features/design-canvas/MediaProjectTools.tsx', import.meta.url), 'utf8')
  assert.match(player, /className=\{`media-project-player\$\{compact \? ' is-compact' : ''\}\$\{node\.projectKind === 'audio' \? ' is-audio' : ''\}`\}/, '播放器根节点不能再吞掉按下事件')
  // 控制条的类名会跟着紧凑 / 详细模式变，这里只要求它是那个 div 且自己拦截按下事件。
  assert.match(player, /<div className=\{`media-project-player-controls[^`]*`\} onPointerDown=\{event => event\.stopPropagation\(\)\}/, '只有控制条自己拦截按下事件')
})
