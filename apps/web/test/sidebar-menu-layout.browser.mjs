/**
 * [INPUT]: 真实账号菜单、设备及主题二级菜单、生产压缩样式和本机 Electron 现代版/22。
 * [OUTPUT]: 对照浅色模式验证四主题菜单宽高、内边距、行尺寸、图文与箭头位置不变，覆盖宽窄窗口及 Chromium 108 兼容样式。
 * [POS]: node apps/web/test/sidebar-menu-layout.browser.mjs；使用隔离夹具，构建、测量和截图写临时目录，不代替 Win7 真机验收。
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
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-sidebar-menu-layout-'))
const outDir = join(output, 'dist-win7')
const entry = join(root, 'test/session-controls-preview.ts')
const config = { root, configFile: join(root, 'vite.config.ts'), mode: 'win7', logLevel: 'error' }
console.log('菜单跨主题布局验收记录：' + output)
await build({ ...config, plugins: [{
  name: 'sidebar-menu-layout-preview',
  transform(code, id) { if (id === entry) return "import '../src/app/legacy';\n" + code },
}], build: { outDir, cssCodeSplit: false, reportCompressedSize: false, rollupOptions: { input: join(root, 'test/session-controls-preview.html') } } })

const measure = node => {
  const round = value => Math.round(value * 100) / 100
  const box = element => {
    const rect = element.getBoundingClientRect()
    const origin = node.getBoundingClientRect()
    return [rect.x - origin.x, rect.y - origin.y, rect.width, rect.height].map(round)
  }
  const style = element => {
    const computed = getComputedStyle(element)
    return Object.fromEntries(['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRadius', 'fontSize', 'lineHeight', 'gap'].map(key => [key, computed[key]]))
  }
  return {
    size: box(node).slice(2),
    style: style(node),
    rows: [...node.querySelectorAll('[role^="menuitem"]')].map(row => {
      const text = [...row.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim())
      const range = document.createRange()
      if (text) range.selectNodeContents(text)
      const bounds = row.getBoundingClientRect()
      return {
        box: box(row), style: style(row),
        textOffset: text ? round(range.getBoundingClientRect().x - bounds.x) : null,
        icons: [...row.querySelectorAll('svg')].filter(icon => !icon.closest('[data-slot="dropdown-menu-radio-item-indicator"]')).map(box),
      }
    }),
    separators: [...node.querySelectorAll('[data-slot="dropdown-menu-separator"]')].map(box),
  }
}

for (const flavor of ['desktop', 'desktop-win7']) {
  if (flavor === 'desktop-win7') await buildWin7Css(outDir, { reportFile: join(output, 'win7-css.json'), pages: ['test/session-controls-preview.html'] })
  const server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  const url = server.resolvedUrls.local[0]
  const main = join(output, flavor + '.cjs')
  writeFileSync(main, [
    "const { app, BrowserWindow } = require('electron');",
    'app.setPath("userData", ' + JSON.stringify(join(output, flavor + '-profile')) + ');',
    'app.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 1280, height: 900, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }).loadURL("about:blank"); });',
  ].join('\n'))
  const load = createRequire(new URL('../../' + flavor + '/package.json', import.meta.url))
  let app
  try {
    app = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment(), timeout: 30000 })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(url) ? route.abort() : route.continue())
    const records = []
    for (const width of [1280, 390]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width)
      let baseline
      for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
        await page.goto(url)
        await page.evaluate(() => localStorage.clear())
        await page.goto(new URL('test/session-controls-preview.html?scene=home&devices&sidebar&background&theme=' + theme, url).href)
        if (width < 768) await page.locator('.new-session-sidebar-toggle').click()
        const trigger = page.locator('.sidebar-user-button')
        await trigger.click()
        await page.evaluate(() => document.fonts.ready)
        const menu = page.locator('.sidebar-account-card')
        const layout = { main: await menu.evaluate(measure) }
        assert.equal(layout.main.style.paddingLeft, '14px', theme + '：主菜单保留浅色模式的左右留白')
        for (const label of ['设备', '主题']) {
          await menu.getByRole('menuitem', { name: label, exact: true }).hover()
          const submenu = page.locator('[data-slot="dropdown-menu-sub-content"]')
          await submenu.waitFor()
          await submenu.getByRole('status').waitFor({ state: 'hidden' })
          layout[label] = await submenu.evaluate(measure)
          assert.equal(layout[label].style.paddingLeft, '8px', theme + '：二级菜单保留浅色模式的留白')
          if (label === '主题') {
            const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
            writeFileSync(join(output, flavor + '-' + width + '-' + theme + '.png'), Buffer.from(image, 'base64'))
          }
          await page.keyboard.press('Escape')
          await submenu.waitFor({ state: 'hidden' })
        }
        records.push({ width, theme, layout })
        writeFileSync(join(output, flavor + '-geometry.json'), JSON.stringify(records, null, 2))
        if (!baseline) baseline = layout
        else assert.deepEqual(layout, baseline, flavor + ' / ' + width + ' / ' + theme + '：只换配色，不改变菜单布局')
        await page.keyboard.press('Escape')
        console.log('通过 ' + flavor + ' / ' + width + ' / ' + theme)
      }
    }
    assert.deepEqual(errors, [], '没有页面运行错误')
  } finally {
    await app?.close()
    await server.httpServer.close()
  }
}
