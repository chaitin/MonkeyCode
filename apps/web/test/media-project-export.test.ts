import test from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({
  '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/asset' }) }) },
})
const { encodeWav, supportedVideoExportMime, drawSubtitle, exportMediaProjectWav } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as any

test('media project WAV encoder writes stereo PCM with a valid RIFF header', async () => {
  const left = new Float32Array([-1, -.5, 0, 1]), right = new Float32Array([1, .5, 0, -1])
  const blob = encodeWav({ numberOfChannels: 2, length: 4, sampleRate: 44_100, getChannelData: (channel: number) => channel ? right : left }) as Blob
  const view = new DataView(await blob.arrayBuffer())
  const text = (from: number, length: number) => String.fromCharCode(...Array.from({ length }, (_, index) => view.getUint8(from + index)))
  assert.equal(blob.type, 'audio/wav')
  assert.equal(text(0, 4), 'RIFF')
  assert.equal(text(8, 4), 'WAVE')
  assert.equal(view.getUint16(22, true), 2)
  assert.equal(view.getUint32(24, true), 44_100)
  assert.equal(view.getInt16(44, true), -32_768)
  assert.equal(view.getInt16(46, true), 32_767)
})

test('video project export picks a supported container and reports unsupported MP4', () => {
  const original = globalThis.MediaRecorder
  globalThis.MediaRecorder = class { static isTypeSupported(value: string) { return value.startsWith('video/webm') } } as any
  try {
    assert.match(supportedVideoExportMime('webm'), /^video\/webm/)
    assert.equal(supportedVideoExportMime('mp4'), undefined)
  } finally { globalThis.MediaRecorder = original }
})

test('subtitle renderer uses project text style and audio export honors cancellation', async () => {
  const calls: string[] = []
  const context = {
    save() {}, restore() {}, measureText: (value: string) => ({ width: value.length * 10 }), fillRect() {}, fillText: (value: string) => calls.push(value),
    font: '', textAlign: 'left', textBaseline: 'middle', fillStyle: '', globalAlpha: 1,
  }
  drawSubtitle(context, '第一行\n第二行', { fontFamily: 'Arial', fontSize: 48, fontWeight: 600, color: '#ffffff', textAlign: 'center', lineHeight: 1.3, letterSpacing: 0 }, 1280, 720)
  assert.deepEqual(calls, ['第一行', '第二行'])

  const controller = new AbortController(); controller.abort()
  const node = { projectKind: 'audio', tracks: [{ id: 'audio', kind: 'audio', name: '音频', clips: [{ id: 'clip', kind: 'audio', source: 'assets/audio/test.wav', startMs: 0, durationMs: 1_000 }] }] }
  await assert.rejects(exportMediaProjectWav('s', '.monkeyai/design/s', node, { signal: controller.signal }), (error: DOMException) => error.name === 'AbortError')
})
