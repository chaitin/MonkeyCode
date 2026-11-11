/**
 * [INPUT]: 真实公共组件、生产 CSS、Vite 与本机 Chromium。
 * [OUTPUT]: 验证实际缩放、分层渐显、回弹、菜单错峰、ref 清理及关闭和键盘行为，覆盖窄屏与减少动态效果。
 * [POS]: node apps/web/test/popup-motion.browser.mjs；截图与运行记录写临时目录。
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
const web = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-popup-motion-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
let browser
const slot = name => '[data-slot="' + name + '"]'
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'no-preference' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(new URL('/test/popup-motion-preview.html', server.resolvedUrls.local[0]).href)
    await page.getByRole('button', { name: '打开弹窗', exact: true }).waitFor()
    await page.evaluate(() => document.fonts.ready)

    async function sample(name, expectedStart, duration, bounce = false) {
      const popup = page.locator(slot(name))
      await popup.waitFor()
      const data = await popup.evaluate((node, duration) => {
        const animations = node.getAnimations()
        const scale = animations.find(a => a.animationName?.includes('scale-in'))
        if (!scale) return { names: animations.map(a => a.animationName) }
        const fade = node.firstElementChild?.getAnimations().find(a => a.animationName === 'surface-fade-in')
        for (const a of animations) a.pause()
        fade?.pause()
        const samples = []
        for (let time = 0; time <= duration; time += duration / 10) {
          for (const a of animations) a.currentTime = time
          if (fade) fade.currentTime = time
          const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
          samples.push({ scale: style.scale === 'none' ? 1 : parseFloat(style.scale), x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
        }
        const fadeDuration = fade?.effect.getTiming().duration
        for (const a of animations) { a.finish(); a.play() }
        if (fade) { fade.finish(); fade.play() }
        return { samples, duration: scale.effect.getTiming().duration, fadeDuration }
      }, duration)
      assert.ok(data.samples, name + ' 应有真实缩放动画：' + JSON.stringify(data))
      assert.equal(data.duration, duration)
      assert.ok(Math.abs(data.samples[0].scale - expectedStart) < .01)
      assert.ok(data.samples.some(s => s.scale > expectedStart + .05 && s.scale < 1), '存在可见的中间帧')
      if (bounce) assert.ok(data.samples.some(s => s.scale > 1.001), '菜单应有轻微回弹')
      else {
        assert.equal(data.fadeDuration, 200, '弹窗内容应独立渐显')
        assert.ok(data.samples.every(s => Math.abs(s.x - width / 2) < 1), '缩放不能破坏水平居中')
        assert.ok(data.samples.every(s => Math.abs(s.y - 450) < 1), '缩放不能破坏垂直居中')
      }
      await page.waitForFunction(selector => {
        const node = document.querySelector(selector), style = node && getComputedStyle(node)
        return style?.scale === 'none' && node.getAnimations().every(a => a.playState !== 'running')
      }, slot(name))
      return popup
    }
    async function closed(name) {
      await page.locator(slot(name)).waitFor({ state: 'detached' })
    }

    await page.getByRole('button', { name: '打开弹窗', exact: true }).click()
    const dialog = await sample('dialog-content', .75, 200)
    await page.getByRole('textbox', { name: '测试输入' }).fill('动画不影响输入')
    assert.equal(await page.getByRole('textbox', { name: '测试输入' }).inputValue(), '动画不影响输入')
    await page.locator('[data-scroll-body]').evaluate(node => { node.scrollTop = 80 })
    assert.ok(await page.locator('[data-scroll-body]').evaluate(node => node.scrollTop) > 0)
    assert.deepEqual(await dialog.locator('img').evaluate(node => {
      const style = getComputedStyle(node)
      return { transform: style.transform, filter: style.filter }
    }), { transform: 'none', filter: 'none' })
    await page.getByRole('button', { name: '嵌套确认', exact: true }).click()
    await sample('alert-dialog-content', .75, 200)
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await closed('alert-dialog-content')
    assert.equal(await dialog.isVisible(), true)
    await page.screenshot({ path: join(output, 'dialog-' + width + '.png') })
    await page.keyboard.press('Escape')
    const closing = await dialog.evaluate(node => ({ closed: node.hasAttribute('data-closed'), animations: node.getAnimations().map(a => a.animationName) }))
    assert.equal(closing.closed, true)
    assert.ok(closing.animations.includes('dialog-scale-out'), '关闭期间保留缩小动画')
    await closed('dialog-content')
    assert.equal(await page.getByRole('button', { name: '打开弹窗', exact: true }).evaluate(node => node === document.activeElement), true)

    await page.getByRole('button', { name: '打开菜单', exact: true }).click()
    const menu = await sample('dropdown-menu-content', .5, 300, true)
    assert.equal(await menu.getAttribute('data-forwarded-ref'), 'true', '保留调用方 ref')
    const items = await menu.locator('[role^="menuitem"]').evaluateAll(nodes => nodes.map(node => ({
      index: Number(node.style.getPropertyValue('--menu-item-index')),
      delay: parseFloat(getComputedStyle(node).animationDelay),
    })))
    assert.deepEqual(items.map(item => item.index), [0, 1, 2, 3], '跨分组连续计数')
    assert.deepEqual(items.map(item => Math.round(item.delay * 1000)), [25, 35, 45, 55])
    assert.equal(await menu.getByText('不可用项', { exact: true }).evaluate(node => getComputedStyle(node).opacity), '0.5', '渐显后保留禁用透明度')
    await page.getByText('更多选项', { exact: true }).hover()
    const sub = await sample('dropdown-menu-sub-content', .5, 300, true)
    assert.deepEqual(await sub.locator('[role^="menuitem"]').evaluateAll(nodes => nodes.map(node => node.style.getPropertyValue('--menu-item-index'))), ['0', '1'])
    await page.keyboard.press('Escape')
    await closed('dropdown-menu-sub-content')
    await page.evaluate(() => document.querySelector('[data-add-items]').click())
    await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="dropdown-menu-content"] [role^="menuitem"]')].at(-1)?.style.getPropertyValue('--menu-item-index') === '17')
    assert.equal(await menu.locator('[role^="menuitem"]').count(), 34, '动态条目应重新编号且延迟有界')
    await page.keyboard.press('Escape')
    await closed('dropdown-menu-content')
    assert.equal(await page.locator('body').getAttribute('data-menu-ref-cleaned'), 'true')
    const trigger = page.getByRole('button', { name: '打开菜单', exact: true })
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    await menu.waitFor()
    await page.keyboard.press('Enter')
    await closed('dropdown-menu-content')
    assert.equal(await page.locator('[data-selection]').textContent(), '第一项', '键盘仍可选择菜单项')

    await page.getByRole('button', { name: '打开浮层', exact: true }).click()
    await sample('popover-content', .5, 300, true)
    await page.getByRole('textbox', { name: '浮层输入' }).fill('可输入')
    await page.keyboard.press('Escape')
    await closed('popover-content')
    await page.getByText('右键区域', { exact: true }).click({ button: 'right' })
    await sample('context-menu-content', .5, 300, true)
    await page.keyboard.press('Escape')
    await closed('context-menu-content')

    await page.emulateMedia({ reducedMotion: 'reduce' })
    for (const [button, name] of [['打开弹窗', 'dialog-content'], ['打开确认框', 'alert-dialog-content'], ['打开菜单', 'dropdown-menu-content'], ['打开浮层', 'popover-content']]) {
      await page.getByRole('button', { name: button, exact: true }).click()
      const popup = page.locator(slot(name))
      await popup.waitFor()
      assert.equal(await popup.evaluate(node => node.getAnimations({ subtree: true }).length), 0, '减少动态效果时不缩放或错峰：' + name)
      if (name === 'alert-dialog-content') await page.getByRole('button', { name: '取消', exact: true }).click()
      else await page.keyboard.press('Escape')
      await closed(name)
    }
    assert.deepEqual(errors, [])
    console.log('公共弹层动效与交互通过：' + width + 'px')
    await page.close()
  }
} finally {
  await browser?.close()
  await server.close()
  console.log('浏览器截图：' + output)
}
