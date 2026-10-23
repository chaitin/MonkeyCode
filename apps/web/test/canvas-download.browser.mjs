/**
 * [INPUT]: 真实画布下载入口、生产 CSS、本地隔离运行时及 Chromium。
 * [OUTPUT]: 四主题、图片/HTML/视频的统一下载外观、菜单、焦点与禁用回归。
 * [POS]: node apps/web/test/canvas-download.browser.mjs；截图写临时目录。
 * [PROTOCOL]: 变更时检查 guidelines.md。
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-canvas-download-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1200, height: 820 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/fonts/fonts.css', route => route.fulfill({ contentType: 'text/css', body: '' }))
  const styles = locator => locator.evaluate(el => {
    const s = getComputedStyle(el)
    return { background: s.backgroundColor, color: s.color, radius: s.borderRadius, shadow: s.boxShadow, blur: s.backdropFilter, outline: s.outlineColor, outlineWidth: s.outlineWidth, opacity: s.opacity }
  })
  const openMenu = page.locator('[data-slot="dropdown-menu-content"][data-open]')
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const kind of ['image', 'html', 'video']) {
    await page.goto(new URL(`/test/canvas-toolbar-preview.html?theme=${theme}&kind=${kind}`, server.resolvedUrls.local[0]).href)
    const download = page.locator('.design-canvas-node-download')
    await download.waitFor()
    await page.mouse.move(0, 0)
    const surface = await styles(download)
    assert.equal(surface.background, 'rgba(48, 48, 48, 0.28)', `${theme}/${kind} 保留半透明底`)
    assert.equal(surface.color, 'rgba(255, 255, 255, 0.94)', `${theme}/${kind} 保留白色图标`)
    assert.equal(surface.radius, '10.24px', `${theme}/${kind} 保留同一圆角`)
    assert.equal(surface.shadow, 'rgba(0, 0, 0, 0.12) 0px 2px 8px 0px', `${theme}/${kind} 不叠加浮雕阴影`)
    assert.equal(surface.blur, 'blur(8px)')
    if (kind === 'image') {
      await download.hover()
      assert.equal((await styles(download)).background, 'rgba(48, 48, 48, 0.42)')
      await download.click(); await openMenu.waitFor()
      assert.equal(await openMenu.getByRole('menuitem', { name: 'PNG', exact: true }).count(), 1)
      assert.equal((await styles(download)).background, 'rgba(48, 48, 48, 0.42)')
      await page.keyboard.press('Escape'); await openMenu.waitFor({ state: 'hidden' })
      assert.equal(await download.evaluate(el => el === document.activeElement), true, '关闭菜单恢复下载入口焦点')
      await page.keyboard.press('Tab')
      await download.focus()
      const focus = await styles(download)
      assert.equal(focus.outlineWidth, '2px')
      assert.equal(focus.outline, 'rgb(255, 255, 255)')
    } else {
      assert.equal(await download.isDisabled(), true, '空视频和无预览 HTML 的禁用行为保留')
      assert.equal(surface.opacity, '0.45')
    }
    await page.screenshot({ path: join(output, `download-${theme}-${kind}.png`), fullPage: true })
  }
  assert.deepEqual(errors, [], '真实画布不能出现运行时错误')
  console.log(`通过：四主题、图片/HTML/视频下载外观一致，菜单/键盘焦点/禁用保持。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
