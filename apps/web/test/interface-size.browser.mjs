/**
 * [INPUT]: 真实外观设置、隔离工作台、Vite 生产样式和本机 Chromium。
 * [OUTPUT]: 验证滑块限宽、文字档位、松手提交、键盘调整与恢复默认，输出深浅主题截图。
 * [POS]: 手动界面回归：node apps/web/test/interface-size.browser.mjs；不连接真实账号。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-interface-size-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  const errors = []
  for (const [lang, theme, width] of [['zh', 'light', 1440], ['en', 'dark', 960], ['zh', 'light', 390], ['en', 'dark', 390]]) {
    const name = `${lang}-${theme}-${width}`
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?scene=session&sidebar&lang=${lang}${theme === 'dark' ? '&dark&accent=blue' : ''}`)
    await page.locator('.conversation-composer').waitFor()
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: lang === 'zh' ? '外观' : 'Appearance', exact: true }).click()
    const slider = page.getByRole('slider', { name: lang === 'zh' ? '界面大小' : 'Interface size', exact: true })
    const reset = page.getByRole('button', { name: lang === 'zh' ? '恢复默认' : 'Restore default', exact: true })
    const section = slider.locator('xpath=ancestor::section[1]')
    await slider.waitFor()
    const labels = lang === 'zh' ? ['最小', '较小', '稍小', '标准（默认）', '较大', '最大'] : ['Smallest', 'Smaller', 'Slightly smaller', 'Standard (default)', 'Larger', 'Largest']
    assert.equal(await slider.getAttribute('aria-valuetext'), labels[3])
    assert.equal(await reset.isDisabled(), true)
    assert.equal((await section.innerText()).includes('%'), false, '用户看到文字，不需要理解比例')
    const box = await slider.boundingBox()
    assert.ok(box.width <= 320 && box.x >= 0 && box.x + box.width <= width, `${name}: 滑块限宽且不溢出`)
    await page.evaluate(async () => {
      await window.monkeyai.setPrefs({ uiScale: 100 })
      const save = window.monkeyai.setPrefs
      window.scaleWrites = []
      window.monkeyai.setPrefs = async patch => {
        if ('uiScale' in patch) window.scaleWrites.push(patch.uiScale)
        return save(patch)
      }
    })
    // 拖动经过多个档位时只预览文字，松手才保存，页面缩放不会让滑块追着指针跑。
    const point = index => ({ x: box.x + 8 + (box.width - 16) * index / 5, y: box.y + box.height / 2 - 3 })
    const start = point(3), end = point(5)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 12 })
    assert.equal(await slider.getAttribute('aria-valuetext'), labels[5])
    assert.deepEqual(await page.evaluate(() => window.scaleWrites), [], '拖动中不写入全局大小')
    // 在控件外松手仍然提交一次。
    await page.mouse.move(end.x, end.y + 60)
    await page.mouse.up()
    assert.deepEqual(await page.evaluate(() => window.scaleWrites), [120], '松手提交最终档位一次')
    assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).uiScale, 120)
    await slider.focus()
    await page.keyboard.press('Home')
    for (const [index, scale] of [85, 90, 95, 100, 110, 120].entries()) {
      if (index) await page.keyboard.press('ArrowRight')
      assert.equal(await slider.getAttribute('aria-valuetext'), labels[index], `${name}: 档位文字`)
      assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).uiScale, scale, `${name}: 键盘修改立即保存`)
    }
    await page.keyboard.press('ArrowRight')
    assert.equal(await slider.inputValue(), '5', '不超出最大档位')
    await reset.click()
    assert.equal(await slider.getAttribute('aria-valuetext'), labels[3])
    assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).uiScale, 100)
    assert.equal(await reset.isDisabled(), true)
    assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollWidth > node.clientWidth), false, `${name}: 设置弹窗不横向溢出`)
    await page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' })
    console.log(`通过 ${name}`)
    await page.close()
  }
  assert.deepEqual(errors, [], '真实组件没有运行错误')
  console.log(`界面大小交互回归通过，截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
