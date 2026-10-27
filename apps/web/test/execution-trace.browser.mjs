/**
 * [INPUT]: 真实会话页、生产样式、隔离会话数据与 Chromium。
 * [OUTPUT]: 验证默认用途摘要、工具日志点击展开、重复重试收起、思考刷新、历史展开、工具详情与代码模式按实际顺序去重、按需程序详情、失败记录不在默认对话刷屏且仍能展开检查及历史边界，视频核对操作在执行与等待期间直接可见、完成/失败语义独立，深浅主题及窄窗不溢出；截图保存到临时目录。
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
    if (next === 'failure-history') {
      parts = []
      for (let index = 0; index < 3; index++) {
        const id = 'failed-program-' + index
        toolCalls[id] = { ...call(id, 'ExecuteCode', { code: 'await tools.ToolSearch({query: "部门"})' }, '查找部门列表工具'), status: 'failed', output: JSON.stringify({ output: '', error: 'ReferenceError: internalRetry' }) }
        parts.push({ type: 'tool_call', toolCallId: id }, { type: 'text', text: '继续确认部门接口，调整查询方式。' })
      }
    }
    if (next === 'retries') {
      parts = []
      for (let index = 0; index < 12; index++) {
        const id = 'retry-' + index
        toolCalls[id] = { ...call(id, 'PowerShell', { command: 'function Get-Url($u) { $wc = New-Object System.Net.WebClient; $wc.Headers.Add("User-Agent", "test"); $wc.DownloadString($u) }', description: '检查浏览器环境' }), status: 'failed', output: 'WebClient request failed with stack trace' }
        parts.push({ type: 'tool_call', toolCallId: id })
      }
      toolCalls.live = { ...call('live', 'PowerShell', { command: 'function Get-Url($u) { ... }', description: '正在检查浏览器环境' }), status: 'in_progress' }
      parts.push({ type: 'tool_call', toolCallId: 'live' })
    }
    if (next === 'pure') parts = [{ type: 'thought', text: '先确认游戏状态与渲染边界，再连接键盘事件。' }]
    if (next === 'empty') parts = []
    if (next === 'code' || next === 'code-write' || next === 'code-error') {
      toolCalls.codeA = { ...call('codeA', 'ExecuteCode', { code: 'await tools.Read({file_path: "README.md"})' }), status: 'in_progress', output: JSON.stringify({ output: 'program-output-marker', tool_calls: [{ id: 'ghost', name: 'GhostRead', status: 'completed' }] }) }
      toolCalls.codeB = { ...call('codeB', 'ExecuteCode', { code: 'await tools.Grep({pattern: "test"})' }), status: 'in_progress' }
      toolCalls.readA = { ...call('readA', 'Read', { file_path: 'README.md', offset: 0, limit: 20 }), parentToolCallId: 'codeA', output: 'README contents' }
      toolCalls.grepB = { ...call('grepB', 'Grep', { pattern: 'test', path: 'src' }), parentToolCallId: 'codeB', status: 'failed' }
      parts = ['codeA', 'codeB', 'grepB', 'readA'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
      if (next !== 'code') {
        toolCalls.codeA = { ...toolCalls.codeA, input: { code: 'await tools.Write({file_path: "note.txt", content: "file-body-marker"})' }, status: next === 'code-error' ? 'failed' : 'completed', output: JSON.stringify({ output: 'Created note.txt', ...(next === 'code-error' ? { error: 'ReferenceError: missing is not defined' } : {}) }) }
        toolCalls.writeA = { ...call('writeA', 'Write', { file_path: 'note.txt', content: 'file-body-marker' }), parentToolCallId: 'codeA', output: 'Created note.txt' }
        parts = ['codeA', 'writeA'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
      }
    }
    if (next.startsWith('video-check')) {
      const status = next === 'video-check' ? 'in_progress' : next === 'video-checked' ? 'completed' : 'failed'
      toolCalls.program = { ...call('program', 'ExecuteCode', { code: 'await tools.Bash(...)' }), status: status === 'in_progress' ? status : 'completed' }
      toolCalls.check = { ...call('check', 'Bash', { command: 'ffmpeg private-source.mp4 contact.jpg', description: '抽帧检查视频画面，核对角色外观、开场姿势与镜头运动是否符合已确认方案' }), status, parentToolCallId: 'program' }
      parts = ['program', 'check'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'done' || next === 'replying') parts.push({ type: 'text', text: '已用 React + Canvas 重写完成，工程在 `snake-react/`。\n\n可以开始运行并检查键盘控制。' })
    useSessions.setState(state => ({ views: { ...state.views, [id]: {
      ...state.views[id], status: next === 'done' || next === 'code-error' ? 'idle' : 'running', newerCursor: null, tasks: [], plan: [], ask: null, question: null,
      queue: { paused: false, messages: [] }, toolCalls, toolProgress: { summary: '创建 React Canvas 贪吃蛇 index.html', sequence: 1 },
      messages: [
        { id: 'user', role: 'user', parts: [{ type: 'text', text: '使用 react+canvas 来实现' }], at: now - 40_000 },
        { id: 'assistant', role: 'assistant', parts, startedAt: now - 37_000, at: now, ...(next === 'done' || next === 'code-error' ? { endedAt: now } : {}) },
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
    const liveHeading = page.locator('.execution-trace[data-working] > .execution-summary')
    await liveHeading.waitFor()
    assert.equal(await liveHeading.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-viewport, .execution-tool-trigger').count(), 0)
    assert.equal(await liveHeading.locator('.execution-summary-label').innerText(), '创建 React Canvas 贪吃蛇 index.html')
    await page.screenshot({ path: join(output, name + '-collapsed-progress.png'), animations: 'disabled' })
    await liveHeading.click()
    await page.locator('.execution-thought-preview').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(0, 0)
    assert.equal(await page.locator('.message-activity').count(), 1)
    assert.ok((await page.locator('.message-activity .activity-glyph').boundingBox()).width > 0, '预览必须加载真实活动动效样式')
    assert.ok((await page.locator('.execution-thought .running-node').boundingBox()).width > 0)
    assert.equal(await page.locator('.composer-activity, .tool-progress, .execution-running').count(), 0)
    assert.equal(await page.locator('.composer-stop').isEnabled(), true)
    assert.equal(await page.locator('.execution-thought-label').innerText(), lang === 'en' ? 'Reasoning' : '思考过程')
    assert.equal(await page.locator('div.execution-thought-trigger').evaluate(node => getComputedStyle(node).cursor), 'default', '实时思考标题不伪装成可点击按钮')
    assert.equal(await liveHeading.evaluate(node => node.tagName), 'BUTTON')
    assert.equal(await liveHeading.getAttribute('aria-expanded'), 'true')
    assert.equal(await liveHeading.locator('.execution-toggle-hint').count(), 1)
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
    assert.equal(await liveHeading.locator('.execution-summary-label').innerText(), '安装依赖并启动开发服务器')
    await liveHeading.click()
    await page.locator('.execution-viewport').waitFor({ state: 'hidden' })
    await page.screenshot({ path: join(output, name + '-command.png'), animations: 'disabled' })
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

    const operation = page.locator('.message-activity-operation')
    await setPhase(page, 'video-check')
    await operation.waitFor()
    assert.equal(await operation.innerText(), (lang === 'en' ? 'Current action: ' : '当前操作：') + '抽帧检查视频画面，核对角色外观、开场姿势与镜头运动是否符合已确认方案')
    assert.equal(await page.locator('.execution-viewport').count(), 0, '不需要展开工具日志就能看见核对用途')
    assert.equal(await page.locator('.message-activity-slot').innerText().then(text => /ffmpeg|private-source|ExecuteCode/.test(text)), false)
    const bounds = await operation.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, '核对用途在窄窗完整换行，不横向溢出')
    await page.screenshot({ path: join(output, name + '-video-checking.png'), animations: 'disabled' })
    await setPhase(page, 'video-checked')
    await page.waitForFunction(prefix => document.querySelector('.message-activity-operation')?.textContent.startsWith(prefix), lang === 'en' ? 'Last completed:' : '最近完成：')
    assert.match(await operation.innerText(), /抽帧检查视频画面/)
    await page.screenshot({ path: join(output, name + '-video-checked-waiting.png'), animations: 'disabled' })
    await setPhase(page, 'video-check-failed')
    await page.waitForFunction(prefix => document.querySelector('.message-activity-operation')?.textContent.startsWith(prefix), lang === 'en' ? 'Last failed:' : '最近失败：')
    await setPhase(page, 'done')
    await operation.waitFor({ state: 'hidden' })
    await setPhase(page, 'empty')
    await page.locator('.execution-trace').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.message-activity').count(), 1, '没有真实事件时只显示等待状态')
    await setPhase(page, 'pure')
    await page.locator('.execution-thought-preview').waitFor()
    assert.equal(await page.locator('.execution-thought-text, .execution-viewport').count(), 0)
    const thinkingRow = page.locator('.execution-summary')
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
    await page.waitForFunction(() => document.querySelector('.execution-thought-preview').textContent.includes('第 35 步'))
    await appendThought('\n\n**最新思考**：只在原位更新这一行。')
    await page.waitForFunction(() => document.querySelector('.execution-thought-preview').textContent.endsWith('只在原位更新这一行。'))
    assert.equal(await preview.count(), 1)
    assert.equal(await page.locator('.execution-thought-text, .execution-viewport').count(), 0)
    assert.equal((await thinkingRow.boundingBox()).height, initialRow.height, '长思考不会撑高标题')
    assert.equal((await thinkingRow.boundingBox()).y, initialRow.y, '新文字原位刷新')
    assert.equal(await preview.evaluate(node => getComputedStyle(node).whiteSpace), 'nowrap')
    assert.equal(await preview.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      const text = node.firstElementChild.getBoundingClientRect()
      return Math.abs(text.right - bounds.right) < 1
    }), true, '窄栏也露出最新末尾，不把新文字省略掉')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (lang === 'en') assert.equal(await liveHeading.locator('.activity-shine').evaluate(node => getComputedStyle(node).animationName), 'none')
    await page.screenshot({ path: join(output, `${name}-stream.png`), animations: 'disabled' })
    await page.locator('.composer-stop').click()
    await page.locator('.message-activity').waitFor({ state: 'hidden' })
    await page.locator('.execution-viewport').waitFor({ state: 'hidden' })
    assert.equal(await page.locator('button.execution-summary').getAttribute('aria-expanded'), 'false')
    assert.equal(await preview.count(), 0)
    await page.locator('button.execution-summary').click()
    await page.locator('.execution-thought-text').waitFor()
    assert.match(await page.locator('.execution-thought-text').innerText(), /先确认游戏状态与渲染边界/)
    assert.match(await page.locator('.execution-thought-text').innerText(), /只在原位更新这一行/)
    assert.equal((await page.locator('.execution-summary-label').boundingBox()).x, (await page.locator('.execution-thought-text').boundingBox()).x)
    await setPhase(page, 'code')
    await page.locator('button.execution-summary[aria-expanded="false"]').waitFor()
    await page.locator('button.execution-summary').click()
    const roots = page.locator('.execution-viewport-content > .execution-steps > .execution-step')
    const searches = roots.nth(0)
    const reads = roots.nth(1)
    await reads.waitFor()
    assert.equal(await roots.count(), 2)
    assert.match(await reads.innerText(), /README.md/)
    assert.match(await searches.innerText(), /test/)
    assert.equal(await reads.getAttribute('data-program-id'), 'codeA')
    assert.equal(await searches.getAttribute('data-program-id'), 'codeB')
    assert.equal(await page.locator('.execution-summary-count').innerText(), lang === 'en' ? '2 tool calls' : '2 次调用')
    assert.equal(await page.locator('.execution-tool-name').allTextContents().then(names => names.includes(lang === 'en' ? 'Run program' : '运行程序')), false)
    const readTrigger = reads.locator('.execution-tool-trigger')
    assert.equal(await readTrigger.getAttribute('title'), 'Read · README.md')
    assert.equal((await readTrigger.boundingBox()).x, (await searches.locator('.execution-tool-trigger').boundingBox()).x)
    assert.equal((await readTrigger.boundingBox()).height, 26)
    assert.equal(await readTrigger.locator('code').count(), 0, '默认行不铺参数 JSON')
    await page.screenshot({ path: join(output, name + '-code-mode-list.png'), animations: 'disabled' })
    assert.equal(await searches.locator('.execution-marker').getAttribute('data-status'), 'failed')
    await readTrigger.click()
    await reads.locator('.tool-text').first().waitFor()
    assert.match(await reads.innerText(), /README contents/)
    await reads.locator('details:not(.tool-program-details) > summary').click()
    assert.match(await reads.innerText(), /file_path/)
    const programDetails = reads.locator('.tool-program-details')
    assert.equal(await programDetails.getAttribute('open'), null)
    assert.equal(await programDetails.locator('.tool-text').count(), 0, '程序代码与输出在主动展开前不挂载')
    await programDetails.locator(':scope > summary').click()
    await programDetails.locator('.tool-text').first().waitFor()
    assert.match(await programDetails.innerText(), /await tools.Read/)
    assert.match(await programDetails.innerText(), /program-output-marker/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(output, name + '-code-mode.png'), animations: 'disabled' })
    await page.evaluate(async () => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      useSessions.setState(state => {
        const view = state.views['preview-session']
        return { views: { ...state.views, 'preview-session': { ...view, status: 'idle', toolCalls: { codeA: { ...view.toolCalls.codeA, status: 'completed' } }, messages: view.messages.map(message => message.role === 'assistant' ? { ...message, parts: [{ type: 'tool_call', toolCallId: 'codeA' }] } : message) } } }
      })
    })
    await page.locator('.execution-viewport').waitFor({ state: 'hidden' })
    await page.locator('button.execution-summary').click()
    await page.locator('.execution-tool-trigger').waitFor()
    assert.equal(await page.locator('.execution-inner-steps').count(), 0, '历史没有内层事件时不从结果账本补造步骤')
    assert.equal(await page.locator('.execution-tool-trigger').count(), 1)
    await setPhase(page, 'code-write')
    await page.locator('button.execution-summary[aria-expanded="false"]').waitFor()
    assert.match(await page.locator('.execution-summary-label').innerText(), /note.txt/)
    assert.equal(await roots.count(), 0)
    await page.screenshot({ path: join(output, name + '-compact-write-collapsed.png'), animations: 'disabled' })
    await page.locator('button.execution-summary').click()
    await roots.waitFor()
    assert.equal(await roots.count(), 1)
    assert.match(await roots.innerText(), /note.txt/)
    assert.equal(await roots.locator('.execution-marker').getAttribute('data-status'), 'completed')
    assert.equal(await page.locator('.execution-summary-count').innerText(), lang === 'en' ? '1 tool calls' : '1 次调用')
    assert.equal(await roots.innerText().then(text => /file-body-marker|Created note.txt|运行程序|Run program/.test(text)), false)
    await page.screenshot({ path: join(output, name + '-compact-write.png'), animations: 'disabled' })
    await setPhase(page, 'code-error')
    await page.locator('button.execution-summary[aria-expanded="false"]').waitFor()
    assert.equal(await page.locator('button.execution-summary').getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-viewport').count(), 0)
    assert.equal(await page.locator('[role="alert"], .execution-program-error').count(), 0, '调用失败不在对话里重复提示')
    await page.screenshot({ path: join(output, name + '-program-error.png'), animations: 'disabled' })
    await page.locator('button.execution-summary').click()
    assert.equal(await roots.count(), 2, '程序错误和成功的实际工具分别保留记录')
    assert.equal(await roots.nth(0).locator('.execution-marker').getAttribute('data-status'), 'failed')
    assert.equal(await roots.nth(1).locator('.execution-marker').getAttribute('data-status'), 'completed')
    await roots.nth(1).locator('.execution-tool-trigger').click()
    const failedProgram = roots.nth(1).locator('.tool-program-details')
    assert.equal(await failedProgram.locator('.tool-error').count(), 0, '程序错误只在主动展开程序详情后挂载')
    await failedProgram.locator(':scope > summary').click()
    await failedProgram.locator('.tool-error').waitFor()
    assert.match(await failedProgram.innerText(), /ReferenceError: missing is not defined/)
    await setPhase(page, 'retries')
    await page.locator('button.execution-summary[aria-expanded="false"]').waitFor()
    assert.equal(await page.locator('.execution-summary-label').innerText(), '正在检查浏览器环境')
    assert.equal(await page.locator('.execution-viewport, .execution-tool-trigger, .execution-program-error').count(), 0, '重试日志默认完全收起')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(output, name + '-progress-summary.png'), animations: 'disabled' })
    await page.locator('button.execution-summary').focus()
    await page.keyboard.press('Space')
    await roots.first().waitFor()
    assert.equal(await roots.count(), 13)
    assert.match(await roots.first().innerText(), /function Get-Url/)
    await page.locator('button.execution-summary').click()
    await page.locator('.execution-viewport').waitFor({ state: 'hidden' })
    await setPhase(page, 'failure-history')
    await page.locator('button.execution-summary').nth(2).waitFor()
    assert.equal(await page.locator('button.execution-summary').count(), 3)
    assert.equal(await page.locator('[role="alert"], .execution-program-error, .execution-viewport').count(), 0, '跨正文的失败尝试也不追加红色提示')
    assert.equal(await page.locator('.execution-summary-label').allTextContents().then(labels => labels.every(label => label === '查找部门列表工具')), true)
    await page.screenshot({ path: join(output, name + '-failure-history.png'), animations: 'disabled' })
    await page.locator('button.execution-summary').first().click()
    await page.locator('.execution-tool-trigger').click()
    await page.locator('.tool-error').waitFor()
    assert.match(await page.locator('.tool-error').innerText(), /ReferenceError: internalRetry/)
    await page.close()
  }
  assert.deepEqual(errors, [])
  process.stdout.write(`执行过程浏览器回归通过，截图：${output}\n`)
} finally {
  if (browser) await browser.close()
  await server.close()
}
