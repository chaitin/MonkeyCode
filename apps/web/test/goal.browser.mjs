/**
 * [INPUT]: 真实首页、会话页、输入框和隔离 ACP 夹具，以及生产样式。
 * [OUTPUT]: 验证加号菜单目标入口、正文开头的蓝色选中标识与退出、设置阶段无浮条、发送后气泡上方的目标标签与普通消息隔离、创建后的叠接窄背板、统计与按钮对齐、暂停及恢复、普通聊天、共享编辑框的取消及保存、清除、展开输入框、暗色窄窗和减少动画偏好；常驻条只展示状态和一项用量，不展开正文或验收详情，停止原因保留在状态提示；长目标保持紧凑，不完整计量不冒充完整比例，磨砂按钮各交互态保持平面，全部主题和强调色的小字对比达标；能力不足时禁用，截图写工作区缓存。
 * [POS]: WEB_PREVIEW_URL=http://localhost:5180 node apps/web/test/goal.browser.mjs；不连接真实账号或模型，不代替 Win7 真机验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const base = process.env.WEB_PREVIEW_URL
if (!base) throw new Error('请指定已启动前端的 WEB_PREVIEW_URL')
const output = resolve('.cache')
mkdirSync(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1133, height: 760 }, deviceScaleFactor: 2 })
page.setDefaultTimeout(15000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(base) ? route.abort() : route.continue())
const open = query => page.goto(new URL('test/session-controls-preview.html?' + query, base).href)
const visibleGoal = () => page.locator('.composer-goal')
const attached = async () => {
  await visibleGoal().evaluate(element => element.getAnimations().forEach(animation => animation.finish()))
  const result = await page.locator('.composer-stack').evaluate(stack => {
    const goal = stack.querySelector('.composer-goal')
    const frame = stack.querySelector('.composer-frame')
    const a = goal.getBoundingClientRect(), b = frame.getBoundingClientRect()
    const time = goal.querySelector('.composer-goal-time'), actions = goal.querySelector('.composer-goal-actions')
    const timeRect = time?.getBoundingClientRect(), actionsRect = actions.getBoundingClientRect()
    return { timeHeight: timeRect?.height ?? null, timeLineHeight: time ? getComputedStyle(time).lineHeight : null, timeOffset: timeRect ? timeRect.top - actionsRect.top : null, actionsHeight: actionsRect.height, separate: !frame.contains(goal), gap: b.top - a.bottom, inset: b.width - a.width, center: Math.abs(a.x + a.width / 2 - b.x - b.width / 2), expanded: goal.querySelector('.composer-goal-summary').getAttribute('aria-expanded') === 'true', narrow: innerWidth < 480, rowHeight: goal.querySelector('.composer-goal-row').getBoundingClientRect().height, covered: frame.contains(document.elementFromPoint(a.x + a.width / 2, a.bottom - 2)), shadow: getComputedStyle(goal).boxShadow, bottomBorder: getComputedStyle(goal).borderBottomWidth, bottomRadius: getComputedStyle(goal).borderBottomLeftRadius }
  })
  assert.equal(result.separate, true, '浮条必须与输入框分开')
  assert.ok(result.gap >= -9 && result.gap <= -7, '背板压在输入框后方，不留悬浮间隙')
  assert.equal(result.covered, true, '输入框必须遮住背板底边')
  assert.equal(result.shadow, 'none', '不使用悬浮卡片投影')
  assert.equal(result.bottomBorder, '0px')
  assert.equal(result.bottomRadius, '0px')
  assert.ok(result.inset >= 30, '浮条必须明显窄于输入框')
  assert.ok(result.center <= 1, '浮条居中')
  if (!result.expanded) assert.ok(result.rowHeight <= (result.narrow ? 66 : 40), '收起时宽窗保持单行，窄窗最多两行且保留全部控件')
  if (result.timeHeight !== null) {
    assert.equal(result.timeHeight, result.actionsHeight, '统计和图标按钮使用相同高度')
    assert.equal(result.timeLineHeight, '24px', '统计不继承导致视觉偏上的文字行高')
    assert.ok(Math.abs(result.timeOffset) <= 0.5, '统计和图标按钮在同一水平行内垂直对齐')
  }
}
try {
  await open('scene=home&goal&background&theme=light')
  assert.equal(await page.getByRole('button', { name: '设为目标', exact: true }).count(), 0, '未选中时目标不占一级入口')
  await page.getByRole('button', { name: '更多操作', exact: true }).click()
  const entry = page.getByRole('menuitem', { name: '目标', exact: true })
  await entry.waitFor()
  assert.equal(await entry.isEnabled(), true)
  assert.equal(await visibleGoal().count(), 0)
  await page.locator('.new-session-entry').screenshot({ path: resolve(output, 'goal-topbar-home.png') })
  await entry.click()
  const prefix = page.locator('.composer-goal-prefix')
  await prefix.waitFor()
  await page.getByRole('menu').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.composer-input').evaluate(element => document.activeElement === element), true, '选择目标后可直接输入')
  assert.equal((await prefix.textContent()).trim(), '目标')
  assert.equal(await page.locator('.composer-input').getAttribute('placeholder'), '输入目标，持续至目标完成')
  assert.equal(await page.locator('.composer-tools .composer-goal-prefix').count(), 0)
  const aligned = await prefix.evaluate(element => {
    const input = element.parentElement.querySelector('textarea')
    const a = element.getBoundingClientRect(), b = input.getBoundingClientRect()
    const swatch = document.createElement('span')
    swatch.style.color = 'var(--color-blue-500)'
    document.body.append(swatch)
    const blue = getComputedStyle(swatch).color
    swatch.remove()
    return { top: Math.abs(a.top - b.top - parseFloat(getComputedStyle(input).paddingTop)), gap: b.left + parseFloat(getComputedStyle(input).paddingLeft) - a.right, color: getComputedStyle(element).color, blue }
  })
  assert.ok(aligned.top <= 1, '目标标识和输入框首行对齐')
  assert.ok(aligned.gap >= 6 && aligned.gap <= 10, '提示紧跟目标标识')
  assert.equal(aligned.color, aligned.blue, '选中标识使用蓝色')
  await page.locator('.composer-input').fill('切换模式时保留这段草稿')
  await page.getByRole('button', { name: '退出目标模式', exact: true }).click()
  assert.equal(await prefix.count(), 0)
  assert.equal(await page.locator('.composer-input').inputValue(), '切换模式时保留这段草稿')
  await page.getByRole('button', { name: '更多操作', exact: true }).click()
  await entry.click()
  await page.getByRole('button', { name: '展开输入框', exact: true }).click()
  assert.equal(await prefix.isVisible(), true)
  await page.getByRole('button', { name: '收起输入框', exact: true }).click()
  assert.equal(await visibleGoal().count(), 0, '选择 Goal 时不出现浮条')
  await page.locator('.composer-input').fill('完成登录流程重构，并确保现有测试全部通过')
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-topbar-setting.png') })
  await page.locator('.composer-input').press('Enter')
  await page.locator('[data-goal-status="active"]').waitFor()
  const goalMessage = page.locator('[data-message-id^="u-goal-"]')
  const goalLabel = goalMessage.locator('.user-message-goal')
  await goalLabel.waitFor()
  assert.equal((await goalLabel.textContent()).trim(), '目标')
  assert.equal(await goalLabel.locator('svg').count(), 1)
  const labelPosition = await goalMessage.evaluate(element => {
    const label = element.querySelector('.user-message-goal').getBoundingClientRect()
    const bubble = element.querySelector('.user-message-bubble').getBoundingClientRect()
    return { above: label.bottom <= bubble.top, right: Math.abs(label.right - bubble.right) }
  })
  assert.equal(labelPosition.above, true, '标签位于气泡上方而不是气泡内')
  assert.ok(labelPosition.right <= 1, '标签与气泡右侧对齐')
  await goalMessage.screenshot({ path: resolve(output, 'goal-message-label-light.png') })
  const motion = await visibleGoal().evaluate(element => {
    const animation = element.getAnimations()[0]
    animation.pause()
    animation.currentTime = 0
    const initial = { transform: getComputedStyle(element).transform, opacity: Number(getComputedStyle(element).opacity) }
    animation.currentTime = 130
    const middle = { transform: getComputedStyle(element).transform, opacity: Number(getComputedStyle(element).opacity) }
    animation.finish()
    return { initial, middle, duration: animation.effect.getTiming().duration }
  })
  assert.ok(motion.initial.transform.endsWith(', 18)'))
  assert.equal(motion.initial.opacity, 0)
  assert.ok(motion.middle.opacity > 0 && motion.middle.opacity < 1)
  assert.ok(motion.duration >= 400)
  await attached()
  await page.getByRole('button', { name: '暂停目标', exact: true }).click()
  await page.locator('[data-goal-status="paused"]').waitFor()
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-topbar-paused.png') })
  await page.locator('.composer-input').fill('先解释执行计划，不要继续目标')
  await page.locator('.composer-input').press('Enter')
  await page.waitForFunction(() => document.documentElement.dataset.goalChat === '先解释执行计划，不要继续目标')
  assert.equal(await page.locator('[data-goal-status="paused"]').count(), 1)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.goalAction), 'pause')
  assert.equal(await page.locator('.user-message-goal').count(), 1, '普通补充消息不添加目标标签')
  assert.equal(await page.locator('.chat-message[data-role="user"]').last().locator('.user-message-goal').count(), 0)
  await page.getByRole('button', { name: '编辑目标', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-objective').count(), 0, '编辑时顶部不能再显示另一份正文')
  assert.equal(await page.locator('.composer-goal-usage').count(), 0)
  assert.equal(await page.locator('.composer-goal-editor').getAttribute('data-slot'), 'textarea')
  assert.equal(await page.locator('.composer-goal-editor').evaluate(element => getComputedStyle(element).outlineStyle), 'none')
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-editor-light.png') })
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '取消编辑后恢复紧凑状态')
  assert.equal(await page.locator('.composer-goal').getAttribute('title'), '完成登录流程重构，并确保现有测试全部通过')
  await page.getByRole('button', { name: '编辑目标', exact: true }).click()
  await page.locator('.composer-goal-editor').fill('完成登录流程重构，并补充回归测试')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.composer-goal')?.getAttribute('title') === '完成登录流程重构，并补充回归测试')
  await page.locator('.composer-goal-editor').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '保存编辑后不自动展开完整验收记录')
  await page.getByRole('button', { name: '展开输入框', exact: true }).click()
  await page.locator('[data-expanded] .composer-frame').waitFor()
  await attached()
  assert.equal(await page.getByRole('button', { name: '继续目标', exact: true }).isVisible(), true)
  await page.getByRole('button', { name: '收起输入框', exact: true }).click()
  await page.getByRole('button', { name: '清除目标', exact: true }).click()
  await visibleGoal().waitFor({ state: 'detached' })
  assert.equal(await goalLabel.count(), 1, '清除目标不会移除历史目标消息的标签')
  await page.getByRole('button', { name: '更多操作', exact: true }).click()
  assert.equal(await page.getByRole('menuitem', { name: '目标', exact: true }).isEnabled(), true)
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 360, height: 740 })
  await open('scene=session&goal=paused&background&theme=dark')
  await page.getByRole('button', { name: '继续目标', exact: true }).waitFor()
  await attached()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  for (const name of ['编辑目标', '继续目标', '清除目标']) assert.equal(await page.getByRole('button', { name, exact: true }).isVisible(), true)
  await page.screenshot({ path: resolve(output, 'goal-topbar-dark.png') })
  assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 0, '点击卡片不展开全文')
  assert.equal(await page.locator('.composer-goal-notice').count(), 0)
  assert.equal(await page.locator('.composer-goal-details').count(), 0)
  assert.equal(await page.locator('.composer-goal-elapsed').count(), 0, '暂停时不显示用时')
  assert.equal(await page.locator('.composer-goal-tokens').count(), 0, '暂停时不显示用量')
  assert.equal(await page.getByRole('button', { name: '继续目标', exact: true }).isVisible(), true)
  assert.equal(await visibleGoal().evaluate(element => element.textContent.includes('完成登录流程重构')), false, '常驻条不放目标正文')
    await page.getByRole('button', { name: '编辑目标', exact: true }).click()
  await page.locator('.composer-goal-editor').fill('这是一段用于验证窄窗编辑滚动的较长目标。'.repeat(80))
  await page.locator('.composer-goal-editor').evaluate(element => { element.scrollTop = element.scrollHeight })
  assert.equal(await page.locator('.composer-goal-editor').evaluate(element => element.scrollTop > 0), true)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.screenshot({ path: resolve(output, 'goal-editor-dark-narrow.png') })

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open('scene=session&goal=paused&background&theme=light')
  await visibleGoal().waitFor()
  assert.equal(await visibleGoal().evaluate(element => getComputedStyle(element).animationName), 'none')
  await attached()

  for (const width of [1133, 360]) {
    await page.setViewportSize({ width, height: 760 })
    await open('scene=session&goal=blocked&background&theme=light')
    await visibleGoal().waitFor()
    assert.equal(await page.locator('.composer-goal-state').textContent(), '目标受阻')
    assert.equal(await page.locator('.composer-goal-notice').count(), 0)
    assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 0)
    assert.ok((await page.locator('.composer-goal-state').getAttribute('title')).includes('模型服务未返回完整用量'))
    assert.equal(await page.getByRole('button', { name: '继续目标', exact: true }).isVisible(), true)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await attached()
        await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-blocked-' + width + '.png') })
    await page.getByRole('button', { name: '继续目标', exact: true }).click()
    await page.locator('[data-goal-status="active"]').waitFor()
    assert.equal(await page.locator('.composer-goal-notice').count(), 0)
  }

  await page.setViewportSize({ width: 1133, height: 760 })
  await open('scene=session&goal=uncertain&background&theme=light')
  await visibleGoal().waitFor()
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '有验收结果时仍默认收起')
  assert.equal((await visibleGoal().textContent()).includes('自动续跑'), false)
  assert.equal(await page.locator('.composer-goal-elapsed').count(), 0)
  assert.match((await page.locator('.composer-goal-tokens').textContent()).trim(), /^[\d.]+[万亿]? Token$/)
  assert.ok((await visibleGoal().boundingBox()).height < 60, '收起后只有一行')
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-usage-compact.png') })
  assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 0)
  assert.equal(await page.locator('.composer-goal-evidence').count(), 0, '验收记录不铺在卡片里')
  assert.match((await page.locator('.composer-goal-tokens').textContent()).trim(), /^[\d.]+[万亿]? Token$/)

  await page.setViewportSize({ width: 360, height: 740 })
  for (const [state, expected] of [['budgeted', '1.3万 / 5万'], ['budget-complete', '4万 / 5万'], ['budget-uncertain', '1.3万 / 5万']]) {
    await open('scene=session&goal=' + state + '&background&theme=dark')
    await visibleGoal().waitFor()
    assert.equal((await page.locator('.composer-goal-tokens').textContent()).trim(), expected)
    assert.equal(await page.locator('.composer-goal-elapsed').count(), state === 'budget-complete' || state === 'budgeted' ? 0 : 0)
    assert.equal(await page.locator('.composer-goal-details').count(), 0)
    assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 0)
    assert.equal(await page.locator('.composer-goal-objective').count(), 0)
    assert.ok((await visibleGoal().boundingBox()).height < 80, '长目标也不展开成详情')
        await attached()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    assert.equal((await visibleGoal().textContent()).includes('自动续跑'), false)
  }
  await page.setViewportSize({ width: 1133, height: 760 })

  await page.setViewportSize({ width: 1133, height: 760 })
  await open('scene=session&goal=long-objective&background&theme=dark')
  await visibleGoal().waitFor()
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '长目标也不展开详情')
  assert.ok((await visibleGoal().boundingBox()).height < 80)
  assert.equal(await page.locator('.composer-input').isVisible(), true)
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-detail-dark-1133.png') })

    await page.setViewportSize({ width: 1133, height: 760 })
  await open('scene=session&goal=paused&background&theme=textured-gray')
  await visibleGoal().waitFor()
  const flatButtons = async () => {
    const styles = await page.locator('.composer-goal [data-slot="button"]').evaluateAll(buttons => buttons.map(button => {
      const style = getComputedStyle(button)
      return { name: button.getAttribute('aria-label') || button.textContent, shadow: style.boxShadow, translate: style.translate }
    }))
    for (const style of styles) {
      assert.equal(style.shadow, 'none', style.name + ' 不使用浮雕阴影')
      assert.equal(style.translate, 'none', style.name + ' 不用按压位移模拟凸起')
    }
  }
  await flatButtons()
  const resume = page.getByRole('button', { name: '继续目标', exact: true })
  await resume.hover()
  await flatButtons()
  await page.keyboard.press('Tab')
  await resume.focus()
  assert.equal(await resume.evaluate(button => getComputedStyle(button).outlineStyle), 'solid')
  await flatButtons()
  await resume.hover()
  await page.mouse.down()
  await flatButtons()
  await page.mouse.move(0, 0)
  await page.mouse.up()
  await page.getByRole('button', { name: '编辑目标', exact: true }).click()
  await flatButtons()
  assert.equal(await page.getByRole('button', { name: '编辑目标', exact: true }).isDisabled(), true)
  await page.getByRole('button', { name: '保存', exact: true }).hover()
  await flatButtons()
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-flat-textured-gray-editor.png') })
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-flat-textured-gray.png') })

  const accents = [...readFileSync(new URL('../src/shared/prefs/store.ts', import.meta.url), 'utf8').match(/export const ACCENTS = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map(match => match[1]).concat('custom')
  const themeCases = [['light', 'light'], ['dark', 'dark'], ['century-blue', 'light'], ['textured-gray', 'dark'], ['system', 'light'], ['system', 'dark']]
  const themeResults = []
  for (const [theme, colorScheme] of themeCases) {
    for (const accent of accents) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await open('scene=session&goal=paused&background&theme=' + theme + '&accent=' + accent)
      await visibleGoal().waitFor()
      await attached()
      const colors = await visibleGoal().evaluate(goal => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const ctx = canvas.getContext('2d')
        const rgb = color => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data] }
        const luminance = color => color.slice(0, 3).map(value => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0)
        const background = rgb(getComputedStyle(goal).backgroundColor)
        const surface = rgb(getComputedStyle(goal.nextElementSibling.querySelector('.composer-surface')).backgroundColor)
        const b = luminance(background)
        const contrast = ['.composer-goal-state', '.composer-goal-objective', '.composer-goal-time'].filter(selector => goal.querySelector(selector)).map(selector => {
          const text = rgb(getComputedStyle(goal.querySelector(selector)).color)
          const f = luminance(text.map((value, i) => i < 3 ? value * text[3] / 255 + background[i] * (1 - text[3] / 255) : value))
          return (Math.max(f, b) + 0.05) / (Math.min(f, b) + 0.05)
        })
        return { background, surface, minContrast: Math.min(...contrast), difference: surface.slice(0, 3).reduce((sum, value, i) => sum + Math.abs(value - background[i]), 0) / 3 }
      })
      assert.ok(colors.minContrast >= 4.5, theme + '/' + accent + ' 小字对比不足：' + colors.minContrast)
      assert.ok(colors.difference >= 3, theme + '/' + accent + ' 背板应与输入框分层')
      themeResults.push({ theme, colorScheme, accent, ...colors })
      if (accent === 'ink' && theme !== 'system') await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-theme-' + theme + '.png') })
    }
  }
  writeFileSync(resolve(output, 'goal-theme-colors.json'), JSON.stringify(themeResults, null, 2))
  console.log(themeResults.length + ' 个主题与强调色组合：背板层次、小字对比和无悬浮投影均通过。')

  await open('scene=home&goal=unsupported&background&theme=light')
  await page.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '目标', exact: true }).waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '目标', exact: true }).isDisabled(), true)
  assert.equal(await visibleGoal().count(), 0)
  assert.deepEqual(errors, [])
  console.log('Goal 仅启动后出现；叠接背板、向上露出、减少动画偏好和编辑控制通过；暗色窄窗无横向溢出。')
  console.log('截图：' + output + '/goal-topbar-{home,setting,paused,dark}.png')
} finally {
  await browser.close()
}
