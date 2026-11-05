/**
 * [INPUT]: 真实首页、会话页、输入框和隔离 ACP 夹具，以及生产样式。
 * [OUTPUT]: 验证统一命名为目标的可见入口、设置阶段不显示浮条、创建后的叠接窄背板和向上露出、耗时与图标按钮的统一行高及垂直对齐、暂停、普通聊天、单份正文的共享编辑框、取消及保存、清除、展开、暗色窄窗长文滚动、全部状态的一行耗时与 Token 用量、无验收记录时停止原因与下一步也可点击展开收起，默认收起且恢复按钮保留，窄栏控件可换行、所有目标都能展开查看下方全文且摘要始终单行，长正文可键盘滚动，无验收结果时不渲染空报告，磨砂灰目标按钮在常态、悬停、按下、焦点和禁用时保持平面、有结果后只展开一层，不完整计量保留紧凑提示及完整数值，不显示续跑次数、全部主题与强调色的灰度层次及正文对比、能力不足时禁用；截图写工作区缓存。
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
  const entry = page.getByRole('button', { name: '设为目标', exact: true })
  await entry.waitFor()
  assert.equal(await entry.isEnabled(), true)
  assert.equal(await visibleGoal().count(), 0)
  await page.locator('.new-session-entry').screenshot({ path: resolve(output, 'goal-topbar-home.png') })
  await entry.click()
  assert.equal(await visibleGoal().count(), 0, '选择 Goal 时不出现浮条')
  await page.locator('.composer-input').fill('完成登录流程重构，并确保现有测试全部通过')
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-topbar-setting.png') })
  await page.locator('.composer-input').press('Enter')
  await page.locator('[data-goal-status="active"]').waitFor()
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
  await page.getByRole('button', { name: '编辑目标', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-objective').count(), 0, '编辑时顶部不能再显示另一份正文')
  assert.equal(await page.locator('.composer-goal-usage').count(), 0)
  assert.equal(await page.locator('.composer-goal-editor').getAttribute('data-slot'), 'textarea')
  assert.equal(await page.locator('.composer-goal-editor').evaluate(element => getComputedStyle(element).outlineStyle), 'none')
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-editor-light.png') })
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '取消编辑后恢复紧凑状态')
  assert.equal(await page.locator('.composer-goal-objective').textContent(), '完成登录流程重构，并确保现有测试全部通过')
  await page.getByRole('button', { name: '编辑目标', exact: true }).click()
  await page.locator('.composer-goal-editor').fill('完成登录流程重构，并补充回归测试')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.composer-goal-objective')?.textContent === '完成登录流程重构，并补充回归测试')
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '保存编辑后不自动展开完整验收记录')
  await page.getByRole('button', { name: '展开输入框', exact: true }).click()
  await page.locator('[data-expanded] .composer-frame').waitFor()
  await attached()
  assert.equal(await page.getByRole('button', { name: '继续目标', exact: true }).isVisible(), true)
  await page.getByRole('button', { name: '收起输入框', exact: true }).click()
  await page.getByRole('button', { name: '清除目标', exact: true }).click()
  await visibleGoal().waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('button', { name: '设为目标', exact: true }).isEnabled(), true)

  await page.setViewportSize({ width: 360, height: 740 })
  await open('scene=session&goal=paused&background&theme=dark')
  await page.getByRole('button', { name: '继续目标', exact: true }).waitFor()
  await attached()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  for (const name of ['编辑目标', '继续目标', '清除目标']) assert.equal(await page.getByRole('button', { name, exact: true }).isVisible(), true)
  await page.screenshot({ path: resolve(output, 'goal-topbar-dark.png') })
  assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 1, '没有验收结果也能展开停止说明')
  assert.equal(await page.locator('.composer-goal-notice').count(), 0, '停止说明默认收起')
  assert.equal(await page.locator('.composer-goal-details').count(), 0)
  assert.equal(await page.locator('.composer-goal-elapsed').textContent(), '9m')
  assert.equal((await page.locator('.composer-goal-tokens').textContent()).trim(), '0 Token')
  await page.locator('.composer-goal-summary').click()
  assert.equal(await page.locator('.composer-goal-notice').isVisible(), true)
  assert.equal(await page.locator('.composer-goal-objective-full').textContent(), '完成登录流程重构，并确保现有测试全部通过')
  assert.equal(await page.locator('.composer-goal-report').count(), 0, '没有验收记录时不渲染空报告')
  await page.getByRole('button', { name: '收起目标详情', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-notice').count(), 0)
  assert.equal(await page.getByRole('button', { name: '继续目标', exact: true }).isVisible(), true)
  assert.equal(await visibleGoal().evaluate(element => element.textContent.split('完成登录流程重构，并确保现有测试全部通过').length - 1), 1, '单行目标正文不重复')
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
    await page.locator('.composer-goal-summary').click()
    assert.ok((await page.locator('.composer-goal-reason').textContent()).includes('模型服务未返回完整用量'))
    assert.ok((await page.locator('.composer-goal-next-step').textContent()).includes('避免重复提交'))
    assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '继续目标', exact: true }).isVisible(), true)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await attached()
    const notice = page.locator('.composer-goal-notice')
    assert.ok((await notice.boundingBox()).height > 30, '展开后可阅读完整停止说明')
    await page.locator('.composer-goal-summary').focus()
    await page.locator('.composer-goal-summary').press('Enter')
    assert.equal(await notice.count(), 0, '键盘 Enter 可以收起')
    await page.locator('.composer-goal-summary').press('Space')
    assert.equal(await notice.isVisible(), true, '键盘空格可以展开')
    await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-blocked-' + width + '.png') })
    await page.getByRole('button', { name: '继续目标', exact: true }).click()
    await page.locator('[data-goal-status="active"]').waitFor()
    assert.equal(await notice.count(), 0)
  }

  await page.setViewportSize({ width: 1133, height: 760 })
  await open('scene=session&goal=uncertain&background&theme=light')
  await visibleGoal().waitFor()
  assert.equal(await page.locator('.composer-goal-details').count(), 0, '有验收结果时仍默认收起')
  assert.equal((await visibleGoal().textContent()).includes('自动续跑'), false)
  assert.equal(await page.locator('.composer-goal-elapsed').textContent(), '35m')
  assert.equal(await page.locator('.composer-goal-tokens').getAttribute('title'), '目标 Token 用量: 已记录 219977 Token · 统计未完整')
  assert.ok((await visibleGoal().boundingBox()).height < 60, '收起后只有一行')
  await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-usage-compact.png') })
  await page.getByRole('button', { name: '展开目标详情', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-reason').count(), 0, '不重复堆放未确认警告')
  assert.equal(await page.locator('.composer-goal-report details, details.composer-goal-report').count(), 0, '验收记录只需展开一次')
  assert.equal(await page.locator('.composer-goal-evidence').first().isVisible(), true, '一次展开即可看到完整验收记录')
  await page.getByRole('button', { name: '收起目标详情', exact: true }).click()
  assert.equal(await page.locator('.composer-goal-details').count(), 0)
  assert.equal(await page.locator('.composer-goal-elapsed').textContent(), '35m')
  assert.equal(await page.locator('.composer-goal-tokens').isVisible(), true)

  await page.setViewportSize({ width: 360, height: 740 })
  for (const [state, expected] of [['budgeted', '12.5K / 50K'], ['budget-complete', '40K Token'], ['budget-uncertain', 'Token 用量待确认']]) {
    await open('scene=session&goal=' + state + '&background&theme=dark')
    await visibleGoal().waitFor()
    assert.equal((await page.locator('.composer-goal-tokens').textContent()).trim(), expected)
    assert.equal(await page.locator('.composer-goal-elapsed').textContent(), '2m')
    assert.equal(await page.locator('.composer-goal-details').count(), 0)
    assert.equal(await page.getByRole('button', { name: '展开目标详情', exact: true }).count(), 1)
    await page.locator('.composer-goal-summary').click()
    assert.equal(await page.locator('.composer-goal-summary').getAttribute('aria-expanded'), 'true')
    assert.equal(await page.locator('.composer-goal-objective-full').textContent(), '完成登录流程重构，并确保现有测试全部通过')
    assert.equal(await page.locator('.composer-goal-report').count(), 0, '展开全文不产生空报告')
    await page.locator('.composer-goal-summary').click()
    assert.equal(await page.locator('.composer-goal-summary').getAttribute('aria-expanded'), 'false')
    await attached()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    assert.equal((await visibleGoal().textContent()).includes('自动续跑'), false)
  }
  await page.setViewportSize({ width: 1133, height: 760 })

  for (const theme of ['light', 'dark', 'textured-gray']) {
    for (const width of [1133, 360]) {
      await page.setViewportSize({ width, height: 760 })
      await open('scene=session&goal=long-objective&background&theme=' + theme)
      await visibleGoal().waitFor()
      const header = page.locator('.composer-goal-row')
      const before = await header.boundingBox()
      const objective = await page.locator('.composer-goal-objective').getAttribute('title')
      await page.locator('.composer-goal-summary').click()
      assert.equal(await page.locator('.composer-goal-objective-full').textContent(), objective)
      const geometry = await visibleGoal().evaluate(goal => {
        const row = goal.querySelector('.composer-goal-row')
        const summary = goal.querySelector('.composer-goal-objective')
        const full = goal.querySelector('.composer-goal-objective-full')
        const style = getComputedStyle(summary)
        return { headerHeight: row.getBoundingClientRect().height, lineHeight: parseFloat(style.lineHeight), summaryHeight: summary.getBoundingClientRect().height, whiteSpace: style.whiteSpace, below: full.getBoundingClientRect().top >= row.getBoundingClientRect().bottom }
      })
      assert.equal(geometry.whiteSpace, 'nowrap', '展开后摘要仍保持单行')
      assert.ok(geometry.summaryHeight <= geometry.lineHeight + 1, '长目标不能撑高摘要')
      assert.ok(Math.abs(geometry.headerHeight - before.height) <= 1, '展开只增加下方正文，不改变头部高度')
      assert.equal(geometry.below, true, '完整正文放在头部下方')
      const details = page.locator('.composer-goal-details')
      assert.equal(await details.getAttribute('tabindex'), '0')
      await details.focus()
      await details.press('End')
      await page.waitForFunction(() => document.querySelector('.composer-goal-details').scrollTop > 0)
      assert.equal(await page.locator('.composer-input').isVisible(), true)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      await page.locator('.composer-stack').screenshot({ path: resolve(output, 'goal-detail-' + theme + '-' + width + '.png') })
    }
  }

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
  await page.getByRole('button', { name: '设为目标', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '设为目标', exact: true }).isDisabled(), true)
  assert.equal(await visibleGoal().count(), 0)
  assert.deepEqual(errors, [])
  console.log('Goal 仅启动后出现；叠接背板、向上露出、减少动画偏好和编辑控制通过；暗色窄窗无横向溢出。')
  console.log('截图：' + output + '/goal-topbar-{home,setting,paused,dark}.png')
} finally {
  await browser.close()
}
