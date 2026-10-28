import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VIDEO_AUDIO_MAX_TRACKS, type VideoAudioTrack } from '@monkeyai/protocol'
import type { DesignSessions } from '../sessions.ts'
import { CanvasStore } from './store.ts'
import { DesignCanvasService } from './service.ts'

async function setup(t: { after(fn: () => void): void }) {
  const workspace = mkdtempSync(join(tmpdir(), 'video-audio-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) } as unknown as DesignSessions
  const store = new CanvasStore(), location = { workspace, canvasId: 'canvas' }
  store.create(workspace, { id: 'canvas', title: 'Video audio' })
  writeFileSync(join(workspace, 'original.mp4'), '0000ftypisomdata')
  const service = new DesignCanvasService(sessions, store)
  const { node } = await service.createVideo('s', { sourcePath: 'original.mp4', durationMs: 8_000 })
  const bytes = Buffer.from('RIFF0000WAVEdata')
  const before = structuredClone(store.get(location))
  const imported = await service.importProjectSource('s', { nodeId: node.id, kind: 'audio', name: 'music.wav', dataUrl: `data:audio/wav;base64,${bytes.toString('base64')}` })
  assert.deepEqual(store.get(location), before, '导入素材不创建额外容器，也不提前保存草稿')
  const track: VideoAudioTrack = { id: 'music', source: imported.source, title: '配乐', startMs: 500, sourceStartMs: 1_000, sourceEndMs: 5_000, sourceDurationMs: 6_000, volume: 1.5, muted: false }
  return { workspace, sessions, store, service, location, node, track }
}

test('video audio persists through reopen, trim and version replacement without changing media bytes', async t => {
  const h = await setup(t)
  const original = readFileSync(join(h.workspace, '.monkeyai/design/canvas', h.node.source!))
  await h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', audioTracks: [h.track], trimStartMs: 1_500, trimEndMs: 4_500 } })
  const saved = new CanvasStore().get(h.location).nodes.find(node => node.id === h.node.id)
  assert.equal(saved?.type, 'video')
  if (saved?.type !== 'video') return
  assert.deepEqual(saved.audioTracks, [h.track])
  const replacement = await h.service.createVideo('s', { sourcePath: 'original.mp4', replaceNodeId: h.node.id, durationMs: 8_000 })
  assert.equal(replacement.node.audioTracks, undefined, '换片不把旧声音错误地挂到新片')
  assert.deepEqual(replacement.node.versions?.at(-1)?.audioTracks, [h.track])
  assert.deepEqual(readFileSync(join(h.workspace, '.monkeyai/design/canvas', h.node.source!)), original)
  await h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', audioTracks: [h.track] } })
  await h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', audioTracks: null } })
  assert.equal((new CanvasStore().get(h.location).nodes.find(node => node.id === h.node.id) as typeof saved).audioTracks, undefined)
})

test('invalid video audio patches fail atomically at the persistence boundary', async t => {
  const h = await setup(t)
  const before = structuredClone(h.store.get(h.location))
  const bad = [
    [{ ...h.track, source: 'assets/audio/../../secret.wav' }], [{ ...h.track, source: 'https://evil.example/music.wav' }],
    [{ ...h.track, sourceStartMs: -1 }], [{ ...h.track, sourceEndMs: 7_000 }], [{ ...h.track, sourceEndMs: 1_000 }],
    [{ ...h.track, volume: 2.01 }], [{ ...h.track, volume: Number.NaN }], [{ ...h.track, muted: 'yes' }],
    [{ ...h.track, startMs: -1 }], [{ ...h.track, sourceDurationMs: Infinity }], [{ ...h.track, extra: true }],
    [h.track, h.track], Array.from({ length: VIDEO_AUDIO_MAX_TRACKS + 1 }, (_, index) => ({ ...h.track, id: `audio-${index}` })),
  ]
  for (const audioTracks of bad) await assert.rejects(h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', audioTracks } as never }))
  assert.deepEqual(h.store.get(h.location), before)
  await assert.rejects(h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', audioTracks: [h.track], clips: [{ id: 'image', source: 'assets/images/a.png', startMs: 0, durationMs: 1_000 }] } }))
  assert.deepEqual(h.store.get(h.location), before)
  await assert.rejects(h.service.importProjectSource('s', { nodeId: h.node.id, kind: 'video', sourcePath: 'original.mp4' }))
  await h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', locked: true } })
  await assert.rejects(h.service.importProjectSource('s', { nodeId: h.node.id, kind: 'audio', sourcePath: 'music.wav' }))
})

test('composition splits attached audio into independently editable persisted tracks at source-time intersections', async t => {
  const h = await setup(t)
  const muted = { ...h.track, id: 'voice', title: '配音', startMs: 3_000, sourceStartMs: 0, sourceEndMs: 3_000, volume: .4, muted: true }
  await h.service.apply('s', { type: 'node.update', nodeId: h.node.id, patch: { type: 'video', audioTracks: [h.track, muted], trimStartMs: 1_500, trimEndMs: 4_500 } })
  const composed = await h.service.composeMediaProject('s', { title: '配音工程', clips: [{ node_id: h.node.id, start_ms: 2_500 }] })
  const audio = composed.node.tracks.slice(1)
  assert.equal(audio.length, 2)
  assert.deepEqual(audio.map(track => [track.muted, track.clips.map(clip => clip.kind !== 'text' && [clip.startMs, clip.durationMs, clip.sourceStartMs, clip.sourceEndMs, clip.volume])]), [[false, [[2_500, 3_000, 2_000, 5_000, 1.5]]], [true, [[4_000, 1_500, 0, 1_500, .4]]]])
  const reopened = new CanvasStore().get(h.location).nodes.find(node => node.id === composed.node.id)
  assert.deepEqual(reopened, composed.node)
  const before = structuredClone(h.store.get(h.location))
  await assert.rejects(h.service.composeMediaProject('s', { title: '过多音轨', clips: Array.from({ length: 8 }, () => ({ node_id: h.node.id })) }))
  assert.deepEqual(h.store.get(h.location), before, '工程超上限不能静默丢音轨')
})
