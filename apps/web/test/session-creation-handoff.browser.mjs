/**
 * [INPUT]: 真实创建页、会话页、历史读取与生产样式；只替换宿主和 ACP 应答，禁用文件监听以隔离并行编辑。
 * [OUTPUT]: 创建页入场落定后逐帧验证首条消息提交快于路由或仍在提交时均不隐藏已显示的正文图片，定位真实阅读列而不匹配只读动画快照，不因创建交接重读历史；重连和重开仍正常读取。
 * [POS]: node apps/web/test/session-creation-handoff.browser.mjs；覆盖宽窄窗口与减少动态效果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error',
  plugins: [{
    name: 'creation-handoff-fixture', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/test/session-controls-preview.ts')) return
      const store = '  useSessions.setState({\n    // 侧栏'
      const router = 'const router = createMemoryRouter(routes, { initialEntries })'
      assert.ok(source.includes(store) && source.includes(router))
      return source.replace(store, '  window.handoffRealOpen = useSessions.getState().open;\n' + store)
        .replace(router, router + '\nwindow.handoffRouter = router')
    },
  }],
  server: { host: '127.0.0.1', port: 0, watch: null },
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1440, 390]) {
    for (const submitted of [true, false]) {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
        await page.goto(new URL('/test/session-controls-preview.html?scene=session-creation', server.resolvedUrls.local[0]).href)
        await page.getByRole('status').filter({ hasText: '正在创建任务' }).waitFor().catch(async error => {
          console.error(JSON.stringify({ url: page.url(), errors, body: (await page.locator('body').innerText()).slice(0,1600) }))
          throw error
        })
        await page.evaluate(async ({ protocolVersion, submitted }) => {
          const { useSessions: store } = await import('/src/features/sessions/store.ts')
          const { beginSessionCreation, updateSessionCreation } = await import('/src/features/sessions/creation.ts')
          const { installPreviewRuntime } = await import('/test/helpers/preview-runtime.ts')
          const { host } = await import('/src/services/host/index.ts')
          const { loadImagePreview } = await import('/src/entities/image-preview/preview.ts')
          const id = 'preview-session'
          const state = window.handoff = { reads: 0, pending: [], samples: [], tracking: false }
          const canvas = document.createElement('canvas')
          canvas.width = 160; canvas.height = 120
          canvas.getContext('2d').fillRect(0, 0, 160, 120)
          const url = canvas.toDataURL('image/png')
          installPreviewRuntime(request => {
            if (request.method === 'initialize') return { protocolVersion, agentCapabilities: {} }
            if (request.method === '_monkeyai/workspace/read') return { kind: 'image', imageUrl: url }
            if (request.method === '_monkeyai/session/messages') {
              state.reads++
              return new Promise(resolve => state.pending.push(() => {
                const view = store.getState().views[request.params.sessionId]
                resolve({ session: { id: view.id, cwd: view.cwd, mode: view.mode, status: view.status, createdAt: '', updatedAt: '' }, messages: view.messages, toolCalls: {}, olderCursor: null, newerCursor: null, eventSeq: 100 })
              }))
            }
            if (request.method === '_monkeyai/session/outline') return { entries: [] }
            return {}
          })
          const { connect } = await import('/src/services/acp')
          await connect()
          host.previewAttachment = async () => ({ kind: 'image', dataUrl: url })
          const file = { name: 'reference.png', uri: 'file:///tmp/reference.png' }
          const path = '.monkeyai/uploads/reference.png'
          await loadImagePreview({ kind: 'host', uri: file.uri })
          await loadImagePreview({ kind: 'workspace', sessionId: id, path })
          state.patch = changes => store.setState(s => ({ views: { ...s.views, [id]: { ...s.views[id], ...changes } } }))
          state.message = { id: 'handoff-user', queueMessageId: 'handoff-input', role: 'user', at: Date.now(), parts: [{ type: 'text', text: '请看这张参考图' }, { type: 'file', name: file.name, uri: path }] }
          state.patch({
            initializing: !submitted, status: submitted ? 'running' : 'created', ask: null, question: null,
            loading: null, messages: submitted ? [state.message] : [],
            submission: submitted ? undefined : { id: 'handoff-input', text: '请看这张参考图', attachments: [file] },
            queue: { paused: false, messages: [] },
          })
          const token = beginSessionCreation({ text: '请看这张参考图', attachments: [file], returnTo: '/' })
          state.finish = () => updateSessionCreation(token, { sessionId: id })
          await window.handoffRouter.navigate('/sessions/creating/' + token)
          // 只对目标会话恢复真实读取；此前切出预览会话不属于本次交接。
          store.setState({ open: window.handoffRealOpen })
        }, { protocolVersion: PROTOCOL_VERSION, submitted })
        await page.locator('.chat-main .chat-message[data-role="user"] > .bg-primary').waitFor()
        await page.locator('.chat-main .chat-message .attachment-image img').waitFor()
        const frames = (count = 8) => page.evaluate(count => new Promise(resolve => {
          const tick = () => --count ? requestAnimationFrame(tick) : resolve()
          requestAnimationFrame(tick)
        }), count)
        await page.evaluate(() => {
          const state = window.handoff
          state.tracking = true
          const sample = () => {
            if (!state.tracking) return
            const bubble = document.querySelector('.chat-message[data-role="user"] > .bg-primary')
            let opacity = bubble ? 1 : 0
            let visible = Boolean(bubble)
            for (let node = bubble; node; node = node.parentElement) {
              const style = getComputedStyle(node)
              opacity *= Number(style.opacity)
              if (style.display === 'none' || style.visibility !== 'visible') visible = false
            }
            state.samples.push({ present: Boolean(bubble), visible, opacity, y: bubble?.getBoundingClientRect().y, image: Boolean(document.querySelector('.chat-message .attachment-image img')), loading: Boolean(document.querySelector('.chat-history-status')) })
            requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        })
        await frames(3)
        await page.evaluate(() => window.handoff.finish())
        await page.locator('.session-page-header').waitFor()
        await frames(12)
        await page.evaluate(() => {
          const state = window.handoff
          state.patch({ initializing: false, submission: undefined, status: 'running', messages: [state.message] })
        })
        await frames()
        const result = await page.evaluate(() => {
          const state = window.handoff
          state.tracking = false
          return { reads: state.reads, samples: state.samples, navigations: performance.getEntriesByType('navigation').length }
        })
        const hidden = result.samples.filter(sample => !sample.present || !sample.visible || sample.opacity < 0.999 || !sample.image)
        assert.deepEqual(hidden, [], '已显示的正文和图片不能在交接时消失：' + JSON.stringify({ width, submitted, reads: result.reads, frames: result.samples.length, hiddenFrames: hidden.length }))
        assert.equal(result.reads, 0, '即使首条提交已完成，创建交接也不能再读取历史')
        assert.equal(result.navigations, 1, '路由交接不刷新页面')
        const initial = result.samples[0]
        assert.ok(result.samples.every(sample => Math.abs(sample.y - initial.y) < 0.02 && !sample.loading))

        // 创建交接只免除首次重复读取，不能阻止真正的重连或重新打开。
        await page.evaluate(async () => { const { useSessions } = await import('/src/features/sessions/store.ts'); useSessions.setState({ ready: false }) })
        await frames(3)
        await page.evaluate(async () => { const { useSessions } = await import('/src/features/sessions/store.ts'); useSessions.setState({ ready: true }) })
        await page.waitForFunction(() => window.handoff.reads === 1)
        await page.evaluate(() => window.handoff.pending.shift()())
        await page.waitForFunction(async () => { const { useSessions } = await import('/src/features/sessions/store.ts'); return useSessions.getState().views['preview-session'].loading === null })
        await page.evaluate(() => window.handoffRouter.navigate('/'))
        await page.locator('.session-page-header').waitFor({ state: 'detached' })
        await page.evaluate(() => window.handoffRouter.navigate('/sessions/preview-session'))
        await page.waitForFunction(() => window.handoff.reads === 2)
        await page.evaluate(() => window.handoff.pending.shift()())
        await page.locator('.chat-history-reveal[data-transcript-revealed="true"]').waitFor()
        assert.deepEqual(errors, [])
        console.log(JSON.stringify({ width, submitted, reducedMotion, frames: result.samples.length, hiddenFrames: 0, reconnectAndReopenReads: 2, result: 'passed' }))
        await page.close()
      }
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
