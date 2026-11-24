/**
 * [INPUT]: 文件头和 WebP 块字节。
 * [OUTPUT]: 验证 GIF、动态 WebP、MP4、WebM 与 QuickTime 的本地判定，以及壁纸引用校验。
 * [POS]: node apps/web/test/background-motion.test.ts；不解码、不访问网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCustomBackground, parseWallpaperRef } from '@monkeyai/host-bridge'
import { isAnimatedWebp, isGif, isMp4, isWebm, mp4Brand } from '../src/shared/theme/background-motion.ts'

const text = (value: string) => Uint8Array.from(value, char => char.charCodeAt(0))

function webp(animated: boolean): Uint8Array {
  const chunk = (tag: string, payload = new Uint8Array()) => {
    const bytes = new Uint8Array(8 + payload.length + (payload.length % 2))
    bytes.set(text(tag))
    bytes[4] = payload.length
    bytes.set(payload, 8)
    return bytes
  }
  const body = [chunk('VP8X', new Uint8Array(10)), ...(animated ? [chunk('ANIM', new Uint8Array(4))] : []), chunk('VP8 ', new Uint8Array(3))]
  const size = body.reduce((sum, part) => sum + part.length, 4)
  const file = new Uint8Array(12 + size - 4)
  file.set(text('RIFF'))
  file[4] = size & 255
  file[5] = (size >> 8) & 255
  file.set(text('WEBP'), 8)
  let offset = 12
  for (const part of body) {
    file.set(part, offset)
    offset += part.length
  }
  return file
}

test('gif, animated webp, mp4 and webm are recognized without treating quicktime as mp4', () => {
  assert.equal(isGif(text('GIF89a')), true)
  assert.equal(isGif(text('GIF87a')), true)
  assert.equal(isGif(text('PNG89a')), false)
  assert.equal(isAnimatedWebp(webp(true)), true)
  assert.equal(isAnimatedWebp(webp(false)), false)
  const mp4 = new Uint8Array(16)
  mp4.set(text('ftyp'), 4)
  mp4.set(text('isom'), 8)
  assert.equal(isMp4(mp4), true)
  assert.equal(mp4Brand(mp4), 'isom')
  const mov = new Uint8Array(16)
  mov.set(text('ftyp'), 4)
  mov.set(text('qt  '), 8)
  assert.equal(isMp4(mov), false)
  assert.equal(isWebm(Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3)), true)
  assert.equal(isWebm(text('GIF89a')), false)
})

test('wallpaper refs stay local and do not accept remote or svg payloads', () => {
  const image = 'wallpaper:image:4b1c2d3e-5f60-4123-8abc-def012345678'
  const background = { image, opacity: 25, blur: 3, x: 50, y: 50 }
  assert.deepEqual(parseWallpaperRef(image), { kind: 'image', id: '4b1c2d3e-5f60-4123-8abc-def012345678' })
  assert.equal(isCustomBackground(background), true)
  assert.equal(isCustomBackground({ ...background, rotation: 90 }), false)
  const still = { ...background, image: 'data:image/webp;base64,UklGRg==' }
  for (const rotation of [0, 90, 180, 270]) assert.equal(isCustomBackground({ ...still, rotation }), true)
  for (const rotation of [-90, 45, 360, '90', undefined]) assert.equal(isCustomBackground({ ...still, rotation }), false)
  assert.equal(isCustomBackground({ ...still, extra: 90 }), false)
  assert.equal(isCustomBackground({ ...background, image: 'wallpaper:video:not-a-uuid' }), false)
  assert.equal(isCustomBackground({ ...background, image: 'https://example.invalid/live.mp4' }), false)
  assert.equal(isCustomBackground({ ...background, image: 'data:image/gif;base64,R0lG' }), false)
})
