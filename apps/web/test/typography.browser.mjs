/**
 * [INPUT]: 真实 Markdown/白板组件、生产样式、Vite 与本机 Chromium。
 * [OUTPUT]: 验证全局字重继承、嵌套强调、表头和作品字体隔离，并保存四种主题的宽窄窗口截图。
 * [POS]: 字体浏览器回归；node apps/web/test/typography.browser.mjs，不调用模型或保存用户文稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-typography-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium 或 CHROME_PATH')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } })
  const errors = [], failures = []
  let scenario = ''
  page.on('pageerror', error => errors.push(error.message))
  const style = async selector => page.locator(selector).first().evaluate(node => {
    const css = getComputedStyle(node)
    return { weight: css.fontWeight, family: css.fontFamily, color: css.color }
  })
  const same = (actual, expected, label) => { if (actual !== expected) failures.push(`${scenario} ${label}: ${actual} !== ${expected}`) }
  const weight = async (selector, expected) => same((await style(selector)).weight, expected, selector)
  const check = async tokens => {
    const semantics = '[data-typography="semantics"]'
    await weight(`${semantics} p`, tokens.regular)
    await weight(`${semantics} b`, tokens.strong)
    await weight(`${semantics} p > strong:not([class])`, tokens.strong)
    await weight(`${semantics} .font-semibold`, tokens.demibold)
    await weight(`${semantics} strong strong`, tokens.demibold)
    await weight(`${semantics} h2 strong`, tokens.demibold)
    for (const variant of ['document', 'chat']) {
      const root = `[data-typography="${variant}"]`
      await weight(`${root} .paragraph-node`, tokens.normal)
      await weight(`${root} .paragraph-node strong`, tokens.strong)
      await weight(`${root} .heading-node`, tokens.demibold)
      await weight(`${root} .heading-node strong`, tokens.demibold)
      await weight(`${root} th`, tokens.demibold)
      await weight(`${root} th strong`, tokens.demibold)
      await weight(`${root} td strong`, tokens.strong)
      await weight(`${root} .inline-code`, '400')
      await weight(root + (variant === 'chat' ? ' [data-slot="code-block-title"]' : ' .code-header-title'), tokens.medium)
      await weight(`${root} .blockquote-node`, tokens.normal)
      same((await style(`${root} .blockquote-node strong`)).color, (await style(`${root} .blockquote-node`)).color, `${root} 引用字色`)
    }
    for (const [variant, bodyWeight, family] of [['artwork', '700', 'Arial'], ['artwork-regular', '400', 'Arial'], ['artwork-variable', '400', '"MiSans VF"']]) {
      const artwork = `[data-typography="${variant}"] .tiptap`
      await weight(`${artwork} p`, bodyWeight)
      same((await style(`${artwork} p`)).family, family, `${variant} 保存的字体`)
      await weight(`${artwork} p strong`, tokens.bold)
      same((await style(`${artwork} h2 strong`)).weight, (await style(`${artwork} h2`)).weight, `${variant} 标题强调`)
      same((await style(`${artwork} th strong`)).weight, (await style(`${artwork} th`)).weight, `${variant} 表头强调`)
    }
    for (const selector of ['.text-whiteboard-card-kind', '.text-whiteboard-empty-copy strong', '.text-whiteboard-empty-copy p']) {
      same((await style(`[data-typography="empty"] ${selector}`)).family, (await style(`${semantics} p`)).family, `空白提示 ${selector} 使用界面字体`)
    }
    await weight('[data-typography="empty"] .text-whiteboard-empty-copy p', tokens.regular)
    await weight('[data-typography="empty"] .text-whiteboard-empty-copy strong', tokens.strong)
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1200, 390]) {
    scenario = `${theme}-${width}`
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`${server.resolvedUrls.local[0]}test/ui-consistency-preview.html?scene=typography&theme=${theme}`)
    await page.locator('[data-typography="document"] .code-header-title').waitFor()
    await page.locator('[data-typography="artwork"] .tiptap th strong').waitFor()
    await page.evaluate(() => document.fonts.ready)
    const tokens = await page.evaluate(() => Object.fromEntries(['regular', 'normal', 'medium', 'strong', 'demibold', 'bold'].map(name => [name, getComputedStyle(document.documentElement).getPropertyValue(`--weight-${name}`).trim()])))
    await check(tokens)
    same(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '页面无水平溢出')
    await page.getByRole('button', { name: '查看技能预览', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.locator('th strong').waitFor()
    await weight('[role="dialog"] .paragraph-node', tokens.normal)
    await weight('[role="dialog"] th strong', tokens.demibold)
    same(await dialog.evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth }), true, '技能预览保持在窗口内')
    await dialog.screenshot({ path: join(output, `skill-${scenario}.png`) })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '查看白板预览', exact: true }).click()
    await dialog.locator('.tiptap th strong').waitFor()
    await weight('[role="dialog"] .tiptap h2 strong', tokens.demibold)
    await weight('[role="dialog"] .tiptap th strong', tokens.demibold)
    same(await dialog.evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth }), true, '白板预览保持在窗口内')
    await dialog.screenshot({ path: join(output, `whiteboard-${scenario}.png`) })
    await dialog.getByRole('button', { name: '关闭文本预览', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    // 改变统一变量后重新检查，排除组件仍使用写死数值或重复放大嵌套强调。
    const changed = { regular: '322', normal: '301', medium: '369', strong: '402', demibold: '441' }
    await page.evaluate(values => { for (const [name, value] of Object.entries(values)) document.documentElement.style.setProperty(`--weight-${name}`, value) }, changed)
    await check({ ...tokens, ...changed })
    console.log(`已检查 ${scenario}`)
  }
  assert.deepEqual(errors, [], '浏览器运行错误')
  assert.deepEqual(failures, [], '字重继承与字体隔离检查失败')
  console.log(`截图目录：${output}`)
} finally { await browser?.close(); await server.close() }
