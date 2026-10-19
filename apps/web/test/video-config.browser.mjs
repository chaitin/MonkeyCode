/**
 * [INPUT]: 视频生成真实组件、模型目录样例、生产 CSS 和本机 Chromium。
 * [OUTPUT]: 验证紧凑模式配置、逐视频参考起点/声音、种子透传与 Flash 限制及窄屏深浅主题。
 * [POS]: 隔离浏览器回归；node apps/web/test/video-config.browser.mjs，不连接真实账号或生成模型。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-video-config-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  for (const theme of ['light', 'dark']) for (const [width, height] of [[1280, 900], [960, 600], [390, 844]]) {
    await page.setViewportSize({ width, height })
    const url = new URL(`/test/video-material-preview.html?models&theme=${theme}`, server.resolvedUrls.local[0])
    await page.goto(url.href)
    const trigger = page.locator('.design-video-settings-trigger')
    await trigger.click()
    const panel = page.getByRole('dialog', { name: '视频生成设置' })
    assert.match(await trigger.textContent(), /16:9.*720P.*5s/)
    assert.equal(await panel.getByRole('tab').count(), 2)
    assert.equal(await panel.locator('.design-video-mode-config, .design-video-settings-header, .design-video-parameter-hint').count(), 0, '不添加重复说明和入口')
    for (const mode of ['全能参考', '首尾帧']) {
      await panel.getByRole('tab', { name: mode, exact: true }).click()
      assert.equal(await panel.locator('[aria-label="参考素材数量"]').count(), mode === '全能参考' ? 1 : 0)
      const bounds = await panel.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height, `${theme}-${width}-${mode}: 参数页超出视口 ${JSON.stringify(bounds)}`)
      assert.equal(await panel.evaluate(node => node.scrollWidth > node.clientWidth), false, '参数页不能横向溢出')
      await page.screenshot({ path: join(output, `${theme}-${width}-${mode}.png`) })
    }
    await trigger.click()
    await page.getByRole('button', { name: '配置尾帧', exact: true }).click()
    await page.getByRole('option', { name: '画面参考 1', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '配置首帧', exact: true }).locator('img').count(), 0)
    await trigger.click()
    assert.equal(await panel.locator('.design-video-seed').getAttribute('open'), null, '种子默认折叠，不增加主界面负担')
    await panel.locator('.design-video-seed summary').click()
    await panel.getByLabel('随机种子', { exact: true }).fill('0')
    await page.getByRole('textbox', { name: '视频生成描述', exact: true }).fill('猫走到门口')
    await page.getByRole('button', { name: '开始重新生成视频', exact: true }).click()
    const submitted = JSON.parse(await page.locator('[data-submitted]').textContent())
    assert.equal(submitted.parameters.seed, 0)
    assert.equal(submitted.generation.mode, 'last_frame_to_video')
    await trigger.click()
    await panel.getByRole('tab', { name: '全能参考', exact: true }).click()
    await trigger.click()
    for (const name of ['声音参考', '动作参考']) {
      await page.getByRole('button', { name: '添加参考素材', exact: true }).click()
      await page.getByRole('option', { name, exact: true }).click()
    }
    await page.getByRole('button', { name: '配置参考视频 动作参考', exact: true }).click()
    const referencePanel = page.getByRole('dialog', { name: '参考视频设置 动作参考', exact: true })
    await referencePanel.getByLabel('参考起点 动作参考', { exact: true }).fill('35')
    await referencePanel.getByRole('combobox', { name: '参考声音 动作参考', exact: true }).click()
    await page.getByRole('option', { name: '不使用', exact: true }).click()
    await page.getByRole('listbox').waitFor({ state: 'hidden' })
    assert.equal(await referencePanel.isVisible(), true, '声音下拉不应关闭父级素材设置')
    const referenceBounds = await referencePanel.boundingBox()
    assert.ok(referenceBounds && referenceBounds.x >= 0 && referenceBounds.y >= 0 && referenceBounds.x + referenceBounds.width <= width && referenceBounds.y + referenceBounds.height <= height, '逐素材设置应留在视口内')
    await page.screenshot({ path: join(output, `${theme}-${width}-视频参考.png`) })
    await referencePanel.getByLabel('参考起点 动作参考', { exact: true }).press('Escape')
    assert.equal(await referencePanel.isVisible(), false, 'Escape 关闭逐素材设置')
    await page.getByRole('textbox', { name: '视频生成描述', exact: true }).fill('参考声音与动作')
    await page.getByRole('button', { name: '开始重新生成视频', exact: true }).click()
    const referenceRequest = JSON.parse(await page.locator('[data-submitted]').textContent()).generation.references.find(reference => reference.role === 'reference_video')
    assert.equal(referenceRequest.startSeconds, 35)
    assert.equal(referenceRequest.requireAudio, false)
    await trigger.click()
    assert.match(await panel.locator('.design-video-reference-limits').textContent(), /音频 1\/3.*视频 1\/3/)
    await page.getByRole('button', { name: /选择视频模型，当前为/ }).click()
    await page.locator('.design-video-model-options').getByRole('button', { name: 'Agnes Video 2.5 Flash', exact: true }).click()
    await trigger.click()
    assert.deepEqual(await panel.locator('.design-video-resolution-options button').allTextContents(), ['720P'])
    assert.doesNotMatch(await panel.locator('.design-video-reference-limits').textContent(), /视频/)
    assert.deepEqual(errors, [], '真实浏览器出现运行时错误')
  }
  console.log(`视频配置浏览器回归通过；截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
