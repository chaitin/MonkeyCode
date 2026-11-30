/**
 * [INPUT]: 依赖真实首页、会话预览、长技能目录与本机 Chromium。
 * [OUTPUT]: 验证技能菜单遵守内容区边界，改窗、滚动和展开后完整可见；键盘翻选不带动页面，鼠标与回车可选择；十语下核对目标模式、草稿、进入目录、插入文件与索引数量。
 * [POS]: 输入框候选定位的浏览器回归；隔离账号和工作区，截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP_LOCALES, desktopLanguageDirection } from '../../../packages/protocol/src/desktop-locale.ts'
import { listenViteServer } from './helpers/vite-server.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-composer-suggestions-'))
const server = await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error' })
let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath)
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(10000)
  const url = `http://127.0.0.1:${server.port}`
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(url) ? route.abort() : route.continue())
  const input = page.locator('textarea.composer-input')
  const menu = page.locator('.composer-skill-menu')
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const verify = async label => {
    await settle()
    const geometry = await menu.evaluate(node => {
      const box = node.getBoundingClientRect()
      const region = node.closest('[data-composer-region]').getBoundingClientRect()
      const heading = node.querySelector('.composer-skill-menu-heading')
      const title = heading.getBoundingClientRect()
      const selected = node.querySelector('[aria-selected="true"]')?.getBoundingClientRect()
      const list = node.querySelector('[role="listbox"]').getBoundingClientRect()
      const points = [box.left + 10, box.right - 10].flatMap(x => [box.top + 10, box.bottom - 10].map(y => [x, y]))
      return {
        box: box.toJSON(), top: Math.max(0, region.top), bottom: Math.min(innerHeight, region.bottom),
        clipped: points.some(([x, y]) => !node.contains(document.elementFromPoint(x, y))),
        headingVisible: heading.contains(document.elementFromPoint(title.x + title.width / 2, title.y + title.height / 2)),
        selectedVisible: !selected || selected.top >= list.top - 1 && selected.bottom <= list.bottom + 1,
      }
    })
    assert.ok(geometry.box.top >= geometry.top && geometry.box.bottom <= geometry.bottom, `${label}：候选菜单必须留在内容区内；${JSON.stringify(geometry)}`)
    assert.equal(geometry.clipped, false, `${label}：菜单四角不能被裁切`)
    assert.equal(geometry.headingVisible, true, `${label}：菜单标题完整可见`)
    assert.equal(geometry.selectedVisible, true, `${label}：当前选项在列表可见范围内`)
  }
  for (const scene of ['home', 'session']) for (const dark of [false, true]) {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(`${url}/test/session-controls-preview.html?scene=${scene}&sidebar&idle${dark ? '&dark' : ''}`)
    await input.waitFor()
    await page.evaluate(async () => {
      const { useSettings } = await import('/src/features/settings/store.ts')
      const skills = Array.from({ length: 30 }, (_, index) => ({
        id: `skill/local/skill-${index}`, name: `技能 ${index}`, commandName: `skill-${String(index).padStart(2, '0')}`,
        description: '验证长技能列表的浮层位置和键盘操作。', origin: 'local', scope: 'mine',
      }))
      useSettings.setState(({ config }) => ({ config: { ...config, resourceSkills: skills,
        resourcePreferences: { ...config.resourcePreferences, enabled: Object.fromEntries(skills.map(skill => [skill.id, true])) },
      } }))
    })
    for (const expanded of [false, true]) {
      if (expanded) await page.locator('.composer-expand').click()
      await input.fill('/')
      await page.locator('.composer-skill-option').first().waitFor()
      for (const viewport of [{ width: 1280, height: 720 }, { width: 1280, height: 480 }, { width: 480, height: 720 }]) {
        await page.setViewportSize(viewport)
        const label = `${scene}-${dark ? 'dark' : 'light'}-${expanded ? 'expanded' : 'compact'}-${viewport.width}x${viewport.height}`
        await verify(label)
        const before = await input.boundingBox()
        await input.press('ArrowUp')
        await verify(label + '-last')
        assert.deepEqual(await input.boundingBox(), before, `${label}：翻选不能带动页面`)
        await input.press('ArrowDown')
        await verify(label + '-first')
        assert.deepEqual(await input.boundingBox(), before, `${label}：回到首项不能带动页面`)
      }
      await page.setViewportSize({ width: 1280, height: 720 })
      await verify(`${scene}-restored`)
      if (scene === 'home' && !expanded) {
        // 模拟首页下方出现案例列表，验证滚动后重新选择菜单方向。
        await page.locator('.new-session-main').evaluate(node => { node.style.paddingBottom = '800px' })
        await page.locator('.new-session-page').evaluate(node => { node.scrollTop = 100 })
        await verify('home-scrolled')
        const before = await input.boundingBox()
        await input.press('ArrowUp')
        await verify('home-scrolled-last')
        assert.deepEqual(await input.boundingBox(), before, '翻选只滚动候选列表，不改变首页滚动位置')
        await input.press('ArrowDown')
        await page.locator('.new-session-page').evaluate(node => { node.scrollTop = 0 })
        await page.locator('.new-session-main').evaluate(node => node.style.removeProperty('padding-bottom'))
        await verify('home-scroll-restored')
      }
      await page.screenshot({ path: join(output, `${scene}-${dark}-${expanded}.png`), animations: 'disabled' })
      await input.press('ArrowUp')
      await input.press('Enter')
      await menu.waitFor({ state: 'hidden' })
      assert.equal(await input.inputValue(), '/skill-29 ', '键盘可选择列表末项')
      await input.fill('/')
      await page.locator('.composer-skill-option').filter({ hasText: '/skill-00' }).click()
      await menu.waitFor({ state: 'hidden' })
      assert.equal(await input.inputValue(), '/skill-00 ', '鼠标可选择列表首项')
      await input.fill('/')
      await input.press('Escape')
      assert.equal(await menu.count(), 0)
      assert.equal(await input.inputValue(), '/')
      assert.equal(await input.evaluate(node => node === document.activeElement), true)
      if (scene === 'session') {
        await input.fill('@')
        await page.locator('.composer-mention-menu').waitFor()
        await verify('file-mention')
        await input.press('Escape')
        assert.equal(await input.inputValue(), '@')
      }
      await input.fill('')
    }
  }
  await page.setViewportSize({ width: 1280, height: 480 })
  await page.goto(url + '/test/session-controls-preview.html?scene=session&idle&goal&resource-locale&mention-files')
  await input.waitFor()
  for (const { value: locale } of DESKTOP_LOCALES) {
    assert.ok(await page.evaluate(language => window.resourceLocalePreview.setLocale(language), locale), locale)
    await input.fill('/goal')
    await menu.locator('[aria-selected="true"]').waitFor()
    await verify(locale + '-goal')
    const direction = desktopLanguageDirection(locale)
    const placement = await menu.evaluate(node => {
      const box = node.getBoundingClientRect()
      const parent = node.offsetParent.getBoundingClientRect()
      return { left: box.left - parent.left, right: parent.right - box.right, direction: getComputedStyle(node).direction }
    })
    assert.equal(placement.direction, direction, locale)
    assert.ok(Math.abs((direction === 'rtl' ? placement.right : placement.left) - 10) <= 2, locale + ' 菜单应贴合输入区文字起始边')
    await input.press('Enter')
    await page.locator('[data-goal-armed="true"]').waitFor()
    assert.equal(await input.inputValue(), '', locale)
    await input.fill('Review 版本 2')
    await input.press('Escape')
    assert.equal(await page.locator('[data-goal-armed="true"]').count(), 0, locale)
    assert.equal(await input.inputValue(), 'Review 版本 2', locale)
    const { default: pack } = await import('../src/shared/i18n/locales/' + locale + '.ts')
    const copy = pack.composer.mention
    await input.fill('@reports')
    const heading = menu.locator('.composer-skill-menu-heading')
    await heading.getByText(copy.folderHint, { exact: true }).waitFor()
    const formatted = new Intl.NumberFormat(locale).format(12345)
    assert.equal(await menu.locator('.composer-mention-footer').textContent(), copy.truncated.replace('{{count, number}}', formatted))
    await input.press('Enter')
    assert.equal(await input.inputValue(), '@reports/', locale)
    await heading.getByText(copy.pickHint, { exact: true }).waitFor()
    await input.press('Enter')
    assert.equal(await input.inputValue(), '@reports/Q4-版本.pdf ', locale)
    await input.fill('@absent')
    await menu.getByText(copy.empty, { exact: true }).waitFor()
    assert.equal(await heading.textContent(), copy.title, locale)
  }
  assert.deepEqual(errors, [])
  console.log(`通过：长技能列表在首页/会话、深浅色、矮窗/窄窗、展开态和改窗后完整可见；键盘翻选不带动页面。截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
