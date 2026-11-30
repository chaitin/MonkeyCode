/**
 * [INPUT]: 随包词表、真实媒体导出器、Chromium 或 Electron 22，以及 ffmpeg 和 ffprobe。
 * [OUTPUT]: 验证即时错误、保留任务的十语切换和显式重试。解码混音与分离产物，核对容器、剪辑区间、原始声音和分离错误。
 * [POS]: 桌面媒体导出浏览器回归。测试工作区仅含合成的视频和两种不同频率的声音。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { DESIGN_CANVAS_CHANGED } from '@monkeyai/protocol'
import { CanvasStore } from '../../design-provider/src/canvas/store.ts'
import { DesignCanvasService } from '../../design-provider/src/canvas/service.ts'
import { canvasMediaUpload } from '../../design-provider/src/canvas/media-upload.ts'
import { UI_TOOLS, uiTools } from '../../design-provider/src/ui.ts'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const require = createRequire(import.meta.url)
const { chromium, _electron } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const legacy = process.argv.includes('--electron22')
const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-export-locale-'))
const outDir = join(temporary, legacy ? 'dist-win7' : 'dist')
const entry = 'test/media-export-preview.html'
const config = { root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', mode: legacy ? 'win7' : 'production' }
const ffmpeg = args => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args])
function verifyMix(file) {
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]))
  const video = info.streams.find(track => track.codec_type === 'video')
  assert.deepEqual([video.width, video.height], [160, 90])
  assert.ok(Math.abs(Number(info.format.duration) - 1.5) < 0.08, info.format.duration)
  assert.ok(info.streams.some(track => track.codec_type === 'audio'))
  const raw = ffmpeg(['-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '24000', '-f', 'f32le', '-'])
  const rate = 24000, samples = 4800
  function amplitude(start, hz) {
    let sin = 0, cos = 0
    for (let index = 0; index < samples; index++) {
      const value = raw.readFloatLE(4 * (Math.round(start * rate) + index))
      const phase = 2 * Math.PI * hz * index / rate
      sin += value * Math.sin(phase)
      cos += value * Math.cos(phase)
    }
    return 2 * Math.hypot(sin, cos) / samples
  }
  const levels = [0.15, 0.65, 1.15].map(time => [amplitude(time, 440), amplitude(time, 880)])
  for (const [original] of levels) assert.ok(original > 0.015, JSON.stringify(levels))
  assert.ok(levels[1][1] > 0.015 && Math.max(levels[0][1], levels[2][1]) < levels[1][1] / 8, JSON.stringify(levels))
  console.log('导出文件', video.width, '×', video.height, info.format.duration, '秒，原声与附加音轨振幅', JSON.stringify(levels))
}

await build({ ...config, build: { outDir, reportCompressedSize: false, cssCodeSplit: !legacy, rollupOptions: { input: join(root, entry) } } })
if (legacy) await buildWin7Css(outDir, { reportFile: join(temporary, 'css.json'), pages: [entry] })
const media = join(outDir, 'qa-media')
mkdirSync(media)
ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
  '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '6', '-c:a', 'libopus', join(media, 'source.webm')])
ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', join(media, 'added.wav')])
const source = join(media, 'source.webm')
ffmpeg(['-i', source, '-map', '0:v:0', '-c', 'copy', join(media, 'silent.webm')])
ffmpeg(['-i', source, '-map', '0:a:0', '-c', 'copy', join(media, 'voice.webm')])
ffmpeg(['-i', source, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'libopus', '-t', '2', join(media, 'quiet-track.webm')])
ffmpeg(['-i', source, '-c', 'copy', join(media, 'source.mp4')])
writeFileSync(join(media, 'wrong.bin'), 'invalid container')
const providerRequire = createRequire(new URL('../../design-provider/package.json', import.meta.url))
const { startLoopbackMcp, UiMcpEndpoint } = providerRequire('@monkeyai/capability-kit')
const location = { workspace: temporary, canvasId: 'split-test' }
const sessions = { context: async () => ({ cwd: temporary, payload: { canvasId: location.canvasId } }) }
const store = new CanvasStore()
store.create(temporary, { id: location.canvasId, title: '分离音频' })
const canvas = new DesignCanvasService(sessions, store)
const { node: original } = await canvas.createVideo('media-qa', { sourcePath: relative(temporary, source), title: 'مشهد · Café.webm', x: 0, y: 0, width: 160, height: 90, durationMs: 2000 })
let changes = 0, binaryFailure = 0
const handle = uiTools({ canvas, sessions, notify(method) { if (method === DESIGN_CANVAS_CHANGED) changes++ } })
const tools = UI_TOOLS.filter(tool => ['canvas_export_upload', 'canvas_import_extracted_media'].includes(tool.name))
const endpoint = new UiMcpEndpoint({ name: 'split-test', version: '1', tools, call: handle })
const route = '/mcp'
const binary = canvasMediaUpload(canvas)
const provider = await startLoopbackMcp({
  name: 'split-test', authenticate: token => token === 'preview', routes: { [route]: endpoint.route },
  binaryRoutes: { [route]: { ...binary, handle(req, res, bytes) {
    if (binaryFailure && bytes.subarray(0, 4).toString() === 'RIFF') { res.writeHead(binaryFailure).end(); return }
    return binary.handle(req, res, bytes)
  } } },
})
let reads = 0
const server = await preview({ ...config, build: { outDir }, preview: {
  host: '127.0.0.1', port: 0,
  proxy: { '/cap/monkeyai-design/mcp': {
    target: new URL(provider.url(route)).origin, changeOrigin: true, rewrite: () => route,
    configure(proxy) { proxy.on('proxyReq', request => request.removeHeader('origin')) },
  } },
}, plugins: [{
  name: 'missing-media-fixture',
  configurePreviewServer(instance) {
    instance.middlewares.use('/qa-media/missing.wav', (_request, response) => { reads++; response.writeHead(404).end() })
  },
}] })
let browser, app
try {
  let page
  if (legacy) {
    const main = join(temporary, 'electron22.cjs')
    writeFileSync(main, "const { app, BrowserWindow } = require('electron')\napp.setPath('userData', " + JSON.stringify(join(temporary, 'profile')) +
      ")\napp.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } }).loadURL('about:blank') })")
    const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url))
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment() })
    page = await app.firstWindow()
  } else {
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
    browser = await chromium.launch({ executablePath, headless: true })
    page = await browser.newPage()
  }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.resolvedUrls.local[0] + entry)
  const lang = page.getByLabel('验收语言')
  const notice = page.locator('[data-sonner-toast] [data-title]')
  const status = page.locator('.media-project-export-status-trigger')
  const detail = page.locator('.media-project-export-status-error')
  const name = 'Café · لقطة (07).wav'
  await page.getByText('导出缺失素材', { exact: true }).click()
  await page.locator('.media-project-export-status.is-failed').waitFor()
  for (const { value } of DESKTOP_LOCALES) {
    await lang.selectOption(value)
    await page.waitForFunction(value => document.documentElement.lang === value, value)
    const copy = require('../src/shared/i18n/locales/' + value + '.ts').default.mediaExport
    await page.getByText('验证源格式', { exact: true }).click()
    await notice.and(page.getByText(copy.errors.sourceFormat, { exact: true })).first().waitFor()
    assert.equal(await status.getAttribute('title'), copy.errors.readClip.replace('{{name}}', name).replace('{{status}}', '404'))
    assert.equal(reads, 1)
  }
  const description = page.locator('[data-sonner-toast] [data-description]')
  const split = options => page.evaluate(args => window.splitFixture(args), options)
  for (const { value } of DESKTOP_LOCALES) {
    await lang.selectOption(value)
    await page.waitForFunction(value => document.documentElement.lang === value, value)
    const copy = require('../src/shared/i18n/locales/' + value + '.ts').default.videoEdit
    assert.equal(await split({ source: 'silent.webm' }), null)
    await description.and(page.getByText(copy.extraction.noAudio, { exact: true })).first().waitFor()
  }
  const copy = require('../src/shared/i18n/locales/ar.ts').default.videoEdit.extraction
  for (const [options, reason] of [
    [{ source: 'voice.webm' }, copy.noVideo],
    [{ source: 'wrong.bin' }, copy.format],
    [{ source: 'source.webm', startMs: 3000 }, copy.range],
  ]) {
    assert.equal(await split(options), null)
    await description.and(page.getByText(reason, { exact: true })).first().waitFor()
  }
  const quiet = await split({ source: 'quiet-track.webm', startMs: 250, endMs: 1250 })
  assert.ok(quiet && Math.abs(quiet.durationMs - 1000) < 30, '即便音轨中只有静音，也应提取出有效 WAV')
  await page.evaluate(files => { URL.revokeObjectURL(files.audio.url); URL.revokeObjectURL(files.video.url) }, quiet)
  if (legacy) assert.equal(await page.evaluate(() => typeof AbortSignal.any), 'undefined')
  for (const ext of ['webm', 'mp4']) {
    const files = await split({ source: 'source.' + ext, startMs: 250, endMs: 1250, importPair: true })
    assert.ok(files, '应生成音频和无声视频')
    assert.ok(Math.abs(files.durationMs - 1000) < 30, String(files.durationMs))
    assert.equal(files.video.name, 'مشهد · Café-' + copy.names.silent + '.' + ext)
    assert.equal(files.audio.name, 'مشهد · Café-' + copy.names.audio + '.wav')
    const nodes = store.get(location).nodes
    assert.deepEqual(nodes.find(node => node.id === original.id), original)
    const pair = nodes.slice(-2)
    assert.deepEqual(pair.map(node => node.title), [files.video.name, files.audio.name])
    for (const kind of ['video', 'audio']) {
      const bytes = await page.evaluate(async url => {
        const buffer = await (await fetch(url)).arrayBuffer()
        URL.revokeObjectURL(url)
        return Array.from(new Uint8Array(buffer))
      }, files[kind].url)
      const path = join(temporary, ext + '-' + files[kind].name)
      writeFileSync(path, Buffer.from(bytes))
      const node = pair.find(item => item.type === kind)
      assert.equal(node.durationMs, files.durationMs)
      assert.deepEqual(readFileSync(join(temporary, '.monkeyai/design', location.canvasId, node.source)), Buffer.from(bytes))
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path]))
      assert.equal(info.streams.length, 1)
      assert.equal(info.streams[0].codec_type, kind)
      assert.ok(Math.abs(Number(info.format.duration) - 1) < 0.08, info.format.duration)
      if (kind === 'video') {
        assert.equal(info.streams[0].codec_name, 'vp9')
        assert.deepEqual([info.streams[0].width, info.streams[0].height], [160, 90])
        assert.ok(info.format.format_name.includes(ext === 'mp4' ? 'mp4' : 'webm'))
      } else {
        assert.equal(info.streams[0].codec_name, 'pcm_s16le')
        const pcm = ffmpeg(['-i', path, '-map', '0:a:0', '-ac', '1', '-ar', '24000', '-f', 'f32le', '-'])
        let energy = 0
        for (let i = 0; i < pcm.length; i += 4) energy += pcm.readFloatLE(i) ** 2
        assert.ok(Math.sqrt(energy / (pcm.length / 4)) > 0.04)
      }
    }
    console.log('音视频分离通过', ext, files.durationMs, files.audio.name, files.video.name)
  }
  assert.equal(changes, 2)
  const beforeFailure = store.get(location)
  for (const [index, { value }] of DESKTOP_LOCALES.entries()) {
    await lang.selectOption(value)
    await page.waitForFunction(value => document.documentElement.lang === value, value)
    binaryFailure = [400, 413, 503][index % 3]
    const reason = binaryFailure === 400 ? 'uploadRejected' : binaryFailure === 413 ? 'uploadPartTooLarge' : 'uploadHttp'
    const expected = require('../src/shared/i18n/locales/' + value + '.ts').default.mediaExport.errors[reason].replace('{{status}}', String(binaryFailure))
    assert.equal(await split({ source: 'source.webm', importPair: true }), null)
    await description.and(page.getByText(expected, { exact: true })).first().waitFor()
    assert.deepEqual(store.get(location), beforeFailure)
  }
  binaryFailure = 0
  assert.equal(changes, 2)
  console.log('十语上传错误通过，第二个文件上传失败时画布版本和节点均保持原值')
  await status.click()
  await detail.waitFor()
  for (const { value } of DESKTOP_LOCALES) {
    // 保持失败菜单打开，由夹具模拟另一个窗口触发的语言选择。
    await lang.evaluate((select, value) => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) }, value)
    await page.waitForFunction(value => document.documentElement.lang === value, value)
    const copy = require('../src/shared/i18n/locales/' + value + '.ts').default.mediaExport
    assert.equal(await detail.innerText(), copy.errors.readClip.replace('{{name}}', name).replace('{{status}}', '404'))
    assert.equal(reads, 1)
  }
  await page.getByRole('menuitem', { name: require('../src/shared/i18n/locales/ar.ts').default.mediaExport.retry }).click()
  await detail.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.querySelector('.media-project-export-status.is-failed'))
  assert.equal(reads, 2)
  await page.getByText('导出混音', { exact: true }).click()
  const link = page.getByRole('link', { name: '下载混音' })
  await link.waitFor({ timeout: 45_000 })
  const bytes = await link.evaluate(async node => [...new Uint8Array(await (await fetch(node.href)).arrayBuffer())])
  const file = join(temporary, 'mix.webm')
  writeFileSync(file, Buffer.from(bytes))
  verifyMix(file)
  // 单独模拟设备的音频编码器不可用。原视频与附加轨道仍有声音，此时不能写出一份静音视频。
  await page.addInitScript(() => {
    if (!new URLSearchParams(location.search).has('no-audio')) return
    AudioEncoder.isConfigSupported = async config => ({ config, supported: false })
  })
  await page.goto(server.resolvedUrls.local[0] + entry + '?no-audio')
  await lang.selectOption('fr-FR')
  await page.waitForFunction(() => document.documentElement.lang === 'fr-FR')
  await page.getByText('导出混音', { exact: true }).click()
  await notice.and(page.getByText(require('../src/shared/i18n/locales/fr-FR.ts').default.mediaExport.errors.audioEncoder, { exact: true })).waitFor()
  assert.equal(await link.count(), 0)
  assert.deepEqual(errors, [])
  console.log(legacy ? 'Electron 22' : 'Chromium', '十语验证通过，缺失素材读取次数', reads)
} finally {
  await app?.close()
  await browser?.close()
  await endpoint.close()
  await provider.close()
  await server.httpServer.close()
}
