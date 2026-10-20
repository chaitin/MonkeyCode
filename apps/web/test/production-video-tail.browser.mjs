import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { chromium } from 'playwright'

// 纯本地合成：前2秒红、后2秒蓝，不读取用户素材或调用生成服务。
const directory = mkdtempSync(join(tmpdir(), 'monkeyai-tail-decode-'))
let browser
try {
  const path = join(directory, 'red-blue.mp4')
  const encoded = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=25:d=2', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=25:d=2', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]', '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(encoded.status, 0, encoded.stderr || encoded.error?.message)
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage()
  await page.goto(`${process.env.WEB_PREVIEW_URL ?? 'http://localhost:5180'}/test/text-whiteboard-preview.html`)
  const result = await page.evaluate(async bytes => {
    const { captureProductionVideoTail, captureProductionFrameAt } = await import('/src/features/design-canvas/production-video-tail.ts')
    const array = Uint8Array.from(atob(bytes), character => character.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([array], { type: 'video/mp4' }))
    const sample = async (cutMs, inPoint = false) => {
      const input = { nodeId: 'v', source: 'test.mp4', durationMs: 4000, trimStartMs: 0, trimEndMs: 4000, cutMs, members: [{ shotId: 's', sourceStartMs: 0, sourceEndMs: cutMs }] }
      const frame = inPoint ? await captureProductionFrameAt(url, cutMs) : await captureProductionVideoTail(url, input)
      const image = await createImageBitmap(await (await fetch(frame)).blob())
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
      const rgba = [...context.getImageData(100, 100, 1, 1).data]
      image.close()
      return rgba
    }
    try {
      const cut = await sample(2000), natural = await sample(4000), first = await sample(0, true), retainedStart = await sample(2500, true)
      let tooShort = ''
      try { await sample(6000) } catch (error) { tooShort = error.message }
      return { cut, natural, first, retainedStart, tooShort }
    } finally { URL.revokeObjectURL(url) }
  }, readFileSync(path).toString('base64'))
  assert.ok(result.cut[0] > 200 && result.cut[2] < 50, `2秒剪辑尾帧应为红色，而不是文件最后的蓝色：${result.cut}`)
  assert.ok(result.natural[2] > 200 && result.natural[0] < 50, `完整4秒尾帧应为蓝色：${result.natural}`)
  assert.match(result.tooShort, /短于剪辑区间/)
  assert.ok(result.first[0] > 200 && result.first[2] < 50, `原段实际0秒入点应为红色：${result.first}`)
  assert.ok(result.retainedStart[2] > 200 && result.retainedStart[0] < 50, `保留后段实际2.5秒入点应为蓝色，不能误用文件零点红色：${result.retainedStart}`)
  console.log('实际MP4解码通过：剪辑尾帧与自然结尾不同；修订取真实0秒/2.5秒入点而非计划图或统一零点；素材过短拒绝替代。')
} finally {
  await browser?.close()
  rmSync(directory, { recursive: true, force: true })
}
