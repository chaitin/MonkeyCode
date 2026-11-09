/**
 * [INPUT]: 依赖真实首页/会话预览、Win7 生产构建、宿主能力范围与本机 Electron 22/现代版。
 * [OUTPUT]: 验证四种主题的遮罩压暗像素、圆角和边界，以及缩放/改窗后定位、输入节点保留与收起交互；普通会话没有顶部回形针，正文从卡片顶部开始，展开按钮落在正文右侧留白里，截图写临时目录。
 * [POS]: node apps/web/test/composer-expanded.browser.mjs；隔离账号与网络，本机旧内核回归不代替 Win7 系统验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { _electron } from 'playwright'
import sharp from 'sharp'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
import { features as win7Features } from '../../desktop-win7/src/features.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-composer-expanded-'))
const outDir = join(output, 'dist-win7')
const entry = join(root, 'test/session-controls-preview.ts')
const config = { root, configFile: join(root, 'vite.config.ts'), mode: 'win7', logLevel: 'error' }
console.log(`Composer regression artifacts: ${output}`)
// 预览以动态 import 装配页面；合并 CSS，让兼容转换可读取同一文件里的根主题变量。
await build({ ...config, plugins: [{
  name: 'composer-legacy-preview',
  transform(code, id) { if (id === entry) return `import '../src/app/legacy';\n${code}` },
}], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/session-controls-preview.html') } } })
await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/session-controls-preview.html'] })
const server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
const url = server.resolvedUrls.local[0]
const scenarios = [
  { width: 1280, height: 900, zoom: 1 },
  { width: 1000, height: 700, zoom: 1.25 },
  { width: 900, height: 720, zoom: 1.5 },
  { width: 480, height: 760, zoom: 1 },
]
const reports = []

async function screenshot(app, file) {
  // 旧内核的 CDP 截图在页面缩放后会裁切；原生 capturePage 保留完整内容和实际像素比例。
  const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  const buffer = Buffer.from(data, 'base64')
  if (file) writeFileSync(file, buffer)
  return buffer
}

async function ordinaryComposerRows(page) {
  const layout = await page.evaluate(() => {
    const composer = document.querySelector('.conversation-composer:not([data-canvas-layout])')
    if (!composer) return null
    const rect = selector => composer.querySelector(selector)?.getBoundingClientRect().toJSON() ?? null
    const input = composer.querySelector('textarea.composer-input'), style = getComputedStyle(input)
    return { clip: rect('.composer-attachment'), expand: rect('.composer-expand'), header: rect('.composer-header'), editor: rect('.composer-editor'), input: rect('textarea.composer-input'), paddingTop: parseFloat(style.paddingTop), paddingRight: parseFloat(style.paddingRight) }
  })
  if (!layout) return
  assert.equal(layout.clip, null, '普通会话没有顶部回形针，添加附件在加号菜单里')
  assert.equal(layout.header, null, '没有附件时不占顶部一行')
  assert.ok(layout.input.top - layout.editor.top <= 2, '正文区从编辑区顶部开始，上方只有待发送队列')
  assert.ok(layout.paddingTop >= 16, '正文离卡片顶部留出呼吸位')
  assert.ok(layout.expand.left >= layout.input.right - layout.paddingRight - 1, '展开按钮落在正文右侧留白里，不盖住文字')
}

async function geometry(page) {
  // 等待 ResizeObserver 和 React 布局副作用，不用固定延时猜渲染完成。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const result = await page.evaluate(() => {
    const frame = document.querySelector('.conversation-composer[data-expanded] .composer-frame')
    const regionNode = frame.closest('[data-composer-region]')
    const region = regionNode.getBoundingClientRect()
    const scrim = document.querySelector('.composer-scrim')
    const left = Math.max(0, region.left), top = Math.max(0, region.top)
    const bounds = { left, top, width: Math.min(innerWidth, region.right) - left, height: Math.min(innerHeight, region.bottom) - top }
    const input = frame.querySelector('textarea').getBoundingClientRect()
    const panel = frame.getBoundingClientRect()
    const points = [panel.left + 16, panel.right - 16].flatMap(x => [panel.top + 16, panel.bottom - 16].map(y => [x, y]))
    return { bounds, frame: panel.toJSON(), scrim: scrim.getBoundingClientRect().toJSON(),
      radius: getComputedStyle(scrim).borderRadius, regionRadius: getComputedStyle(regionNode).borderRadius,
      unreachable: points.filter(([x, y]) => !frame.contains(document.elementFromPoint(x, y))),
      inputReachable: frame.contains(document.elementFromPoint(input.left + input.width / 2, input.top + input.height / 2)),
    }
  })
  await ordinaryComposerRows(page)
  const { bounds, frame, scrim } = result
  const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 2, `${message}: ${actual} ≠ ${expected}; ${JSON.stringify(result)}`)
  for (const side of ['left', 'top', 'width', 'height']) near(scrim[side], bounds[side], `遮罩 ${side}`)
  assert.equal(result.radius, result.regionRadius, '遮罩沿用内容区圆角')
  near(frame.width, Math.min(880, bounds.width - 48), '展开宽度')
  near(frame.height, Math.min(640, bounds.height - 96), '展开高度')
  near(frame.left + frame.width / 2, bounds.left + bounds.width / 2, '水平居中')
  near(frame.top + frame.height / 2, bounds.top + bounds.height / 2, '垂直居中')
  assert.deepEqual(result.unreachable, [], `展开面板四角不能被裁切；${JSON.stringify(result)}`)
  assert.ok(result.inputReachable, `展开后输入区域不能被祖先裁切或其他面板遮挡；${JSON.stringify(result)}`)
  return result
}

async function appearance(page, before, after, theme) {
  const details = await page.evaluate(() => {
    const region = document.querySelector('[data-composer-region]')
    const rect = region.getBoundingClientRect()
    const scrim = getComputedStyle(document.querySelector('.composer-scrim'))
    const card = region.closest('.session-workspace-chat')
    return { viewport: { width: innerWidth, height: innerHeight }, rect: rect.toJSON(),
      radius: scrim.borderRadius, cardRadius: card ? getComputedStyle(card).borderRadius : null,
      blur: scrim.backdropFilter,
    }
  })
  const images = await Promise.all([before, after].map(buffer => sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true })))
  const pixel = (image, x, y) => {
    const px = Math.min(image.info.width - 1, Math.max(0, Math.round(x * image.info.width / details.viewport.width)))
    const py = Math.min(image.info.height - 1, Math.max(0, Math.round(y * image.info.height / details.viewport.height)))
    const offset = (py * image.info.width + px) * image.info.channels
    return Array.from(image.data.subarray(offset, offset + 3))
  }
  const { rect } = details
  // 页头上沿中央避开文字和输入面板，真实像素必须压暗，不能在深色主题下泛白。
  const sample = images.map(image => pixel(image, rect.left + rect.width / 2, rect.top + 4))
  const brightness = rgb => rgb.reduce((sum, value) => sum + value, 0) / 3
  assert.ok(brightness(sample[1]) < brightness(sample[0]), `${theme}: 遮罩应压暗背景；${JSON.stringify(sample)}`)
  if (details.cardRadius) {
    assert.equal(details.radius, details.cardRadius, '普通会话遮罩沿用外层面板圆角')
    // 圆角之外仍是原有外壳，不能被 fixed 遮罩涂成直角。
    for (const x of [rect.left + 1, rect.right - 1]) for (const y of [rect.top + 1, rect.bottom - 1]) {
      const colors = images.map(image => pixel(image, x, y))
      assert.ok(colors[0].every((value, channel) => Math.abs(value - colors[1][channel]) <= 2), `${theme}: 遮罩污染圆角外侧 ${x},${y}；${JSON.stringify(colors)}`)
    }
  }
  if (theme === 'century-blue' || theme === 'textured-gray') assert.equal(details.blur, 'blur(8px)', '命名主题的遮罩规则必须实际生效')
}

try {
  for (const flavor of ['desktop-win7', 'desktop']) {
    const completed = reports.length
    const main = join(output, `${flavor}.cjs`)
    writeFileSync(main, `const { app, BrowserWindow } = require('electron');
app.setPath('userData', ${JSON.stringify(join(output, `${flavor}-profile`))});
app.whenReady().then(() => {
  app.dock?.hide();
  const win = new BrowserWindow({ show: false, width: 1280, height: 900, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.loadURL('about:blank');
});`)
    const load = createRequire(new URL(`../../${flavor}/package.json`, import.meta.url))
    const app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    let page, name = flavor
    try {
      page = await app.firstWindow()
      page.setDefaultTimeout(10000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(url) ? route.abort() : route.continue())
      const resize = ({ width, height, zoom }) => app.evaluate(({ BrowserWindow }, size) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.setContentSize(size.width, size.height)
        win.webContents.setZoomFactor(size.zoom)
      }, { width, height, zoom })
      const versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }))
      // Win7 宿主关闭设计能力；现代宿主额外验证设计会话的独立分栏。
      const scenes = ['home', 'session', ...(flavor !== 'desktop-win7' || win7Features.design ? ['design-session'] : [])]
      for (const scene of scenes) for (const theme of ['textured-gray', 'century-blue', 'light', 'dark']) for (const size of scenarios) {
        name = `${flavor}-${scene}-${theme}-${size.width}-${size.zoom}`
        await resize(size)
        await page.goto(new URL(`test/session-controls-preview.html?background&sidebar&scene=${scene}&theme=${theme}`, url).href)
        const input = page.locator('textarea.composer-input')
        await input.fill(`保留草稿：${name}`)
        const node = await input.elementHandle()
        const expand = page.locator('.composer-expand')
        await ordinaryComposerRows(page)
        const before = await screenshot(app, scene === 'session' ? join(output, `${name}-collapsed.png`) : undefined)
        await expand.click()
        const original = await geometry(page)
        assert.ok(await node.evaluate(node => node === document.querySelector('textarea.composer-input') && document.activeElement === node), '展开保留输入节点并聚焦')
        const after = await screenshot(app, join(output, `${name}.png`))
        await appearance(page, before, after, theme)
        await resize({ ...size, width: size.width - 48, height: size.height - 32 })
        await geometry(page)
        await resize(size)
        await geometry(page)
        await page.keyboard.press('Escape')
        assert.equal(await page.locator('.conversation-composer[data-expanded]').count(), 0)
        assert.equal(await input.inputValue(), `保留草稿：${name}`)
        await expand.click()
        const reopened = await geometry(page)
        assert.ok(Math.abs(reopened.frame.left - original.frame.left) < 2, '反复展开不能累加水平偏移')
        await page.mouse.click(reopened.scrim.right - 8, reopened.scrim.top + reopened.scrim.height / 2)
        assert.equal(await page.locator('.conversation-composer[data-expanded]').count(), 0, '点击右侧遮罩收起')
        assert.equal(await input.inputValue(), `保留草稿：${name}`)
        await node.dispose()
        reports.push({ name, versions, ...original })
      }
      assert.deepEqual(errors, [])
      console.log(`${flavor}: ${reports.length - completed} scenarios passed (${versions.chrome})`)
    } catch (error) {
      if (page) await screenshot(app, join(output, `${name}-failure.png`)).catch(() => {})
      throw error
    } finally { await app.close() }
  }
  writeFileSync(join(output, 'results.json'), JSON.stringify(reports, null, 2))
  console.log(`Passed ${reports.length} composer expansion scenarios`)
} finally { await new Promise(resolve => server.httpServer.close(resolve)) }
