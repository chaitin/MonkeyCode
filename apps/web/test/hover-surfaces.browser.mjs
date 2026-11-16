/**
 * [INPUT]: 真实工作台、账号与设备子菜单（条目名称包含平台图标）、共享 Button/Select/ContextMenu 和隔离宿主。
 * [OUTPUT]: 验证四主题壁纸下普通按钮、组合触发器、侧栏、对话抓手及各类菜单统一悬停底色；主操作、危险色、禁用和键盘焦点保留，关闭壁纸恢复原样；禁用控件按真实坐标移动指针，不绕过其命中保护；账号行读取外扩层并检查按钮本体透明，避免叠色。
 * [POS]: WEB_PREVIEW_URL=http://localhost:5180 node apps/web/test/hover-surfaces.browser.mjs；只操作本机示例界面，不切账号或设备，不代替 Win7 真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import sharp from 'sharp'

const base = process.env.WEB_PREVIEW_URL
if (!base) throw new Error('请指定已启动前端的 WEB_PREVIEW_URL')
const output = mkdtempSync(join(tmpdir(), 'monkeyai-hover-surfaces-'))
const components = '/@fs' + fileURLToPath(new URL('../../../packages/ui/src/components/', import.meta.url))
const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="960"><defs><linearGradient id="g" x2="100%" y2="100%"><stop stop-color="#b5c7dd"/><stop offset=".5" stop-color="#e0ccd5"/><stop offset="1" stop-color="#9dbeb6"/></linearGradient></defs><rect width="1440" height="960" fill="url(#g)"/></svg>')).png().toBuffer()
const background = { image: 'data:image/png;base64,' + image.toString('base64'), opacity: 25, blur: 3 }
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
assert.ok(executablePath, '没有可用的本机 Chromium')
const browser = await chromium.launch({ executablePath, headless: true })
const report = {}, failures = []
const check = (actual, expected, message) => { try { assert.deepEqual(actual, expected, message) } catch (error) { failures.push(error.message) } }
console.log('悬浮高亮验收目录：' + output)

const style = (locator, pseudo = null) => locator.evaluate(async (node, pseudo) => {
  await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})))
  const css = getComputedStyle(node, pseudo)
  return { background: css.backgroundColor, color: css.color, opacity: css.opacity, radius: css.borderRadius }
}, pseudo)
async function hover(locator, pseudo = null) {
  await locator.hover()
  return style(locator, pseudo)
}
async function mountFixture(page) {
  const modules = await page.evaluate(() => {
    const urls = performance.getEntriesByType('resource').map(entry => entry.name)
    return { react: urls.find(url => /\/react\.js(?:\?|$)/.test(url)), dom: urls.find(url => /\/react-dom_client\.js(?:\?|$)/.test(url)) }
  })
  assert.ok(modules.react && modules.dom, '沿用真实页面已经加载的 React 模块')
  await page.evaluate(async ({ modules, components }) => {
    const [react, dom, { Button }, select, context] = await Promise.all([
      import(modules.react), import(modules.dom), import(components + 'button.tsx'), import(components + 'select.tsx'), import(components + 'context-menu.tsx'),
    ])
    const h = (react.default ?? react).createElement
    const { createRoot } = dom.default ?? dom
    const host = document.createElement('aside')
    host.dataset.hoverFixture = ''
    host.style.cssText = 'position:fixed;right:20px;top:100px;z-index:40;display:flex;flex-wrap:wrap;gap:12px;width:410px;padding:20px;border-radius:16px;background:var(--card);color:var(--foreground)'
    document.body.append(host)
    createRoot(host).render(h((react.default ?? react).Fragment, null,
      ...[['ghost', '轻按钮'], ['outline', '描边按钮'], ['secondary', '次级按钮'], ['default', '主操作'], ['destructive', '危险操作'], ['link', '文字链接']].map(([variant, text]) => h(Button, { key: variant, id: 'hover-' + variant, variant }, text)),
      h(Button, { id: 'hover-disabled', variant: 'ghost', disabled: true }, '不可用'),
      h(Button, { id: 'hover-popup', variant: 'ghost', 'aria-haspopup': 'menu' }, '图标菜单入口'),
      h(select.Select, { defaultValue: 'one' },
        h(select.SelectTrigger, { id: 'hover-select' }, h(select.SelectValue)),
        h(select.SelectContent, null, h(select.SelectItem, { value: 'one' }, '第一个选项'), h(select.SelectItem, { value: 'two' }, '第二个选项'))),
      h(context.ContextMenu, null, h(context.ContextMenuTrigger, { id: 'hover-context' }, '右键菜单入口'),
        h(context.ContextMenuContent, null, h(context.ContextMenuItem, null, '普通菜单项'), h(context.ContextMenuItem, { variant: 'destructive' }, '危险菜单项'))),
    ))
  }, { modules, components })
  await page.locator('#hover-ghost').waitFor()
}
async function capture(page, phase, theme) {
  const expected = await page.locator('[data-hover-fixture]').evaluate(node => {
    const probe = document.createElement('span')
    probe.style.backgroundColor = 'var(--theme-highlight-veil)'
    node.append(probe)
    const value = getComputedStyle(probe).backgroundColor
    probe.remove()
    return value
  })
  const colors = {}
  for (const variant of ['ghost', 'outline', 'secondary', 'popup', 'default', 'destructive', 'link', 'disabled']) {
    const button = page.locator('#hover-' + variant)
    const before = await style(button)
    if (variant === 'disabled') {
      const bounds = await button.boundingBox()
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      colors[variant] = await style(button)
    } else colors[variant] = await hover(button)
    if (phase === 'wallpaper') {
      if (['ghost', 'outline', 'secondary', 'popup'].includes(variant)) check(colors[variant].background, expected, theme + '：普通按钮悬停同色 ' + variant)
      if (['default', 'destructive'].includes(variant)) assert.notEqual(colors[variant].background, expected, theme + '：主操作与危险操作不变成普通高亮')
      if (variant === 'disabled') check(colors[variant], before, theme + '：禁用按钮不响应悬停')
      if (variant === 'link') check(colors[variant].background, 'rgba(0, 0, 0, 0)', theme + '：文字链接不铺色块')
    }
  }
  await page.locator('#hover-popup').focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await page.locator('#hover-popup:focus-visible').waitFor()
  const focus = await page.locator('#hover-popup').evaluate(node => {
    const css = getComputedStyle(node)
    return css.boxShadow !== 'none' || css.outlineStyle !== 'none' || css.borderColor !== 'rgba(0, 0, 0, 0)'
  })
  check(focus, true, theme + '：键盘焦点仍可见')
  const select = page.locator('#hover-select')
  colors.selectTrigger = await hover(select)
  if (phase === 'wallpaper') check(colors.selectTrigger.background, expected, theme + '：选择框悬停同色')
  await select.click()
  colors.selectItem = await hover(page.getByRole('option', { name: '第二个选项', exact: true }))
  if (phase === 'wallpaper') check(colors.selectItem.background, expected, theme + '：选择列表悬停同色')
  await page.keyboard.press('Escape')
  await page.locator('#hover-context').click({ button: 'right' })
  colors.context = await hover(page.getByRole('menuitem', { name: '普通菜单项', exact: true }))
  if (phase === 'wallpaper') check(colors.context.background, expected, theme + '：右键菜单悬停同色')
  const danger = await hover(page.getByRole('menuitem', { name: '危险菜单项', exact: true }))
  if (phase === 'wallpaper') assert.notEqual(danger.background, expected, theme + '：危险菜单项保留危险高亮')
  await page.keyboard.press('Escape')
  const dock = page.locator('.workspace-chat-dock-handle')
  colors.dock = await hover(dock)
  if (phase === 'wallpaper') check(colors.dock.background, expected, theme + '：对话抓手悬停同色')
  colors.header = await hover(page.locator('.workbench-tool-button').first())
  if (phase === 'wallpaper') check(colors.header.background, expected, theme + '：工作台图标悬停同色')
  const sidebar = page.locator('.app-sidebar[data-slot="sidebar-container"]')
  await sidebar.hover({ position: { x: 20, y: 450 } })
  await page.waitForFunction(() => document.querySelector('.app-sidebar[data-slot="sidebar-container"]').getBoundingClientRect().width >= 255)
  const account = page.locator('.sidebar-user-button')
  colors.account = await hover(account, '::before')
  if (phase === 'wallpaper') check(colors.account.background, expected, theme + '：侧栏账号入口悬停同色')
  await account.click()
  colors.menu = await hover(page.getByRole('menuitem', { name: '账号', exact: true }))
  if (phase === 'wallpaper') check(colors.menu.background, expected, theme + '：账号菜单悬停同色')
  const device = page.getByRole('menuitem', { name: '设备', exact: true })
  colors.parent = await hover(device)
  const child = page.locator('.sidebar-device-menu').getByRole('menuitemradio', { name: /这台电脑$/ })
  await child.waitFor()
  colors.child = await hover(child)
  colors.parentOpen = await style(device)
  colors.accountOpen = await style(account, '::before')
  colors.accountSurface = await style(account)
  if (phase === 'wallpaper') {
    check(colors.parent.background, expected, theme + '：子菜单父项悬停同色')
    check(colors.parentOpen.background, expected, theme + '：进入子菜单后父项不退回实白')
    check(colors.child.background, expected, theme + '：子菜单条目悬停同色')
    check(colors.accountOpen.background, expected, theme + '：展开后账号行仍共用高亮')
    check(colors.accountSurface.background, 'rgba(0, 0, 0, 0)', theme + '：账号按钮本体不重复叠色')
    await page.screenshot({ path: join(output, theme + '-menus.png') })
  }
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.mouse.move(1000, 30)
  if (phase === 'wallpaper') await page.screenshot({ path: join(output, theme + '-controls.png') })
  return colors
}
try {
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' })
    await context.addInitScript(() => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: null })))
    const page = await context.newPage(), errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && new URL(route.request().url()).origin !== new URL(base).origin ? route.abort() : route.continue())
    await page.goto(new URL('/test/session-controls-preview.html?background&devices&scene=design-session&theme=' + theme, base).href)
    await page.locator('.workspace-chat-dock-handle').waitFor()
    await mountFixture(page)
    report[theme] = {}
    for (const phase of ['plain', 'wallpaper', 'restored']) {
      await page.evaluate(async value => {
        const { usePrefs } = await import('/src/shared/prefs/store.ts')
        usePrefs.setState({ customBackground: value })
      }, phase === 'wallpaper' ? background : null)
      await page.waitForFunction(value => document.documentElement.hasAttribute('data-custom-background') === value, phase === 'wallpaper')
      report[theme][phase] = await capture(page, phase, theme)
      if (phase === 'restored') check(report[theme][phase], report[theme].plain, theme + '：移除壁纸恢复所有原主题悬停样式')
      if (phase === 'wallpaper') check(report[theme][phase].destructive.color, report[theme].plain.destructive.color, theme + '：危险文字颜色不变')
    }
    check(errors, [], theme + '：没有页面运行错误')
    await context.close()
    console.log('已核对 ' + theme + ' 的按钮、账号菜单及设备子菜单')
  }
  assert.deepEqual(failures, [], '悬浮效果存在差异')
  console.log('通过：四主题悬浮统一，主操作/危险/禁用/焦点保留，移除壁纸恢复。')
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2))
  await browser.close()
}
