import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CAPTURE_MAX_BYTES, CAPTURE_MAX_WIDTH, encodeCapture } from '../src/main/capture.ts'

// 假的 NativeImage：记录 resize 调用，PNG 和 JPEG 的字节数由用例指定
function image({ width = 1440, height = 900, png = 1024, jpeg = 256 } = {}, calls = []) {
  return {
    getSize: () => ({ width, height }),
    resize: (options) => { calls.push(options); return image({ width: options.width, height: Math.round(height * options.width / width), png, jpeg }, calls) },
    toPNG: () => Buffer.alloc(png, 1),
    toJPEG: (quality) => { calls.push({ quality }); return Buffer.alloc(jpeg, 2) },
  }
}

test('a window that fits the limits is sent as PNG at its own size', () => {
  const calls = []
  const result = encodeCapture(image({}, calls))
  assert.equal(result.mimeType, 'image/png')
  assert.ok(result.data instanceof Uint8Array)
  assert.equal(result.data.byteLength, 1024)
  assert.deepEqual(calls, [], 'no resize and no JPEG encode')
})

test('a wider capture is scaled down to the width limit before encoding', () => {
  const calls = []
  encodeCapture(image({ width: 5120, height: 2880 }, calls))
  assert.deepEqual(calls, [{ width: CAPTURE_MAX_WIDTH }])
})

test('a PNG over the feedback limit falls back to JPEG; a JPEG still over it is refused', () => {
  const calls = []
  const result = encodeCapture(image({ png: CAPTURE_MAX_BYTES + 1, jpeg: 4096 }, calls))
  assert.equal(result.mimeType, 'image/jpeg')
  assert.equal(result.data.byteLength, 4096)
  assert.deepEqual(calls, [{ quality: 85 }])
  assert.equal(encodeCapture(image({ png: CAPTURE_MAX_BYTES })).mimeType, 'image/png', 'exactly at the limit still passes as PNG')
  // 失败原因是共享错误码，页面据此给出统一文案
  assert.throws(() => encodeCapture(image({ png: CAPTURE_MAX_BYTES + 1, jpeg: CAPTURE_MAX_BYTES + 1 })), /^Error: capture_failed$/)
  assert.throws(() => encodeCapture(image({ width: 0, height: 0 })), /^Error: capture_failed$/)
  assert.throws(() => encodeCapture(image({ png: 0, jpeg: 0 })), /^Error: capture_failed$/)
})
