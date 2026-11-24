/**
 * [INPUT]: 真实会话页、生产样式、隔离会话数据与复制场景的合成文件元数据、独立构建缓存且关闭热更新的 Chromium 夹具。
 * [OUTPUT]: 验证思考灯泡与18px 图标及图标间固定两段淡虚线且中心共轴、两端各留 2px 空隙、磨砂灰虚线可见度与2px 步骤留白、思考默认隐藏、运行中点击与键盘展开、全文流式更新、完整历史展开、完成折叠、单操作对象直接可见、批次子步骤仅点击后展开、思考与执行标题对齐、操作说明优先、路径先省略、后置展开箭头与长标题省略、总览、步骤、执行结果与技术详情的文字后置箭头悬浮渐显及键盘/触屏提示、无状态文字与操作次数角标、紧跟标题或文件/网址的展开箭头、操作类型图标及失败标记、单操作无重复标题、唯一技术入口和三组记录、多操作分步详情与同名的批次技术详情、执行结果与浏览器操作记录默认收起、点击/键盘展开及更新保留选择、复制不展开且更新保留选择、工作流动作与真实名称空格分隔及缺失回退、工具详情、启用正式全选区域隔离后文件/网址从边缘或中间起笔拖选与原生复制不误触导航或详情，保留点击与键盘导航和减少动态效果，截图保存到临时目录。
 * [POS]: 手动界面回归：node apps/web/test/execution-trace.browser.mjs；EXECUTION_TRACE_SCENE=plain-batches 仅验收“批量执行”标题、摘要切换、关闭摘要时长批次默认展开仍限高与内部滚动、手动详情扩高和选择保留，EXECUTION_TRACE_SCENE=workflows 仅验收工作流标题，EXECUTION_TRACE_SCENE=count-badges 仅验收移除次数角标及展开交互，EXECUTION_TRACE_SCENE=connectors 仅验收图标与虚线居中及间距，EXECUTION_TRACE_SCENE=navigation-copy 仅验收文件和网址拖选复制及导航；不连接账号或执行示例命令。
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
// 回归期间不能因开发热更新或共享依赖缓存而重载并清空会话夹具。
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })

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
    if (next === 'program' || next === 'program-long') {
      toolCalls.program = call('program', 'ExecuteCode', { code: 'text(await tools.Read({ file_path: "notes.md" }))' },
        next === 'program-long' ? '查询百智办公的功能支持情况'.repeat(20) : '查询百智办公的功能支持情况')
      toolCalls.child = { ...call('child', 'Read', { file_path: '/workspace/notes.md' }), parentToolCallId: 'program' }
      toolCalls.child2 = { ...call('child2', 'Grep', { pattern: 'feature' }), parentToolCallId: 'program' }
      parts = [
        { type: 'thought', text: '先核对功能资料，再确认支持范围。' },
        ...['program', 'child', 'child2'].map(toolCallId => ({ type: 'tool_call', toolCallId })),
      ]
    }
    if (next === 'icons') {
      const groups = [
        ['search', 'WebSearch', { query: '百智办公 功能支持' }, '查询百智办公的功能支持情况'],
        ['file', 'Read', { file_path: '/workspace/notes.md' }, '读取功能说明文件'],
        ['browser', 'browser_builtin_open', { url: 'https://example.test/source' }, '打开功能说明页面'],
        ['command', 'Bash', { command: 'npm test', description: '检查项目测试结果' }, '检查项目测试结果'],
      ]
      const ids = []
      for (const [id, name, input, summary] of groups) {
        toolCalls[id] = { ...call(id, 'ExecuteCode', { code: '/* synthetic preview */' }, summary), ...(id === 'command' ? { status: 'in_progress' } : {}) }
        toolCalls[id + '-child'] = { ...call(id + '-child', name, input), parentToolCallId: id }
        ids.push(id, id + '-child')
      }
      toolCalls.mixed = call('mixed', 'ExecuteCode', { code: '/* synthetic preview */' }, '读取资料并检索相关内容')
      toolCalls['mixed-read'] = { ...call('mixed-read', 'Read', { file_path: '/workspace/notes.md' }), parentToolCallId: 'mixed' }
      toolCalls['mixed-search'] = { ...call('mixed-search', 'Grep', { pattern: 'feature' }), parentToolCallId: 'mixed' }
      toolCalls.failed = { ...call('failed', 'Read', { file_path: '/workspace/missing.md' }, '读取资料失败'), status: 'failed' }
      ids.push('mixed', 'mixed-read', 'mixed-search', 'failed')
      parts = [{ type: 'thought', text: '先查询，再核对文件和页面中的功能说明。' }, ...ids.map(toolCallId => ({ type: 'tool_call', toolCallId }))]
    }
    if (next === 'file-objects') {
      const groups = [
        ['read-object', 'Read', { file_path: '/workspace/SKILL.md' }, '核对项目规范'],
        ['edit-object', 'Edit', { file_path: '/workspace/src/App.tsx', old_string: 'before', new_string: 'after' }],
        ['write-object', 'Write', { file_path: '/workspace/docs/说明.md', content: '示例说明' }, '保存说明文档'],
      ]
      const ids = []
      for (const [id, name, input, summary] of groups) {
        toolCalls[id] = call(id, 'ExecuteCode', { code: '/* synthetic object preview */' }, summary)
        toolCalls[id + '-child'] = { ...call(id + '-child', name, input), parentToolCallId: id }
        ids.push(id, id + '-child')
      }
      parts = ids.map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'single-write') {
      toolCalls.single = call('single', 'ExecuteCode', { code: '/* synthetic write preview */' }, '写入文件 · 吐槽.txt')
      toolCalls.written = { ...call('written', 'Write', { file_path: '/workspace/吐槽.txt', content: '这是一段用于展示写入效果的示例内容。' }), parentToolCallId: 'single', output: 'Created 吐槽.txt (19 bytes)' }
      toolCalls.single.output = JSON.stringify({ output: toolCalls.written.output, tool_calls: [] })
      parts = ['single', 'written'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'single-command' || next === 'single-command-updated') {
      toolCalls.singleCommand = call('singleCommand', 'ExecuteCode', { code: 'const command_record = await tools.Bash({command:"pwd"})' }, '检查目录')
      toolCalls.commandChild = { ...call('commandChild', 'Bash', { command: 'pwd', timeout: 5000, run_in_background: false }), parentToolCallId: 'singleCommand', output: next === 'single-command-updated' ? '/workspace/new-result' : '/workspace' }
      toolCalls.singleCommand.output = JSON.stringify({ output: toolCalls.commandChild.output, tool_calls: [{ id: 'commandChild' }] })
      parts = ['singleCommand', 'commandChild'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'browser-history' || next === 'browser-history-updated') {
      toolCalls.browserBatch = call('browserBatch', 'ExecuteCode', { code: '/* synthetic browser operation */' }, '检查页面元素')
      toolCalls.browserOperation = { ...call('browserOperation', 'mcp__monkey_browser__browser_evaluate', { expression: 'document.title' }), parentToolCallId: 'browserBatch',
        output: JSON.stringify({ value: [{ alt: '页面标志', w: 2149, h: 580 }], ...(next.endsWith('updated') ? { updated: '最新浏览器返回' } : {}) }, null, 2) }
      toolCalls.browserBatch.output = JSON.stringify({ output: toolCalls.browserOperation.output, tool_calls: [] })
      parts = ['browserBatch', 'browserOperation'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'workflows') {
      toolCalls.namedWorkflow = { ...call('namedWorkflow', 'Workflow', { action: 'select_route', route: 'poster' }),
        output: '# Workflow: canvas-workflow\n\nWorkflow route=poster current_step=brief' }
      toolCalls.workflowBatch = call('workflowBatch', 'ExecuteCode', { code: '/* synthetic workflow */' }, '执行工作流')
      toolCalls.workflowChild = { ...call('workflowChild', 'Workflow', { action: 'complete_step', evidence: '示例验收', outcome: 'completed' }),
        parentToolCallId: 'workflowBatch', output: '# Workflow: 网页原型工作流\n\nWorkflow is completed.' }
      toolCalls.unknownWorkflow = call('unknownWorkflow', 'Workflow', { action: 'status' })
      parts = ['namedWorkflow', 'workflowBatch', 'workflowChild', 'unknownWorkflow'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'navigation' || next === 'navigation-long') {
      const long = next === 'navigation-long'
      toolCalls.file = call('file', 'Read', { file_path: '/workspace/banner-assets/' + (long ? 'nested/'.repeat(80) : '') + 'flag-cat.png' })
      toolCalls.web = call('web', 'mcp__monkey_browser__browser_builtin_open', { url: 'https://example.test/' + (long ? 'segment/'.repeat(80) : '') + 'source' })
      parts = ['file', 'web'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'navigation-copy-batch' || next === 'navigation-copy-single') {
      toolCalls.copyBatch = call('copyBatch', 'ExecuteCode', { code: '/* synthetic navigation copy */' })
      toolCalls.copyWeb = { ...call('copyWeb', 'mcp__monkey_browser__browser_builtin_open', { url: 'https://example.test/source' }), parentToolCallId: 'copyBatch' }
      const ids = ['copyBatch', 'copyWeb']
      if (next === 'navigation-copy-batch') {
        toolCalls.copyFile = { ...call('copyFile', 'Read', { file_path: '/workspace/banner-assets/flag-cat.png' }), parentToolCallId: 'copyBatch' }
        ids.push('copyFile')
      }
      parts = ids.map(toolCallId => ({ type: 'tool_call', toolCallId }))
    }
    if (next === 'navigation-caption' || next === 'navigation-caption-long') {
      const caption = '读取生成的图像'
      toolCalls.caption = call('caption', 'ExecuteCode', { code: '/* synthetic file preview */' }, next === 'navigation-caption-long' ? caption.repeat(40) : caption)
      toolCalls['caption-child'] = { ...call('caption-child', 'Read', { file_path: '/workspace/.monkeyai/media/generated/' + 'nested/'.repeat(12) + '7d82939a-4f1d-4f5c-85d4-1540c34eb847.png' }), parentToolCallId: 'caption' }
      parts = ['caption', 'caption-child'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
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
  for (const [width, dark, touch, lang, theme] of [[1280, false, false, 'zh'], [1280, true, false, 'zh'], [390, false, true, 'zh'], [960, true, false, 'en'], [1280, true, false, 'zh', 'textured-gray'], [390, true, true, 'zh', 'textured-gray']]) {
    const name = `${width}-${theme || (dark ? 'dark' : 'light')}-${lang}`
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch, reducedMotion: lang === 'en' ? 'reduce' : 'no-preference' })
    page.setDefaultTimeout(15_000)
    const assertArrowHover = async (row, arrowSelector = '.execution-chevron', titleSelector = '.execution-tool-name, .execution-thought-label, .execution-tool-identity, .execution-summary-label') => {
      const arrow = row.locator(arrowSelector).first()
      const waitOpacity = async value => {
        const node = await arrow.elementHandle()
        await page.waitForFunction(({ node, value }) => Math.abs(Number(getComputedStyle(node).opacity) - value) < 0.01, { node, value })
      }
      if (arrowSelector === '.tool-disclosure-chevron') {
        const gap = await row.evaluate(node => {
          const arrow = node.querySelector('.tool-disclosure-chevron')
          const label = node.querySelector('.tool-call-label, .tool-result-title')
          const range = document.createRange()
          range.selectNodeContents(label)
          if (label.contains(arrow)) range.setEndBefore(arrow)
          // Range 包含滚动区外的长命令，只用可见部分判断间距。
          const content = label.querySelector('.tool-full-name, .tool-call-label') || label
          const visibleRight = Math.min(range.getBoundingClientRect().right, content.getBoundingClientRect().right)
          return arrow.getBoundingClientRect().x - visibleRight
        })
        assert.ok(gap >= 0 && gap <= 9, '详情箭头紧跟可见文字，不在文字前或最右侧：' + gap)
      }
      await page.mouse.move(0, 0)
      await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
      await waitOpacity(touch ? 0.65 : 0)
      const motion = await arrow.evaluate(node => ({ property: getComputedStyle(node).transitionProperty, duration: getComputedStyle(node).transitionDuration }))
      if (lang === 'en') assert.equal(motion.duration, '0s', '减少动态效果时不做淡入淡出')
      else {
        assert.ok(motion.property.includes('opacity'), '箭头使用透明度渐变')
        assert.ok(motion.duration.split(',').some(value => parseFloat(value) > 0))
      }
      if (touch) return
      const geometry = () => row.evaluate((node, titleSelector) => {
        const row = node.getBoundingClientRect()
        const title = node.querySelector(titleSelector).getBoundingClientRect()
        return { width: row.width, height: row.height, titleX: title.x - row.x, titleWidth: title.width }
      }, titleSelector)
      const before = await geometry()
      await row.hover()
      await waitOpacity(0.65)
      assert.deepEqual(await geometry(), before, '渐显不改变行尺寸或标题相对位置')
      assert.equal(await page.locator(arrowSelector).evaluateAll(nodes => nodes.filter(node => Number(getComputedStyle(node).opacity) > 0.01).length), 1, '只显示当前悬浮标题的箭头')
      await page.mouse.move(0, 0)
      await waitOpacity(0)
      await page.keyboard.press('Tab')
      const focusTarget = await row.evaluate(node => node.tagName === 'BUTTON' || node.tagName === 'SUMMARY') ? row : row.locator('button').first()
      await focusTarget.focus()
      await waitOpacity(0.65)
      await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
      await waitOpacity(0)
    }
    let loads = 0
    page.on('load', () => { loads += 1 })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${server.resolvedUrls.local[0]}test/session-controls-preview.html?scene=session&lang=${lang}${dark ? '&dark' : ''}${theme ? '&background&theme=' + theme : ''}`)
    await page.locator('.conversation-composer').waitFor()
    if (theme) await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme)
    if (process.env.EXECUTION_TRACE_SCENE === 'navigation-copy') {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.evaluate(async () => {
        const { installSelectScope, applySelectScope } = await import('/src/shared/select-scope.ts')
        const { clientFileReferences } = await import('/src/services/acp/file-references.ts')
        // 复制回归只替换合成文件元数据，不读取真实文件。
        clientFileReferences.resolveCurrent = async (_sessionId, input) => ({ input, status: 'resolved', kind: 'file', path: input.startsWith('/workspace/') ? input.slice('/workspace/'.length) : input })
        installSelectScope()
        applySelectScope(document, document.querySelector('.session-workspace-tools'))
      })
      const workspace = () => page.evaluate(async () => {
        const { useWorkspacePanel } = await import('/src/features/workspace/store.ts')
        const state = useWorkspacePanel.getState()
        return JSON.stringify({ visible: state.visible, view: state.views['preview-account:preview-session'] })
      })
      for (const phase of ['navigation', 'navigation-copy-single', 'navigation-copy-batch']) {
        await setPhase(page, phase)
        if (phase === 'navigation-copy-batch') {
          const expand = page.locator('.execution-tool[data-program] > .execution-tool-trigger')
          if (await expand.getAttribute('aria-expanded') !== 'true') await expand.click()
        }
        const links = page.locator('.execution-tool-link')
        await links.first().waitFor()
        await page.waitForFunction(() => !document.querySelector('.execution-tool-link[data-file-status="checking"]'))
        assert.equal(await links.count(), phase === 'navigation-copy-single' ? 1 : 2, '合成文件与网址都保留复制覆盖')
        for (const link of await links.all()) for (const middle of [false, true]) {
          // 批次展开时先等待按钮稳定且不再被过渡层裁切，不实际点击。
          await link.click({ trial: true })
          await page.evaluate(() => getSelection().removeAllRanges())
          const before = await workspace()
          const expanded = await page.locator('.execution-tool-expand').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-expanded')))
          const box = await link.evaluate((node, middle) => {
            const range = document.createRange()
            range.selectNodeContents(node)
            const text = range.getBoundingClientRect(), bounds = node.getBoundingClientRect()
            const left = Math.max(text.x, bounds.x), right = Math.min(text.right, bounds.right)
            return { x: middle ? left + (right - left) / 4 : left + .5, endX: middle ? left + (right - left) * .75 : right - .5, y: text.y + text.height / 2, complete: !middle && text.width <= bounds.width + 1 }
          }, middle)
          await page.mouse.move(box.x, box.y)
          await page.mouse.down()
          assert.equal(await link.evaluate(node => getComputedStyle(node).userSelect), 'text', '按下网址或文件名后立即恢复当前区域选字')
          await page.mouse.move(box.endX, box.y, { steps: 12 })
          await page.mouse.up()
          const selected = await page.evaluate(() => getSelection().toString())
          if (!selected.trim()) {
            await page.screenshot({ path: join(output, name + '-navigation-copy-failure.png') })
          }
          assert.ok(selected.trim(), `真实鼠标能从网址或文件名内部开始拖选：${name} / ${phase} / ${await link.textContent()}；截图 ${output}`)
          if (box.complete) assert.equal(selected, await link.textContent(), '可见对象可以完整选中')
          await page.evaluate(() => navigator.clipboard.writeText('copy-test-sentinel'))
          await page.keyboard.press('ControlOrMeta+c')
          assert.equal(await page.evaluate(() => navigator.clipboard.readText()), selected, '原生复制保留选中文字')
          assert.equal(await workspace(), before, '拖选复制不打开浏览器或文件')
          assert.deepEqual(await page.locator('.execution-tool-expand').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-expanded'))), expanded, '拖选复制不展开或收起详情')
        }
      }
      const web = page.locator('.execution-tool-link').filter({ hasText: 'https://example.test/source' })
      await web.focus()
      await page.keyboard.press('Enter')
      let state = JSON.parse(await workspace())
      assert.equal(state.view.navigation.url, 'https://example.test/source', '键盘仍可打开网页')
      const navigationId = state.view.navigation.id
      await page.evaluate(() => getSelection().removeAllRanges())
      await web.click()
      state = JSON.parse(await workspace())
      assert.ok(state.view.navigation.id > navigationId, '普通单击仍可打开网页')
      await page.screenshot({ path: join(output, name + '-navigation-copy.png'), animations: 'disabled' })
      assert.equal(loads, 1, '复制验证期间不重载会话')
      await page.close()
      continue
    }
    const verifyWorkflowNames = async () => {
      await setPhase(page, 'workflows')
      await page.getByText((lang === 'en' ? 'Run workflow' : '执行工作流') + ' canvas-workflow', { exact: true }).waitFor()
      await page.evaluate(() => document.fonts.ready)
      assert.deepEqual(await page.locator('.execution-tool-trigger > .execution-tool-name').allTextContents(), [
        ...['canvas-workflow', '网页原型工作流'].map(workflow => (lang === 'en' ? 'Run workflow' : '执行工作流') + ' ' + workflow), lang === 'en' ? 'Run workflow' : '执行工作流',
      ])
      assert.equal(await page.locator('.execution-tool-summary').count(), 0, '工作流名称直接作为标题，不重复补一份摘要')
      const namedWorkflow = page.locator('.execution-tool-trigger').filter({ hasText: 'canvas-workflow' })
      await assertArrowHover(namedWorkflow)
      await namedWorkflow.focus()
      await page.keyboard.press('Enter')
      assert.match(await page.locator('.execution-tool').first().innerText(), /Workflow route=poster/)
      await page.screenshot({ path: join(output, name + '-workflow-names.png'), animations: 'disabled' })
      await namedWorkflow.focus()
      await page.keyboard.press('Space')
      assert.equal(await page.locator('.execution-tool-details').count(), 0, '键盘仍可收起工作流详情')
    }
    if (process.env.EXECUTION_TRACE_SCENE === 'workflows') {
      await verifyWorkflowNames()
      await page.close()
      continue
    }
    if (process.env.EXECUTION_TRACE_SCENE === 'plain-batches') {
      const setSummaries = enabled => page.evaluate(async enabled => {
        const { useSettings } = await import('/src/features/settings/store.ts')
        useSettings.setState(state => ({ config: { ...state.config, display: { ...state.config.display, tool_use_summaries: enabled } } }))
      }, enabled)
      await setPhase(page, 'program')
      await setSummaries(false)
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        useSessions.setState(state => {
          const view = state.views['preview-session']
          const extra = Object.fromEntries(Array.from({ length: 20 }, (_, index) => {
            const id = 'extra-' + index
            return [id, { ...view.toolCalls.child, id, input: { file_path: '/workspace/file-' + index + '.md' } }]
          }))
          return { views: { ...state.views, 'preview-session': {
            ...view, toolCalls: { ...view.toolCalls, ...extra },
            messages: view.messages.map(message => message.role === 'assistant' ? { ...message, parts: [...message.parts, ...Object.keys(extra).map(toolCallId => ({ type: 'tool_call', toolCallId }))] } : message),
          } } }
        })
      })
      const program = page.locator('.execution-tool[data-program] > .execution-tool-trigger').first()
      await program.locator('.execution-tool-name').filter({ hasText: lang === 'en' ? 'Batch call' : '批量执行' }).waitFor()
      await page.locator('.execution-program-steps > .execution-step').nth(1).waitFor()
      assert.equal(await page.locator('.execution-tool-details').count(), 0, '默认只展开操作列表，不打开正文')
      assert.equal(await program.locator('.execution-tool-name').innerText(), lang === 'en' ? 'Batch call' : '批量执行')
      const viewport = page.locator('.execution-viewport')
      await page.waitForFunction(() => {
        const node = document.querySelector('.execution-viewport')
        return node && node.clientHeight <= 209 && node.scrollHeight > node.clientHeight
      })
      assert.equal(await viewport.evaluate(node => getComputedStyle(node).maxHeight), '208px', '默认展开批次仍受限高约束')
      await setSummaries(true)
      await page.waitForFunction(() => document.querySelector('.execution-tool[data-program] > .execution-tool-trigger .execution-tool-name')?.textContent === '查询百智办公的功能支持情况')
      assert.equal(await page.locator('.execution-program-steps').count(), 0)
      await setSummaries(false)
      await page.locator('.execution-program-steps > .execution-step').nth(21).waitFor()
      await page.waitForFunction(() => {
        const node = document.querySelector('.execution-viewport')
        return node && node.scrollHeight - node.clientHeight > 300 && !node.getAnimations({ subtree: true }).some(animation => animation.transitionProperty === 'grid-template-rows')
      })
      const detail = page.locator('.execution-program-steps > .execution-step').first().locator('.execution-tool-expand')
      await detail.click({ trial: true })
      const readingTop = await viewport.evaluate(node => node.scrollTop)
      assert.ok(await viewport.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop > 100), '当前阅读的不是批次末尾')
      await detail.click()
      await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('.execution-viewport')).maxHeight) > 208)
      await detail.click()
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.execution-viewport')).maxHeight === '208px')
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const closedTop = await viewport.evaluate(node => node.scrollTop)
      assert.ok(Math.abs(closedTop - readingTop) < 3, '收起调用后仍在上翻的位置：' + readingTop + ' → ' + closedTop)
      await viewport.evaluate(node => { node.scrollTop = node.scrollHeight })
      const before = await viewport.evaluate(node => node.scrollTop)
      await viewport.hover()
      await page.mouse.wheel(0, -80)
      await page.waitForFunction(before => document.querySelector('.execution-viewport').scrollTop < before, before)
      await page.screenshot({ path: join(output, name + '-plain-batch-open.png'), animations: 'disabled' })
      await program.focus()
      await page.keyboard.press('Space')
      assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0)
      await page.evaluate(async () => {
        const { useSessions } = await import('/src/features/sessions/store.ts')
        useSessions.setState(state => {
          const view = state.views['preview-session']
          const child = { ...view.toolCalls.child, id: 'third', input: { file_path: '/workspace/extra.md' } }
          return { views: { ...state.views, 'preview-session': {
            ...view, toolCalls: { ...view.toolCalls, third: child },
            messages: view.messages.map(message => message.role === 'assistant' ? { ...message, parts: [...message.parts, { type: 'tool_call', toolCallId: 'third' }] } : message),
          } } }
        })
      })
      await setSummaries(true)
      await setSummaries(false)
      assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0, '追加和开关切换不重置手动收起')
      await program.focus()
      await page.keyboard.press('Enter')
      await page.locator('.execution-program-steps > .execution-step').nth(2).waitFor()
      assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 23)
      await page.locator('.conversation-composer textarea').fill('检查输入')
      await page.locator('.conversation-composer textarea').fill('')
      await page.close()
      continue
    }
    if (process.env.EXECUTION_TRACE_SCENE === 'count-badges') {
      for (const phase of ['program', 'program-long']) {
        await setPhase(page, phase)
        const program = page.locator('.execution-tool[data-program] > .execution-tool-trigger').first()
        await program.waitFor()
        await page.evaluate(() => document.fonts.ready)
        assert.equal(await page.locator('.execution-operation-count').count(), 0, '多项操作不展示次数角标')
        assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0, '批次仍默认收起')
        const title = await program.locator('.execution-tool-name').boundingBox()
        const arrow = await program.locator('.execution-chevron').boundingBox()
        assert.ok(arrow.width > 0 && arrow.x >= title.x + title.width && arrow.x - title.x - title.width <= 9, '移除角标后展开箭头紧跟标题')
        await assertArrowHover(program)
        await program.focus()
        await page.keyboard.press('Enter')
        assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 2, '键盘仍可展开全部子操作')
        await page.keyboard.press('Space')
        assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0, '键盘仍可收起批次')
        await page.evaluate(async () => {
          const { useSessions } = await import('/src/features/sessions/store.ts')
          useSessions.setState(state => ({ views: { ...state.views, 'preview-session': { ...state.views['preview-session'], status: 'idle' } } }))
        })
        const heading = page.locator('button.execution-summary')
        if (await heading.getAttribute('aria-expanded') !== 'true') await heading.click()
        assert.equal(await page.locator('.execution-operation-count').count(), 0, '历史步骤同样不展示次数角标')
        await program.click()
        assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 2, '历史步骤仍可点击展开')
        await program.click()
        await page.screenshot({ path: join(output, name + '-' + phase + '-no-count-badge.png'), animations: 'disabled' })
      }
      await setPhase(page, 'icons')
      assert.equal(await page.locator('.execution-operation-count').count(), 0, '单项和混合多项操作均不展示次数角标')
      await page.close()
      continue
    }
    await setPhase(page, 'thinking')
    await page.locator('.execution-thought-trigger').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.mouse.move(0, 0)
    assert.equal(await page.locator('.message-activity').count(), 1)
    assert.ok((await page.locator('.message-activity .activity-glyph').boundingBox()).width > 0, '预览必须加载真实活动动效样式')
    assert.ok((await page.locator('.execution-thought .execution-thought-icon').boundingBox()).width > 0)
    const thoughtShape = await page.locator('.execution-thought .execution-thought-icon').evaluate(node => node.innerHTML)
    assert.equal(await page.locator('.execution-thought .running-node').count(), 0)
    assert.equal(await page.locator('.composer-activity, .tool-progress, .execution-running').count(), 0)
    assert.equal(await page.locator('.composer-stop').isEnabled(), true)
    assert.equal(await page.locator('.execution-thought-label').innerText(), lang === 'en' ? 'Reasoning' : '思考过程')
    const thoughtTrigger = page.locator('button.execution-thought-trigger')
    assert.equal(await thoughtTrigger.evaluate(node => getComputedStyle(node).cursor), 'pointer')
    assert.equal(await thoughtTrigger.getAttribute('aria-expanded'), 'false')
    await assertArrowHover(thoughtTrigger)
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
    assert.equal(await liveHeading.evaluate(node => node.tagName), 'BUTTON')
    assert.equal(await liveHeading.getAttribute('aria-expanded'), 'true')
    assert.ok(await liveHeading.evaluate(node => [...node.children].findIndex(child => child.classList.contains('execution-chevron')) > [...node.children].findIndex(child => child.classList.contains('execution-summary-label'))), '总览箭头也在文字后')
    await assertArrowHover(liveHeading)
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
    const spacing = await page.locator('.execution-steps').last().evaluate(list => {
      const steps = Array.from(list.children)
      return steps.map((step, index) => {
        const current = step.querySelector('.execution-marker').getBoundingClientRect()
        const line = getComputedStyle(step, '::before')
        const next = steps[index + 1]?.querySelector('.execution-marker').getBoundingClientRect()
        const title = step.querySelector('.execution-tool-name, .execution-thought-label').getBoundingClientRect()
        const row = step.getBoundingClientRect()
        return { iconSize: current.width, iconCenter: current.x + current.width / 2 - row.x, textOffset: title.x - row.x,
          padding: getComputedStyle(step).paddingBottom, gradient: line.backgroundImage, width: line.width, content: line.content,
          lineCenter: parseFloat(line.left) + parseFloat(line.width) / 2,
          lineOpacity: Number(line.opacity), markerOpacity: Number(getComputedStyle(step.querySelector('.execution-marker')).opacity),
          centerGap: next ? next.y - current.y : null, top: parseFloat(line.top), bottom: parseFloat(line.bottom), rowHeight: step.getBoundingClientRect().height }
      })
    })
    for (const step of spacing) {
      assert.equal(step.iconSize, 18, '图标放大到 18px')
      assert.equal(step.iconCenter, -19, '图标中心位置不变')
      assert.equal(step.textOffset, 0, '文字起点不变')
    }
    for (const step of spacing.slice(0, -1)) {
      assert.equal(step.padding, '2px', '步骤之间收紧为 2px 留白')
      assert.match(step.gradient, /^repeating-linear-gradient\(/, '固定短线长度，不使用浏览器自动分段的虚线边框')
      assert.ok(step.gradient.includes(' 2px') && step.gradient.includes(' 4px'), '每段长 2px，间隔 2px')
      assert.equal(step.width, '1px')
      assert.equal(step.lineCenter, step.iconCenter, '虚线自身的中心与图标中心共轴，不能把左边缘当中心')
      assert.equal(step.centerGap, 28, '26px 行高加 2px 留白')
      assert.equal(step.top, 24, '第一段距当前图标下沿 2px')
      assert.equal(step.rowHeight - step.bottom - step.top, 6, '6px 内固定为两段 2px 短线及中间 2px 空隙')
      assert.equal(step.lineOpacity, theme === 'textured-gray' ? 0.7 : 0.4, '磨砂灰提高线条可见度，普通主题保持原透明度')
      assert.ok(step.lineOpacity < step.markerOpacity, '虚线比图标更淡')
      assert.equal(step.rowHeight - step.bottom, step.centerGap + 2, '最后一段距下一图标上沿 2px')
    }
    assert.equal(spacing.at(-1).content, 'none', '最后一个图标不向下拖尾')
    assert.equal(spacing.at(-1).padding, '0px', '最后一行不额外增加留白')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(output, `${name}-thinking.png`), animations: 'disabled' })
    const stepBounds = await page.locator('.execution-steps').last().boundingBox()
    await page.screenshot({ path: join(output, `${name}-connectors.png`), clip: { x: stepBounds.x - 30, y: stepBounds.y, width: 160, height: Math.min(stepBounds.height, 160) }, animations: 'disabled' })
    if (process.env.EXECUTION_TRACE_SCENE === 'connectors') {
      await page.close()
      continue
    }
    const command = page.locator('.execution-tool-trigger').first()
    await command.click()
    await page.locator('.execution-tool-details').first().waitFor()
    assert.match(await page.locator('.execution-tool-details').first().innerText(), /mkdir -p snake-react/)
    const resultCard = page.locator('.execution-tool-details').first().locator('.tool-result-details').first()
    assert.equal(await resultCard.getAttribute('open'), null, '执行结果默认收起')
    assert.equal(await resultCard.locator('.tool-text').isVisible(), false)
    await assertArrowHover(resultCard.locator(':scope > summary'), '.tool-disclosure-chevron', '.tool-result-title')
    const technicalCard = page.locator('.execution-tool-details').first().locator('.tool-call-details')
    await assertArrowHover(technicalCard.locator(':scope > summary'), '.tool-disclosure-chevron', '.tool-call-label')
    await technicalCard.locator(':scope > summary').focus()
    await page.keyboard.press('Space')
    assert.notEqual(await technicalCard.getAttribute('open'), null)
    await assertArrowHover(technicalCard.locator(':scope > summary'), '.tool-disclosure-chevron', '.tool-call-label')
    await technicalCard.locator(':scope > summary').focus()
    await page.keyboard.press('Enter')
    assert.equal(await technicalCard.getAttribute('open'), null)
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } }))
    await resultCard.locator('summary button').click()
    assert.equal(await resultCard.getAttribute('open'), null, '复制不会顺带展开结果')
    await resultCard.locator('summary').focus()
    await page.keyboard.press('Space')
    assert.notEqual(await resultCard.getAttribute('open'), null)
    assert.equal(await resultCard.locator('.tool-text').isVisible(), true)
    await assertArrowHover(resultCard.locator(':scope > summary'), '.tool-disclosure-chevron', '.tool-result-title')

    await setPhase(page, 'command')
    assert.notEqual(await resultCard.getAttribute('open'), null, '流式更新保留已展开结果')
    await resultCard.locator('summary').focus()
    await page.keyboard.press('Enter')
    assert.equal(await resultCard.getAttribute('open'), null, '键盘再次收起结果')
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
    assert.equal(await thinkingRow.locator('.execution-thought-icon').count(), 1, '纯思考也使用灯泡')
    assert.equal(await thinkingRow.locator('.execution-thought-icon').evaluate(node => node.innerHTML), thoughtShape, '两种思考入口保持同一灯泡图形')
    assert.equal(await thinkingRow.locator('.execution-chevron').count(), 1, '仍保留展开箭头')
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
    assert.equal((await page.locator('button.execution-summary').boundingBox()).x, (await page.locator('.execution-thought-text').boundingBox()).x, '纯思考展开内容与标题行左缘对齐')
    await setPhase(page, 'program')
    const program = page.locator('.execution-tool[data-program] > .execution-tool-trigger').first()
    await program.waitFor()
    assert.equal(await program.getAttribute('aria-expanded'), 'false')
    const assertPeerStep = async () => {
      const title = await program.locator('.execution-tool-name').boundingBox()
      const thought = await page.locator('.execution-thought-label').boundingBox()
      const arrow = await program.locator('.execution-chevron').boundingBox()
      assert.equal(await program.locator('.execution-step-status').count(), 0)
      assert.equal(await program.locator('.execution-operation-count').count(), 0, '批次标题不展示操作次数角标')
      assert.ok(Math.abs(title.x - thought.x) < 1, '执行标题与思考标题的文字起点对齐')
      assert.ok(arrow.x >= title.x + title.width && arrow.x - title.x - title.width <= 9, '展开箭头紧跟标题')
      assert.ok(arrow.width > 0, '长标题不得挤掉箭头')
      assert.equal(await program.evaluate(row => row.children[0].classList.contains('execution-tool-name')), true, '标题之前没有额外展开箭头')
    }
    await assertPeerStep()
    await assertArrowHover(program)
    assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0, '批次默认不展示子操作')
    const processHeading = page.locator('button.execution-summary')
    await processHeading.click()
    await program.waitFor({ state: 'hidden' })
    await processHeading.click()
    await program.waitFor()
    assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0, '重新展开执行过程不展开批次')
    assert.equal(await page.locator('.execution-tool-details').count(), 0)
    await program.click()
    await page.locator('.execution-program-steps > .execution-step').first().waitFor()
    assert.equal(await page.locator('.tool-call-details[data-batch] > summary .tool-call-label').innerText(), lang === 'en' ? 'View technical details' : '查看技术详情')
    const firstChild = page.locator('.execution-program-steps > .execution-step').first()
    await firstChild.locator('.execution-tool-expand').click()
    assert.equal(await firstChild.locator('.tool-call-details > summary .tool-call-label').innerText(), lang === 'en' ? 'View technical details' : '查看技术详情')
    assert.equal(await firstChild.locator('.tool-call-details .tool-call-details').count(), 0)
    assert.equal(await program.getAttribute('aria-expanded'), 'true')
    await assertArrowHover(program)
    assert.match(await page.locator('.execution-program-steps > .execution-step').first().innerText(), /notes.md/)
    await program.click()
    assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0, '收起批次时隐藏子操作')
    assert.equal(await program.getAttribute('aria-expanded'), 'false')
    await page.screenshot({ path: join(output, `${name}-program-collapsed.png`), animations: 'disabled' })
    await program.focus()
    await page.keyboard.press('Enter')
    assert.equal(await program.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 2, '键盘可以展开批次子操作')
    await page.keyboard.press('Space')
    assert.equal(await program.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.execution-program-steps > .execution-step').count(), 0)
    await setPhase(page, 'program-long')
    await assertPeerStep()
    assert.equal(await program.locator('.execution-tool-name').evaluate(title => title.scrollWidth > title.clientWidth), true, '长标题省略而不是撑开步骤行')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(output, `${name}-program-long.png`), animations: 'disabled' })
    await setPhase(page, 'icons')
    const icons = page.locator('.execution-steps:not(.execution-program-steps) > .execution-step > .execution-tool > .execution-marker > svg')
    assert.equal(await icons.count(), 6, '每个顶层执行步骤只有一个操作图标')
    const shapes = await icons.evaluateAll(nodes => nodes.map(node => node.innerHTML))
    assert.equal(new Set(shapes).size, 6, '搜索、文件、浏览器、命令、混合与失败图标可区分')
    const marker = page.locator('.execution-tool[data-active] > .execution-marker')
    assert.equal(await marker.getAttribute('data-status'), 'running')
    assert.equal(await marker.locator('.running-node').count(), 0, '操作图标不叠加旧的状态节点')
    assert.equal(await page.locator('.execution-step-status').count(), 0, '所有操作行都不展示状态文字')
    assert.equal(await page.locator('.execution-operation-count').count(), 0, '单项和多项操作均不展示次数角标')
    const stateColors = await page.locator('.execution-tool > .execution-marker').evaluateAll(nodes => Object.fromEntries(
      nodes.map(node => [node.getAttribute('data-status'), getComputedStyle(node).color])))
    assert.equal(new Set([stateColors.running, stateColors.completed, stateColors.failed]).size, 3, '运行、完成和失败状态仍能通过图标颜色区分')
    assert.equal(await page.locator('.execution-tool > .execution-marker[data-status="failed"]').count(), 1)
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await page.screenshot({ path: join(output, `${name}-tool-icons.png`), animations: 'disabled' })
    await setPhase(page, 'file-objects')
    const objectRows = page.locator('.execution-tool[data-program]')
    assert.equal(await objectRows.count(), 3)
    for (const [index, path] of ['SKILL.md', 'src/App.tsx', 'docs/说明.md'].entries()) {
      const row = objectRows.nth(index)
      assert.match(await row.locator('.execution-tool-trigger').innerText(), new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      assert.equal(await row.locator('.execution-tool-summary').innerText(), path)
      assert.equal(await row.locator('.execution-tool-expand').getAttribute('aria-expanded'), 'false')
      assert.ok((await row.locator('.execution-tool-summary').boundingBox()).width >= 16)
    }
    assert.equal(await page.locator('.execution-tool-details').count(), 0, '看操作对象不需要先打开结果')
    assert.ok((await objectRows.first().innerText()).includes('核对项目规范'), '保留已有小结')
    await page.screenshot({ path: join(output, name + '-file-objects.png'), animations: 'disabled' })
    await setPhase(page, 'single-write')
    const single = page.locator('.execution-tool[data-program]')
    const expandSingle = single.locator('.execution-tool-expand')
    assert.equal(await single.count(), 1)
    assert.equal(await expandSingle.getAttribute('aria-expanded'), 'false')
    await assertArrowHover(single.locator('.execution-tool-trigger').first())
    await expandSingle.click()
    assert.equal(await expandSingle.getAttribute('aria-expanded'), 'true')
    await assertArrowHover(single.locator('.execution-tool-trigger').first())
    assert.equal(await page.locator('.execution-tool').count(), 1, '单次写入展开后没有第二个同名步骤')
    assert.equal(await page.locator('.execution-program-steps').count(), 0)
    assert.match(await single.locator('.execution-tool-details').first().innerText(), /这是一段用于展示写入效果的示例内容/)
    const singleTitle = await single.locator('.execution-tool-link').boundingBox()
    const singleArrow = await expandSingle.boundingBox()
    assert.equal(await single.locator('.execution-step-status').count(), 0)
    assert.equal(await single.locator('.execution-operation-count').count(), 0, '单项操作不展示数量')
    assert.ok(singleArrow.x >= singleTitle.x + singleTitle.width && singleArrow.x - singleTitle.x - singleTitle.width <= 9, '单操作的导航不改变后置箭头位置')
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await page.screenshot({ path: join(output, `${name}-single-write.png`), animations: 'disabled' })
    await single.locator('.execution-tool-link').click()
    assert.equal(await expandSingle.getAttribute('aria-expanded'), 'true', '文件导航不改变详情展开选择')
    assert.equal(await single.locator('.tool-call-details').count(), 1, '单次写入也只有一个技术入口')
    await setPhase(page, 'single-command')
    const singleCommand = page.locator('.execution-tool[data-program]')
    await singleCommand.locator(':scope > .execution-tool-trigger').click()
    const mergedDetails = singleCommand.locator('.tool-call-details')
    assert.equal(await mergedDetails.count(), 1, '单条命令只保留一个技术详情入口')
    assert.equal(await mergedDetails.getAttribute('open'), null)
    await assertArrowHover(mergedDetails.locator(':scope > summary'), '.tool-disclosure-chevron', '.tool-call-label')
    await mergedDetails.locator(':scope > summary').focus()
    await page.keyboard.press('Space')
    const expectedSections = lang === 'en' ? ['Command parameters', 'Raw result', 'Complete call record'] : ['命令参数', '原始返回', '完整调用记录']
    assert.deepEqual(await mergedDetails.locator('.tool-section-heading > span').allTextContents(), expectedSections)
    assert.equal(await mergedDetails.locator('details').count(), 0, '展开后直接显示三组内容，不再套入口')
    assert.match(await mergedDetails.innerText(), /pwd/)
    assert.match(await mergedDetails.innerText(), /command_record/)
    await page.evaluate(() => {
      window.__copiedToolText = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => window.__copiedToolText.push(text) } })
    })
    await mergedDetails.locator('.tool-section').first().locator('.tool-copy').click()
    assert.deepEqual(await page.evaluate(() => JSON.parse(window.__copiedToolText.at(-1))), { command: 'pwd', timeout: 5000, run_in_background: false })
    assert.notEqual(await mergedDetails.getAttribute('open'), null)
    await setPhase(page, 'single-command-updated')
    assert.notEqual(await mergedDetails.getAttribute('open'), null, '流式补全保留合并详情已展开选择')
    assert.match(await mergedDetails.locator('.tool-section').nth(1).innerText(), /new-result/)
    await page.screenshot({ path: join(output, name + '-merged-command.png'), animations: 'disabled' })
    await mergedDetails.locator(':scope > summary').focus()
    await page.keyboard.press('Enter')
    await setPhase(page, 'single-command')
    assert.equal(await mergedDetails.getAttribute('open'), null, '用户收起后更新不重开')
    await verifyWorkflowNames()
    await setPhase(page, 'browser-history')
    const browserStep = page.locator('.execution-tool[data-program]')
    await browserStep.locator(':scope > .execution-tool-trigger').click()
    const browserResult = browserStep.locator('.tool-result-details')
    const browserSummary = browserResult.locator(':scope > summary')
    assert.equal(await browserResult.count(), 1, '浏览器记录只有一层结果折叠')
    assert.equal(await browserResult.getAttribute('open'), null, '浏览器操作记录默认收起')
    assert.equal(await browserResult.locator('pre').isVisible(), false, '原始 JSON 默认不可见')
    assert.equal(await browserResult.evaluate(node => getComputedStyle(node).borderRadius), '6px', '复用通用结果圆角')
    assert.equal(await browserResult.evaluate(node => getComputedStyle(node).padding), '10px 12px', '复用通用结果留白')
    await assertArrowHover(browserSummary, '.tool-disclosure-chevron', '.tool-result-title')
    await browserSummary.click()
    assert.equal(await browserResult.locator('pre').isVisible(), true)
    assert.match(await browserResult.locator('pre').innerText(), /页面标志/)
    await setPhase(page, 'browser-history-updated')
    assert.notEqual(await browserResult.getAttribute('open'), null, '记录更新保留已展开选择')
    assert.match(await browserResult.locator('pre').innerText(), /最新浏览器返回/)
    await browserSummary.focus()
    await page.keyboard.press('Enter')
    assert.equal(await browserResult.getAttribute('open'), null)
    await setPhase(page, 'browser-history')
    assert.equal(await browserResult.getAttribute('open'), null, '更新不能重开用户收起的记录')
    await page.screenshot({ path: join(output, name + '-browser-history-collapsed.png'), animations: 'disabled' })
    await browserSummary.focus()
    await page.keyboard.press('Space')
    assert.notEqual(await browserResult.getAttribute('open'), null, '键盘可以展开浏览器记录')
    await page.screenshot({ path: join(output, name + '-browser-history-expanded.png'), animations: 'disabled' })
    await setPhase(page, 'navigation')
    const fileLink = page.getByRole('button', { name: 'banner-assets/flag-cat.png', exact: true })
    const webLink = page.getByRole('button', { name: 'https://example.test/source', exact: true })
    await fileLink.waitFor()
    const assertNavigationArrow = async link => {
      const geometry = await link.evaluate(node => {
        const label = node.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(node)
        const visibleTextRight = Math.min(label.right, text.getBoundingClientRect().right)
        const row = node.parentElement
        const arrow = row.querySelector('.execution-tool-expand').getBoundingClientRect()
        return { gap: arrow.x - visibleTextRight, width: arrow.width, overflow: row.scrollWidth > row.clientWidth }
      })
      assert.ok(geometry.gap >= 0 && geometry.gap <= 9, '展开箭头紧跟可见文件名或网址')
      assert.ok(geometry.width > 0)
      assert.equal(geometry.overflow, false, '窄窗口中仍为展开箭头保留位置')
    }
    await assertNavigationArrow(fileLink)
    await assertNavigationArrow(webLink)
    await setPhase(page, 'navigation-long')
    const longLinks = page.locator('.execution-tool-navigation > .execution-tool-link')
    await longLinks.first().waitFor()
    for (const link of await longLinks.all()) {
      assert.equal(await link.evaluate(node => node.scrollWidth > node.clientWidth), true, '长文件名或网址会省略而不是挤走箭头')
      await assertNavigationArrow(link)
    }
    for (const phase of ['navigation-caption', 'navigation-caption-long']) {
      await setPhase(page, phase)
      const caption = page.locator('.execution-tool-navigation > .execution-tool-name')
      const path = page.locator('.execution-tool-navigation > .execution-tool-summary.execution-tool-link')
      await caption.waitFor()
      const priority = await caption.evaluate(node => {
        const text = document.createRange()
        text.selectNodeContents(node)
        const row = node.parentElement
        const style = getComputedStyle(row)
        const available = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 48
        return { actual: node.getBoundingClientRect().width, expected: Math.min(text.getBoundingClientRect().width, Math.max(0, available)) }
      })
      assert.ok(Math.abs(priority.actual - priority.expected) <= 1, '优先把可用空间给说明，不能因为长路径而提前压缩：' + JSON.stringify(priority))
      assert.equal(await path.evaluate(node => node.scrollWidth > node.clientWidth), true, '长路径先省略')
      assert.ok((await path.boundingBox()).width >= 16, '说明超长也保留路径导航')
      await assertNavigationArrow(path)
      if (phase === 'navigation-caption') await page.screenshot({ path: join(output, name + '-caption-priority.png'), animations: 'disabled' })
    }
    await setPhase(page, 'navigation')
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
    const fileResult = page.locator('.execution-tool-details .tool-result-details')
    assert.equal(await fileResult.getAttribute('open'), null, '文件结果也默认收起')
    // 标题行含独立复制按钮，点击展开箭头而非标题行几何中心。
    await fileResult.locator('.tool-result-chevron').click()
    assert.notEqual(await fileResult.getAttribute('open'), null)
    assert.match(await page.locator('.execution-tool-details').innerText(), /完成/)
    assert.equal(await fileRow.locator('.execution-tool-expand').getAttribute('aria-expanded'), 'true')
    assert.equal((await workspaceState()).view.navigation.id, navigationId + 1, '展开详情不导航')
    await page.screenshot({ path: join(output, name + '-navigation.png'), animations: 'disabled' })
    assert.equal(loads, 1, '回归期间不得重载页面并丢失隔离会话状态')
    await page.close()
  }
  assert.deepEqual(errors, [])
  process.stdout.write(`${process.env.EXECUTION_TRACE_SCENE === 'workflows' ? '工作流标题浏览器专项通过' : process.env.EXECUTION_TRACE_SCENE === 'navigation-copy' ? '执行记录网址复制浏览器专项通过' : '执行过程浏览器回归通过'}，截图：${output}\n`)
} finally {
  if (browser) await browser.close()
  await server.close()
}
