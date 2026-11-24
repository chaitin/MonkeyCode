/**
 * [INPUT]: 真实侧栏、会话与项目 store，以及隔离预览的四种主题。
 * [OUTPUT]: 验证执行中的蓝色圆点与四类纯文字提醒、继承色半透明底层、后台命令与主状态并存时的单一行尾提示、实心脉冲蓝点与后台静态空心圆的形状及占宽、折叠组的状态说明与提醒计数、原位菜单切换、键盘和触屏入口，以及窄栏和英文布局；长项目名在右键菜单打开后让位，窄屏两个操作按钮不重叠。
 * [POS]: node apps/web/test/sidebar-reminders.browser.mjs；只改隔离预览数据，截图写临时目录。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-sidebar-reminders-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const width of [1440, 390]) {
      const name = theme + '/' + width
      const context = await browser.newContext({ viewport: { width, height: 980 }, reducedMotion: 'reduce', hasTouch: width < 768 })
      const page = await context.newPage()
      page.setDefaultTimeout(8000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(server.resolvedUrls.local[0] + 'test/session-controls-preview.html?background&scene=home&sidebar&theme=' + theme)
      if (width < 768) {
        await page.locator('.new-session-sidebar-toggle').click()
        await page.waitForFunction(() => document.querySelector('[data-mobile="true"]').getBoundingClientRect().x === 0)
      }
      await page.locator('.sidebar-content').waitFor()
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        const { useProjects } = await import('/src/features/projects/store.ts')
        const base = useSessions.getState().views['preview-session']
        const ids = ['approval', 'question', 'done', 'error', 'running', 'stopped', 'read', 'cmd', 'agent', 'mixed', 'group-a', 'group-b', 'group-c']
        const pending = id => id === 'approval' || id === 'question' || id.startsWith('group-')
        useSessions.setState({
          sessions: ids.map(id => ({ id, title: ({ approval: '安装数据分析所需依赖', question: '整理本周项目进展', done: '对比大文档的内存表现', error: '同步远程项目文件', running: '优化大文档读取性能', stopped: '生成产品演示文稿', read: '讨论学士帽头像设计' })[id] ?? id,
            cwd: '/workspace', updatedAt: new Date().toISOString(), status: pending(id) || id === 'running' ? 'running' : id === 'stopped' ? 'interrupted' : 'idle',
            projectId: id.startsWith('group-') ? 'project' : undefined,
            processesRunning: ['cmd', 'mixed', 'running', 'done', 'error', 'approval', 'question'].includes(id), agentsRunning: id === 'agent' || id === 'mixed',
          })),
          views: Object.fromEntries(ids.map(id => [id, { ...base, id, toolCalls: {}, ask: id === 'approval' || ['group-a', 'group-b'].includes(id) ? { id: 'ask-' + id } : null, question: ['question', 'group-c'].includes(id) ? { requestId: id } : null }])),
          attention: { done: { kind: 'success' }, error: { kind: 'error' }, stopped: { kind: 'interrupted' } },
        })
        useProjects.setState({ loaded: true, projects: [{ id: 'project', name: '需要你处理的项目，长标题在菜单展开时也不能压住排序和更多操作', cwd: '/workspace', createdAt: '', expanded: false }],
          setExpanded: async (id, expanded) => useProjects.setState(state => ({ projects: state.projects.map(project => project.id === id ? { ...project, expanded } : project) })),
        })
      })
      const row = id => page.locator(`[data-context-session="${id}"]`)
      const badge = id => row(id).locator('.sidebar-status')
      const main = id => row(id).locator('[data-sidebar="menu-button"]')
      const action = id => row(id).locator('[data-sidebar="menu-action"]')
      const group = page.locator('[data-context-project="project"]')
      await badge('approval').waitFor()
      await page.mouse.move(width - 1, 979)
      for (const [id, text] of [['approval', '待确认'], ['question', '待回复'], ['done', '已完成'], ['error', '出错']]) {
        assert.equal(await badge(id).innerText(), text, name + '：提醒文案')
        assert.equal(await badge(id).locator('svg').count(), 0, name + '：提醒只有文字')
        assert.equal(await badge(id).evaluate(el => el.scrollWidth > el.clientWidth), false, name + '：提醒不裁切')
        assert.ok((await main(id).getAttribute('aria-label')).includes(text), name + '：主按钮包含提醒名称')
        const background = await badge(id).evaluate(el => {
          const text = getComputedStyle(el), layer = getComputedStyle(el, '::before')
          return { color: text.color, background: layer.backgroundColor, opacity: layer.opacity, zIndex: layer.zIndex, isolation: text.isolation }
        })
        assert.equal(background.background, background.color, name + '：提醒底色跟随文字颜色')
        assert.equal(background.opacity, '0.09', name + '：提醒底色保留透明度')
        assert.equal(background.zIndex, '-1', name + '：底色不盖住文字')
        assert.equal(background.isolation, 'isolate', name + '：底色不落到侧栏后面')
      }
      assert.equal(await main('done').getAttribute('title'), '本轮已完成，后台命令仍在运行')
      assert.match(await main('done').getAttribute('aria-label'), /本轮已完成，后台命令仍在运行/)
      for (const [id, label] of [['running', '执行中'], ['cmd', '后台命令运行中'], ['agent', '后台任务运行中'], ['mixed', '后台命令和任务运行中']]) {
        const marker = badge(id)
        assert.equal(await marker.textContent(), '')
        const foreground = id === 'running'
        const dot = foreground ? marker.locator('[role="img"] .rounded-full').last() : marker.locator('.running-node')
        assert.equal(await dot.count(), 1)
        assert.equal((await dot.boundingBox()).width, 8)
        assert.equal(await marker.locator('[class~="motion-safe:animate-ping"]').count(), foreground ? 1 : 0)
        const style = await dot.evaluate(el => {
          const css = getComputedStyle(el)
          return { fill: css.backgroundColor, stroke: css.borderTopColor, border: css.borderTopStyle, animation: css.animationName }
        })
        const blue = 'oklch(0.623 0.214 259.815)'
        if (foreground) assert.equal(style.fill, blue)
        else assert.deepEqual(style, { fill: 'rgba(0, 0, 0, 0)', stroke: blue, border: 'solid', animation: 'none' })
        assert.equal((await marker.boundingBox()).width, 20)
        assert.equal(await marker.evaluate(el => getComputedStyle(el, '::before').content), 'none')
        assert.equal(await main(id).getAttribute('title'), label)
        assert.ok((await main(id).getAttribute('aria-label')).includes(label))
      }
      await main('running').hover({ position: { x: 40, y: 12 } })
      assert.equal(await badge('running').isVisible(), false, name + '：悬停隐藏圆点')
      assert.equal(await action('running').evaluate(el => getComputedStyle(el).opacity), '1')
      await page.mouse.move(width - 1, 979)
      assert.equal(await badge('running').isVisible(), true, name + '：移出恢复圆点')
      for (const id of ['stopped', 'read']) assert.equal(await badge(id).count(), 0, name + '：中断和已读不提醒')
      assert.equal(await group.locator('.sidebar-status').textContent(), '待确认2', name + '：汇总仅计同类请求')
      assert.match(await group.getAttribute('aria-label'), /2 个待确认.*1 个待回复/, name + '：完整计数可访问')
      await page.screenshot({ path: join(output, `${theme}-${width}.png`) })
      const titleBox = await row('approval').locator('.sidebar-title').boundingBox()
      const badgeBox = await badge('approval').boundingBox()
      await main('approval').hover({ position: { x: 40, y: 12 } })
      assert.equal(await badge('approval').isVisible(), false, name + '：悬停隐藏提醒')
      assert.equal(await action('approval').evaluate(el => getComputedStyle(el).opacity), '1', name + '：原位显示菜单')
      assert.equal((await row('approval').locator('.sidebar-title').boundingBox()).width, titleBox.width, name + '：切换不挤压标题')
      const actionBox = await action('approval').boundingBox()
      assert.ok(Math.abs(actionBox.x + actionBox.width - badgeBox.x - badgeBox.width) <= 5, name + '：菜单与提醒同在行尾')
      await page.mouse.move(width - 1, 979)
      assert.equal(await badge('approval').isVisible(), true, name + '：移出恢复提醒')
      await main('approval').hover()
      await action('approval').click()
      await page.getByRole('menu').waitFor()
      await page.mouse.move(width - 1, 979)
      assert.equal(await badge('approval').isVisible(), false, name + '：菜单展开期间保持隐藏')
      await page.keyboard.press('Escape')
      await action('approval').evaluate(el => el.blur())
      assert.equal(await badge('approval').isVisible(), true, name + '：菜单关闭后恢复')
      await page.keyboard.press('Tab')
      await main('question').focus()
      assert.equal(await badge('question').isVisible(), false, name + '：键盘聚焦显示操作')
      await page.keyboard.press('Tab')
      assert.equal(await action('question').evaluate(el => el === document.activeElement), true, name + '：Tab 可到达菜单')
      await action('question').evaluate(el => el.blur())
      if (width < 768) {
        await main('approval').dispatchEvent('contextmenu', { pointerType: 'touch', clientX: 100, clientY: 250, bubbles: true })
        await page.getByRole('menu').waitFor()
        assert.equal(await badge('approval').isVisible(), false, name + '：触屏长按菜单隐藏提醒')
        await page.keyboard.press('Escape')
        await page.evaluate(() => document.activeElement?.blur())
        await page.mouse.move(width - 1, 979)
        assert.equal(await badge('approval').isVisible(), true, name + '：退出触屏菜单恢复提醒')
      }
      const groupTitle = await group.locator('.sidebar-title').boundingBox()
      await group.hover({ position: { x: 40, y: 12 } })
      assert.equal(await group.locator('.sidebar-status').isVisible(), false, name + '：项目提醒也给操作让位')
      assert.equal((await group.locator('.sidebar-title').boundingBox()).width, groupTitle.width, name + '：项目标题宽度不变')
      await page.mouse.move(width - 1, 979)
      assert.equal(await group.locator('.sidebar-status').isVisible(), true)
      await group.click()
      await row('group-a').waitFor()
      assert.equal(await group.locator('.sidebar-status').count(), 0, name + '：展开后组标题不重复提醒')
      assert.equal(await badge('group-a').innerText(), '待确认')
      await group.click()
      await page.mouse.move(width - 1, 979)
      assert.equal(await group.locator('.sidebar-status').textContent(), '待确认2')
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        useSessions.setState(state => ({
          sessions: state.sessions.map(session => session.id.startsWith('group-') ? { ...session, status: 'idle', agentsRunning: session.id !== 'group-c' } : session),
          views: Object.fromEntries(Object.entries(state.views).map(([id, view]) => [id, id.startsWith('group-') ? { ...view, ask: null, question: null } : view])),
        }))
      })
      await group.evaluate(el => el.blur())
      await group.locator('.sidebar-status .running-node').waitFor()
      assert.equal(await group.locator('.sidebar-status').textContent(), '', name + '：折叠项目只显示一个运行圆点，数量在说明中')
      assert.match(await group.getAttribute('aria-label'), /2 个后台任务运行中/, name + '：运行数量保留在完整说明')
      const projectRow = group.locator('..')
      const projectSort = projectRow.locator('.sidebar-project-sort')
      const projectMore = projectRow.locator('.sidebar-project-action')
      await group.hover({ position: { x: 40, y: 12 } })
      const sortBounds = await projectSort.boundingBox(), moreBounds = await projectMore.boundingBox()
      assert.ok(sortBounds.x + sortBounds.width <= moreBounds.x, name + '：排序和更多操作不重叠')
      await group.click({ button: 'right' })
      await page.getByRole('menu').waitFor()
      await page.mouse.move(width - 1, 979)
      await page.waitForFunction(() => {
        const project = document.querySelector('[data-context-project="project"]')
        const title = project.querySelector('.sidebar-title')
        const sort = project.parentElement.querySelector('.sidebar-project-sort')
        const clear = Number.parseFloat(getComputedStyle(title).getPropertyValue('--sidebar-title-clear'))
        return title.getBoundingClientRect().right - clear <= sort.getBoundingClientRect().left + 1
      })
      await page.keyboard.press('Escape')
      await group.evaluate(el => el.blur())
      if (width >= 768) {
        await page.locator('.app-sidebar').evaluate(el => { el.style.width = '232px' })
        await page.evaluate(async () => { const { setLocale } = await import('/src/shared/i18n/index.ts'); setLocale('en-US') })
        await page.mouse.move(width - 1, 979)
        for (const id of ['approval', 'question', 'done', 'error', 'cmd', 'agent', 'mixed']) {
          const title = await row(id).locator('.sidebar-title').boundingBox(), marker = await badge(id).boundingBox()
          assert.ok(title.width > 30 && title.x + title.width <= marker.x, name + '：窄栏英文不重叠')
          assert.equal(await badge(id).evaluate(el => el.scrollWidth > el.clientWidth), false)
        }
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, name + '：无横向溢出')
      assert.deepEqual(errors, [], name + '：无页面错误')
      console.log('通过 ' + name)
      await context.close()
    }
  }
  console.log('截图：' + output)
} finally {
  await browser?.close()
  await server.close()
}
