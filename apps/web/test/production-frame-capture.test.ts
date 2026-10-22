import assert from 'node:assert/strict'
import test from 'node:test'
import { createSourceLoader } from './helpers/load-source.ts'

test('revision frame capture preserves exact source timing without silent clamping', async () => {
  const calls: any[] = []
  const loader = createSourceLoader({ './video-frame-source': { captureVideoFrames: async (url: string, times: number[], options: any) => { calls.push({ url, times, options }); options.onFrame(0, 'data:image/jpeg;base64,actual') } } })
  const { captureProductionFrameAt } = loader.load(loader.source('features/design-canvas/production-frame-capture.ts'))
  assert.equal(await captureProductionFrameAt('actual.mp4', 1999), 'data:image/jpeg;base64,actual')
  assert.deepEqual(calls[0].times, [1999])
  assert.equal(calls[0].options.endPaddingMs, 1)
  assert.equal(calls[0].options.strictTime, true)
  assert.equal(calls.length, 1)
})
