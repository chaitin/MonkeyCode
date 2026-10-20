/**
 * [INPUT]: 真实 BrowserPane、79 个本地 Logo、生产 CSS 与本机 Chromium。
 * [OUTPUT]: 逐个验证 Logo 可解码、非空白且在明暗主题下有可见笔画，输出全量轮换截图。
 * [POS]: 手动浏览器回归：node apps/web/test/browser-inspiration.browser.mjs；不访问外部网站。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url), { chromium } = require('playwright'), { createServer } = require('vite')
const dom = createMarkdownDom(), container = document.createElement('div')
document.body.append(container)
const { createRoot } = require('react-dom/client'), root = createRoot(container)
let language = 'zh-CN', translations
const loader = createSourceLoader({
  'react-i18next': { useTranslation: () => ({ t: key => key.split('.').reduce((value, part) => value?.[part], translations) ?? key, i18n: { language } }) },
  sonner: { toast: { success() {}, error() {} } },
  '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  '@monkeyai/host-bridge': { browserUrl: input => input },
  '@monkeyai/ui/components/button': { Button: () => null }, '@monkeyai/ui/components/input': { Input: () => null },
  '@/services/host': { host: { kind: 'electron', features: { chromeImport: false }, browser: {
    restore: async () => ({ tabs: [], activeTabId: 'main' }), onState: () => () => {}, onFocusAddress: () => () => {},
  } } },
  '@/shared/errors': { errorMessage: String },
  './DesignBrowserChrome': { DesignBrowserChrome: () => null, BrowserTabs: () => null },
  './NativeViewport': { NativeViewport: ({ children }) => React.createElement('div', null, children) },
})
const { BrowserPane } = loader.load(loader.source('features/workspace/BrowserPane.tsx'))
const catalog = loader.load(loader.source('features/workspace/browser-inspiration.ts'))
const web = fileURLToPath(new URL('..', import.meta.url)), output = mkdtempSync(join(tmpdir(), 'inspiration-logos-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const base = server.resolvedUrls.local[0]
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 }, deviceScaleFactor: 1 })
  let html = ''
  await page.route('**/__inspiration.html', route => route.fulfill({ contentType: 'text/html', body: html }))
  const failures = new Set()
  for (const theme of ['light', 'dark']) {
    const checked = new Set()
    for (const locale of ['zh-CN', 'en-US']) {
      language = locale
      translations = loader.load(loader.source(`shared/i18n/locales/${locale}.ts`)).default
      await React.act(async () => root.render(React.createElement(BrowserPane, { scope: { accountId: 'preview', sessionId: `${theme}-${locale}` }, active: true, variant: 'design', navigation: null })))
      const region = catalog.inspirationRegion(locale)
      const maxSites = Math.max(...catalog.INSPIRATION_CATEGORY_ORDER.map(category => catalog.inspirationSites(region, category).length))
      for (let offset = 0; offset < maxSites; offset += catalog.INSPIRATION_VISIBLE_COUNT) {
        if (offset) await React.act(async () => container.querySelector('[data-inspiration-shuffle]').click())
        const markup = container.querySelector('.design-browser-start').outerHTML
        html = `<!doctype html><html lang="${locale}" class="${theme === 'dark' ? 'dark' : ''}"><meta charset="utf-8"><link rel="stylesheet" href="/src/app/styles.css"><link rel="stylesheet" href="/src/features/workspace/workspace.css"><body>${markup}</body></html>`
        await page.goto(new URL('/__inspiration.html', base).href)
        await page.evaluate(() => document.fonts.ready)
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.design-browser-site-title')).fontSize === '14px')
        assert.equal(await page.locator('.design-browser-site-mark').count(), 0, '不能用文字回退冒充正常 Logo')
        const results = await page.locator('.design-browser-site img').evaluateAll(async images => {
          const luminance = rgb => rgb.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0)
          return Promise.all(images.map(async img => {
            const id = img.closest('[data-site-id]').dataset.siteId
            try { await img.decode() } catch { return { id, decoded: false } }
            const canvas = document.createElement('canvas'), size = Math.round(img.getBoundingClientRect().width)
            canvas.width = canvas.height = size
            const ctx = canvas.getContext('2d', { willReadFrequently: true })
            ctx.drawImage(img, 0, 0, size, size)
            const raw = ctx.getImageData(0, 0, size, size).data
            let ink = 0, transparent = 0, min = 255, max = 0
            for (let i = 0; i < raw.length; i += 4) {
              if (raw[i + 3] < 32) { transparent++; continue }
              ink++
              const brightness = (raw[i] + raw[i + 1] + raw[i + 2]) / 3
              min = Math.min(min, brightness); max = Math.max(max, brightness)
            }
            let background = 'rgb(255, 255, 255)'
            for (let node = img; node; node = node.parentElement) {
              const color = getComputedStyle(node).backgroundColor
              if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') { background = color; break }
            }
            ctx.fillStyle = background; ctx.fillRect(0, 0, size, size)
            const bg = luminance([...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3))
            ctx.drawImage(img, 0, 0, size, size)
            const pixels = ctx.getImageData(0, 0, size, size).data
            let visible = 0
            for (let i = 0; i < pixels.length; i += 4) {
              const value = luminance([pixels[i], pixels[i + 1], pixels[i + 2]])
              if ((Math.max(bg, value) + .05) / (Math.min(bg, value) + .05) >= 2) visible++
            }
            return { id, decoded: true, ink, transparent, range: max - min, visible, size }
          }))
        })
        assert.equal(results.length, 20)
        for (const result of results) {
          try {
            assert.equal(result.decoded, true, `${result.id}: Logo 无法解码`)
            assert.ok(result.ink >= 4, `${result.id}: Logo 是透明空图`)
            // 官网 favicon 本身就是纯蓝色；不能把它误判为下载错误或擅自重绘。
            assert.ok(result.id === 'the-brandidentity.com' || result.transparent >= 4 || result.range >= 20, `${result.id}: Logo 只有纯色底，没有标志`)
            assert.ok(result.visible >= 4, `${theme}/${result.id}: Logo 在衬底上不可见 ${JSON.stringify(result)}`)
            assert.equal(result.size, 16)
          } catch (error) { failures.add(error.message) }
          checked.add(result.id)
        }
        await page.locator('.design-browser-inspiration').screenshot({ path: join(output, `${theme}-${region}-${offset}.png`) })
      }
    }
    assert.deepEqual([...checked].sort(), catalog.BROWSER_INSPIRATION_SITES.map(site => site.id).sort())
    console.log(`${theme}: 已检查全部 ${checked.size} 个 Logo`)
  }
  console.log('截图目录：' + output)
  assert.equal(failures.size, 0, [...failures].join('\n'))
  console.log('全部 79 个真实 Logo 在明暗主题下均可解码、非空白且可见')
} finally {
  if (browser) await browser.close()
  await server.close()
  await React.act(async () => root.unmount())
  dom.close()
}
