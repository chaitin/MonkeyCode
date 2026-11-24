/**
 * [INPUT]: 真实会话页、输入框、发送编排和贴底库，生产 CSS 与隔离预览运行时。
 * [OUTPUT]: 验证真实点击/Enter 发送时气泡动画完整可见、发送后靠上但不贴顶、收起调用后提问不下移、插队等待和正式回执不弹跳、短回复与插队共用原留白、长回复继续跟随、快速/延迟回执、多行输入收缩、窗口改高与手动退出；历史导航清除留白。
 * [POS]: node apps/web/test/transcript-scroll.browser.mjs；只替换入队应答，不调用模型或真实工作区。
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
const output = mkdtempSync(join(tmpdir(), 'monkeyai-transcript-scroll-'))
const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, reducedMotion })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
    await page.goto(new URL('/test/session-controls-preview.html?scene=session', server.resolvedUrls.local[0]).href)
    const scroller = page.locator('.chat-scroll')
    const input = page.locator('textarea.composer-input')
    await input.waitFor()
    await page.evaluate(async () => {
      const { useSessions: store } = await import('/src/features/sessions/store.ts')
      const { createSessionSender, reconcileSendArrival } = await import('/src/features/sessions/submission.ts')
      const id = 'preview-session'
      const view = () => store.getState().views[id]
      const patch = changes => store.setState(state => ({ views: { ...state.views, [id]: reconcileSendArrival({ ...state.views[id], ...changes }) } }))
      let slow = false, accept, sequence = 0
      const arrivals = []
      const animate = Element.prototype.animate
      Element.prototype.animate = function (...args) {
        const animation = animate.apply(this, args)
        if (this.classList.contains('message-arrival-snapshot')) {
          const record = { started: performance.now(), duration: animation.effect.getTiming().duration }
          arrivals.push(record)
          animation.finished.then(
            () => Object.assign(record, { finished: true, elapsed: performance.now() - record.started }),
            () => Object.assign(record, { finished: false, elapsed: performance.now() - record.started }),
          )
        }
        return animation
      }
      store.setState({ send: createSessionSender({
        epoch: () => 0, current: () => true, view,
        patch: (_id, update) => store.setState(state => ({ views: { ...state.views, [id]: update(state.views[id]) } })),
        latest: async () => { throw new Error('此场景已经在最新区间') },
        queue: async request => {
          if (view().status === 'running') {
            patch({ queue: { paused: false, messages: [{ id: request.id, text: request.text, attachments: [], steer: { state: 'pending', order: 1 } }] } })
            return
          }
          if (slow) await new Promise(resolve => { accept = resolve })
          patch({ status: 'running', messages: [...view().messages, { id: request.id, queueMessageId: request.id, role: 'user', at: Date.now(), parts: [{ type: 'text', text: request.text }] }] })
        },
      }) })
      patch({ status: 'idle', queue: { paused: false, messages: [] }, olderCursor: null, newerCursor: null, messages: Array.from({ length: 36 }, (_, i) => ({
        id: `history-${i}`, role: i % 2 ? 'assistant' : 'user', at: Date.now(),
        parts: [{ type: 'text', text: `第 ${i + 1} 条历史消息。\n\n${'这段正文用于验证长会话里的阅读位置。'.repeat(12)}` }],
      })) })
      window.transcriptScroll = {
        arrivals,
        showCall: () => {
          const call = { id: 'call', name: 'Bash', title: 'Bash', status: 'completed', input: { command: 'pwd', description: '查看核心类型与接口' }, output: Array.from({ length: 50 }, (_, i) => '记录 ' + i).join('\n') }
          patch({ toolCalls: { call }, messages: [...view().messages, { id: 'running-tools', role: 'assistant', at: Date.now(), parts: [{ type: 'tool_call', toolCallId: call.id }] }] })
        },
        confirmSteer: () => {
          const [message] = view().queue.messages
          patch({ queue: { paused: false, messages: [] }, messages: [...view().messages, { id: 'confirmed-steer', role: 'user', queueMessageId: message.id, origin: { type: 'steer', state: 'received' }, at: Date.now(), parts: [{ type: 'text', text: message.text }] }] })
        },
        idle: () => patch({ status: 'idle' }),
        slow: () => { slow = true },
        accept: () => { slow = false; accept() },
        submission: () => view().submission?.id,
        appendReply: (paragraphs = 12) => patch({ status: 'running', messages: [...view().messages, { id: `reply-${++sequence}`, role: 'assistant', at: Date.now(), parts: [{ type: 'text', text: '新增回复内容。\n\n'.repeat(paragraphs) }] }] }),
        navigate: () => store.getState().revealMessage(id, 'history-2', null),
      }
    })
    const bottom = () => page.waitForFunction(() => {
      const node = document.querySelector('.chat-scroll')
      return node && node.scrollHeight - node.clientHeight - node.scrollTop <= 2
    })
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const up = async () => {
      await scroller.hover()
      await page.mouse.wheel(0, -650)
      await page.waitForFunction(() => {
        const node = document.querySelector('.chat-scroll')
        return node.scrollHeight - node.clientHeight - node.scrollTop > 300
      })
      await settle()
      await page.locator('.chat-latest-button').waitFor()
    }
    const position = () => scroller.evaluate(node => node.scrollTop)
    const userTop = () => page.evaluate(() => {
      const node = document.querySelector('.chat-scroll')
      const row = [...node.querySelectorAll('[data-role="user"][data-message-id]')].at(-1)
      return row.getBoundingClientRect().top - node.getBoundingClientRect().top
    })
    const anchored = async () => {
      await bottom()
      await page.locator('.message-arrival-snapshot').waitFor({ state: 'detached' })
      await page.waitForFunction(() => {
        const node = document.querySelector('.chat-scroll')
        const row = [...node.querySelectorAll('[data-role="user"][data-message-id]')].at(-1)
        const offset = Math.max(48, Math.min(112, node.clientHeight * 0.18))
        return row && Math.abs(row.getBoundingClientRect().top - node.getBoundingClientRect().top - offset) < 3
      }).catch(async error => {
        console.error('发送定位几何', await page.evaluate(() => {
          const node = document.querySelector('.chat-scroll'), content = node.querySelector('.chat-history-reveal')
          const row = [...node.querySelectorAll('[data-role="user"][data-message-id]')].at(-1)
          return { height: node.clientHeight, scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, padding: getComputedStyle(content).paddingBottom, contentHeight: content.getBoundingClientRect().height, userTop: row.getBoundingClientRect().top - node.getBoundingClientRect().top }
        }))
        throw error
      })
    }
    const bottomSpace = () => page.locator('.chat-history-reveal').evaluate(node => node.getBoundingClientRect().bottom - node.lastElementChild.getBoundingClientRect().top)
    const arrived = async count => {
      const arrivals = await page.evaluate(() => window.transcriptScroll.arrivals)
      if (reducedMotion === 'reduce') { assert.deepEqual(arrivals, []); return }
      assert.equal(arrivals.length, count, '每次发送只播放一次入场动画')
      const last = arrivals.at(-1)
      assert.equal(last.finished, true, '发送操作本身不能取消动画：' + JSON.stringify(last))
      assert.ok(last.elapsed >= last.duration - 50, '动画必须完整播放，不能只闪过一帧：' + JSON.stringify(last))
    }
    const keepsReading = async () => {
      const before = await position()
      await page.evaluate(() => window.transcriptScroll.appendReply())
      await settle()
      assert.ok(Math.abs(await position() - before) < 2, '后台回复不能把用户从历史拉回底部')
    }

    await bottom()
    await up()
    await keepsReading()
    // 本轮结束后发送；运行中发送只入队，不会出现提交占位。
    await page.evaluate(() => window.transcriptScroll.idle())
    // 同一微任务内完成入队；发送中的占位可能根本不提交到 DOM。
    await input.fill('快速发送后抬到上方，但不贴顶')
    await input.press('Enter')
    await anchored()
    await arrived(1)
    assert.equal(await input.inputValue(), '')
    const sentTop = await userTop()
    const initialSpace = await bottomSpace()
    await page.evaluate(() => window.transcriptScroll.appendReply(1))
    await bottom()
    assert.ok(Math.abs(await userTop() - sentTop) < 3, '短回复在下方展开，不逐字推走新消息')
    assert.ok(await bottomSpace() < initialSpace, '回复占用下方留白，不叠加空白')
    const original = page.locator('[data-role="user"][data-message-id]').last()
    const originalId = await original.getAttribute('data-message-id')
    await input.fill('再看看')
    await input.press('Enter')
    await page.locator('[data-message-id^="steer:"]').filter({ hasText: '再看看' }).waitFor()
    await arrived(1)
    await page.evaluate(() => window.transcriptScroll.confirmSteer())
    await page.locator('[data-message-id="confirmed-steer"]').filter({ hasText: '再看看' }).waitFor()
    await bottom()
    await settle()
    const originalTop = await scroller.locator('[data-message-id="' + originalId + '"]').evaluate(row => row.getBoundingClientRect().top - row.closest('.chat-scroll').getBoundingClientRect().top)
    assert.ok(Math.abs(originalTop - sentTop) < 3, '插队追加在后面，不能拉回历史或再次上顶')
    await arrived(1)
    await page.screenshot({ path: join(output, `${reducedMotion}-anchored.png`), animations: 'disabled' })
    await page.evaluate(() => window.transcriptScroll.appendReply())
    await bottom()
    assert.equal(await bottomSpace(), 24, '长回复填满留白后恢复普通底边距')
    await up()
    await keepsReading()

    // 高输入框在发送时收缩，消息区与内容会在同一次提交改变尺寸。
    await page.evaluate(() => window.transcriptScroll.idle())
    await input.fill(Array.from({ length: 12 }, (_, i) => `多行草稿 ${i + 1}`).join('\n'))
    await page.evaluate(() => window.transcriptScroll.slow())
    await page.locator('.composer-send').click()
    await page.waitForFunction(() => Boolean(window.transcriptScroll.submission()))
    await settle()
    await arrived(1)
    assert.equal(await page.locator('[data-message-id^="submission:"]').count(), 0)
    assert.ok(await page.locator('.pending-item[role="status"]').isVisible())
    await page.evaluate(() => window.transcriptScroll.accept())
    await page.waitForFunction(() => !window.transcriptScroll.submission())
    await anchored()
    await arrived(2)

    // 连续发送重新预留阅读空间；点击和 Enter 走同一行为，改高窗口也保留上方间距。
    await page.evaluate(() => window.transcriptScroll.idle())
    await input.fill('再次发送')
    await page.locator('.composer-send').click()
    await anchored()
    await arrived(3)
    await page.setViewportSize({ width: 1180, height: 960 })
    await anchored()
    await page.setViewportSize({ width: 720, height: 680 })
    await anchored()
    await page.evaluate(() => window.transcriptScroll.appendReply())
    await bottom()
    assert.equal(await page.locator('.chat-latest-button').count(), 0)
    await page.evaluate(() => window.transcriptScroll.navigate())
    await page.waitForFunction(() => {
      const node = document.querySelector('.chat-scroll')
      const row = node.querySelector('[data-message-id="history-2"]')
      return row && Math.abs(row.getBoundingClientRect().top - node.getBoundingClientRect().top - 12) < 3
    })
    assert.equal(await bottomSpace(), 24, '历史导航不保留发送留白')
    await page.evaluate(() => window.transcriptScroll.idle())
    await input.fill('查看项目代码结构')
    await input.press('Enter')
    await anchored()
    await page.evaluate(() => window.transcriptScroll.showCall())
    const call = page.locator('[data-message-id="running-tools"] button.execution-tool-trigger')
    await call.click({ trial: true })
    const before = await userTop()
    await call.click()
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('.execution-viewport')).maxHeight) > 208)
    await call.click()
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.execution-viewport')).maxHeight === '208px')
    await settle()
    const after = await userTop()
    assert.ok(Math.abs(after - before) < 3, '收起调用不推低已上移的提问：' + before + ' → ' + after)
    assert.deepEqual(errors, [])
    await page.screenshot({ path: join(output, `${reducedMotion}.png`), animations: 'disabled' })
    await page.close()
  }
  process.stdout.write(`通过：真实回车/点击发送动画完整播放、发送上移留白、短回复保持位置、长回复跟随、快速/延迟回执、多行输入收缩、窗口变化、手动退出和历史导航，以及减少动态效果。截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
