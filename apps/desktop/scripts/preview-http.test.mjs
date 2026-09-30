import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PreviewHttp, presentPublishedMedia } from '../src/main/preview-http.ts'

test('published prototype HTML drops video controls and serves only workspace assets', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'preview-http-'))
  const preview = new PreviewHttp()
  try {
    writeFileSync(join(cwd, 'hero.mp4'), 'video-bytes')
    writeFileSync(join(cwd, 'slide.png'), 'image-bytes')
    writeFileSync(join(cwd, 'secret.txt'), 'nope')
    symlinkSync(join(cwd, 'hero.mp4'), join(cwd, 'linked.mp4'))
    const url = await preview.publish('scope', 'artifacts/index.html', '<head></head><video controls src="../hero.mp4"></video>', cwd)
    const page = await fetch(url)
    const html = await page.text()
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-security-policy') ?? '', /img-src 'self' data: blob: https:/)
    const slide = await fetch(new URL('../slide.png', url))
    assert.equal(slide.status, 200)
    assert.equal(slide.headers.get('content-type'), 'image/png')
    assert.equal(await slide.text(), 'image-bytes')
    assert.doesNotMatch(html.match(/<video\b[^>]*>/i)?.[0] ?? '', /\scontrols\b/i)
    assert.doesNotMatch(html.match(/<video\b[^>]*>/i)?.[0] ?? '', /\bautoplay\b/i)
    assert.match(html, /data-prototype-media/)
    const asset = await fetch(new URL('../hero.mp4', url))
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('content-type'), 'video/mp4')
    assert.equal(await asset.text(), 'video-bytes')
    assert.equal((await fetch(new URL('secret.txt', url))).status, 404)
    assert.equal((await fetch(new URL('linked.mp4', url))).status, 404)
    assert.equal(presentPublishedMedia(html), html)
  } finally {
    await preview.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})
