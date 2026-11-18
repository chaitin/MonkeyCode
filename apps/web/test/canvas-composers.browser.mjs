/**
 * [INPUT]: 真实输入框、画布与生产 CSS，隔离预览运行时及本机 Chromium。
 * [OUTPUT]: 验证生成及三种图片操作输入框的统一为 32px、无金属外圈的实心圆形发送按钮与卡片样式和对话一致，对话输入框没有顶部回形针、画布节点保留素材槽，脚本参考提示与视频进度不重叠，生成占位不展示示例尺寸。
 * [POS]: node apps/web/test/canvas-composers.browser.mjs；不调用模型或写真实工作区。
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
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-canvas-composers-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath)
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
  const style = (locator, pseudo) => locator.evaluate((el, pseudo) => {
    const s = getComputedStyle(el, pseudo)
    return Object.fromEntries(['width', 'height', 'borderRadius', 'borderWidth', 'borderStyle', 'backgroundColor', 'color', 'boxShadow', 'opacity', 'backgroundImage', 'content'].map(key => [key, s[key]]))
  }, pseudo)
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) for (const width of [1280, 480]) {
    await page.setViewportSize({ width, height: 960 })
    await page.goto(new URL(`/test/dropdown-preview.html?composers&theme=${theme}`, server.resolvedUrls.local[0]).href)
    const chat = page.locator('[data-composer="conversation"]')
    await chat.locator('.composer-send').waitFor()
    await chat.locator('textarea').fill('')
    const initialSendStyle = await style(chat.locator('.composer-send'))
    assert.deepEqual([initialSendStyle.width, initialSendStyle.height], ['32px', '32px'], '发送按钮统一为 32px')
    assert.equal(initialSendStyle.borderRadius, '999px', '发送按钮保持圆形')
    for (const pseudo of ['::before', '::after']) assert.equal((await style(chat.locator('.composer-send'), pseudo)).content, 'none', '发送按钮不绘制金属外圈')
    for (const kind of ['image', 'video']) {
      const composer = page.locator(`[data-composer="${kind}"]`)
      // 对话输入框的添加附件在加号菜单里，没有可比的素材按钮；画布节点的素材槽保留自己的虚线框。
      assert.equal(await chat.locator('.composer-attachment').count(), 0, '对话输入框没有顶部回形针')
      assert.deepEqual(await style(composer.locator('.composer-send')), await style(chat.locator('.composer-send')), `${theme}/${width}/${kind}: .composer-send 应与对话一致`)
      for (const pseudo of ['::before', '::after']) assert.deepEqual(await style(composer.locator('.composer-send'), pseudo), await style(chat.locator('.composer-send'), pseudo), '发送按钮保持相同的无外圈样式')
      const frameStyle = async locator => locator.evaluate(el => { const s = getComputedStyle(el); return [s.borderRadius, s.backgroundColor, s.boxShadow] })
      assert.deepEqual(await frameStyle(composer.locator('.composer-frame')), await frameStyle(chat.locator('.composer-frame')), '整块输入框的圆角、背景和阴影一致')
      const frame = await composer.locator('.composer-frame').boundingBox()
      const add = await composer.locator('.composer-attachment').boundingBox()
      const send = await composer.locator('.composer-send').boundingBox()
      assert.ok(Math.abs(add.x - frame.x - 17) <= 1 && Math.abs(add.y - frame.y - 17) <= 1, '加号固定在左上角')
      assert.ok(Math.abs(frame.x + frame.width - send.x - send.width - 17) <= 1, '发送按钮固定在右侧')
      await composer.locator('textarea').fill('测试描述')
      await chat.locator('textarea').fill('测试描述')
      assert.equal(await composer.locator('.composer-send').isEnabled(), true)
      assert.deepEqual(await style(composer.locator('.composer-send')), await style(chat.locator('.composer-send')), '可发送状态也保持一致')
      await chat.locator('textarea').fill('')
    }
    const video = page.locator('[data-composer="video"]')
    await video.locator('.design-video-settings-trigger').click()
    await video.getByRole('tab', { name: '首尾帧', exact: true }).click()
    const add = await video.locator('.composer-attachment').boundingBox()
    const frame = await video.locator('.composer-frame').boundingBox()
    assert.ok(Math.abs(add.x - frame.x - 17) <= 1 && Math.abs(add.y - frame.y - 17) <= 1, '首尾帧模式的加号仍在左上角')
    await video.locator('.design-video-settings-trigger').click()
    await video.locator('.composer-attachment').click()
    await page.getByRole('option', { name: '分镜 01', exact: true }).click()
    const summary = video.locator('.design-video-reference-summary')
    await summary.waitFor()
    const summaryBox = await summary.boundingBox(), controls = await video.locator('.design-video-composer-controls').boundingBox()
    assert.ok(summaryBox.y + summaryBox.height <= controls.y, '脚本参考核对提示独占一行，不与参数和发送按钮叠加')
    const summaryBounds = await summary.evaluate(el => [el.scrollWidth, el.clientWidth])
    assert.ok(summaryBounds[0] <= summaryBounds[1], '参考核对提示窄窗可换行')
    await chat.locator('textarea').fill('测试描述')
    const sendStyle = await style(chat.locator('.composer-send'))
    const sendRing = await style(chat.locator('.composer-send'), '::before')
    const frameStyle = await chat.locator('.composer-frame').evaluate(el => { const s = getComputedStyle(el); return [s.borderRadius, s.backgroundColor, s.boxShadow] })
    await page.screenshot({ path: join(output, `${theme}-${width}.png`), fullPage: true })
    await page.goto(new URL(`/test/canvas-toolbar-preview.html?kind=video&generating&theme=${theme}`, server.resolvedUrls.local[0]).href)
    const status = page.locator('.design-video-generation-feedback[role="status"]')
    await status.waitFor()
    assert.equal(await page.locator('[data-slot="image-generation"] [aria-live]').count(), 0, '展示组件不再输出另一份状态文字')
    assert.equal(await status.count(), 1)
    assert.doesNotMatch(await page.locator('[data-slot="image-generation"]').innerText(), /\d+\s*×\s*\d+/, '生成占位不显示默认示例尺寸')
    assert.equal(await status.locator('strong').textContent(), '视频生成中')
    const heading = await status.locator('strong').boundingBox(), detail = await status.locator('p').boundingBox()
    assert.ok(detail.y >= heading.y + heading.height, '任务进度排在标题下方而不是重叠')
    await page.goto(new URL(`/test/canvas-toolbar-preview.html?kind=image&theme=${theme}`, server.resolvedUrls.local[0]).href)
    for (const label of ['消除背景', '图像分层', '修复']) {
      await page.getByRole('button', { name: label, exact: true }).click()
      const action = page.locator('form.design-background-composer')
      await action.waitFor()
      assert.deepEqual(await style(action.locator('.composer-send')), sendStyle, `${label}发送按钮与对话一致`)
      assert.deepEqual(await style(action.locator('.composer-send'), '::before'), sendRing, `${label}保持相同的无外圈样式`)
      assert.deepEqual(await action.evaluate(el => { const s = getComputedStyle(el); return [s.borderRadius, s.backgroundColor, s.boxShadow] }), frameStyle, `${label}外框与对话一致`)
      assert.equal(await action.locator('textarea').evaluate(el => el === document.activeElement), true, '打开后自动聚焦')
      const input = await action.locator('textarea').boundingBox(), bar = await action.locator('.design-background-composer-bar').boundingBox()
      assert.ok(input.y + input.height <= bar.y + 1, '描述区域与底栏不重叠')
      const actionBox = await action.boundingBox()
      assert.ok(actionBox.x >= 0 && actionBox.x + actionBox.width <= width, '窄窗输入框不超出视口')
      await action.locator('textarea').fill('保留主体，按要求处理图片。'.repeat(80))
      const overflow = await action.locator('textarea').evaluate(el => [el.scrollHeight, el.clientHeight])
      assert.ok(overflow[0] > overflow[1], '长描述在输入区内滚动')
      await page.screenshot({ path: join(output, `${theme}-${width}-${label}.png`) })
    }
  }
  assert.deepEqual(errors, [])
  console.log(`画布输入框与视频状态验收通过；截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
