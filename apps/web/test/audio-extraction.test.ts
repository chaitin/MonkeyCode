import test from 'node:test'
import assert from 'node:assert/strict'
import { detectVideoContainer } from '../src/features/design-canvas/media-container.ts'
import { extractedAudioName, silentVideoName } from '../src/features/design-canvas/audio-extraction.ts'

test('audio separation preserves MP4 and WebM container families', () => {
  assert.equal(detectVideoContainer(Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])), 'video/mp4')
  assert.equal(detectVideoContainer(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3])), 'video/webm')
  assert.equal(detectVideoContainer(Uint8Array.from([0x52, 0x49, 0x46, 0x46])), undefined)
  assert.equal(silentVideoName('产品.mp4', 'video/mp4'), '产品-无声.mp4')
  assert.equal(silentVideoName('产品.webm', 'video/webm'), '产品-无声.webm')
  assert.equal(extractedAudioName('产品.webm'), '产品-音频.wav')
})
