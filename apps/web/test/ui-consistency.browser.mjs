/**
 * [INPUT]: 真实 React 组件、Vite 生产样式管线和本机 Chromium。
 * [OUTPUT]: 检查字段控件的键盘焦点与错误态、普通/设计对话样式一致、会话整块圆角、内部滚动和草稿可达性，以及页头、模态、菜单边界和浮雕主题的强调色跟随。
 * [POS]: 手动浏览器回归：node apps/web/test/ui-consistency.browser.mjs；使用隔离预览运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFieldRelations } from './helpers/field-relations.mjs'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-ui-consistency-'))
const server = await createServer({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const url = (scene, theme, lang) => {
    const url = new URL('/test/ui-consistency-preview.html', server.resolvedUrls.local[0])
    url.search = new URLSearchParams({ scene, theme, lang, accent: theme === 'dark' ? 'blue' : 'ink' }).toString()
    return url.href
  }
  for (const theme of ['light', 'dark']) {
    await page.goto(url('fields', theme, 'zh'))
    await verifyFieldRelations(page)
  }
  for (const theme of ['light', 'dark']) for (const [width, height] of [[1440, 900], [1280, 720], [960, 600], [390, 844]]) {
    const label = `${theme}-${width}x${height}`
    await page.setViewportSize({ width, height })
    await page.goto(url('header', theme, theme === 'dark' ? 'en' : 'zh'))
    const header = page.locator('[data-slot="page-header"]')
    await header.waitFor()
    await page.evaluate(() => document.fonts.ready)
    const metrics = await header.evaluate(node => {
      const style = getComputedStyle(node), bounds = node.getBoundingClientRect()
      return { height: bounds.height, top: parseFloat(style.borderTopWidth), side: parseFloat(style.borderLeftWidth), bottom: parseFloat(style.borderBottomWidth), radius: parseFloat(style.borderTopLeftRadius),
        controls: [...node.querySelectorAll('button')].map(button => {
          const rect = button.getBoundingClientRect()
          return { height: rect.height, font: parseFloat(getComputedStyle(button).fontSize), icon: button.querySelector('svg').getBoundingClientRect().width, inside: rect.left >= bounds.left && rect.right <= bounds.right }
        }) }
    })
    assert.equal(metrics.height, 48, `${label}: 页头高度`)
    assert.ok(metrics.top === 0 && metrics.side === 0 && metrics.bottom === 1 && metrics.radius === 0, `${label}: 页头应内嵌完整圆角面板`)
    const surface = await page.locator('.session-workspace-chat').evaluate(node => {
      const r = node.getBoundingClientRect(), s = getComputedStyle(node)
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, radius: parseFloat(s.borderTopLeftRadius), border: parseFloat(s.borderTopWidth) }
    })
    assert.ok(surface.radius === 14 && surface.border === 1 && surface.x === 0 && surface.y === 8 && Math.abs(surface.right - (width - 8)) <= 1 && Math.abs(surface.bottom - (height - 8)) <= 1, `${label}: 整体会话面板不应只包住页头 ${JSON.stringify(surface)}`)
    assert.equal(await header.evaluate(node => parseFloat(getComputedStyle(node).paddingLeft)), 16, '未展开工作区时不预留拖动抓手空间')
    assert.ok(metrics.controls.length === 2 && metrics.controls.every(control => control.height === 32 && control.font === 14 && control.icon === 16 && control.inside), `${label}: 页头控件尺寸或边界 ${JSON.stringify(metrics.controls)}`)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${label}: 长标题导致横向溢出`)
    const titleWidth = await header.locator('[title="生成一段四秒视频并检查会话页头在长标题下的显示效果"]').evaluate(node => node.getBoundingClientRect().width)
    assert.ok(titleWidth >= 48, `${label}: 标题被操作区完全挤掉`)
    if (width === 390) assert.ok(await header.locator('.session-header-action-label').evaluateAll(labels => labels.every(label => getComputedStyle(label).display === 'none')), `${label}: 窄栏应折叠操作文案`)
    const draft = page.getByRole('textbox', { name: '验收草稿' })
    await draft.fill('切换与滚动后仍保留的草稿')
    const scroller = page.locator('[data-preview-scroll]')
    assert.ok(await scroller.evaluate(node => node.scrollHeight > node.clientHeight), `${label}: 缺少内部滚动区域`)
    await scroller.evaluate(node => { node.scrollTop = node.scrollHeight })
    const draftBounds = await draft.boundingBox()
    assert.ok(draftBounds && draftBounds.y >= 0 && draftBounds.y + draftBounds.height <= height - 8, `${label}: 输入区域被面板裁切`)
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0, `${label}: 应滚动消息区而不是整个页面`)
    assert.equal(await draft.inputValue(), '切换与滚动后仍保留的草稿')
    await page.screenshot({ path: join(output, `conversation-${label}.png`) })
    await header.screenshot({ path: join(output, `header-${label}.png`) })
    const [browserButton, workspaceButton] = await header.locator('button').all()
    await browserButton.focus(); await page.keyboard.press('Space')
    assert.equal(await browserButton.getAttribute('aria-expanded'), 'true')
    await workspaceButton.click()
    assert.equal(await browserButton.getAttribute('aria-expanded'), 'false')
    assert.equal(await workspaceButton.getAttribute('aria-expanded'), 'true')
    assert.equal(await header.locator('button').count(), 2, '展开后入口保持可见')
    await header.screenshot({ path: join(output, `header-expanded-${label}.png`) })
    await workspaceButton.focus(); await page.keyboard.press('Enter')
    assert.equal(await workspaceButton.getAttribute('aria-expanded'), 'false')
    for (const dock of ['workspace', 'design']) {
      const dockUrl = new URL(url('header', theme, theme === 'dark' ? 'en' : 'zh'))
      dockUrl.searchParams.set('dock', dock)
      await page.goto(dockUrl.href)
      const dockHeader = page.locator('[data-slot="page-header"]')
      await dockHeader.waitFor()
      const frame = await dockHeader.evaluate(node => {
        const style = getComputedStyle(node), outer = getComputedStyle(node.closest('.session-workspace-chat, .session-workspace-chat'))
        return { height: parseFloat(style.height), radius: parseFloat(style.borderTopLeftRadius), top: parseFloat(style.borderTopWidth), side: parseFloat(style.borderLeftWidth), bottom: parseFloat(style.borderBottomWidth), margin: parseFloat(style.marginTop), outerRadius: parseFloat(outer.borderTopLeftRadius) }
      })
      assert.ok(frame.height === 48 && frame.radius === 0 && frame.top === 0 && frame.side === 0 && frame.bottom === 1 && frame.margin === 0 && frame.outerRadius === 14, `${label}-${dock}: 外层圆角、内层分隔的层级应一致 ${JSON.stringify(frame)}`)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${label}-${dock}: 内嵌页头横向溢出`)
      await dockHeader.screenshot({ path: join(output, `header-${dock}-${label}.png`) })
    }
    await page.goto(url('foundation', theme, theme === 'dark' ? 'en' : 'zh'))
    const opener = page.getByRole('button', { name: '打开音频剪辑', exact: true })
    await opener.waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${label}: 页面横向溢出`)
    await page.screenshot({ path: join(output, `foundation-${label}.png`) })
    await opener.click()
    const dialog = page.locator('.audio-trim-dialog')
    await dialog.waitFor()
    const box = await dialog.boundingBox()
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `${label}: 弹窗越界`)
    await page.locator('.audio-trim-dialog footer .is-primary').waitFor({ state: 'visible' })
    for (let index = 0; index < 24; index++) {
      await page.keyboard.press('Tab')
      await page.waitForFunction(() => Boolean(document.activeElement?.closest('.audio-trim-dialog')), null, { timeout: 1500 })
      const focus = await page.evaluate(() => ({ inside: Boolean(document.activeElement?.closest('.audio-trim-dialog')), active: document.activeElement?.outerHTML.slice(0, 400) }))
      if (!focus.inside) { await page.screenshot({ path: join(output, 'focus-failure.png') }); console.log(`焦点诊断截图：${output}`) }
      assert.ok(focus.inside, `${label}: Tab ${index} 焦点逃出模态：${focus.active}`)
    }
    if (width >= 640) {
      const metrics = await page.locator('.audio-trim-footer-hint').evaluate(node => {
        const style = getComputedStyle(node), background = getComputedStyle(node.closest('.audio-trim-dialog')).backgroundColor
        const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')
        canvas.width = canvas.height = 1
        const lum = color => {
          ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1)
          const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
          return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722
        }
        const a = lum(style.color), b = lum(background)
        return { size: parseFloat(style.fontSize), contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) }
      })
      assert.ok(metrics.size >= 12 && metrics.contrast >= 4.5, `${label}: 提示可读性 ${JSON.stringify(metrics)}`)
    }
    await page.screenshot({ path: join(output, `audio-${label}.png`) })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await dialog.count(), 0)
    assert.equal(await opener.evaluate(node => node === document.activeElement), true, `${label}: 关闭未恢复焦点`)
    if (width >= 960) {
      await page.goto(url('media', theme, 'zh'))
      const trigger = page.getByRole('button', { name: '导出', exact: true })
      await trigger.waitFor()
      await trigger.focus(); await page.keyboard.press('Space')
      await page.locator('.media-project-export-menu').waitFor()
      assert.equal(await page.getByRole('button', { name: '暂停媒体工程', exact: true }).count(), 0, `${label}: 导出按钮抢成播放`)
      await page.keyboard.press('Home')
      assert.equal(await page.locator('.media-project-export-menu [role="menuitem"]').first().evaluate(node => node === document.activeElement), true)
      await page.getByRole('menuitem').filter({ hasText: '导出到本地' }).click()
      const submenu = page.locator('.media-project-export-submenu')
      await submenu.waitFor()
      const bounds = await submenu.boundingBox()
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, `${label}: 子菜单越界`)
      const unobscured = await submenu.locator('[role="menuitem"]').evaluateAll(items => items.every(item => {
        const r = item.getBoundingClientRect(), p = item.closest('[role="menu"]').getBoundingClientRect()
        if (r.top < p.top || r.bottom > p.bottom) return true
        return item.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }))
      assert.ok(unobscured, `${label}: 子菜单被编辑器工具栏遮挡`)
      await page.screenshot({ path: join(output, `media-${label}.png`) })
    }
    console.log(`通过 ${label}`)
  }
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    await page.setViewportSize({ width: 1280, height: 720 })
    const readConversationStyle = () => page.evaluate(() => {
      const panel = document.querySelector('.session-workspace-chat, .session-workspace-chat')
      const reading = panel.querySelector('.chat-page') ?? panel
      const header = panel.querySelector('[data-slot="page-header"]')
      const pick = (node, props) => {
        const style = getComputedStyle(node)
        return Object.fromEntries(props.map(prop => [prop, style[prop]]))
      }
      const readingStyle = pick(reading, ['backgroundColor', 'backgroundImage', 'backgroundSize', 'color', 'containerType'])
      // 默认主题的普通对话通过透明内容层透出面板底色，比较实际承载的底色。
      if (readingStyle.backgroundColor === 'rgba(0, 0, 0, 0)') readingStyle.backgroundColor = getComputedStyle(panel).backgroundColor
      return {
        reading: readingStyle,
        panel: pick(panel, ['borderRadius', 'borderTopWidth', 'borderTopColor', 'boxShadow']),
        header: pick(header, ['height', 'paddingLeft', 'paddingRight', 'borderBottomWidth', 'borderBottomColor', 'borderRadius', 'backgroundColor', 'boxShadow']),
      }
    })
    const pairUrl = new URL(url('header', theme, 'zh'))
    pairUrl.searchParams.set('dock', 'workspace')
    await page.goto(pairUrl.href)
    await page.locator('[data-slot="page-header"]').waitFor()
    const ordinary = await readConversationStyle()
    pairUrl.searchParams.set('dock', 'design')
    await page.goto(pairUrl.href)
    await page.locator('[data-slot="page-header"]').waitFor()
    assert.deepEqual(await readConversationStyle(), ordinary, `${theme}: 设计对话应沿用普通对话的阅读面、圆角、标题栏与宽度响应规则`)
    if (theme === 'textured-gray' || theme === 'century-blue') {
      assert.equal(ordinary.panel.borderRadius, '22px')
      assert.notEqual(ordinary.reading.backgroundImage, 'none')
      const canvas = await page.locator('.session-workspace-tools').evaluate(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
        return { top: rect.top, bottom: innerHeight - rect.bottom, radius: style.borderRadius, backgroundImage: style.backgroundImage }
      })
      assert.deepEqual(canvas, { top: 14, bottom: 14, radius: '22px', backgroundImage: 'none' }, `${theme}: 画布仍保持独立面板，不套用对话纹理`)
    }
    await page.screenshot({ path: join(output, `conversation-design-${theme}.png`) })
    console.log(`通过普通/设计对话样式对照 ${theme}`)
  }
  for (const theme of ['century-blue', 'textured-gray']) {
    await page.goto(url('foundation', theme, 'zh'))
    const primaryButton = page.getByRole('button', { name: '打开音频剪辑', exact: true })
    await primaryButton.waitFor()
    // 补充 CSS 状态探针，与真实主按钮一起覆盖发送、开关、侧栏和焦点环的取色。
    await page.evaluate(() => {
      const probes = document.createElement('div')
      probes.id = 'accent-probes'
      probes.innerHTML = `<button class="composer-send">发送</button><button data-slot="switch" data-checked>开关</button><div class="app-sidebar"><div class="sidebar-session"><button data-sidebar="menu-button" data-selected>当前会话</button></div></div>`
      document.body.append(probes)
    })
    for (const accent of ['ink', 'clay', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink']) {
      await page.mouse.move(0, 0)
      await page.evaluate(accent => { document.documentElement.dataset.accent = accent }, accent)
      await page.waitForTimeout(200)
      const colors = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement)
        const probe = document.createElement('span')
        document.body.append(probe)
        const color = name => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color }
        const fill = color('--primary'), foreground = color('--primary-foreground'), text = color('--primary-text'), hover = color('--primary-hover')
        const controls = [...document.querySelectorAll('[data-slot="button"].bg-primary, #accent-probes .composer-send, #accent-probes [data-slot="switch"]')].map(node => {
          const style = getComputedStyle(node)
          return { background: style.backgroundColor, foreground: style.color, label: node.dataset.slot !== 'switch' }
        })
        const selection = getComputedStyle(document.querySelector('#accent-probes [data-selected]')).boxShadow
        // 局部色块仍由共享配色定义取色，用来确认根元素的焦点色没有被浮雕主题覆盖。
        probe.dataset.accent = document.documentElement.dataset.accent
        const expectedRing = getComputedStyle(probe).getPropertyValue('--ring').trim()
        const ring = root.getPropertyValue('--ring').trim()
        probe.remove()
        return { fill, foreground, text, hover, controls, selection, ring, expectedRing }
      })
      for (const control of colors.controls) {
        assert.equal(control.background, colors.fill, `${theme}/${accent}: 实心操作跟随主题色`)
        if (control.label) assert.equal(control.foreground, colors.foreground, `${theme}/${accent}: 文字使用主题色对应的前景色`)
      }
      assert.ok(colors.selection.includes(colors.text), `${theme}/${accent}: 侧栏标记跟随主题色`)
      assert.equal(colors.ring, colors.expectedRing, `${theme}/${accent}: 焦点环跟随主题色`)
      for (const button of [primaryButton, page.locator('#accent-probes .composer-send')]) {
        await button.hover()
        await page.waitForTimeout(200)
        assert.equal(await button.evaluate(node => getComputedStyle(node).backgroundColor), colors.hover, `${theme}/${accent}: 悬停跟随主题色`)
        await page.mouse.move(0, 0)
        await page.waitForTimeout(200)
      }
    }
    console.log(`通过浮雕主题的全部八种强调色 ${theme}`)
  }
  assert.deepEqual(errors, [], '真实组件运行错误')
  console.log(`截图目录：${output}`)
} finally {
  await browser?.close()
  await server.close()
}
