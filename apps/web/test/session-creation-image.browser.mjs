/**
 * [INPUT]: 真实创建页、会话页、图片缓存与生产 CSS，宿主和执行设备读取使用隔离替身。
 * [OUTPUT]: 逐帧验证单图、多图、部分失败与慢速读取在创建、本地占位、队列和历史交接中不移动正文，不因图片尺寸改变而重新换行。
 * [POS]: node apps/web/test/session-creation-image.browser.mjs；覆盖宽窄窗口和减少动态效果，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root, configFile: join(root, 'vite.config.ts'), logLevel: 'error',
  plugins: [{
    name: 'creation-image-fixture', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/test/session-controls-preview.ts')) return
      const runtime = "  if (request.method === 'initialize')"
      const router = 'const router = createMemoryRouter(routes, { initialEntries })'
      assert.ok(source.includes(runtime) && source.includes(router))
      return source
        .replace(runtime, "  if (request.method === '_monkeyai/workspace/read' && String(request.params.path).endsWith('.png')) return window.creationImage.preview(request.params.path);\n" + runtime)
        .replace(router, router + '\nwindow.creationImageRouter = router')
    },
  }],
  server: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要 Chromium 或 Chrome')
  browser = await chromium.launch({ executablePath, headless: true })
  for (const width of [1440, 390]) {
    for (const count of [1, 4]) {
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', route => /^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
        await page.goto(new URL('/test/session-controls-preview.html?scene=session', server.resolvedUrls.local[0]).href)
        await page.locator('.chat-history-reveal[data-transcript-revealed="true"]').waitFor()
        await page.evaluate(async count => {
          const { host } = await import('/src/services/host/index.ts')
          const { useSessions: store } = await import('/src/features/sessions/store.ts')
          const { beginSessionCreation, updateSessionCreation } = await import('/src/features/sessions/creation.ts')
          const { loadImagePreview } = await import('/src/entities/image-preview/preview.ts')
          const state = window.creationImage = { pending: new Map(), reads: [], hostReads: 0, samples: [], phase: '创建页', tracking: false }
          const sizes = [[160, 120], [40, 200], [600, 20], [100, 100]]
          const urls = sizes.map(([width, height]) => {
            const canvas = document.createElement('canvas')
            canvas.width = width; canvas.height = height
            canvas.getContext('2d').fillRect(0, 0, width, height)
            return canvas.toDataURL('image/png')
          })
          state.preview = path => { state.reads.push(path); return new Promise(resolve => state.pending.set(path, resolve)) }
          state.resolve = index => {
            const path = '.monkeyai/uploads/image-' + index + '.png'
            state.pending.get(path)(count === 4 && index === 3 ? { kind: 'unavailable', reason: 'too_large' } : { kind: 'image', imageUrl: urls[index] })
            state.pending.delete(path)
          }
          host.previewAttachment = async uri => { state.hostReads++; return { kind: 'image', dataUrl: urls[Number(uri.match(/image-(\d+)/)[1])] } }
          const files = Array.from({ length: count }, (_, index) => ({ name: 'image-' + index + '.png', uri: 'file:///tmp/image-' + index + '.png' }))
          state.files = files
          state.attachments = files.map((file, index) => ({ name: file.name, path: '.monkeyai/uploads/image-' + index + '.png' }))
          state.patch = changes => store.setState(s => ({ views: { ...s.views, 'preview-session': { ...s.views['preview-session'], ...changes } } }))
          state.patch({ status: 'created', initializing: true, messages: [], queue: { paused: false, messages: [] } })
          // 用户在输入框里已经看过缩略图；创建页必须直接复用这些已完成的预览。
          await Promise.all(files.map(file => loadImagePreview({ kind: 'host', uri: file.uri })))
          const token = beginSessionCreation({ text: '请看这些参考图片', attachments: files, returnTo: '/' })
          state.finishCreation = () => updateSessionCreation(token, { sessionId: 'preview-session' })
          await window.creationImageRouter.navigate('/sessions/creating/' + token)
        }, count)
        await page.locator('.chat-message[data-role="user"] > .bg-primary').waitFor()
        const frames = (count = 6) => page.evaluate(count => new Promise(resolve => {
          const tick = () => --count ? requestAnimationFrame(tick) : resolve()
          requestAnimationFrame(tick)
        }), count)
        await page.evaluate(() => {
          const state = window.creationImage
          state.tracking = true
          const sample = () => {
            if (!state.tracking) return
            const bubble = document.querySelector('.chat-message[data-role="user"] > .bg-primary')
            const images = [...document.querySelectorAll('.chat-message[data-role="user"] .attachment-image')]
            state.samples.push({
              phase: state.phase, y: bubble?.getBoundingClientRect().y,
              images: images.map(image => {
                const rect = image.getBoundingClientRect()
                return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, state: image.dataset.state }
              }),
            })
            requestAnimationFrame(sample)
          }
          requestAnimationFrame(sample)
        })
        await frames(3)
        await page.evaluate(() => {
          const state = window.creationImage
          state.phase = '本地占位'
          state.patch({ submission: { id: 'first-image', text: '请看这些参考图片', attachments: state.files } })
          state.finishCreation()
        })
        await page.locator('.conversation-transcript').waitFor()
        await frames()
        await page.evaluate(() => {
          const state = window.creationImage
          state.phase = '队列加载'
          state.patch({ queue: { paused: false, submittingId: 'first-image', submittingMessageId: 'first-user', messages: [{ id: 'first-image', text: '请看这些参考图片', attachments: state.attachments }] } })
        })
        await page.waitForFunction(count => window.creationImage.pending.size === count, count)
        await frames()
        // 各张图片独立完成，横竖比例和失败结果都不能改变占位或让多图重新换行。
        for (let index = count - 1; index >= 0; index--) {
          await page.evaluate(index => window.creationImage.resolve(index), index)
          await frames(3)
        }
        await page.evaluate(() => {
          const state = window.creationImage
          state.phase = '正式历史'
          state.patch({
            initializing: false, submission: undefined, status: 'running', queue: { paused: false, messages: [] },
            messages: [{ id: 'first-user', queueMessageId: 'first-image', role: 'user', at: Date.now(), parts: [
              { type: 'text', text: '请看这些参考图片' },
              ...state.attachments.map(file => ({ type: 'file', name: file.name, uri: file.path })),
            ] }],
          })
        })
        await frames()
        await page.evaluate(async () => {
          const { useSessions: store } = await import('/src/features/sessions/store.ts')
          const state = window.creationImage
          state.phase = '模型回复'
          state.patch({ messages: [...store.getState().views['preview-session'].messages, { id: 'first-reply', role: 'assistant', at: Date.now(), startedAt: Date.now(), parts: [{ type: 'text', text: '我已经看到了这些参考图片。' }] }] })
        })
        await frames()
        const result = await page.evaluate(() => {
          const state = window.creationImage
          state.tracking = false
          return { samples: state.samples, reads: state.reads, hostReads: state.hostReads }
        })
        assert.equal(result.hostReads, count, '创建交接不重复读取宿主图片')
        assert.equal(result.reads.length, count, '正式附件仍从执行设备读取，历史交接不重复读取')
        const initial = result.samples[0]
        assert.ok(result.samples.length >= 24)
        for (const sample of result.samples) {
          assert.equal(sample.images.length, count)
          assert.ok(Math.abs(sample.y - initial.y) < 0.02, '正文逐帧原位：' + JSON.stringify(sample))
          sample.images.forEach((image, index) => {
            const before = initial.images[index]
            for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(image[key] - before[key]) < 0.02, '附件位置和尺寸不变：' + JSON.stringify(sample))
            if (sample.phase !== '队列加载') assert.equal(image.state, count === 4 && index === 3 && ['正式历史', '模型回复'].includes(sample.phase) ? 'unavailable' : 'ready', '已有预览不闪回加载占位')
          })
        }
        await page.locator('.attachment-image[data-state="ready"]').first().click()
        await page.getByRole('dialog').waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        assert.deepEqual(errors, [])
        console.log(JSON.stringify({ width, count, reducedMotion, frames: result.samples.length, maxTextShift: Math.max(...result.samples.map(sample => Math.abs(sample.y - initial.y))), result: 'passed' }))
        await page.close()
      }
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
