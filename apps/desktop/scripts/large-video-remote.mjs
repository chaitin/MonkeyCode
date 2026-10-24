/**
 * [INPUT]: 完整真实大视频、实际 RemoteFiles/MediaProxy、Chromium 和模拟远程 HTTP 设备。
 * [OUTPUT]: 分段续签下载散列、远端播放/跳转、票据隔离、撤销和取消/变化失败保留旧文件的证据。
 * [POS]: 本机模拟远程设备的端到端验收，不冒充跨设备或真实账号验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { createReadStream, readFileSync, existsSync } from 'node:fs'
import { stat, writeFile, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { RemoteFiles } from '../src/main/remote-files.ts'
import { MediaProxy } from '../src/main/media-proxy.ts'
const require = createRequire(new URL('../../web/package.json', import.meta.url))
const { chromium } = require('playwright')
const root = fileURLToPath(new URL('../../../', import.meta.url))
const source = resolve(process.env.VIDEO_TEST_SOURCE ?? join(root, '.cache/video-risk-tests/media/.monkeyai/media/generated/bunny.mp4'))
const output = join(root, '.cache/video-risk-tests/evidence'), size = (await stat(source)).size
assert.ok(size > 200 * 1024 * 1024)
const vector = JSON.parse(readFileSync(new URL('../../../packages/contract/vectors/file-grants.json', import.meta.url), 'utf8'))
const authorization = vector.claims.authorization
const target = { serverId: authorization.server_id, userId: authorization.owner_user_id, machineId: authorization.machine_id }
const token = 'native-only-ticket-'.repeat(3), requests = [], checks = []
let stall = false, changed = false, started
const server = createServer((request, response) => {
  if (request.url === '/preview') { response.setHeader('Content-Type', 'text/html'); response.end('<title>模拟远程设备大视频</title><body></body>'); return }
  if (!request.url?.startsWith('/api/v1/endpoints/')) { response.writeHead(404).end(); return }
  assert.equal(request.headers.authorization, `Bearer ${token}`)
  const range = request.headers.range, match = range?.match(/^bytes=(\d+)-(\d*)$/)
  const start = match ? Number(match[1]) : 0, end = Math.min(size - 1, match?.[2] ? Number(match[2]) : size - 1)
  const record = { method: request.method, start, end, range }; requests.push(record)
  response.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', ETag: changed && start > 0 ? 'changed' : 'original', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) })
  if (request.method === 'HEAD') { response.end(); return }
  if (stall) { response.write(Buffer.alloc(1024)); started?.(); return }
  const stream = createReadStream(source, { start, end }); stream.pipe(response); response.on('close', () => stream.destroy())
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const origin = `http://127.0.0.1:${server.address().port}`
const endpoint = { httpBase: `${origin}/api/v1/endpoints/${target.machineId}/proxy/`, token, target: { ...target, transport: 'relay', name: '模拟设备' }, filesOrigin: origin }
const fileRef = { ...target, sessionId: 'session', path: 'bunny.mp4' }
let renewals = 0
const link = purpose => {
  const claims = { ...vector.claims, session_id: fileRef.sessionId, path: fileRef.path, purpose }
  const grant = `fg1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${'a'.repeat(86)}`
  return { fileRef, url: `${origin}/endpoints/${target.machineId}/files/${grant}/bunny.mp4`, expires_at: '2026-10-23T23:59:59Z', expires_in: 299 }
}
const files = new RemoteFiles({ target, assertCurrent: () => {}, endpoint: async () => endpoint, fetch: globalThis.fetch, renew: async (_ref, purpose) => { renewals++; return link(purpose) } })
const proxy = new MediaProxy()
const hash = async path => { const digest = createHash('sha256'); for await (const chunk of createReadStream(path)) digest.update(chunk); return digest.digest('hex') }
const verify = async (name, run) => { await run(); checks.push(name); console.log('通过', name) }
let browser
try {
  await verify('模拟远端真实大文件按4MiB续签分段下载且散列相同', async () => {
    const destination = join(output, 'remote-bunny.mp4')
    await files.save(files.choose(fileRef, destination), link('download'))
    assert.equal(await hash(destination), await hash(source)); assert.ok(renewals > 150)
    assert.ok(requests.filter(item => item.method === 'GET').every(item => item.end - item.start + 1 <= 4 * 1024 * 1024))
  })
  await verify('模拟远端大视频经回环代理实际解码、跳转且不向网页暴露票据', async () => {
    const address = await proxy.create((request, signal) => files.asset(link('resource'), 'video/mp4', request, signal))
    assert.match(new URL(address).pathname, /^\/[a-f0-9]{64}\/video$/)
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    browser = await chromium.launch({ executablePath, headless: true })
    const page = await browser.newPage(); const visible = []
    page.on('request', request => visible.push({ url: request.url(), headers: request.headers() }))
    await page.goto(`${origin}/preview`)
    await page.evaluate(url => { const video = document.createElement('video'); video.src = url; video.controls = true; video.muted = true; document.body.append(video) }, address)
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
    assert.equal(await page.locator('video').evaluate(video => video.videoWidth), 1920)
    for (const time of [590, 120]) {
      await page.locator('video').evaluate((video, time) => { video.currentTime = time }, time)
      await page.waitForFunction(time => { const video = document.querySelector('video'); return video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - time) < 1 }, time)
    }
    await page.locator('video').evaluate(video => video.play())
    assert.ok(visible.every(item => !item.headers.authorization && !item.url.includes('fg1.') && !item.url.includes(token)))
    await page.screenshot({ path: join(output, 'remote-playback.png') })
    await page.locator('video').evaluate(video => { video.pause(); video.removeAttribute('src'); video.load() })
    proxy.release(address); assert.equal((await fetch(address)).status, 404)
  })
  const destination = join(output, 'preserved-remote.mp4'); await writeFile(destination, 'original')
  await verify('取消模拟远端卡住的下载会清理半成品而不替换原件', async () => {
    stall = true
    const entered = new Promise(resolveStarted => { started = resolveStarted })
    const id = files.choose(fileRef, destination), saving = files.save(id, link('download'))
    const rejected = assert.rejects(saving)
    await entered; await files.cancel(id); await rejected; stall = false
    assert.equal(await readFile(destination, 'utf8'), 'original')
  })
  await verify('模拟远端读取期间文件变化拒绝混合字节', async () => {
    changed = true
    await assert.rejects(files.save(files.choose(fileRef, destination), link('download')), /file_changed/)
    assert.equal(await readFile(destination, 'utf8'), 'original')
  })
  assert.deepEqual((await readdir(output)).filter(name => name.endsWith('.part')), [])
  await writeFile(join(output, 'remote-results.json'), JSON.stringify({ source, size, checks, renewals, requests, limitation: '本机模拟设备，不是真实跨设备账号授权验收' }, null, 2))
} finally { await browser?.close(); proxy.close(); await files.close(); server.closeAllConnections(); server.close() }
