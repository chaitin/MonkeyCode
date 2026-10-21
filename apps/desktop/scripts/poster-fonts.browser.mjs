/**
 * [INPUT]: 真实 Chromium、海报字体核验模块、内置字体文件与合成预览 DOM。
 * [OUTPUT]: 验证声明字体实际生效；缺字回退、字体未加载或非内置字族会阻止截图。
 * [POS]: 浏览器验收；node apps/desktop/scripts/poster-fonts.browser.mjs，不启动 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { chromium } = require('playwright')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const posterFonts = fileURLToPath(new URL('../src/main/poster-fonts.ts', import.meta.url))
const { preparePosterFonts } = loadModule(posterFonts)

function loadModule(path) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => require(id), module.exports, module)
  return module.exports
}

const executable = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
assert.ok(executable, '未找到 Chromium，可设置 CHROME_PATH')
const browser = await chromium.launch({ executablePath: executable, headless: true })
const asset = name => readFileSync(join(desktop, '../../../../packages/ui/src/assets/fonts/poster', name)).toString('base64')
const zcool = asset('cjk-display/zcool-kuaile.woff2')
const bebas = asset('latin-display/bebas-neue.ttf')

async function adapter(page) {
  const cdp = await page.context().newCDPSession(page)
  let attached = false
  return {
    executeJavaScript: code => page.evaluate(code),
    debugger: {
      isAttached: () => attached,
      attach() { attached = true },
      detach() { attached = false },
      sendCommand: (method, params) => cdp.send(method, params),
    },
  }
}

async function render(html) {
  const page = await browser.newPage({ viewport: { width: 600, height: 400 } })
  await page.setContent(html)
  await page.waitForTimeout(200)
  return page
}

const poster = inner => `<!doctype html><html><body data-monkeyai-poster-preview style="margin:0;background:#123456"><iframe srcdoc="${inner.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" style="border:0;width:600px;height:400px"></iframe></body></html>`
const layer = (family, text) => `<style>body{margin:0}h1{font-family:'${family}';font-size:36px;color:#fff}</style><h1>${text}</h1>`
const css = (family, base64, format = 'truetype') => `@font-face{font-family:'${family}';src:url(data:font/${format === 'woff2' ? 'woff2' : 'ttf'};base64,${base64}) format('${format}')}`
const families = ['ZCOOL KuaiLe', 'Bebas Neue']

try {
  const working = await render(poster(layer('ZCOOL KuaiLe', '向上生长')))
  try {
    await preparePosterFonts(await adapter(working), families, () => css('ZCOOL KuaiLe', zcool, 'woff2'))
    assert.equal(await working.evaluate(() => document.querySelectorAll('[data-monkeyai-font-probe], [data-monkeyai-font-target]').length), 0, '核验探针与标记必须清理')
  } finally { await working.close() }

  const missingGlyph = await render(poster(layer('Bebas Neue', '向上生长')))
  try {
    await assert.rejects(preparePosterFonts(await adapter(missingGlyph), families, () => css('Bebas Neue', bebas)), /缺字或发生回退/)
  } finally { await missingGlyph.close() }

  const notLoaded = await render(poster(layer('ZCOOL KuaiLe', '向上生长')))
  try {
    await assert.rejects(preparePosterFonts(await adapter(notLoaded), families, () => ''), /内置字体未加载/)
  } finally { await notLoaded.close() }

  const latin = await render(poster(layer('Bebas Neue', 'GROW UP')))
  try {
    await preparePosterFonts(await adapter(latin), families, () => css('Bebas Neue', bebas))
  } finally { await latin.close() }

  const noBuiltin = await render(poster(layer('Arial', '向上生长')))
  try {
    await preparePosterFonts(await adapter(noBuiltin), families, () => { throw new Error('不应对普通字体注入资源') })
  } finally { await noBuiltin.close() }

  console.log('poster fonts browser check passed')
} finally {
  await browser.close()
}
