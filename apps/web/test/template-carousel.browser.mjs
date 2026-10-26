/**
 * [INPUT]: 真实模板轮播、生产样式、隔离素材与本机 Chromium。
 * [OUTPUT]: 验证投影、惯性拖动、滚轮、键盘、详情选择、少量模板与减少动态效果；截图写临时目录。
 * [POS]: node apps/web/test/template-carousel.browser.mjs；不连接真实账号或设计资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-template-carousel-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
let browser
const colors = ['#452d70', '#345c44', '#cf623c', '#235480', '#bcad82', '#6f353e']
const errors = []
const centered = (page, index) => page.waitForFunction(index => {
  const stage = document.querySelector('.design-example-cylinder')?.getBoundingClientRect()
  const item = document.querySelector(`[data-cylinder-index="${index}"]`)?.getBoundingClientRect()
  return stage && item && Math.abs(item.x + item.width / 2 - stage.x - stage.width / 2) < 1
}, index)
const currentIndex = page => page.evaluate(() => {
  const stage = document.querySelector('.design-example-cylinder').getBoundingClientRect()
  return [...document.querySelectorAll('[data-cylinder-index]')].map(node => ({ index: Number(node.dataset.cylinderIndex), box: node.getBoundingClientRect() }))
    .sort((a, b) => Math.abs(a.box.x + a.box.width / 2 - stage.x - stage.width / 2) - Math.abs(b.box.x + b.box.width / 2 - stage.x - stage.width / 2))[0].index
})
const settled = page => page.evaluate(() => new Promise((resolve, reject) => {
  let last = '', stable = 0, frames = 0
  const tick = () => {
    const next = [...document.querySelectorAll('[data-cylinder-index]')].map(node => node.style.transform).join('|')
    stable = next === last ? stable + 1 : 0; last = next
    if (stable > 5) return resolve()
    if (++frames > 600) return reject(new Error('轮播未停止'))
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}))
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const [width, dark, reduce] of [[1280, false, false], [1280, true, true], [390, false, true]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: reduce ? 'reduce' : 'no-preference', hasTouch: width === 390 })
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15_000)
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith('/test/template-art/')) {
        const index = Number(url.pathname.split('/').at(-1).split('.')[0])
        return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750"><rect width="600" height="750" fill="${colors[index % colors.length]}"/><circle cx="460" cy="200" r="220" fill="#ffffff" opacity=".16"/><path d="M0 650L600 300V750H0Z" fill="#000000" opacity=".15"/><text x="42" y="100" fill="white" font-size="22" font-family="sans-serif">MONKEYAI / DESIGN STUDIES</text><text x="40" y="440" fill="white" font-size="170" font-family="sans-serif">${String(index + 1).padStart(2, '0')}</text><text x="42" y="690" fill="white" font-size="24" font-family="sans-serif">TYPE / SPACE / FORM</text></svg>` })
      }
      if (/^https?:/.test(url.protocol) && url.origin !== new URL(server.resolvedUrls.local[0]).origin) return route.abort()
      return route.continue()
    })
    await page.goto(`${server.resolvedUrls.local[0]}test/template-carousel-preview.html?${dark ? 'dark&en' : ''}`)
    const stage = page.locator('.design-example-cylinder')
    await stage.waitFor()
    await centered(page, 0)
    assert.equal(await page.locator('.design-example-caption').innerText(), '字形实验')
    assert.equal(await stage.evaluate(node => getComputedStyle(node).borderTopWidth), '0px', '轮播不能再套一层方框')
    const geometry = await page.evaluate(() => [0, 1, 2].map(index => {
      const box = document.querySelector(`[data-cylinder-index="${index}"]`).getBoundingClientRect()
      return { width: box.width, center: box.y + box.height / 2 }
    }))
    assert.ok(geometry[0].width > geometry[1].width && geometry[1].width > geometry[2].width, '凸面轮播中间最大，向两侧缩小')
    assert.ok(geometry[0].center < geometry[1].center && geometry[1].center < geometry[2].center, '中间卡片抬向聊天框，两侧下降')
    assert.equal(await stage.locator('button.design-example-card').count(), 12)
    assert.equal(await stage.locator('a.design-example-more').count(), 0, '不放更多加号卡片')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(output, `${width}-${dark ? 'dark' : 'light'}-poster.png`) })
    const more = page.getByRole('link', { name: dark ? 'More' : '更多' })
    assert.equal(await more.getAttribute('href'), 'https://design-prompt.app.baizhi.cloud/catalog/templates')
    assert.equal(await more.getAttribute('target'), '_blank')
    await stage.focus()
    await page.keyboard.press('ArrowRight')
    await centered(page, 1)
    if (reduce) {
      const before = await stage.locator('[data-cylinder-index="1"]').getAttribute('style')
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await stage.locator('[data-cylinder-index="1"]').getAttribute('style'), before, '减少动效时没有惯性或弹簧动画')
    }
    await stage.focus()
    await page.keyboard.press('ArrowLeft')
    await centered(page, 0)
    await page.keyboard.press('ArrowLeft')
    await centered(page, 11)
    await page.keyboard.press('ArrowRight')
    await centered(page, 0)
    if (!reduce) {
      await settled(page)
      const box = await stage.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 - 150, box.y + box.height / 2, { steps: 10 })
      await page.mouse.up()
      await settled(page)
      assert.equal(await page.getByRole('dialog').count(), 0, '拖动不误开模板详情')
      const before = await currentIndex(page)
      const scrollY = await page.evaluate(() => window.scrollY)
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.wheel(0, 300)
      await settled(page)
      assert.notEqual(await currentIndex(page), before, '滚轮能切换模板')
      assert.equal(await page.evaluate(() => window.scrollY), scrollY, '轮播滚动不同时带动页面')
    }
    if (width === 390) {
      const box = await stage.boundingBox()
      const cdp = await page.context().newCDPSession(page)
      const startX = box.x + box.width / 2, y = box.y + box.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y }] })
      for (let step = 1; step <= 8; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX - step * 15, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await settled(page)
      assert.notEqual(await currentIndex(page), 0, '真实触摸横向滑动可以切换模板，子节点隐式捕获的释放不应中断拖动')
      assert.equal(await page.getByRole('dialog').count(), 0, '触摸滑动不误开详情')
      await cdp.detach()
    }
    const index = await currentIndex(page)

    await settled(page)
    const useIndex = await currentIndex(page)
    const template = stage.locator(`[data-cylinder-index="${useIndex}"] button`)
    if (width === 390) await template.tap()
    else await template.click()
    await page.getByRole('dialog').waitFor()
    await page.getByRole('button', { name: dark ? 'Use this template' : '使用这个模板' }).click()
    assert.equal(await page.locator('[data-used]').textContent(), `template-${useIndex}`)
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    for (const type of ['prototype', 'slide_deck', 'video']) {
      await page.getByRole('combobox').selectOption(type)
      await centered(page, 0)
      const shape = await stage.locator('[data-cylinder-index="0"] .design-example-preview').evaluate(node => {
        const box = node.getBoundingClientRect()
        return { ratio: box.width / box.height, radius: parseFloat(getComputedStyle(node).borderRadius), width: box.width }
      })
      const expected = type === 'prototype' ? 1.5 : 16 / 9
      assert.ok(Math.abs(shape.ratio - expected) < 0.04, '模板卡片保持各自的圆角矩形比例')
      assert.ok(shape.radius > 8 && shape.radius < shape.width / 3, '卡片是圆角矩形，不是圆')
      await page.screenshot({ path: join(output, `${width}-${dark ? 'dark' : 'light'}-${type}.png`) })
    }
    await stage.focus()
    await page.keyboard.press('Tab')
    await centered(page, 0)
    await page.keyboard.press('Tab')
    await centered(page, 1)
    assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-cylinder-index]')?.getAttribute('data-cylinder-index')), '1', '键盘聚焦时把对应模板带到中间')
    await page.getByRole('button', { name: '切换少量模板' }).click()
    await centered(page, 0)
    assert.equal(await stage.locator('[data-cylinder-index]').count(), 1, '少量模板不复制伪造卡片，也不补一张更多卡片')
    await page.getByRole('button', { name: '切换加载', exact: true }).click()
    const loading = page.locator('.design-example-card.is-loading')
    assert.equal(await loading.count(), 6)
    const loadingShape = await loading.first().evaluate(node => { const box = node.getBoundingClientRect(); return { ratio: box.width / box.height, radius: parseFloat(getComputedStyle(node).borderRadius), width: box.width } })
    assert.ok(Math.abs(loadingShape.ratio - 16 / 9) < 0.08 && loadingShape.radius > 8 && loadingShape.radius < loadingShape.width / 3, '加载占位也是圆角矩形')
    assert.equal(await page.getByRole('link', { name: dark ? 'More' : '更多' }).getAttribute('href'), 'https://design-prompt.app.baizhi.cloud/catalog/templates')
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log(`模板柱面轮播验收通过；截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
