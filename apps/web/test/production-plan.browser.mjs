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
    await input.fill('继续按 Plan 制作，保留我的输入')
    await page.locator('.task-progress-trigger').click()
    const layout = await page.evaluate(() => {
      const plan = document.querySelector('.task-progress'), input = document.querySelector('textarea.composer-input')
      const p = plan.getBoundingClientRect(), r = input.getBoundingClientRect()
      return { inputVisible: r.height >= 40 && r.bottom <= innerHeight, planHeight: p.height, phases: plan.querySelectorAll('.task-progress-steps > li').length, customPanels: document.querySelectorAll('.canvas-production,.production-plan-slot,[aria-label="视频制作流程"]').length, inputReceivesClick: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === input }
    })
    assert.equal(layout.inputVisible, true, `${width}px：旧诊断不能挤掉原生输入框`)
    assert.equal(layout.inputReceivesClick, true)
    assert.ok(layout.planHeight <= 190, JSON.stringify(layout))
    assert.equal(layout.phases, 3)
    assert.equal(layout.customPanels, 0)
    assert.equal(await page.getByRole('button', { name: '开始制作', exact: true }).count(), 0)
    await page.screenshot({ path: `/tmp/monkeyai-native-plan-input-${width}.png` })
    await page.getByRole('button', { name: '浏览器', exact: true }).click()
    assert.equal(await input.inputValue(), '继续按 Plan 制作，保留我的输入')
    assert.equal(await input.isVisible(), true)
    assert.deepEqual(errors, [])
    console.log(`${width}px：原生Plan、无重复制作面板、真实输入框与草稿均通过`)
    await page.close()
  }
} finally { await browser.close() }
