/**
 * [INPUT]: 真实侧栏、四种主题、宽窄窗口与隔离项目及归档会话。
 * [OUTPUT]: 验证项目和归档文件夹收起后高度归零，不露出首行底色；单行归档在宽窄屏均保留 32px 行高与 2px 底部留白，覆盖开合动画与减少动态效果。
 * [POS]: node apps/web/test/sidebar-collapse.browser.mjs；不连接真实账号。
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
const output = mkdtempSync(join(tmpdir(), 'sidebar-collapse-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const theme of ['light', 'dark', 'century-blue', 'textured-gray']) {
    for (const width of [1440, 390]) {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const name = theme + '/' + width + '/' + reducedMotion
        const context = await browser.newContext({ viewport: { width, height: 902 }, reducedMotion })
        const page = await context.newPage()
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
          const now = new Date().toISOString()
          useSessions.setState({ sessions: [
            { id: 'collapse-first', title: '收起后不应露出的首条会话', cwd: '/workspace', projectId: 'collapse-project', status: 'idle', updatedAt: now },
            { id: 'collapse-archived', title: '收起后不应露出的归档会话', cwd: '/workspace', projectId: 'collapse-project', status: 'idle', updatedAt: now, archivedAt: now },
          ] })
          useProjects.setState({ loaded: true, projects: [{ id: 'collapse-project', name: 'desktop', cwd: '/workspace', createdAt: now, expanded: true }],
            setExpanded: async (id, expanded) => useProjects.setState(state => ({ projects: state.projects.map(project => project.id === id ? { ...project, expanded } : project) })),
          })
        })
        const project = page.locator('.sidebar-project').filter({ has: page.locator('[data-context-project="collapse-project"]') })
        const projectClip = project.locator('.sidebar-list-clip')
        const projectToggle = project.locator('.sidebar-project-toggle')
        const settle = clip => clip.evaluate(async node => {
          await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})))
          return node.getBoundingClientRect().height
        })
        await page.locator('[data-context-session="collapse-first"]').waitFor()
        assert.equal(await settle(projectClip), 38, name + '：展开保留 32px 会话及上下共 6px 留白')
        for (let repeat = 0; repeat < 2; repeat++) {
          await projectToggle.click()
          assert.equal(await settle(projectClip), 0, name + '：收起项目完全归零，不露出首行底色')
          await projectToggle.click()
          assert.equal(await settle(projectClip), 38, name + '：重复展开保留原高度')
        }
        await projectToggle.click()
        await settle(projectClip)
        await page.locator('.sidebar-archived-toggle').click()
        await settle(page.locator('.sidebar-archived > .sidebar-list-clip'))
        const folder = page.locator('.sidebar-folder')
        const folderClip = folder.locator('.sidebar-list-clip')
        assert.equal(await settle(folderClip), 0, name + '：归档文件夹初始收起不留尾边')
        await folder.locator('.sidebar-folder-toggle').click()
        assert.equal(await settle(folderClip), 34, name + '：宽窄屏归档均保留 32px 会话与 2px 底部留白')
        await folder.locator('.sidebar-folder-toggle').click()
        assert.equal(await settle(folderClip), 0, name + '：归档文件夹再次收起完全归零')
        assert.equal(await projectClip.evaluate(node => getComputedStyle(node).transitionDuration), reducedMotion === 'reduce' ? '0s' : '0.22s', name + '：保留动画偏好')
        await page.mouse.move(width - 1, 901)
        await page.screenshot({ path: join(output, theme + '-' + width + '-' + reducedMotion + '.png') })
        assert.deepEqual(errors, [], name + '：无页面错误')
        console.log('通过 ' + name)
        await context.close()
      }
    }
  }
  console.log('截图目录：' + output)
} finally {
  await browser?.close()
  await server.close()
}
