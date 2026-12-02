/**
 * [INPUT]: 真实会话页、搜索面板、贴底库与隔离预览运行时。
 * [OUTPUT]: 验证等价 Unicode 输入命中原文并准确高亮、不展示快捷键的菜单唤起、重复打开的焦点与关键词全选、快捷键说明，以及切换界面语言时复用在途历史扫描和已验证路径、后台文件显示名索引、隐藏前缀排除、工作区别名、跨正文/代码多段高亮，工具命中展开、截断输出补读及可见高亮，以及原有键盘和有界结果交互。
 * [POS]: 在宽窄窗口验证首批命中可跳转且追加结果保留选择；只使用假历史，不调用模型或真实工作区。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-conversation-search-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
const visibleMatch = query => {
  const range = [...(CSS.highlights.get('conversation-search') ?? [])][0]
  if (!range?.startContainer.isConnected || range.toString() !== query) return false
  const rect = range.getBoundingClientRect()
  const viewport = document.querySelector('.chat-scroll').getBoundingClientRect()
  const panel = document.querySelector('.conversation-search')?.getBoundingClientRect()
  const obscured = panel && rect.right > panel.left && rect.left < panel.right && rect.bottom > panel.top && rect.top < panel.bottom
  return rect.width > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom && rect.left >= viewport.left && rect.right <= viewport.right && !obscured
}
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1180, 420]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(20000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
    await page.goto(new URL('/test/session-controls-preview.html?scene=session&resource-locale', server.resolvedUrls.local[0]).href)
    await page.locator('textarea.composer-input').waitFor()
    await page.evaluate(async () => {
      const { installPreviewRuntime } = await import('/test/helpers/preview-runtime.ts')
      const { disconnect } = await import('/src/services/acp/index.ts')
      disconnect()
      const { useSessions: store } = await import('/src/features/sessions/store.ts')
      const id = 'preview-session'
      const messages = Array.from({ length: 24 }, (_, index) => ({
        id: 'latest-' + index, role: index % 2 ? 'assistant' : 'user', at: 100 + index,
        parts: [{ type: 'text', text: '用于保持阅读位置的正文。'.repeat(20) }],
      }))
      const oldest = { id: 'oldest', role: 'user', at: 1, parts: [{ type: 'text', text: '早期原文。'.repeat(80) + '早期关键词和另一个关键词。' }] }
      // 旧页在命中后仍有足够正文，读者停留时不会因底部分页哨兵露出而回到最新页。
      const firstPage = [oldest, ...messages.map((message, index) => ({ ...message, id: 'archive-' + index, at: oldest.at }))]
      const middle = { id: 'middle', role: 'assistant', at: 2, parts: [{ type: 'text', text: '这是**跨节点**关键词。\n\n下一段也有关键词。\n\n[链接文字](https://example.test/关键词)\n\n```ts\nconst answer = "代码关键词";\n```\n\n公式 $x^2 > y$ 后面的公式匹配。\n\n```text\n/workspace/report.md:12\n\n/workspace/sub/report.md\n/workspace/\n```\n\n文件后面的匹配。' }] }
      const toolOutput = '普通日志行。'.repeat(5000) + '\n尾部独有报错 EFAIL_TOOL_ONLY'
      const tools = {
        read: { id: 'read', name: 'Read', title: 'Read', kind: 'read', status: 'completed', startedAt: 1, input: { file_path: '/workspace/localized-label.md' }, output: JSON.stringify({ snapshotId: 'hidden-json-handle', text: '结构化返回独有正文', password: '[REDACTED]' }) },
        parent: { id: 'parent', name: 'ExecuteCode', title: '执行批次', kind: 'other', status: 'completed', startedAt: 1, input: { code: '父脚本定位内容' } },
        child: { id: 'child', parentToolCallId: 'parent', name: 'Bash', title: '执行构建', kind: 'execute', status: 'failed', startedAt: 2, input: { command: 'pnpm run check-tool-search', file_path: '/workspace/工具定位报告.md', sessionId: 'hidden-tool-session' }, output: toolOutput.slice(0, 1000), outputTruncated: true, outputLength: toolOutput.length },
        agent: { id: 'agent', name: 'Agent', title: '子代理', kind: 'other', status: 'completed', startedAt: 3, input: { prompt: '子代理任务定位内容' }, output: '子代理结果' },
      }
      middle.parts.push({ type: 'tool_call', toolCallId: 'parent' }, { type: 'tool_call', toolCallId: 'child' }, { type: 'tool_call', toolCallId: 'agent' }, { type: 'tool_call', toolCallId: 'read' })
      const toolReads = []
      const requests = []
      const fileReads = []
      let filesAvailable = false
      let incoming = null
      let eventSeq = 1
      const runtime = installPreviewRuntime(request => {
        if (request.method === 'initialize') return { protocolVersion: request.params.protocolVersion, agentCapabilities: {} }
        if (request.method === '_monkeyai/workspace/resolve') {
          const result = { sessionId: request.params.sessionId, items: request.params.paths.map(input => ({ input, status: 'resolved', path: input === '/workspace/' ? '.' : input.replace('/workspace/', ''), kind: input === '/workspace/' ? 'directory' : 'file' })) }
          return filesAvailable ? result : new Promise(resolve => fileReads.push(() => resolve(result)))
        }
        if (request.method === '_monkeyai/session/tool_output') { toolReads.push(request.params.toolCallId); return { output: toolOutput } }
        if (request.method === '_monkeyai/session/messages') {
          requests.push(request.params)
          const latest = [...messages, ...(incoming ? [incoming] : [])]
          const selected = request.params.cursor === 'older' && request.params.direction === 'newer' ? latest : request.params.cursor === 'oldest' ? (request.params.direction === 'newer' ? [middle] : firstPage) : request.params.cursor === 'older' ? [middle] : latest
          return {
            session: { id, cwd: '/workspace', mode: 'auto', status: 'idle', createdAt: '', updatedAt: '' },
            messages: selected, toolCalls: selected.includes(middle) ? tools : {}, eventSeq,
            olderCursor: selected === latest ? 'older' : selected[0] === middle ? 'oldest' : null,
            newerCursor: selected === latest ? null : selected[0] === middle ? 'older' : 'oldest',
          }
        }
        return {}
      })
      store.setState(state => ({ ready: true, views: { ...state.views, [id]: { ...state.views[id], status: 'idle', queue: { paused: false, messages: [] }, messages, olderCursor: 'older', newerCursor: null } } }))
      // 一次完整扫描建立一次订阅。阅读区分页及新增消息的增量补读各自独立。
      const scans = []
      const watch = store.getState().watchSearch
      store.setState({ watchSearch: (id, changed) => { scans.push(id); return watch(id, changed) } })
      window.conversationSearch = { store, requests, scans, toolReads, fileReads, completeFiles() { filesAvailable = true; fileReads.splice(0).forEach(resolve => resolve()) }, original: store.getState().views[id].messages, append(text, seq) {
        incoming = { id: 'incoming', role: 'assistant', at: 200, parts: [{ type: 'text', text }] }
        eventSeq = seq
        runtime.notify('_monkeyai/session/message', { sessionId: id, message: incoming, eventSeq })
      } }
    })
    const scroller = page.locator('.chat-scroll')
    await page.waitForFunction(() => {
      const node = document.querySelector('.chat-scroll')
      return node && node.scrollHeight - node.clientHeight - node.scrollTop < 3
    })
    await scroller.hover()
    await page.mouse.wheel(0, -500)
    await page.waitForFunction(() => {
      const node = document.querySelector('.chat-scroll')
      return node.scrollHeight - node.clientHeight - node.scrollTop > 200
    })
    const before = await scroller.evaluate(node => node.scrollTop)
    const input = page.getByRole('textbox', { name: '搜索当前对话' })
    const tools = page.locator('.workbench-tool-button')
    const panelCount = await page.locator('.workbench-pane').count()
    await tools.click()
    const searchAction = page.getByRole('menuitem', { name: '搜索', exact: true })
    assert.equal(await searchAction.locator('kbd').count(), 0, '菜单不展示快捷键')
    await page.screenshot({ path: join(output, width + '-search-menu.png'), animations: 'disabled' })
    await searchAction.click()
    await page.waitForFunction(() => document.activeElement?.matches('.conversation-search-input'))
    assert.equal(await page.locator('.workbench-pane').count(), panelCount, '搜索不得打开工作台面板')
    assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - before) < 2, '菜单搜索不能改变阅读位置')
    await input.press('Escape')
    await page.waitForFunction(() => document.activeElement?.matches('.workbench-tool-button'))
    assert.equal(await page.locator('[role="search"]').count(), 0, '菜单唤起的搜索也能用 Esc 关闭')
    await page.keyboard.press('Control+f')
    await input.fill('关键词')
    await page.waitForFunction(() => window.conversationSearch.fileReads.length > 0)
    assert.equal(await page.locator('[data-message-id="middle"]').count(), 0, '文件名索引不得渲染旧正文')
    const reads = await page.evaluate(() => window.conversationSearch.requests.length)
    await page.evaluate(() => window.resourceLocalePreview.setLocale('ar'))
    const arInput = page.getByRole('textbox', { name: 'بحث في المحادثة' })
    await arInput.waitFor()
    assert.equal(await arInput.inputValue(), '关键词')
    assert.ok(await arInput.evaluate(node => node === document.activeElement))
    assert.equal(await arInput.evaluate(node => node.closest('[role="search"]').getBoundingClientRect().left >= 0), true)
    await page.evaluate(() => window.conversationSearch.completeFiles())
    try {
      await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 5)
    } catch (error) {
      console.log('搜索诊断', await page.evaluate(() => ({ ready: window.conversationSearch.store.getState().ready, requests: window.conversationSearch.requests, panel: document.querySelector('.conversation-search')?.textContent })), errors)
      await page.screenshot({ path: join(output, width + '-search.png'), animations: 'disabled' })
      throw error
    }
    assert.equal(await page.evaluate(() => window.conversationSearch.requests.length), reads, '切换语言不得重新扫描历史')
    assert.match(await page.locator('.conversation-search-status').innerText(), /نتائج/)
    await page.evaluate(() => window.resourceLocalePreview.setLocale('zh-CN'))
    await input.waitFor()
    assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - before) < 2, '搜索不能改变阅读位置')
    assert.equal(await page.evaluate(() => window.conversationSearch.original === window.conversationSearch.store.getState().views['preview-session'].messages), true)
    assert.equal(await page.locator('[data-message-id="oldest"]').count(), 0, '搜索结果不能自动刷入正文')
    const bounds = await page.locator('.conversation-search').boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, '窄窗口搜索面板不能越界')

    await page.locator('.conversation-search-result').filter({ hasText: '早期关键词' }).first().click()
    await page.locator('[data-message-id="oldest"][data-search-match]').waitFor()
    await page.waitForFunction(() => CSS.highlights.get('conversation-search')?.size === 1)
    const highlight = await page.evaluate(() => {
      const range = [...CSS.highlights.get('conversation-search')][0]
      const rect = range.getBoundingClientRect()
      const bounds = document.querySelector('.chat-scroll').getBoundingClientRect()
      return { text: range.toString(), visible: rect.top >= bounds.top && rect.bottom <= bounds.bottom }
    })
    assert.equal(highlight.text, '关键词')
    assert.equal(highlight.visible, true, '必须滚到展开后的具体匹配而非消息开头')
    assert.equal(await page.locator('[data-message-id="oldest"] .user-message-content').count(), 1)
    await page.evaluate(() => { window.conversationSearch.reading = window.conversationSearch.store.getState().views['preview-session'].messages })
    const oldScroll = await scroller.evaluate(node => node.scrollTop)
    await page.evaluate(() => window.conversationSearch.append('实时新增关键词', 2))
    try {
      await page.waitForFunction(() => document.querySelector('.conversation-search-status')?.textContent.includes('6'))
    } catch (error) {
      console.log('实时搜索诊断', await page.evaluate(() => ({ status: document.querySelector('.conversation-search')?.textContent, ready: window.conversationSearch.store.getState().ready, messages: window.conversationSearch.store.getState().views['preview-session']?.messages.map(item => item.id), requests: window.conversationSearch.requests })), errors)
      throw error
    }
    await page.evaluate(() => window.conversationSearch.append('实时新增关键词，继续关键词', 3))
    await page.waitForFunction(() => document.querySelector('.conversation-search-status')?.textContent.includes('7'))
    assert.equal(await page.evaluate(() => window.conversationSearch.reading === window.conversationSearch.store.getState().views['preview-session'].messages), true)
    assert.equal(await page.evaluate(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch.messageId), 'oldest')
    assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - oldScroll) < 2, '后台新增和流式更新不能移动旧历史')
    await input.press('Shift+Enter')
    try {
      await page.waitForFunction(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch?.messageId === 'middle')
    } catch (error) {
      console.log('切页选择诊断', await page.evaluate(() => ({ panel: document.querySelector('.conversation-search')?.textContent, match: window.conversationSearch.store.getState().views['preview-session'].searchMatch, ids: window.conversationSearch.store.getState().views['preview-session'].messages.map(item => item.id), requests: window.conversationSearch.requests })))
      throw error
    }
    await page.locator('[data-message-id="middle"][data-search-match]').waitFor()
    await input.fill('跨节点关键词')
    try {
      await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1, null, { timeout: 5000 })
    } catch (error) {
      console.log('工具接入后的正文索引诊断', await page.evaluate(async () => {
        const { searchText } = await import('/src/features/sessions/conversation-search.ts')
        const view = window.conversationSearch.store.getState().views['preview-session']
        return { panel: document.querySelector('.conversation-search')?.textContent, messages: view.messages.map(message => ({ id: message.id, text: searchText(message).slice(0, 200) })), calls: Object.keys(view.toolCalls) }
      }), errors)
      throw error
    }
    await input.press('Enter')
    try {
      await page.waitForFunction(() => [...(CSS.highlights.get('conversation-search') ?? [])][0]?.toString() === '跨节点关键词')
    } catch (error) {
      console.log('显示名索引定位诊断', await page.evaluate(() => ({ panel: document.querySelector('.conversation-search')?.textContent, match: window.conversationSearch.store.getState().views['preview-session'].searchMatch, ranges: [...(CSS.highlights.get('conversation-search') ?? [])].map(range => range.toString()), body: document.querySelector('[data-message-id="middle"]')?.textContent })))
      throw error
    }
    await input.fill('代码关键词')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    await input.press('Enter')
    try {
      await page.waitForFunction(() => [...(CSS.highlights.get('conversation-search') ?? [])][0]?.toString() === '代码关键词')
    } catch (error) {
      console.log('代码定位诊断', await page.locator('[data-message-id="middle"]').evaluate(node => ({ html: node.innerHTML.slice(0, 16000), shadows: [...node.querySelectorAll('*')].filter(item => item.shadowRoot).map(item => ({ tag: item.tagName, html: item.shadowRoot.innerHTML.slice(0, 16000) })) })))
      throw error
    }
    const codeHighlight = await page.evaluate(() => {
      const range = [...CSS.highlights.get('conversation-search')][0]
      return { inCode: Boolean(range.startContainer.parentElement.closest('pre, code, [data-line]')), background: getComputedStyle(range.startContainer.parentElement, '::highlight(conversation-search)').backgroundColor }
    })
    assert.ok(codeHighlight.inCode, '高亮必须落在代码行内')
    assert.notEqual(codeHighlight.background, 'rgba(0, 0, 0, 0)', '代码高亮必须有可见底色')
    await input.fill('链接文字 const')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    await input.press('Enter')
    try {
      await page.waitForFunction(() => {
        const ranges = [...(CSS.highlights.get('conversation-search') ?? [])]
        return ranges.length === 2 && ranges[0].toString() === '链接文字' && ranges[1].toString() === 'const'
      })
    } catch (error) {
      console.log('跨代码短语诊断', await page.evaluate(() => ({ panel: document.querySelector('.conversation-search')?.textContent, match: window.conversationSearch.store.getState().views['preview-session'].searchMatch, ranges: [...(CSS.highlights.get('conversation-search') ?? [])].map(range => ({ text: range.toString(), shadow: range.startContainer.getRootNode() instanceof ShadowRoot })), body: document.querySelector('[data-message-id="middle"]')?.textContent })))
      throw error
    }
    const multiRoot = await page.evaluate(() => [...CSS.highlights.get('conversation-search')].map(range => ({ inCode: Boolean(range.startContainer.parentElement.closest('pre, code, [data-line]')), background: getComputedStyle(range.startContainer.parentElement, '::highlight(conversation-search)').backgroundColor })))
    assert.deepEqual(multiRoot.map(item => item.inCode), [false, true])
    assert.ok(multiRoot.every(item => item.background !== 'rgba(0, 0, 0, 0)'), '每段高亮都必须可见')
    await input.fill('公式匹配')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    await input.press('Enter')
    await page.waitForFunction(() => [...(CSS.highlights.get('conversation-search') ?? [])][0]?.toString() === '公式匹配')
    await input.fill('文件后面的匹配')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    await input.press('Enter')
    await page.waitForFunction(() => [...(CSS.highlights.get('conversation-search') ?? [])][0]?.toString() === '文件后面的匹配')
    await page.locator('[data-message-id="middle"] .markdown-file-name').first().waitFor()
    assert.deepEqual(await page.locator('[data-message-id="middle"] .markdown-file-name').allTextContents(), ['report.md:12', 'sub/report.md', '当前工作区'])
    await input.fill('当前工作区')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    await input.press('Enter')
    await page.waitForFunction(() => [...(CSS.highlights.get('conversation-search') ?? [])][0]?.toString() === '当前工作区')
    await input.fill('/workspace')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 2)
    assert.deepEqual(await page.locator('.conversation-search-role').allTextContents(), ['工具调用', '工具调用'], '仅两个工具参数中的可见路径可命中，正文隐藏前缀不得计数')
    await input.fill('report.md')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 2)
    await page.locator('.conversation-search-result').nth(1).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch?.occurrence === 1)
    await page.waitForFunction(() => {
      const range = [...(CSS.highlights.get('conversation-search') ?? [])][0]
      return range?.toString() === 'report.md' && range.startContainer.parentElement.closest('.markdown-file-name')?.textContent === 'sub/report.md'
    })
    const beforeTools = await scroller.evaluate(node => node.scrollTop)
    await input.fill('尾部独有报错')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    assert.ok(await page.evaluate(() => window.conversationSearch.toolReads.length > 0), '后台索引应补读截断工具输出')
    assert.equal(await page.locator('[data-search-tool-call]').count(), 0, '后台搜索不得先展开工具')
    assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - beforeTools) < 2, '工具搜索不得自行移动阅读位置')
    for (const query of ['尾部独有报错', 'check-tool-search', '工具定位报告.md', '父脚本定位内容', '子代理任务定位内容', '结构化返回独有正文', '读取文件']) {
      await input.fill(query)
      await page.waitForFunction(query => document.querySelectorAll('.conversation-search-result').length === 1 && document.querySelector('.conversation-search-excerpt mark')?.textContent === query, query)
      assert.equal(await page.locator('.conversation-search-role').first().textContent(), '工具调用')
      await input.press('Enter')
      try { await page.waitForFunction(visibleMatch, query) } catch (error) {
        console.log('工具可见定位诊断', query, await page.evaluate(() => ({
          match: window.conversationSearch.store.getState().views['preview-session'].searchMatch,
          traces: [...document.querySelectorAll('.execution-trace, .execution-tool')].map(element => ({ state: element.getAttribute('data-state'), text: element.textContent.slice(0, 200) })),
          message: document.querySelector('[data-message-id="middle"]')?.textContent?.slice(0, 300),
          records: [...document.querySelectorAll('[data-search-tool-call]')].map(element => ({ data: { ...element.dataset }, length: element.textContent.length, rect: element.getBoundingClientRect().toJSON(), overflow: getComputedStyle(element).overflow, whiteSpace: getComputedStyle(element).whiteSpace })),
          ranges: [...(CSS.highlights.get('conversation-search') ?? [])].map(range => ({ text: range.toString(), rect: range.getBoundingClientRect().toJSON() })),
          scroll: document.querySelector('.chat-scroll')?.getBoundingClientRect().toJSON(),
        })), errors)
        throw error
      }
    }
    await page.locator('.subagent-step > .execution-tool-trigger').click()
    await page.waitForFunction(() => document.querySelectorAll('[data-search-tool-call]').length === 0)
    await input.fill('子代理结果')
    await page.waitForFunction(() => document.querySelector('.conversation-search-excerpt mark')?.textContent === '子代理结果')
    await input.press('Enter')
    await page.waitForFunction(visibleMatch, '子代理结果')
    await page.screenshot({ path: join(output, width + '-tool-search.png'), animations: 'disabled' })
    await input.fill('hidden-json-handle')
    await page.waitForFunction(() => /共找到\s*0\s*处/.test(document.querySelector('.conversation-search-status')?.textContent ?? ''))
    await input.fill('hidden-tool-session')
    await page.waitForFunction(() => /共找到\s*0\s*处/.test(document.querySelector('.conversation-search-status')?.textContent ?? ''))
    await input.fill('不存在的词')
    await page.waitForFunction(() => !CSS.highlights.has('conversation-search'))
    assert.equal(await page.locator('[data-search-match]').count(), 0, '换词必须清除旧目标轮廓')
    assert.equal(await page.evaluate(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch), undefined)
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 0)
    const afterFilesScroll = await scroller.evaluate(node => node.scrollTop)
    await input.fill('文件后面的匹配')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - afterFilesScroll) < 2, '换词不能自动定位')
    await input.press('Enter')
    await page.waitForFunction(() => [...(CSS.highlights.get('conversation-search') ?? [])][0]?.toString() === '文件后面的匹配')
    await input.fill('')
    await page.waitForFunction(() => !CSS.highlights.has('conversation-search'))
    assert.equal(await page.locator('[data-search-match]').count(), 0, '清空输入也必须清除目标轮廓')
    await input.fill('文件后面的匹配')
    await page.waitForFunction(() => document.querySelectorAll('.conversation-search-result').length === 1)
    await page.getByRole('button', { name: '关闭搜索（Esc）', exact: true }).focus()
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('[role="search"]').count(), 0, '关闭按钮的回车必须执行关闭')
    assert.equal(await page.evaluate(() => CSS.highlights.has('conversation-search')), false)
    await page.keyboard.press('Control+f')
    await input.waitFor()
    await page.evaluate(() => window.conversationSearch.append('大量关键词 '.repeat(5000), 4))
    await page.evaluate(() => {
      const panel = document.querySelector('.conversation-search')
      const observer = new MutationObserver(() => {
        const first = panel.querySelector('.conversation-search-result')
        if (first?.querySelector('mark')?.textContent !== '大量关键词') return
        window.firstBatchSize = Number(first.closest('li').getAttribute('aria-setsize'))
        observer.disconnect()
        first.click()
      })
      observer.observe(panel, { childList: true, subtree: true, characterData: true })
    })
    await input.fill('大量关键词')
    await page.waitForFunction(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch?.occurrence === 0)
    assert.ok(await page.evaluate(() => window.firstBatchSize > 0 && window.firstBatchSize < 5000), '不等五千处算完即可跳到首项')
    await page.waitForFunction(() => document.querySelector('.conversation-search-results li')?.getAttribute('aria-setsize') === '5000')
    assert.equal(await page.locator('.conversation-search-results li:first-child button').getAttribute('aria-current'), 'true', '追加不能改变首项选择')
    await input.press('Shift+Enter')
    await page.waitForFunction(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch?.occurrence === 4999)
    await page.waitForFunction(() => !document.querySelector('.conversation-search-status')?.textContent.includes('仍在搜索'))
    const scansStarted = await page.evaluate(() => window.conversationSearch.scans.length)
    for (const language of ['en-US', 'zh-TW', 'ja-JP', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar', 'zh-CN']) {
      await page.evaluate(lang => window.resourceLocalePreview.setLocale(lang), language)
      await page.waitForFunction(lang => {
        const count = new Intl.NumberFormat(lang).format(5000)
        return document.documentElement.lang === lang && document.querySelector('.conversation-search-pages')?.textContent.includes(count)
      }, language)
      assert.equal(await page.getByRole('search').getByRole('textbox').inputValue(), '大量关键词')
      assert.equal(await page.locator('.conversation-search-result[aria-current=true] mark').innerText(), '大量关键词')
      assert.equal(await page.evaluate(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch?.occurrence), 4999)
      assert.equal(await page.evaluate(() => window.conversationSearch.scans.length), scansStarted, language + ' 切换后重启扫描')
    }
    assert.ok(await page.locator('.conversation-search-result').count() <= 20)
    await page.getByRole('button', { name: '上一页', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.conversation-search-results li')?.getAttribute('aria-posinset') === '4961')
    assert.equal(await page.evaluate(() => window.conversationSearch.store.getState().views['preview-session'].searchMatch?.occurrence), 4999, '结果分页按钮不得触发正文定位')
    await page.waitForFunction(() => {
      const range = [...(CSS.highlights.get('conversation-search') ?? [])][0]
      if (range?.toString() !== '大量关键词') return false
      const rect = range.getBoundingClientRect()
      const bounds = document.querySelector('.chat-scroll').getBoundingClientRect()
      return rect.top >= bounds.top && rect.bottom <= bounds.bottom
    })
    await input.press('Escape')
    assert.equal(await page.locator('[role="search"]').count(), 0)
    assert.equal(await page.evaluate(() => CSS.highlights.has('conversation-search')), false)
    await page.keyboard.press('Meta+f')
    await input.waitFor()
    const searchValue = await input.inputValue()
    await tools.click()
    await searchAction.click()
    await page.waitForFunction(() => {
      const input = document.querySelector('.conversation-search-input')
      return input === document.activeElement && input.selectionStart === 0 && input.selectionEnd === input.value.length
    })
    assert.equal(await input.inputValue(), searchValue, '重复从菜单打开不得清空关键词')
    assert.deepEqual(errors, [])
    await page.screenshot({ path: join(output, width + '.png'), animations: 'disabled' })

    await page.evaluate(() => window.conversationSearch.append('😀 Cafe\u0301 / 한', 5))
    for (const [query, original] of [['CAFÉ', 'Cafe\u0301'], ['한', '한']]) {
      await input.fill(query)
      await page.waitForFunction(value => document.querySelector('.conversation-search-result mark')?.textContent === value, original)
      await input.press('Enter')
      await page.waitForFunction(value => [...(CSS.highlights.get('conversation-search') ?? [])].map(range => range.toString()).join('') === value, original)
    }

    const english = width === 420
    await page.goto(new URL('/test/session-controls-preview.html?scene=session&settings=shortcuts' + (english ? '&lang=en&dark' : ''), server.resolvedUrls.local[0]).href)
    const heading = page.getByRole('heading', { name: english ? 'Conversation search' : '对话搜索', exact: true })
    await heading.waitFor()
    const shortcuts = page.locator('section').filter({ has: heading })
    assert.equal(await shortcuts.locator('li').count(), 4)
    const keys = await shortcuts.locator('li').allTextContents()
    assert.match(keys[0], /F/)
    assert.match(keys[1], /(?:Enter|↵)/)
    assert.match(keys[2], /(?:Shift|⇧).*(?:Enter|↵)/)
    assert.match(keys[3], /Esc/)
    assert.equal(await shortcuts.getByRole('button').count(), 0, '固定搜索按键只读，不提供无效的改键按钮')
    assert.deepEqual(errors, [])
    await heading.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(output, width + '-search-shortcuts.png'), animations: 'disabled' })
    await page.close()
  }
  process.stdout.write('通过：工具菜单打开、重复打开聚焦全选、Esc 恢复焦点、中英文快捷键说明，以及后台文件显示名、隐藏前缀排除、工作区别名、跨正文/代码多段可见高亮、工具全文与嵌套/子代理展开定位，以及换词、按钮回车和五千处命中的宽窄窗口交互。截图：' + output + '\n')
} finally {
  await browser?.close()
  await server.close()
}
