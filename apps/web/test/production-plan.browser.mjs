import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1280, 940]) {
    const page = await browser.newPage({ viewport: { width, height: 700 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${process.env.WEB_PREVIEW_URL ?? 'http://localhost:5180'}/test/text-whiteboard-preview.html?layout&issues`)
    const input = page.locator('textarea.composer-input')
    await input.waitFor()
    await input.fill('保留我的输入，分镜和视频按需生成')
    const layout = await page.evaluate(() => {
      const input = document.querySelector('textarea.composer-input')
      const r = input.getBoundingClientRect()
      return { inputVisible: r.height >= 40 && r.bottom <= innerHeight, plans: document.querySelectorAll('.task-progress').length, customPanels: document.querySelectorAll('.canvas-production,.production-plan-slot,[aria-label="视频制作流程"]').length, inputReceivesClick: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === input }
    })
    assert.equal(layout.inputVisible, true, `${width}px：旧诊断不能挤掉原生输入框`)
    assert.equal(layout.inputReceivesClick, true)
    assert.equal(layout.plans, 0, '文稿不附带固定制作待办')
    assert.equal(layout.customPanels, 0)
    assert.equal(await page.getByRole('button', { name: '开始制作', exact: true }).count(), 0)
    await page.screenshot({ path: `/tmp/monkeyai-decoupled-input-${width}.png` })
    await page.getByRole('button', { name: '浏览器', exact: true }).click()
    assert.equal(await input.inputValue(), '保留我的输入，分镜和视频按需生成')
    assert.equal(await input.isVisible(), true)
    assert.deepEqual(errors, [])
    console.log(`${width}px：无固定制作Plan、无重复面板、真实输入框与草稿均通过`)
    await page.close()
  }
} finally { await browser.close() }
