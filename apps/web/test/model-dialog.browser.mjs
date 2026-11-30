/**
 * [INPUT]: 真实模型表单、Vite 样式管线与本机 Chromium。
 * [OUTPUT]: 验证点击保存定位错误，以及真实指针/键盘切换保留未保存的完整对话配置和手填图片型号，无运行时异常、弹窗重建或遮罩动画重启。
 * [POS]: 隔离浏览器回归：node apps/web/test/model-dialog.browser.mjs。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-model-dialog-'))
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
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const url = new URL('/test/model-dialog-preview.html', server.resolvedUrls.local[0]).href
  for (const [width, height] of [[1280, 900], [960, 600], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await page.goto(url)
    await page.getByRole('button', { name: '新增测试模型', exact: true }).click()
    await page.locator('#model-kind').waitFor()
    await page.locator('[data-slot="dialog-overlay"]').evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))) })
    await page.evaluate(() => {
      const selectors = ['[data-slot="dialog-overlay"]', '[data-slot="dialog-content"]', '#model-kind']
      const nodes = selectors.map(selector => document.querySelector(selector))
      const probe = { selectors, nodes, removed: 0, animations: 0 }
      window.modelDialogProbe = probe
      const observer = new MutationObserver(records => {
        for (const record of records) for (const removed of record.removedNodes) if (nodes.some(node => removed === node || removed.contains(node))) probe.removed++
      })
      observer.observe(document.body, { subtree: true, childList: true })
      nodes[0].addEventListener('animationstart', () => probe.animations++)
    })
    const save = page.getByRole('button', { name: '保存', exact: true })
    await save.click()
    assert.equal(await page.locator('#model-url').evaluate(node => node === document.activeElement), true)
    assert.equal(await page.locator('#model-url-error').isVisible(), true)
    await page.locator('#model-name').fill('对话草稿')
    await page.locator('#model-upstream').fill('custom-chat-model')
    await page.locator('#model-url').fill('https://chat.invalid/v1')
    await page.locator('#model-key').fill('chat-test-key')
    await page.locator('#model-context').fill('8192')
    await page.locator('#model-output').fill('8192')
    await save.click()
    assert.equal(await page.locator('#model-output').evaluate(node => node === document.activeElement), true)
    assert.equal(await page.locator('#model-output-error').isVisible(), true)
    assert.equal(await page.locator('[data-save-count]').textContent(), '0')
    await page.locator('#model-output').fill('1024')
    await page.locator('#model-upstream').fill('kimi-k3')
    const levels = page.getByRole('group', { name: '支持的思考强度', exact: true })
    const selected = () => levels.getByRole('checkbox', { checked: true }).evaluateAll(nodes => nodes.map(node => node.closest('label')?.textContent.trim()))
    assert.equal(await levels.getByRole('checkbox').count(), 6)
    assert.deepEqual(await selected(), ['low', 'high', 'max'])
    await levels.getByRole('checkbox', { name: 'high', exact: true }).click()
    assert.deepEqual(await selected(), ['low', 'max'])
    await levels.getByRole('button', { name: '恢复默认' }).click()
    assert.deepEqual(await selected(), ['low', 'high', 'max'])
    await page.locator('#model-upstream').fill('custom-chat-model')
    assert.deepEqual(await selected(), ['minimal', 'low', 'medium', 'high', 'xhigh'])
    let expectedImageModel = 'gpt-image-2.5-sunburst'
    for (const label of ['视频', '对话', '图片', '视频', '对话', '视频', '图片', '对话']) {
      await page.locator('#model-kind').click()
      await page.getByRole('option', { name: label, exact: true }).click()
      await page.waitForFunction(label => document.getElementById('model-kind')?.textContent === label, label)
      const state = await page.evaluate(() => ({
        stable: window.modelDialogProbe.nodes.every((node, index) => node === document.querySelector(window.modelDialogProbe.selectors[index])),
        removed: window.modelDialogProbe.removed, animations: window.modelDialogProbe.animations,
        focus: document.activeElement?.id,
        alerts: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent),
      }))
      console.log(JSON.stringify({ width, height, label, ...state }))
      assert.ok(state.stable && state.removed === 0 && state.animations === 0, '切换触发弹窗重建或遮罩动画')
      assert.deepEqual(state.alerts, [], '切换出现错误提示')
      assert.deepEqual(errors, [], '真实浏览器出现运行时错误')
      if (label === '对话') {
        for (const [id, value] of Object.entries({ 'model-name': '对话草稿', 'model-upstream': 'custom-chat-model', 'model-url': 'https://chat.invalid/v1', 'model-key': 'chat-test-key', 'model-context': '8192', 'model-output': '1024' })) {
          assert.equal(await page.locator('#' + id).inputValue(), value, '未保存的对话配置切换后必须保留：' + id)
        }
      }
      if (label === '图片') {
        assert.equal(await page.locator('#model-upstream').inputValue(), expectedImageModel, '切换视频不能覆盖图片型号')
        await page.locator('#model-upstream').fill('custom-image-model')
        expectedImageModel = 'custom-image-model'
      }
    }
    await page.locator('#model-kind').focus()
    await page.keyboard.press('ArrowDown')
    await page.getByRole('option', { name: '图片', exact: true }).waitFor()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    assert.deepEqual(errors, [], '键盘切换出现运行时错误')
    await page.screenshot({ path: join(output, `model-dialog-${width}x${height}.png`) })
    await page.locator('#model-kind').click()
    await page.getByRole('option', { name: '对话', exact: true }).click()
    if (width === 960) {
      for (const effort of ['minimal', 'low', 'medium', 'high', 'xhigh']) await levels.getByRole('checkbox', { name: effort, exact: true }).click()
    }
    await save.click()
    await page.waitForFunction(() => document.querySelector('[data-save-count]')?.textContent === '1')
    assert.equal(await page.locator('[data-saved-efforts]').textContent(), width === 960 ? '[]' : 'inherited')
  }
  console.log(`浏览器回归通过；截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
