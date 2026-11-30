/**
 * [INPUT]: 完整 beUI 滑块、真实标注/橡皮擦入口与生产主题，运行时隔离。
 * [OUTPUT]: 验证混排标注的输入法、视觉擦除、导出方向和阿语键盘选形；四主题和窄窗的紧凑尺寸、鼠标/键盘焦点区分、指针/键盘/提交/禁用验收，截图写临时目录。
 * [POS]: node apps/web/test/range-slider-inline.browser.mjs
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-inline-slider-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, reducedMotion: 'no-preference' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.endsWith('/fonts/fonts.css')) return route.fulfill({ contentType: 'text/css', body: '' })
    if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) return route.abort()
    return route.continue()
  })
  const open = async (path, query = '') => page.goto(`${server.resolvedUrls.local[0]}test/${path}.html?${query}`)
  const result = () => page.locator('[data-result]').textContent().then(JSON.parse)
  const checkAlignment = async bar => {
    const layout = await bar.evaluate(el => {
      const center = node => { const r = node.getBoundingClientRect(); return r.top + r.height / 2 }
      const slider = el.querySelector('[data-slot="inline-slider"]')
      const color = el.querySelector('[data-color-picker-trigger]')
      return { bar: center(el), slider: center(slider), color: center(color), swatch: center(color.firstElementChild) }
    })
    for (const key of ['slider', 'color', 'swatch']) assert.ok(Math.abs(layout[key] - layout.bar) <= .5, `${key} 必须与工具栏垂直居中：${JSON.stringify(layout)}`)
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1100, 390]) {
    await page.setViewportSize({ width, height: 820 })
    await open('color-picker-preview', `scene=markup&theme=${theme}`)
    const slider = page.getByRole('slider', { name: '标注粗细', exact: true })
    const track = page.locator('[data-slot="inline-slider"]')
    await slider.waitFor()
    await track.scrollIntoViewIfNeeded()
    const box = await track.boundingBox()
    assert.equal(box.height, 24, '滑块必须收至 24px，给工具栏上下留白')
    await checkAlignment(page.getByRole('toolbar', { name: '标注工具', exact: true }))
    const visual = await track.evaluate(el => {
      const style = getComputedStyle(el), text = [...el.querySelectorAll(':scope > div:nth-child(2) > span')].slice(0, 2).map(span => {
        const s = getComputedStyle(span); return { size: s.fontSize, weight: s.fontWeight }
      })
      return { radius: style.borderRadius, normalWeight: style.getPropertyValue('--weight-regular').trim(), text }
    })
    assert.equal(visual.radius, '6px', '工具栏不嵌套大圆角胶囊')
    for (const text of visual.text) { assert.equal(text.size, '12px'); assert.equal(text.weight, visual.normalWeight) }
    assert.ok(box.x >= 0 && box.x + box.width <= width, '窄窗滑块完整可达')
    assert.equal(await track.locator('input[type=range]').count(), 0, '不能退回原生细轨滑块')
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await slider.evaluate(el => getComputedStyle(el).outlineStyle), 'solid', '键盘调整必须有可见焦点')
    assert.equal(await slider.evaluate(el => getComputedStyle(el).outlineWidth), '1px', '紧凑款焦点线不要抢过工具条')
    assert.equal((await result()).strokeSize, 5, '粗细必须保留 1px 精度，不跳十档')
    assert.deepEqual((await result()).sizeCommits, [5])
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('PageUp')
    assert.deepEqual((await result()).sizeCommits, [5, 6, 16], '所有调整键都结束提交')
    await page.keyboard.press('Home')
    assert.equal(await slider.getAttribute('aria-valuenow'), '2')
    await page.keyboard.press('End')
    assert.equal(await slider.getAttribute('aria-valuenow'), '64')
    const baseline = (await result()).sizeCommits.length
    await page.keyboard.down('ArrowLeft')
    await page.keyboard.down('ArrowLeft')
    assert.equal((await result()).sizeCommits.length, baseline, '键盘长按只实时预览')
    await page.locator('[data-outside]').focus()
    assert.equal((await result()).sizeCommits.length, baseline + 1, '失焦补交一次键盘手势')
    await page.keyboard.up('ArrowLeft')
    await slider.focus(); await page.keyboard.press('Home')
    const beforeDrag = (await result()).sizeCommits.length
    await page.mouse.move(box.x + 10, box.y + 12)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .65, box.y + 12, { steps: 12 })
    await page.waitForFunction(() => JSON.parse(document.querySelector('[data-result]').textContent).strokeSize > 10)
    assert.equal((await result()).sizeCommits.length, beforeDrag, '拖动不能反复写入撤销历史')
    await page.mouse.move(box.x + box.width + 80, box.y + 12, { steps: 4 })
    await page.mouse.up()
    assert.equal((await result()).strokeSize, 64, '轨道外松手仍限制在上界')
    assert.equal((await result()).sizeCommits.length, beforeDrag + 1, '松手和丢失捕获不能重复提交')
    assert.equal((await result()).sizeCommits.at(-1), 64, '提交必须使用最终值而不是上帧状态')
    await page.getByRole('button', { name: '文字', exact: true }).click()
    const font = page.getByRole('slider', { name: '标注字号', exact: true })
    assert.equal(await font.getAttribute('aria-valuenow'), '24')
    await font.focus(); await page.keyboard.press('ArrowRight')
    assert.equal((await result()).textSize, 25)
    assert.equal(await font.getAttribute('aria-valuetext'), '25 像素')
    await page.keyboard.press('Home')
    assert.equal(await font.getAttribute('aria-valuenow'), '12')
    // 等 Home 的弹簧归位后点文字，避免在移动中的滑柄上触发保留抓取偏移。
    await page.waitForFunction(() => {
      const thumb = document.querySelector('[data-slot="inline-slider"] > div:nth-last-child(2)')
      return thumb && Math.abs(new DOMMatrixReadOnly(getComputedStyle(thumb).transform).m41 - 8) < .1
    })
    await track.click({ position: { x: 26, y: 12 } })
    assert.equal(await font.evaluate(el => getComputedStyle(el).outlineStyle), 'none', '鼠标操作不留下键盘焦点圈')
    assert.equal(await font.evaluate(el => getComputedStyle(el).boxShadow), 'none', '鼠标操作不能留下绿色外圈')
    try {
      await page.waitForFunction(() => {
        const stem = document.querySelector('[data-slot="inline-slider"] > div:nth-last-child(2) > span:nth-child(2)')
        return stem && Number(getComputedStyle(stem).opacity) < .1
      }, undefined, { timeout: 5000 })
    } catch (error) {
      console.error({ theme, width, html: await track.evaluate(el => el.outerHTML) })
      await page.screenshot({ path: join(output, 'overlap-failure.png') })
      throw error
    }
    const geometry = await track.evaluate(el => {
      const spans = [...el.querySelectorAll(':scope > div:nth-child(2) > span')]
      const [label, readout, ...dots] = spans.map(span => span.getBoundingClientRect().toJSON())
      return { label, readout, dots }
    })
    for (const dot of geometry.dots) for (const text of [geometry.label, geometry.readout]) assert.ok(dot.right < text.left || dot.left > text.right, `刻度不能盖住标签或数值：${JSON.stringify({ theme, width, dot, text })}`)
    await page.mouse.move(0, 0)
    await page.screenshot({ path: join(output, `${theme}-${width}.png`), fullPage: true })
    if (width === 1100) await page.locator('.design-canvas-image-toolbar').screenshot({ path: join(output, `${theme}-toolbar.png`) })
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open('color-picker-preview', 'scene=markup&theme=dark&disabled')
  const disabled = page.getByRole('slider', { name: '标注粗细', exact: true })
  assert.equal(await disabled.getAttribute('aria-disabled'), 'true')
  assert.equal(await disabled.getAttribute('tabindex'), '-1')
  await disabled.dispatchEvent('keydown', { key: 'ArrowRight' })
  await disabled.dispatchEvent('pointerdown', { pointerId: 1, button: 0, clientX: 150 })
  assert.equal((await result()).strokeSize, 4)
  assert.deepEqual((await result()).sizeCommits, [])
  await page.setViewportSize({ width: 1100, height: 820 })
  await open('canvas-toolbar-preview', 'theme=dark')
  await page.locator('.design-canvas-image-toolbar').waitFor()
  await page.locator('.design-canvas-viewport').focus()
  await page.keyboard.press('e')
  const eraser = page.getByRole('slider', { name: '橡皮擦大小', exact: true })
  await eraser.focus()
  const initial = Number(await eraser.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowRight')
  assert.equal(Number(await eraser.getAttribute('aria-valuenow')), initial + 4, '橡皮擦保留 4px 步进')
  await page.keyboard.press('Home')
  assert.equal(await eraser.getAttribute('aria-valuenow'), '8')
  await page.keyboard.press('End')
  assert.equal(await eraser.getAttribute('aria-valuenow'), '160')
  await page.keyboard.press('m')
  await page.keyboard.press('Delete')
  await eraser.waitFor()
  assert.equal(await page.locator('.design-canvas-node.is-image').count(), 1, '聚焦滑块不能触发画布删除/切换快捷键')
  await page.screenshot({ path: join(output, 'eraser-reduced-motion.png') })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await open('canvas-toolbar-preview', `theme=${theme}`)
    const bar = page.getByRole('toolbar', { name: '容器工具', exact: true })
    await bar.waitFor()
    await page.locator('.design-canvas-viewport').focus()
    await page.keyboard.press('m')
    await bar.getByRole('slider', { name: '标注粗细', exact: true }).waitFor()
    await checkAlignment(bar)
    assert.equal((await bar.locator('[data-slot="inline-slider"]').boundingBox()).height, 24)
    await page.mouse.move(0, 0)
    await bar.screenshot({ path: join(output, `${theme}-actual-toolbar.png`) })
  }
  assert.deepEqual(errors, [], '不能出现运行时错误')
  // ---- 图片标注：同一个编辑器切换语言，原图坐标和输入法组字不变 ----
  const changeLocale = lang => page.evaluate(async locale => {
    const source = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/shared/i18n/index.ts')
    await (await import(source.name)).setLocale(locale)
  }, lang)
  await changeLocale('ja-JP')
  await page.getByRole('button', { name: 'テキスト', exact: true }).click()
  await page.locator('.design-canvas-markups.is-editing').click()
  const field = page.locator('.design-canvas-markup-editor-field')
  await field.fill('京都 / مشهد ٢')
  await field.evaluate(el => {
    el.setSelectionRange(1, 2)
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  })
  await changeLocale('ar')
  assert.deepEqual(await field.evaluate(el => [el.value, el.getAttribute('aria-label'), el === document.activeElement, el.selectionStart, el.selectionEnd]), ['京都 / مشهد ٢', 'نص التعليق', true, 1, 2])
  await page.keyboard.press('Escape')
  const shapes = page.getByRole('button', { name: 'أشكال', exact: true })
  await shapes.focus()
  await page.keyboard.press('ArrowDown')
  await page.getByRole('menuitemradio', { name: 'مستطيل' }).waitFor()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'شكل بيضاوي')
  await page.keyboard.press('Enter')
  assert.equal(await shapes.getAttribute('aria-pressed'), 'true')

  const markup = await page.evaluate(async () => {
    const { eraseMarkups, paintImageMarkups, textMarkupAt } = await import('/src/features/design-canvas/image-markups.ts')
    const mark = textMarkupAt({ x: .1, y: .2 }, 'أَب', '#111111', 30, 600, 200, 'rtl')
    // 左侧字母“ب”在逻辑顺序的末尾。以浏览器排版的真实字形作为命中依据。
    const glyph = document.createElement('span')
    glyph.dir = 'auto'
    glyph.style.cssText = 'position:fixed;left:0;top:0;width:max-content;white-space:pre;font:600 30px sans-serif'
    glyph.textContent = mark.text
    document.body.append(glyph)
    const range = document.createRange()
    range.setStart(glyph.firstChild, 2)
    range.setEnd(glyph.firstChild, 3)
    const box = range.getBoundingClientRect()
    const x = (box.left + box.width / 2 - glyph.getBoundingClientRect().left) / 600 + mark.x
    glyph.remove()
    const kept = eraseMarkups([mark], [{ x, y: mark.y + mark.height / 2 }], 1, 600, 200)
    const mixed = { ...mark, text: 'مشهد 2 / Tokyo' }
    const render = dir => {
      const canvas = document.createElement('canvas')
      canvas.width = 600; canvas.height = 200; canvas.dir = dir
      const ctx = canvas.getContext('2d')
      paintImageMarkups(ctx, [mixed], 600, 200)
      return { pixels: canvas.toDataURL(), ink: ctx.getImageData(0, 0, 600, 200).data.some(v => v !== 0) }
    }
    const rtl = render('rtl'), ltr = render('ltr')
    return { kept: kept.map(item => item.text), original: mark.text, sameExport: rtl.pixels === ltr.pixels && rtl.ink && ltr.ink }
  })
  assert.deepEqual(markup, { kept: ['أَ'], original: 'أَب', sameExport: true })
  console.log(`通过：四主题桌面/窄窗、笔刷/字号/橡皮擦、精细步进、键盘和拖动单次提交、文字避让、禁用与减少动效。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
