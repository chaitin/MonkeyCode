/**
 * [INPUT]: 真实模型表单、Vite 样式管线与本机 Chromium。
 * [OUTPUT]: 验证手填、编辑与批量添加，覆盖首错定位、草稿保留和窄窗深色 RTL 下的键盘展开。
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
    await page.goto(url + '?edit')
    const reasoning = page.getByRole('switch', { name: '支持思考', exact: true })
    await page.waitForFunction(() => document.getElementById('model-upstream')?.value === 'deepseek-flash')
    const advanced = page.getByRole('button', { name: '高级设置', exact: true })
    const vision = page.getByRole('switch', { name: '图片输入', exact: true })
    assert.equal(await reasoning.isVisible(), false)
    assert.equal(await vision.isVisible(), false)
    await page.getByRole('dialog').screenshot({ path: join(output, `model-edit-${width}x${height}.png`) })
    await advanced.focus()
    await page.keyboard.press('Enter')
    assert.equal(await reasoning.isChecked(), true)
    assert.equal(await vision.isChecked(), true)
    await page.locator('#model-default-effort').scrollIntoViewIfNeeded()
    await page.getByRole('dialog').screenshot({ path: join(output, `model-advanced-${width}x${height}.png`) })
    await reasoning.click()
    assert.equal(await page.getByRole('combobox', { name: '默认思考强度' }).count(), 0)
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
    const fetchModels = page.getByRole('button', { name: '获取模型列表' })
    assert.equal(await fetchModels.isDisabled(), true)
    if (width === 390) assert.ok(await fetchModels.evaluate(node =>
      node.getBoundingClientRect().top >= document.getElementById('model-key').getBoundingClientRect().bottom))
    assert.equal(await fetchModels.evaluate(node => {
      const rect = node.getBoundingClientRect()
      const viewport = node.closest('.overflow-y-auto').getBoundingClientRect()
      return rect.top >= viewport.top && rect.bottom <= viewport.bottom
    }), true, '新建时首屏应显示获取模型列表')
    await page.getByRole('dialog').screenshot({ path: join(output, `model-new-${width}x${height}.png`) })
    const save = page.getByRole('button', { name: '保存', exact: true })
    await save.click()
    assert.equal(await page.locator('#model-url').evaluate(node => node === document.activeElement), true)
    assert.equal(await page.locator('#model-url-error').isVisible(), true)
    await page.locator('#model-name').fill('对话草稿')
    await page.locator('#model-upstream').fill('custom-chat-model')
    await page.locator('#model-url').fill('https://chat.invalid/v1')
    await page.locator('#model-key').fill('chat-test-key')
    await advanced.click()
    await page.locator('#model-context').fill('8192')
    await page.locator('#model-output').fill('8192')
    await advanced.click()
    await save.click()
    assert.equal(await page.locator('#model-output').evaluate(node => node === document.activeElement), true)
    assert.equal(await page.locator('#model-output-error').isVisible(), true)
    assert.equal(await page.locator('[data-save-count]').textContent(), '0')
    await page.locator('#model-output').fill('1024')
    await page.locator('#model-upstream').fill('kimi-k3')
    assert.equal(await reasoning.isChecked(), true)
    const levels = page.getByRole('group', { name: '支持的思考强度', exact: true })
    assert.equal(await levels.getByRole('checkbox').count(), 6)
    assert.equal(await levels.getByRole('checkbox', { checked: true }).count(), 4)
    for (const name of ['较低', '中等', '较高', '更高']) assert.equal(await levels.getByRole('checkbox', { name, exact: true }).isChecked(), true)
    const defaultEffort = page.getByRole('combobox', { name: '默认思考强度' })
    assert.equal(await defaultEffort.textContent(), '中等')
    await defaultEffort.click()
    await page.getByRole('option', { name: '较高', exact: true }).click()
    await levels.getByRole('checkbox', { name: '较高', exact: true }).click()
    assert.equal(await defaultEffort.textContent(), '关闭')
    await page.locator('#model-upstream').fill('custom-chat-model')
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
      await advanced.click()
      for (const name of ['较低', '中等', '更高']) await levels.getByRole('checkbox', { name, exact: true }).click()
    }
    await save.click()
    await page.waitForFunction(() => document.querySelector('[data-save-count]')?.textContent === '1')
    assert.deepEqual(JSON.parse(await page.locator('[data-saved-efforts]').textContent()), { supported_efforts: width === 960 ? [] : ['low', 'medium', 'xhigh'], default_effort: 'none' })

    await page.goto(url)
    await page.getByRole('button', { name: '新增测试模型' }).click()
    await page.locator('#model-url').fill('https://chat.invalid/v1')
    await page.locator('#model-key').fill('fixture-key')
    await fetchModels.click()
    await page.getByRole('checkbox', { name: '全选当前列表' }).click()
    const first = page.getByRole('listitem', { name: 'deepseek-flash', exact: true })
    const second = page.getByRole('listitem', { name: 'vision-model', exact: true })
    await first.getByRole('button', { name: '高级设置' }).click()
    assert.equal(await first.getByRole('switch', { name: '支持思考' }).isChecked(), true)
    await first.getByRole('checkbox', { name: '较高', exact: true }).click()
    assert.equal(await second.getByRole('switch', { name: '支持思考' }).isVisible(), false)
    await second.getByRole('button', { name: '高级设置' }).click()
    assert.equal(await second.getByRole('switch', { name: '图片输入' }).isChecked(), true)
    const secondReasoning = second.getByRole('switch', { name: '支持思考' })
    assert.equal(await secondReasoning.isChecked(), true)
    await secondReasoning.click()
    await page.getByRole('button', { name: '添加 2 个模型' }).click()
    await page.waitForFunction(() => document.querySelector('[data-save-count]')?.textContent === '2')
    const [chat, imageInput] = JSON.parse(await page.locator('[data-saved-models]').textContent())
    assert.equal(chat.model_id, 'deepseek-flash')
    assert.deepEqual(chat.advanced_config.reasoning, { supported_efforts: ['low', 'medium', 'xhigh'], default_effort: 'medium' })
    assert.equal(imageInput.model_id, 'vision-model')
    assert.equal(imageInput.advanced_config.supports_vision, true)
    assert.equal(imageInput.advanced_config.supports_reasoning, false)
    assert.equal(imageInput.advanced_config.reasoning, undefined)
    assert.deepEqual(errors, [])
  }
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.goto(url + '?edit&lang=ar')
  await page.waitForFunction(() => document.getElementById('model-upstream')?.value === 'deepseek-flash')
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  const details = page.getByRole('button', { name: 'الإعدادات المتقدمة' })
  await details.focus()
  await page.keyboard.press('Enter')
  const layout = await page.getByRole('dialog').evaluate(dialog => {
    const scroller = dialog.querySelector('.overflow-y-auto')
    const protocol = dialog.querySelector('#model-protocol [data-slot="select-value"]')
    return {
      rtl: document.documentElement.dir === 'rtl',
      formFits: scroller.scrollWidth <= scroller.clientWidth + 1,
      protocolFits: protocol.scrollWidth <= protocol.clientWidth + 1,
      expanded: dialog.querySelector('[data-slot="collapsible"] button').getAttribute('aria-expanded') === 'true',
    }
  })
  assert.deepEqual(layout, { rtl: true, formFits: true, protocolFits: true, expanded: true })
  await page.getByRole('dialog').screenshot({ path: join(output, 'model-dark-rtl-320.png') })
  console.log(`浏览器回归通过；截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
