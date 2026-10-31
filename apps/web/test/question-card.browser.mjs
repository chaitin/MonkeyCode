/**
 * [INPUT]: 真实问答卡、生产主题样式、隔离预览与本机 Chromium。
 * [OUTPUT]: 检查浅色卡片近白底与轻边缘、深色卡片色差、选中行不铺大色块，以及单题/逐题、纯输入/直接输入、多行/多选、键盘、主题与窄栏边界，截图写临时目录。
 * [POS]: node apps/web/test/question-card.browser.mjs；不连接真实会话或调用模型。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-question-card-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser, page
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const url = (theme, single = false) => {
    const url = new URL('/test/ui-consistency-preview.html', server.resolvedUrls.local[0])
    url.search = new URLSearchParams({ scene: 'question', theme, accent: 'blue', ...(single ? { single: '1' } : {}) }).toString()
    return url.href
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1280, 390]) {
    const label = `${theme}-${width}`
    await page.setViewportSize({ width, height: 900 })
    await page.goto(url(theme))
    const card = page.locator('[data-interaction="question"]')
    const next = page.getByRole('button', { name: '下一题', exact: true })
    await card.waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.locator('.question-step').count(), 1)
    assert.equal(await next.isDisabled(), true)
    assert.equal(await page.getByRole('button', { name: '上一题', exact: true }).isDisabled(), true)
    const metrics = await card.evaluate(node => {
      const bounds = node.getBoundingClientRect(), style = getComputedStyle(node)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const pixel = color => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        return [...ctx.getImageData(0, 0, 1, 1).data]
      }
      const sample = document.createElement('span')
      sample.style.backgroundColor = 'var(--background)'
      node.append(sample)
      const surface = pixel(getComputedStyle(sample).backgroundColor)
      sample.remove()
      return { fill: pixel(style.backgroundColor), surface, padding: parseFloat(style.paddingTop), radius: parseFloat(style.borderRadius), shadow: style.boxShadow, border: parseFloat(style.borderTopWidth), borderColor: style.borderTopColor, background: style.backgroundColor, bodyBackground: getComputedStyle(document.body).backgroundColor,
        markers: [...node.querySelectorAll('[role="radio"], [role="checkbox"]')].map(control => ({ width: parseFloat(getComputedStyle(control).borderTopWidth), color: getComputedStyle(control).borderTopColor })),
        options: [...node.querySelectorAll('.question-option')].map(option => ({ border: getComputedStyle(option).borderTopWidth, width: option.getBoundingClientRect().width })),
        outside: [...node.querySelectorAll('button, [role="radio"], [role="checkbox"], .question-custom')].some(control => {
          const r = control.getBoundingClientRect()
          return r.width > 0 && (r.left < bounds.left || r.right > bounds.right + 1)
        }) }
    })
    assert.ok(metrics.radius === 16 && metrics.shadow !== 'none' && metrics.border === 1, `${label}: 卡片通过细边与轻阴影分层 ${JSON.stringify(metrics)}`)
    assert.notEqual(metrics.borderColor, 'rgba(0, 0, 0, 0)', `${label}: 卡片边缘不能消失`)
    assert.ok(metrics.options.every(option => option.border === '0px' && option.width > 100), `${label}: 选项不逐行套框且整行可点`)
    assert.equal(metrics.fill[3], 255, `${label}: 必须绘制不透明的整块卡片底色`)
    const surfaceDifference = metrics.fill.slice(0, 3).reduce((sum, value, i) => sum + Math.abs(value - metrics.surface[i]), 0) / 3
    if (theme === 'light' || theme === 'century-blue') assert.ok(surfaceDifference <= 5, `${label}: 浅色卡片接近阅读底，不能铺成整块灰面 ${JSON.stringify(metrics)}`)
    else assert.ok(surfaceDifference >= 8, `${label}: 深色卡片保留面色层次 ${JSON.stringify(metrics)}`)
    assert.equal(metrics.padding, 20, `${label}: 卡片四周保留内边距`)
    assert.ok(metrics.markers.every(marker => marker.width >= 1 && marker.color !== 'transparent' && marker.color !== 'rgba(0, 0, 0, 0)'), `${label}: 未选中的圆圈也必须可见`)
    assert.equal(metrics.outside, false, `${label}: 控件不能超出卡片`)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.screenshot({ animations: 'disabled', path: join(output, `question-${label}.png`) })
    await page.getByText('课堂/科普讲解', { exact: true }).click()
    assert.equal(await next.isEnabled(), true)
    assert.equal(await page.locator('.question-option-selected').evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', `${label}: 选中行不铺独立大色块`)
    await page.screenshot({ animations: 'disabled', path: join(output, `question-selected-${label}.png`) })
    await next.click()
    assert.equal(await page.locator('.question-counter').textContent(), '2/3')
    assert.equal(await page.locator('.question-title').evaluate(node => node === document.activeElement), true)
    await page.getByText('栖息地与生活习性', { exact: true }).click()
    await page.getByText('自然保护与行动', { exact: true }).click()
    const custom = page.getByRole('textbox', { name: '输入你的回答…' })
    await custom.fill('   ')
    assert.equal(await next.isDisabled(), true)
    await custom.fill('  斑纹与伪装  ')
    await page.getByRole('button', { name: '上一题', exact: true }).click()
    assert.equal(await page.getByRole('radio').first().getAttribute('aria-checked'), 'true')
    await next.click()
    assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2)
    assert.equal(await custom.inputValue(), '  斑纹与伪装  ')
    await custom.press('Enter')
    assert.equal(await page.locator('.question-counter').textContent(), '3/3')
    assert.equal(await page.locator('[data-question-result]').count(), 0, '回车切题不能提前提交')
    const submit = page.getByRole('button', { name: '确认选择', exact: true })
    assert.equal(await submit.isDisabled(), true)
    await page.getByText('约 8 页的概览', { exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.question-submit')?.disabled)
    const actionColors = await submit.evaluate(node => {
      node.getAnimations().forEach(animation => animation.finish())
      const sample = document.createElement('span')
      sample.style.backgroundColor = 'var(--primary)'
      node.append(sample)
      const colors = { actual: getComputedStyle(node).backgroundColor, expected: getComputedStyle(sample).backgroundColor }
      sample.remove()
      return colors
    })
    assert.equal(actionColors.actual, actionColors.expected, `${label}: 可用的确认按钮必须使用主题色`)
    await page.screenshot({ animations: 'disabled', path: join(output, `question-final-${label}.png`) })
    await submit.click()
    const answers = JSON.parse(await page.locator('[data-question-result]').textContent())
    assert.deepEqual(answers.map(answer => answer.selected), [['课堂/科普讲解'], ['栖息地与生活习性', '自然保护与行动', '斑纹与伪装'], ['约 8 页的概览']])
    assert.equal(answers[1].custom, true)
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const mixed = new URL(url(theme))
    mixed.searchParams.set('input', 'mixed')
    await page.goto(mixed.href)
    const field = page.getByRole('textbox', { name: '输入你的回答…' })
    const next = page.getByRole('button', { name: '下一题', exact: true })
    assert.equal(await page.getByRole('radio').count(), 0, '纯输入题没有假选项')
    assert.equal(await field.evaluate(node => node === document.activeElement), true)
    await field.fill('   ')
    assert.equal(await next.isDisabled(), true)
    await field.fill('  https://example.com  ')
    await next.click()
    await page.getByRole('checkbox').first().click()
    await field.fill('补充内容')
    await next.click()
    assert.equal(await field.evaluate(node => node === document.activeElement), true)
    await field.fill('第一行')
    await field.press('Shift+Enter')
    await field.pressSequentially('second line')
    assert.equal(await page.locator('[data-question-result]').count(), 0)
    assert.equal(await field.inputValue(), '第一行\nsecond line')
    await page.getByRole('button', { name: '上一题', exact: true }).click()
    assert.equal(await field.inputValue(), '补充内容')
    await next.click()
    assert.equal(await field.inputValue(), '第一行\nsecond line')
    assert.equal(await field.evaluate(node => node.scrollWidth > node.clientWidth), false, '长文字在窄栏自动换行')
    await page.screenshot({ animations: 'disabled', path: join(output, `question-input-${theme}-${width}.png`) })
    await field.press('Enter')
    const answers = JSON.parse(await page.locator('[data-question-result]').textContent())
    assert.deepEqual(answers.map(answer => answer.selected), [['https://example.com'], ['栖息地与生活习性', '补充内容'], ['第一行\nsecond line']])
    assert.ok(answers.every(answer => answer.custom))
  }
  const only = new URL(url('light', true))
  only.searchParams.set('input', 'only')
  await page.goto(only.href)
  await page.getByRole('textbox').fill('直接填写')
  await page.getByRole('textbox').press('Enter')
  assert.deepEqual(JSON.parse(await page.locator('[data-question-result]').textContent())[0].selected, ['直接填写'])
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS)
    CSS.supports = (...args) => args[0].includes('field-sizing') ? false : supports(...args)
  })
  await page.goto(only.href)
  await page.addStyleTag({ content: '.question-custom { field-sizing: fixed !important; }' })
  const legacyInput = page.getByRole('textbox')
  await legacyInput.fill(Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行的补充说明`).join('\n'))
  await page.waitForFunction(() => parseFloat(document.querySelector('.question-custom').style.getPropertyValue('--legacy-field-height')) > 180)
  const legacyMetrics = await legacyInput.evaluate(node => {
    node.scrollTop = node.scrollHeight
    return { height: node.getBoundingClientRect().height, scrollable: node.scrollHeight > node.clientHeight, scrolled: node.scrollTop > 0 }
  })
  assert.ok(legacyMetrics.height <= 180 && legacyMetrics.scrollable && legacyMetrics.scrolled, '旧内核的增高回退和内部滚动均可用')
  await page.screenshot({ animations: 'disabled', path: join(output, 'question-input-legacy-390.png') })
  const longQuestion = new URL(url('light'))
  longQuestion.searchParams.set('long', '1')
  await page.setViewportSize({ width: 684, height: 900 })
  await page.goto(longQuestion.href)
  await page.getByRole('radio').nth(2).click()
  await page.screenshot({ animations: 'disabled', path: join(output, 'question-long-light.png') })
  await page.goto(url('light', true))
  assert.equal(await page.locator('.question-counter').count(), 0)
  assert.equal(await page.getByRole('button', { name: '上一题', exact: true }).count(), 0)
  await page.getByRole('radio').first().focus()
  await page.keyboard.press('Space')
  assert.equal(await page.getByRole('radio').first().getAttribute('aria-checked'), 'true')
  await page.getByRole('radio').first().focus()
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.getByRole('radio').nth(1).getAttribute('aria-checked'), 'true')
  await page.getByRole('button', { name: '确认选择', exact: true }).click()
  assert.deepEqual(JSON.parse(await page.locator('[data-question-result]').textContent())[0].selected, ['自然保护主题分享'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(url('light'))
  assert.equal(await page.locator('.question-step').evaluate(node => getComputedStyle(node).animationName), 'none')
  await page.getByRole('button', { name: '稍后回答', exact: true }).click()
  assert.equal(await page.locator('[data-question-result]').textContent(), '稍后回答')
  const english = new URL(url('dark', true))
  english.searchParams.set('lang', 'en')
  await page.goto(english.href)
  await page.getByRole('radio').first().click()
  await page.getByRole('button', { name: 'Confirm choice', exact: true }).click()
  assert.equal(JSON.parse(await page.locator('[data-question-result]').textContent()).length, 1)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ output, scenarios: 18, checks: ['free-text-only', 'direct-input', 'multiline', 'legacy-input-autosize-scroll', 'single', 'steps', 'back', 'multi', 'custom', 'keyboard', 'reduced-motion', 'skip', 'themes', 'narrow', 'english', 'visible-card-surface', 'long-question'] }))
} catch (error) {
  console.error(JSON.stringify({ output, text: await page?.locator('main').textContent() }))
  await page?.screenshot({ path: join(output, 'failure.png') })
  throw error
} finally {
  await browser?.close()
  await server.close()
}
