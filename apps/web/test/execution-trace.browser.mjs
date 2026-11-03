/**
 * [INPUT]: 真实会话页、生产样式、隔离会话数据与 Chromium。
 * [OUTPUT]: 验证思考默认隐藏、运行中点击与键盘展开、全文流式更新、完整历史展开、完成折叠、程序内层调用默认收起、工具详情、文件/网址点击与键盘导航和减少动态效果，截图保存到临时目录。
 * [POS]: 手动界面回归：node apps/web/test/execution-trace.browser.mjs；不连接账号或执行示例命令。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-execution-trace-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })

async function setPhase(page, phase) {
  await page.evaluate(async next => {
    const { useSessions } = await import('/src/features/sessions/store.ts')
    const now = Date.now(), id = 'preview-session'
    const call = (id, name, input, summary) => ({ id, name, title: name, status: 'completed', input, summary, output: '完成' })
    const toolCalls = {
      registry: call('registry', 'Bash', { command: 'npm config get registry' }, '检查 npm registry 连通性'),
      mkdir: call('mkdir', 'Bash', { command: 'mkdir -p snake-react/src/{components,game,hooks} && ls -R snake-react' }),
      package: call('package', 'Write', { file_path: '/workspace/snake-react/package.json', content: '{"name":"snake-react"}' }),
      vite: call('vite', 'Write', { file_path: '/workspace/snake-react/vite.config.js', content: 'export default {}' }),
      index: call('index', 'Write', { file_path: '/workspace/snake-react/index.html', content: '<div id="root"></div>' }, '创建 React Canvas 贪吃蛇 index.html'),
    }
    let parts = [
      { type: 'tool_call', toolCallId: 'registry' },
      { type: 'text', text: '我来搭建一个 Vite + React 的工程化版本，把游戏逻辑、渲染、UI 拆开。' },
      ...['mkdir', 'package', 'vite', 'index'].map(toolCallId => ({ type: 'tool_call', toolCallId })),
    ]
    if (next === 'thinking') parts.push({ type: 'thought', text: 'Now constants, engine, render.' })
    if (next === 'command') {
      toolCalls.dev = { ...call('dev', 'Bash', { command: 'cd snake-react && npm install && npm run dev' }, '安装依赖并启动开发服务器'), status: 'in_progress' }
      parts.push({ type: 'tool_call', toolCallId: 'dev' })
    }
    if (next === 'pure') parts = [{ type: 'thought', text: '先确认游戏状态与渲染边界，再连接键盘事件。' }]
    if (next === 'empty') parts = []
    if (next === 'program') {
      toolCalls.program = { ...call('program', 'ExecuteCode', { code: 'text(await tools.Read({ file_path: "notes.md" }))' }), status: 'in_progress' }
      toolCalls.child = { ...call('child', 'Read', { file_path: '/workspace/notes.md' }), parentToolCallId: 'program' }
      parts = ['program', 'child'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'navigation') {
      toolCalls.file = call('file', 'Read', { file_path: '/workspace/banner-assets/flag-cat.png' })
      toolCalls.web = call('web', 'mcp__monkey_browser__browser_builtin_open', { url: 'https://example.test/source' })
      parts = ['file', 'web'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'done' || next === 'replying') parts.push({ type: 'text', text: '已用 React + Canvas 重写完成，工程在 `snake-react/`。\n\n可以开始运行并检查键盘控制。' })
    useSessions.setState(state => ({ views: { ...state.views, [id]: {
      ...state.views[id], status: next === 'done' ? 'idle' : 'running', newerCursor: null, tasks: [], plan: [], ask: null, question: null,
      queue: { paused: false, messages: [] }, toolCalls, toolProgress: { summary: '创建 React Canvas 贪吃蛇 index.html', sequence: 1 },
      messages: [
        { id: 'user', role: 'user', parts: [{ type: 'text', text: '使用 react+canvas 来实现' }], at: now - 40_000 },
        { id: 'assistant', role: 'assistant', parts, startedAt: now - 37_000, at: now, ...(next === 'done' ? { endedAt: now } : {}) },
      ],
    } } }))
  }, phase)
}

let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  const errors = []
  for (const [width, dark, touch, lang] of [[1280, false, false, 'zh'], [1280, true, false, 'zh'], [390, false, true, 'zh'], [960, true, false, 'en']]) {
    const name = `${width}-${dark ? 'dark' : 'light'}-${lang}`
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch, reducedMotion: lang === 'en' ? 'reduce' : 'no-preference' })
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?scene=session&lang=${lang}${dark ? '&dark' : ''}`)
    await page.locator('.conversation-composer').waitFor()
    await setPhase(page, 'thinking')
    await page.locator('.execution-thought-trigger').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(0, 0)
    assert.equal(await page.locator('.message-activity').count(), 1)
    assert.ok((await page.locator('.message-activity .activity-glyph').boundingBox()).width > 0, '预览必须加载真实活动动效样式')
    assert.ok((await page.locator('.execution-thought .running-node').boundingBox()).width > 0)
    assert.equal(await page.locator('.composer-activity, .tool-progress, .execution-running').count(), 0)
    assert.equal(await page.locator('.composer-stop').isEnabled(), true)
    assert.equal(await page.locator('.execution-thought-label').innerText(), lang === 'en' ? 'Reasoning' : '思考过程')
    const thoughtTrigger = page.locator('button.execution-thought-trigger')
    assert.equal(await thoughtTrigger.evaluate(node => getComputedStyle(node).cursor), 'pointer')
    assert.equal(await thoughtTrigger.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-thought-preview, .execution-thought-text').count(), 0, '思考默认不展示预览或全文')
    assert.equal(await thoughtTrigger.innerText(), lang === 'en' ? 'Reasoning' : '思考过程')
    await thoughtTrigger.click()
    await page.locator('.execution-thought-text').waitFor()
    assert.match(await page.locator('.execution-thought-text').innerText(), /Now constants, engine, render/)
    await thoughtTrigger.click()
    await page.locator('.execution-thought-text').waitFor({ state: 'detached' })
    await thoughtTrigger.focus()
    await page.keyboard.press('Space')
    await page.locator('.execution-thought-text').waitFor()
    await page.keyboard.press('Enter')
    await page.locator('.execution-thought-text').waitFor({ state: 'detached' })
    const liveHeading = page.locator('.execution-trace[data-working] > .execution-summary')
    assert.equal(await liveHeading.evaluate(node => node.tagName), 'DIV')
    assert.equal(await liveHeading.getAttribute('role'), 'status')
    assert.equal(await liveHeading.locator('.execution-toggle-hint').count(), 0)
    assert.equal(await page.locator('.execution-trace[data-working]').getAttribute('aria-busy'), 'true')
    const styles = await page.evaluate(() => {
      const row = document.querySelector('.execution-tool-summary[data-code]')
      return { code: getComputedStyle(row).color, trace: getComputedStyle(row.closest('.execution-trace')).color, prose: getComputedStyle(row.closest('.chat-message')).color,
        heights: Array.from(document.querySelectorAll('.execution-tool-trigger')).map(row => row.getBoundingClientRect().height) }
    })
    assert.equal(styles.code, styles.trace)
    assert.notEqual(styles.code, styles.prose)
    assert.ok(styles.heights.every(height => height === 26))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(output, `${name}-thinking.png`), animations: 'disabled' })
    const command = page.locator('.execution-tool-trigger').first()
    await command.click()
    await page.locator('.execution-tool-details').first().waitFor()
    assert.match(await page.locator('.execution-tool-details').first().innerText(), /mkdir -p snake-react/)

    await setPhase(page, 'command')
    await page.locator('.execution-tool[data-active]').waitFor()
    assert.equal(await page.locator('.message-activity').count(), 1)
    assert.equal(await page.locator('.composer-activity, .tool-progress, .execution-running').count(), 0)
    await page.screenshot({ path: join(output, `${name}-command.png`), animations: 'disabled' })
    await setPhase(page, 'replying')
    await page.locator('.execution-viewport').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.message-activity').count(), 1, '正文开始即收起活动，不等整轮结束')
    await setPhase(page, 'done')
    await page.locator('.message-activity').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.execution-summary[aria-expanded="true"]').count(), 0)
    await page.screenshot({ path: join(output, `${name}-done.png`), animations: 'disabled' })
    const heading = page.locator('button.execution-summary').last()
    const hint = heading.locator('.execution-toggle-hint')
    assert.equal(await hint.innerText(), lang === 'en' ? 'Expand' : '展开')
    const before = await heading.boundingBox()
    if (!touch) {
      await heading.hover()
      await page.waitForFunction(() => getComputedStyle(document.querySelectorAll('.execution-toggle-hint')[1]).opacity === '1')
      assert.deepEqual(await heading.boundingBox(), before, '提示出现时不挤动标题')
    }
    await heading.focus()
    await page.keyboard.press('Space')
    await page.locator('.execution-tool-trigger').first().waitFor()
    assert.equal(await heading.getAttribute('aria-expanded'), 'true')
    assert.equal(await hint.innerText(), lang === 'en' ? 'Collapse' : '收起')
    assert.equal(await page.locator('.execution-viewport').evaluate(node => getComputedStyle(node).maxHeight), 'none', '历史展开不裁切详情')
    await page.screenshot({ path: join(output, `${name}-history.png`), animations: 'disabled' })

    await setPhase(page, 'empty')
    await page.locator('.execution-trace').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.message-activity').count(), 1, '没有真实事件时只显示等待状态')
    await setPhase(page, 'pure')
    const thinkingRow = page.locator('button.execution-summary')
    await thinkingRow.waitFor()
    assert.equal(await thinkingRow.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-thought-text, .execution-viewport').count(), 0)
    const initialRow = await thinkingRow.boundingBox()
    const preview = page.locator('.execution-thought-preview')
    const appendThought = async text => page.evaluate(async text => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      useSessions.setState(state => {
        const view = state.views['preview-session']
        return { views: { ...state.views, [view.id]: { ...view, messages: view.messages.map(message => message.role !== 'assistant' ? message : {
          ...message, at: Date.now(), parts: message.parts.map(part => part.type !== 'thought' ? part : { ...part, text: part.text + text }),
        }) } } }
      })
    }, text)
    await appendThought(Array.from({ length: 35 }, (_, index) => `\n\n第 ${index + 1} 步：检查真实活动的顺序与滚动位置。`).join(''))
    await appendThought('\n\n**最新思考**：点击后才显示全文。')
    assert.equal(await preview.count(), 0)
    assert.equal(await page.locator('.execution-thought-text, .execution-viewport').count(), 0)
    assert.equal((await thinkingRow.boundingBox()).height, initialRow.height, '长思考不会撑高标题')
    assert.equal((await thinkingRow.boundingBox()).y, initialRow.y, '追加思考不显示行内内容，也不移动标题')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (lang === 'en') assert.equal(await liveHeading.locator('.activity-shine').evaluate(node => getComputedStyle(node).animationName), 'none')
    await page.screenshot({ path: join(output, `${name}-stream.png`), animations: 'disabled' })
    await thinkingRow.click()
    await page.locator('.execution-thought-text').waitFor()
    assert.match(await page.locator('.execution-thought-text').innerText(), /第 35 步/)
    assert.match(await page.locator('.execution-thought-text').innerText(), /点击后才显示全文/)
    await appendThought('\n\n展开后继续更新全文。')
    await page.waitForFunction(() => document.querySelector('.execution-thought-text')?.textContent.includes('展开后继续更新全文'))
    const viewport = page.locator('.execution-viewport')
    assert.equal(await viewport.evaluate(node => getComputedStyle(node).maxHeight), '208px')
    assert.equal(await viewport.evaluate(node => node.scrollHeight > node.clientHeight), true, '用户展开长思考后可滚动查看')
    await thinkingRow.click()
    await page.locator('.execution-thought-text, .execution-viewport').waitFor({ state: 'detached' })
    await appendThought('\n\n收起后不自动展示新增内容。')
    assert.equal(await thinkingRow.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-thought-text').count(), 0)
    await thinkingRow.focus()
    await page.keyboard.press('Enter')
    await page.locator('.execution-thought-text').waitFor()
    await page.locator('.composer-stop').click()
    await page.locator('.message-activity').waitFor({ state: 'hidden' })
    await page.locator('.execution-viewport').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('button.execution-summary').getAttribute('aria-expanded'), 'false')
    assert.equal(await preview.count(), 0)
    await page.locator('button.execution-summary').click()
    await page.locator('.execution-thought-text').waitFor()
    assert.match(await page.locator('.execution-thought-text').innerText(), /先确认游戏状态与渲染边界/)
    assert.match(await page.locator('.execution-thought-text').innerText(), /收起后不自动展示新增内容/)
    assert.equal((await page.locator('.execution-summary-label').boundingBox()).x, (await page.locator('.execution-thought-text').boundingBox()).x)
    await setPhase(page, 'program')
    const program = page.locator('.execution-tool-trigger').first()
    await program.waitFor()
    assert.equal(await program.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-step[data-nested]').count(), 0)
    await program.click()
    await page.locator('.execution-step[data-nested]').waitFor()
    assert.equal(await program.getAttribute('aria-expanded'), 'true')
    assert.match(await page.locator('.execution-step[data-nested]').innerText(), /notes.md/)
    await program.click()
    await page.locator('.execution-step[data-nested]').waitFor({ state: 'detached' })
    assert.equal(await program.getAttribute('aria-expanded'), 'false')
    await page.screenshot({ path: join(output, `${name}-program-collapsed.png`), animations: 'disabled' })
    await setPhase(page, 'navigation')
    const fileLink = page.getByRole('button', { name: 'banner-assets/flag-cat.png', exact: true })
    const webLink = page.getByRole('button', { name: 'https://example.test/source', exact: true })
    await fileLink.waitFor()
    assert.equal(await page.locator('button button').count(), 0, '导航与详情按钮不能互相嵌套')
    assert.equal(await page.locator('.execution-tool-details').count(), 0)
    await fileLink.click()
    const workspaceState = () => page.evaluate(async () => {
      const { useWorkspacePanel } = await import('/src/features/workspace/store.ts')
      const state = useWorkspacePanel.getState()
      return { visible: state.visible, view: state.views['preview-account:preview-session'] }
    })
    let workspace = await workspaceState()
    assert.equal(workspace.visible, true)
    assert.ok(workspace.view.panels.includes('files'))
    assert.deepEqual(workspace.view.files, { source: 'workspace', path: 'banner-assets/flag-cat.png', fileRef: undefined, mode: 'preview', origin: { sessionId: 'preview-session', cwd: '/workspace' } })
    assert.equal(await page.locator('.execution-tool-details').count(), 0)
    await webLink.focus()
    await page.keyboard.press('Enter')
    workspace = await workspaceState()
    assert.ok(workspace.view.panels.includes('browser'))
    assert.equal(workspace.view.browserBackend, 'embedded')
    assert.equal(workspace.view.navigation.url, 'https://example.test/source')
    const navigationId = workspace.view.navigation.id
    assert.ok((await webLink.boundingBox()).width >= 16, '窄栏打开面板后仍保留网址点击区域')
    await webLink.click()
    assert.ok((await workspaceState()).view.navigation.id > navigationId)
    await fileLink.focus()
    await page.keyboard.press('Space')
    assert.equal((await workspaceState()).view.files.path, 'banner-assets/flag-cat.png')
    const fileRow = page.locator('.execution-tool-navigation').filter({ has: fileLink })
    await fileRow.locator('.execution-tool-expand').click()
    await page.locator('.execution-tool-details').waitFor()
    assert.match(await page.locator('.execution-tool-details').innerText(), /完成/)
    assert.equal(await fileRow.locator('.execution-tool-expand').getAttribute('aria-expanded'), 'true')
    assert.equal((await workspaceState()).view.navigation.id, navigationId + 1, '展开详情不导航')
    await page.screenshot({ path: join(output, name + '-navigation.png'), animations: 'disabled' })
    await page.close()
  }
  assert.deepEqual(errors, [])
  process.stdout.write(`执行过程浏览器回归通过，截图：${output}\n`)
} finally {
  if (browser) await browser.close()
  await server.close()
}
