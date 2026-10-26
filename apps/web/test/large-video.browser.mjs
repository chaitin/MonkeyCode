/**
 * [INPUT]: 完整官方大视频、实际 GeneratedVideo、Chromium 和生产 Go 文件入口。
 * [OUTPUT]: 首尾 Range、懒加载、跳转/节流、互斥/离屏、续签、异常、下载散列和内存指标的证据。
 * [POS]: 手动端到端回归，不使用填充文件假装真实视频；错误/弱网单独标明故障注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite'), { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url)), root = resolve(web, '../..')
const workspace = resolve(process.env.VIDEO_TEST_WORKSPACE ?? join(root, '.cache/video-risk-tests/media'))
const output = join(root, '.cache/video-risk-tests/evidence'); mkdirSync(output, { recursive: true })
const source = join(workspace, '.monkeyai/media/generated/bunny.mp4')
assert.ok(statSync(source).size > 200 * 1024 * 1024, '必须使用完整、超过旧上限的真实视频')
const hash = async path => { const h = createHash('sha256'); for await (const chunk of createReadStream(path)) h.update(chunk); return h.digest('hex') }
const go = spawn('go', ['test', './internal/httpserver', '-run', '^TestLargeMediaBrowserHarness$', '-v', '-count=1'], { cwd: join(root, 'apps/runtime'), env: { ...process.env, MONKEYAI_VIDEO_TEST_WORKSPACE: workspace }, stdio: ['ignore', 'pipe', 'pipe'] })
let goLog = '', backend, browser, server
const summary = { source: { path: source, bytes: statSync(source).size }, checks: [], requests: [], errors: [], metrics: [] }
const check = async (name, run) => { await run(); summary.checks.push({ name, passed: true }); console.log('通过', name) }
try {
  backend = await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error('Go 文件服务启动超时')), 30_000)
    go.stdout.on('data', data => { goLog += data; const match = goLog.match(/VIDEO_TEST_SERVER=(http:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolveReady(match[1]) } })
    go.stderr.on('data', data => { goLog += data })
    go.once('exit', code => { clearTimeout(timer); reject(new Error(`Go 服务退出 ${code}: ${goLog}`)) })
  })
  console.log('Go 文件服务已就绪', backend)
  let linkCount = 0, expireThrough = 0, firstExpired = false
  const faultState = { denied: false }
  server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'node_modules/.vite'), logLevel: 'error', optimizeDeps: { entries: ['test/large-video-preview.html'] }, server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'real-media-service', configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url, 'http://test.local')
      if (url.pathname === '/video-link') {
        const id = ++linkCount, mode = url.searchParams.get('mode')
        const endpoint = new URL('/link', backend); endpoint.searchParams.set('path', url.searchParams.get('path'))
        if (url.searchParams.get('purpose') === 'download') endpoint.searchParams.set('download', '1')
        const result = await (await fetch(endpoint)).json()
        const target = `/video-api${result.url}${result.url.includes('?') ? '&' : '?'}mode=${mode}&id=${id}`
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ url: target })); return
      }
      if (!url.pathname.startsWith('/video-api/')) { next(); return }
      const mode = url.searchParams.get('mode'), id = Number(url.searchParams.get('id'))
      const record = { method: request.method, mode, id, range: request.headers.range, status: 0, bytes: 0 }; summary.requests.push(record)
      if (mode === 'missing' || mode === 'denied' || mode === 'oversize') {
        record.status = mode === 'missing' ? 404 : mode === 'denied' ? 403 : 413; response.writeHead(record.status).end(); return
      }
      if (mode === 'expired' && request.method === 'GET' && !firstExpired) { firstExpired = true; expireThrough = id }
      if (mode === 'expired' && id <= expireThrough) { record.status = 403; response.writeHead(403).end(); return }
      if (mode === 'offline' && faultState.denied) { record.status = 503; response.writeHead(503).end(); return }
      const upstream = new URL(url.pathname.slice('/video-api'.length), backend); upstream.search = url.search
      const proxy = httpRequest(upstream, { method: request.method, headers: { ...(request.headers.range ? { Range: request.headers.range } : {}) } }, incoming => {
        record.status = incoming.statusCode; response.writeHead(incoming.statusCode, incoming.headers)
        incoming.on('data', chunk => { record.bytes += chunk.length })
        incoming.pipe(response)
      })
      proxy.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end() })
      response.on('close', () => proxy.destroy()); proxy.end()
    })
  } }] })
  console.log('Vite 服务配置完成')
  await server.listen(); const origin = server.resolvedUrls.local[0]
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  console.log('准备启动 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1180, height: 840 }, acceptDownloads: true })
  page.setDefaultTimeout(30_000); page.on('pageerror', error => summary.errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  const open = async query => { console.log('打开场景', query); await page.goto(new URL(`/test/large-video-preview.html?${query}`, origin).href); await page.locator('video').first().waitFor() }
  const ready = () => page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  const play = async (index = 0) => { await page.locator('video').nth(index).evaluate(video => { video.muted = true; return video.play() }) }
  const metrics = async name => {
    const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable')
    const result = await cdp.send('Performance.getMetrics'); summary.metrics.push({ name, values: result.metrics.filter(value => /JSHeap|Nodes|Documents/.test(value.name)) }); await cdp.detach()
  }
  await check('真实大视频首帧与按需读取', async () => {
    await open('mode=bunny'); await ready()
    assert.equal(await page.locator('video').evaluate(video => video.videoWidth), 1920)
    assert.equal(await page.locator('video').evaluate(video => video.autoplay), false)
    const bytes = summary.requests.filter(r => r.method === 'GET').reduce((n, r) => n + r.bytes, 0)
    assert.ok(bytes < statSync(source).size / 4, `首帧不应下载整片: ${bytes}`)
    await page.screenshot({ path: join(output, 'large-video-loaded.png') }); await metrics('metadata')
  })
  await check('多位置跳转与快速拖动', async () => {
    for (const time of [120, 360, 590, 10]) {
      await page.locator('video').evaluate((video, time) => { video.currentTime = time }, time)
      await page.waitForFunction(time => { const v = document.querySelector('video'); return v && !v.seeking && Math.abs(v.currentTime - time) < 1 && v.readyState >= 2 }, time)
    }
    await page.locator('input[aria-label="视频播放位置"]').evaluate(input => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      for (let n = 0; n < 60; n++) { setter.call(input, String(100 + n)); input.dispatchEvent(new Event('input', { bubbles: true })) }
      input.dispatchEvent(new Event('pointerup', { bubbles: true }))
    })
    await page.waitForFunction(() => { const video = document.querySelector('video'); return !video.seeking && Math.abs(video.currentTime - 159) < 1 })
    await metrics('seeking')
  })
  await check('离屏暂停、资源释放与返回恢复', async () => {
    await page.locator('video').evaluate(video => { video.currentTime = 200 }); await play()
    await page.waitForFunction(() => document.querySelector('video').currentTime > 200)
    await page.getByText('滚动释放验收').scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('video')?.paused === true)
    await page.waitForFunction(() => !document.querySelector('video'), { timeout: 20_000 })
    await page.evaluate(() => scrollTo(0, 0)); await page.locator('video').waitFor(); await ready()
    assert.ok(await page.locator('video').evaluate(video => video.currentTime >= 200))
    assert.equal(await page.locator('video').evaluate(video => video.paused), true)
  })
  await check('多视频互斥播放', async () => {
    await open('mode=bunny&multiple=1'); await page.waitForFunction(() => document.querySelectorAll('video').length === 3); await play(0); await play(1)
    assert.equal(await page.locator('video').nth(0).evaluate(video => video.paused), true)
    assert.equal(await page.locator('video').nth(1).evaluate(video => video.paused), false)
  })
  await check('过期播放地址自动续签', async () => { await open('mode=expired'); await ready(); assert.ok(firstExpired); assert.ok(linkCount > expireThrough) })
  await check('尾部元数据真实视频', async () => { await open('mode=tail'); await ready(); await play(); await page.screenshot({ path: join(output, 'tail-metadata.png') }) })
  await check('4K 60fps真实画面派生样本', async () => { await open('mode=4k'); await ready(); await play(); assert.equal(await page.locator('video').evaluate(video => video.videoWidth), 3840); await metrics('4k'); await page.screenshot({ path: join(output, '4k60.png') }) })
  for (const [mode, text] of [['missing', '视频文件不存在'], ['denied', '没有读取此视频的权限'], ['oversize', '执行设备仍限制此文件大小'], ['corrupt', '当前设备无法解码此视频']]) {
    await check(`明确失败提示（${mode}）`, async () => {
      await page.goto(new URL(`/test/large-video-preview.html?mode=${mode}`, origin).href)
      await page.getByRole('alert').filter({ hasText: text }).waitFor(); assert.equal(await page.locator('.message-video-download').isEnabled(), true)
    })
  }
  await check('弱网与断网恢复（故障注入）', async () => {
    await open('mode=offline'); await ready()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1024 * 1024, uploadThroughput: 1024 * 1024 })
    await page.locator('video').evaluate(video => { video.currentTime = 400 }); await play()
    await page.waitForFunction(() => document.querySelector('video').currentTime > 400)
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await page.locator('video').evaluate(video => { video.currentTime = 50; video.dispatchEvent(new Event('waiting')) })
    await page.locator('[role=status]').filter({ hasText: '正在缓冲' }).waitFor()
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); await cdp.detach()
    await page.locator('video').evaluate(video => video.dispatchEvent(new Event('error'))); await ready()
  })
  await check('大视频浏览器流式下载与完整散列', async () => {
    await open('mode=bunny'); await ready(); await metrics('before-download')
    const downloading = page.waitForEvent('download'); await page.locator('.message-video-download').click(); const download = await downloading
    const destination = join(output, 'downloaded-bunny.mp4'); await download.saveAs(destination)
    summary.source.sha256 = await hash(source); assert.equal(await hash(destination), summary.source.sha256)
    assert.equal(statSync(destination).size, statSync(source).size); await metrics('after-download')
  })
  assert.deepEqual(summary.errors, [])
} finally {
  writeFileSync(join(output, 'browser-results.json'), JSON.stringify(summary, null, 2))
  await browser?.close(); await server?.close()
  if (backend) await fetch(new URL('/stop', backend)).catch(() => {})
  else go.kill('SIGTERM')
  writeFileSync(join(output, 'go-service.log'), goLog)
}
console.log('真实大视频浏览器验收完成', output)
