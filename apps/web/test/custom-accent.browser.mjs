/**
 * [INPUT]: 真实工作台、外观设置、主题 Provider 和隔离 Chromium。
 * [OUTPUT]: 验证自定义色入口、草稿、持久化、键盘与窄屏；普通主题保留自定义气泡原色，命名主题只让操作强调色变化，外壳、纸面、气泡和纹理不变，并核对真实勾选、单选、开关、链接色与焦点。
 * [POS]: node apps/web/test/custom-accent.browser.mjs；仅连接本机夹具，不访问真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-custom-accent-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, watch: null } })
const errors = [], external = []
async function verifyNamedControls(context, theme) {
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${server.resolvedUrls.local[0]}test/ui-consistency-preview.html?scene=fields&theme=${theme}&accent=ink`)
  await page.locator('[data-field-regression]').waitFor()
  await page.evaluate(() => {
    const content = document.querySelector('[data-field-regression]')
    const dialog = document.createElement('div')
    dialog.dataset.slot = 'dialog-content'
    content.replaceWith(dialog)
    dialog.append(content)
    document.documentElement.dataset.settingsOpen = ''
    // 颜色探针只核对共享文字令牌；字段控件沿用真实组件。
    for (const name of ['--primary', '--primary-foreground', '--primary-text', '--ring']) {
      const probe = document.createElement('span')
      probe.dataset.colorProbe = name
      probe.style.color = `var(${name})`
      dialog.append(probe)
    }
    const link = document.createElement('a')
    link.dataset.accentLinkProbe = ''
    link.className = 'text-primary-text'
    link.href = '#'
    link.textContent = '查看说明'
    dialog.append(link)
  })
  for (const selection of [{ accent: 'ink' }, { accent: 'blue' }, { accent: 'custom', color: '#EFEFD1' }, { accent: 'custom', color: '#C6DBFE' }]) {
    await page.evaluate(async ({ accent, color }) => {
      const { customAccentVars } = await import('/src/shared/theme/custom-accent.ts')
      const root = document.documentElement
      const variables = customAccentVars(color ?? '#EFEFD1', root.classList.contains('dark'))
      for (const name of Object.keys(variables)) root.style.removeProperty(name)
      root.dataset.accent = accent
      if (accent === 'custom') for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value)
    }, selection)
    await page.waitForFunction(() => {
      const control = document.querySelector('[data-kind=switch][data-checked=true][data-invalid=false] [data-reference] [data-probe-control]')
      return getComputedStyle(control).backgroundColor === getComputedStyle(document.querySelector('[data-color-probe="--primary"]')).color
    })
    const colors = await page.evaluate(() => {
      const token = name => getComputedStyle(document.querySelector(`[data-color-probe="${name}"]`)).color
      const controls = Object.fromEntries(['checkbox', 'radio', 'switch'].map(kind => {
        const node = document.querySelector(`[data-kind=${kind}][data-checked=true][data-invalid=false] [data-reference] [data-probe-control]`)
        const style = getComputedStyle(node)
        return [kind, { fill: style.backgroundColor, label: style.color }]
      }))
      const thumb = document.querySelector('[data-kind=switch][data-checked=true][data-invalid=false] [data-reference] [data-slot=switch-thumb]')
      return {
        fill: token('--primary'), label: token('--primary-foreground'), text: token('--primary-text'), ring: token('--ring'),
        controls, thumb: getComputedStyle(thumb).backgroundColor, link: getComputedStyle(document.querySelector('[data-accent-link-probe]')).color,
      }
    })
    for (const [kind, style] of Object.entries(colors.controls)) {
      assert.equal(style.fill, colors.fill, `${theme}/${selection.accent}: ${kind} 选中底色跟随强调色`)
      if (kind !== 'switch') assert.equal(style.label, colors.label, `${theme}: 选中标记保持对比`)
    }
    assert.equal(colors.thumb, colors.label, `${theme}/${selection.accent}: 开关滑块不用纸色`)
    assert.equal(colors.link, colors.text, `${theme}: 链接使用可读的强调色`)
    await page.locator('[data-focus-start]').focus()
    await page.keyboard.press('Tab')
    const focus = await page.evaluate(() => {
      const node = document.activeElement, style = getComputedStyle(node)
      return { slot: node.dataset.slot, color: style.outlineColor, width: style.outlineWidth, style: style.outlineStyle }
    })
    assert.equal(focus.slot, 'checkbox')
    assert.deepEqual([focus.color, focus.width, focus.style], [colors.ring, '2px', 'solid'], `${theme}: 键盘焦点跟随强调色`)
  }
  await page.close()
}

let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const [theme, width, lang] of [['light', 1200, 'zh'], ['dark', 1200, 'zh'], ['century-blue', 1200, 'zh'], ['textured-gray', 1200, 'zh'], ['century-blue', 390, 'zh'], ['textured-gray', 390, 'zh'], ['dark', 390, 'en']]) {
    const context = await browser.newContext({ viewport: { width, height: 960 }, reducedMotion: 'reduce' })
    await context.route('**/*', route => {
      const url = route.request().url()
      if (/^https?:/.test(url) && !url.startsWith(server.resolvedUrls.local[0])) { external.push(url); return route.abort() }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    const url = `${server.resolvedUrls.local[0]}test/session-controls-preview.html?background&scene=session&sidebar&theme=${theme}&lang=${lang}`
    const open = async () => {
      await page.locator('.conversation-composer').waitFor()
      await page.keyboard.press('Meta+,')
      await page.getByRole('button', { name: lang === 'en' ? 'Appearance' : '外观', exact: true }).click()
      await page.getByRole('radio', { name: lang === 'en' ? 'Custom' : '自定义', exact: true }).waitFor()
    }
    const custom = page.getByRole('radio', { name: lang === 'en' ? 'Custom' : '自定义', exact: true })
    const hex = page.getByRole('textbox', { name: lang === 'en' ? 'Hex color' : '十六进制色号', exact: true })
    const trigger = page.locator('[data-color-picker-trigger]')
    const openPicker = async () => { await trigger.click(); await hex.waitFor() }
    await page.goto(url)
    await open()
    assert.equal(await page.locator('input[type=radio][data-accent]').count(), 8)
    assert.equal(await hex.count(), 0, '自定义编辑器默认收起')
    await custom.locator('..').click()
    await openPicker()
    await hex.fill('3b82f6')
    await page.waitForFunction(async () => (await window.monkeyai.getPrefs()).customAccent === '#3B82F6')
    await hex.press('Enter')
    assert.equal(await hex.inputValue(), '3B82F6')
    assert.match(await trigger.textContent(), /#3b82f6/i)
    await page.locator('[data-color-picker-preset][aria-label="#3478f6"]').click()
    await page.waitForFunction(async () => (await window.monkeyai.getPrefs()).customAccent === '#3478F6')
    assert.equal(await hex.inputValue(), '3478F6')
    await hex.fill('#abc')
    await hex.press('Enter')
    assert.equal(await hex.inputValue(), 'AABBCC')
    await hex.fill('#zzz')
    await hex.press('Tab')
    assert.equal(await hex.inputValue(), 'AABBCC')
    await hex.fill('#123')
    await hex.press('Escape')
    assert.equal(await hex.inputValue(), 'AABBCC')
    assert.equal(await hex.isVisible(), true, 'Escape 恢复草稿而不关闭设置')
    await hex.fill('#7C3AED')
    await hex.press('Tab')
    await page.screenshot({ path: join(output, `${theme}-${width}-${lang}.png`), animations: 'disabled' })
    const editor = await hex.evaluate(node => {
      const bounds = node.closest('.color-field-panel').getBoundingClientRect()
      return { left: bounds.left, right: bounds.right, viewport: innerWidth, scroll: document.documentElement.scrollWidth }
    })
    assert.ok(editor.left >= 0 && editor.right <= editor.viewport && editor.scroll <= editor.viewport, '窄屏不会横向溢出')
    await hex.press('Escape')
    await page.waitForFunction(() => document.querySelector('[data-color-picker-trigger]')?.getAttribute('aria-expanded') === 'false')
    assert.equal(await custom.isVisible(), true, 'Escape 只关闭调色盘，不关闭设置')
    const preset = page.locator('input[type=radio][data-accent=ink]')
    await preset.locator('..').click()
    assert.equal(await hex.count(), 0)
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--primary')), '', '切回预设清除自定义变量')
    const lastPreset = page.locator('input[type=radio][data-accent=pink]')
    await lastPreset.focus()
    await lastPreset.press('ArrowRight')
    await page.waitForFunction(() => document.documentElement.dataset.accent === 'custom')
    assert.equal(await custom.isChecked(), true, '键盘可以选择自定义色')
    await openPicker()
    assert.equal(await hex.inputValue(), '7C3AED')
    const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary-text'))
    await page.evaluate(async () => { const { usePrefs } = await import('/src/shared/prefs/store.ts'); usePrefs.getState().update({ theme: 'system' }) })
    await page.emulateMedia({ colorScheme: theme === 'dark' || theme === 'textured-gray' ? 'light' : 'dark' })
    await page.waitForFunction(previous => getComputedStyle(document.documentElement).getPropertyValue('--primary-text') !== previous, before)
    assert.equal((await page.evaluate(() => window.monkeyai.getPrefs())).customAccent, '#7C3AED')
    await page.reload()
    await open()
    await custom.locator('..').click()
    await openPicker()
    assert.equal(await hex.inputValue(), '7C3AED', '重开页面保留自定义色号')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('[data-color-picker-trigger]')?.getAttribute('aria-expanded') === 'false')
    await page.getByRole('button', { name: lang === 'en' ? 'Close settings' : '关闭设置', exact: true }).click()
    await page.locator('.composer-input').fill('核对主题色')
    const send = page.locator('.composer-send')
    await page.waitForFunction(() => !document.querySelector('.composer-send')?.disabled)
    const cssRgb = color => `rgb(${[1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16)).join(', ')})`
    const named = theme === 'century-blue' || theme === 'textured-gray'
    await page.evaluate(async theme => {
      const { usePrefs } = await import('/src/shared/prefs/store.ts')
      usePrefs.getState().update({ theme, accent: 'ink' })
    }, theme)
    await page.waitForFunction(theme => (document.documentElement.dataset.theme ?? (document.documentElement.classList.contains('dark') ? 'dark' : 'light')) === theme, theme)
    const neutralAppearance = async () => {
      const mobile = width < 768
      const sidebar = mobile ? '[data-slot=sidebar][data-mobile=true]' : '.app-sidebar [data-slot=sidebar-inner]'
      if (mobile) {
        await page.locator('[data-slot=sidebar-trigger]').click()
        await page.locator(sidebar).waitFor()
      }
      const appearance = await page.evaluate(sidebar => Object.fromEntries([
        '.app-titlebar', sidebar, '.session-workspace-chat', '.chat-message[data-role=user] > .bg-primary',
      ].map(selector => {
        const node = document.querySelector(selector)
        if (!node) throw new Error(`缺少主题验收节点：${selector}（${innerWidth}px）`)
        const style = getComputedStyle(node)
        return [selector, Object.fromEntries(['backgroundColor', 'backgroundImage', 'boxShadow', 'borderRadius', 'color'].map(name => [name, style[name]]))]
      })), sidebar)
      if (mobile) {
        await page.keyboard.press('Escape')
        await page.locator(sidebar).waitFor({ state: 'hidden' })
      }
      return appearance
    }
    const neutral = named ? await neutralAppearance() : null
    for (const color of ['#EFEFD1', '#C6DBFE', '#18181B']) {
      await page.evaluate(async ({ color, theme }) => {
        const { usePrefs } = await import('/src/shared/prefs/store.ts')
        usePrefs.getState().update({ theme, accent: 'custom', customAccent: color })
      }, { color, theme })
      const fill = cssRgb(color)
      await page.waitForFunction(fill => getComputedStyle(document.querySelector('.composer-send')).backgroundColor === fill, fill)
      const label = cssRgb(color === '#18181B' ? '#FFFFFF' : '#1A1A1A')
      assert.equal(await send.evaluate(node => getComputedStyle(node).color), label, `${theme}: 发送箭头随底色翻转`)
      if (theme === 'light' || theme === 'dark') {
        const bubble = page.locator('.chat-message[data-role=user] > .bg-primary').first()
        assert.equal(await bubble.evaluate(node => getComputedStyle(node).backgroundColor), fill, `${theme}: 气泡保留原色`)
        assert.equal(await bubble.evaluate(node => getComputedStyle(node).color), label, `${theme}: 气泡文字可读`)
        assert.equal(await bubble.evaluate(node => getComputedStyle(node).boxShadow), 'none', '不叠灰色投影')
      }
      if (named) {
        assert.deepEqual(await neutralAppearance(), neutral, `${theme}: 外壳、纸面、气泡和质感不随强调色染色`)
        assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--user-bubble')), '', '命名主题不接收自定义气泡变量')
      }
      if (color === '#EFEFD1') await page.screenshot({ path: join(output, `${theme}-${width}-pale-yellow.png`), animations: 'disabled' })
      await send.hover()
      await page.waitForFunction(fill => getComputedStyle(document.querySelector('.composer-send')).backgroundColor !== fill, fill)
      await page.mouse.move(0, 0)
    }
    if (named && width === 1200) await verifyNamedControls(context, theme)
    await context.close()
  }
  assert.deepEqual(errors, [], '无页面错误')
  assert.deepEqual(external, [], '不访问外部网络')
  console.log(`自定义主题色浏览器验收通过，截图：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
