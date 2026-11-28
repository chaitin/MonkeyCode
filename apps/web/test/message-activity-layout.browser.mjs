/**
 * [INPUT]: 真实会话预览、生产样式、隔离会话数据与 Chromium 布局测量。
 * [OUTPUT]: 验证活动行在窄栏单行展示状态与耗时，等待模型时变黄。验证跨年结束时间和用时在窄栏完整换行，宽栏同行。覆盖中英文与明暗主题。
 * [POS]: 手动浏览器回归：node apps/web/test/message-activity-layout.browser.mjs；截图写临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const require = createRequire(import.meta.url), { chromium } = require('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-activity-layout-'))
const server = await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error' })

async function setReply(page, { elapsed = 305_000, empty = false, endedAt } = {}) {
  await page.evaluate(async ({ elapsed, empty, endedAt }) => {
    const { useSessions } = await import('/src/features/sessions/store.ts')
    const now = endedAt ?? Date.now(), id = 'preview-session'
    useSessions.setState(state => ({ views: { ...state.views, [id]: {
      ...state.views[id], status: endedAt === undefined ? 'running' : 'idle', newerCursor: null, tasks: [], plan: [], ask: null, question: null,
      queue: { paused: false, messages: [] }, toolCalls: {},
      messages: [
        { id: 'user', role: 'user', parts: [{ type: 'text', text: '将海报整齐放到画布上。' }], at: now - elapsed },
        ...empty ? [] : [{ id: 'assistant', role: 'assistant', parts: [{ type: 'thought', text: '正在核对画布内容。' }], startedAt: now - elapsed, at: now, endedAt }],
      ],
    } } }))
  }, { elapsed, empty, endedAt })
  await page.locator(endedAt === undefined ? '.message-activity' : '.message-footer-reply .message-duration').waitFor()
}

async function measure(page, width) {
  await page.locator('.message-activity-slot').evaluate((node, width) => { node.style.maxWidth = `${width}px` }, width)
  return page.locator('.message-activity').evaluate(row => {
    const rect = node => {
      if (!node) return null
      const bounds = node.getBoundingClientRect(), range = document.createRange()
      range.selectNodeContents(node)
      const lines = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
      return { x: bounds.x, y: bounds.y, right: bounds.right, height: bounds.height,
        lineCount: new Set(lines.map(rect => Math.round(rect.y))).size,
        overflow: node.scrollWidth > node.clientWidth + 1, text: node.textContent, title: node.title,
        ellipsis: getComputedStyle(node).textOverflow === 'ellipsis' }
    }
    return {
      row: rect(row), glyph: rect(row.querySelector('.activity-glyph')),
      verb: rect(row.querySelector('.message-activity-verb')),
      time: rect(row.querySelector('.message-activity-time')),
      detail: rect(row.querySelector('.message-activity-detail')),
    }
  })
}

function assertContained(metrics) {
  for (const [name, item] of Object.entries(metrics)) {
    if (!item) continue
    assert.ok(item.right <= metrics.row.right + 1, `${name} 应留在阅读列内`)
    if (item.overflow) {
      assert.ok(name === 'verb' || name === 'detail', `${name} 不得横向溢出：${JSON.stringify(metrics)}`)
      assert.equal(item.ellipsis, true, '空间不足的文本使用省略号')
      assert.equal(item.title, item.text, '悬停仍可读取完整文本')
    }
    if (name === 'verb' || name === 'time' || name === 'detail') {
      assert.equal(item.lineCount, 1, `${name} 不得换行`)
      assert.equal(item.y, metrics.verb.y, `${name} 应保持在同一行`)
    }
  }
  assert.equal(metrics.row.height, 22, '窄栏不能增加活动行高度')
  assert.ok(Math.abs(metrics.glyph.y + metrics.glyph.height / 2 - (metrics.verb.y + 10)) <= 1, '九宫格应对齐状态首行')
}

let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '需要本机 Chromium，可用 CHROME_PATH 指定')
  browser = await chromium.launch({ executablePath, headless: true })
  const errors = []
  for (const lang of ['zh', 'en']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
    page.setDefaultTimeout(20_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.port}/test/session-controls-preview.html?scene=session&lang=${lang}${lang === 'en' ? '&dark' : ''}`)
    await page.locator('.message-activity').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.clock.install()
    await setReply(page)
    await page.locator('.message-activity-time').waitFor()

    for (const width of [640, 280, 220, 180]) {
      const metrics = await measure(page, width)
      assertContained(metrics)
      assert.equal(metrics.detail, null, '正常输出时只显示状态和用时')
      if (width === 640) {
        assert.equal(metrics.verb.overflow, false, '宽栏完整显示状态')
      } else {
        assert.equal(metrics.time.overflow, false, '窄栏优先保留完整耗时')
        if (width === 280) assert.equal(metrics.verb.overflow, false, '普通状态完整显示')
      }
      await page.locator('.message-activity').screenshot({ path: join(output, `${lang}-${width}.png`) })
    }

    await page.setViewportSize({ width: 390, height: 844 })
    await setReply(page, { elapsed: 7_620_000 })
    assertContained(await measure(page, 280))
    await page.locator('.chat-body').screenshot({ path: join(output, `${lang}-mobile.png`) })

    await page.clock.fastForward(125_000)
    await page.locator('.message-activity[data-stalled]').waitFor()
    for (const width of [280, 180]) {
      const metrics = await measure(page, width)
      assertContained(metrics)
      assert.equal(metrics.detail, null, '等待响应时不追加无输出时长')
      assert.equal(await page.locator('.message-activity-nudge').count(), 0, '长等待不追加停止建议')
      const warning = await page.locator('.activity-glyph').evaluate(node => {
        const expected = document.createElement('span')
        expected.style.color = 'var(--activity-warning)'
        node.append(expected)
        const matches = getComputedStyle(node).color === getComputedStyle(expected).color
        expected.remove()
        return matches
      })
      assert.equal(warning, true, '等待模型时仍使用琥珀色')
    }
    await page.locator('.message-activity').screenshot({ path: join(output, `${lang}-waiting.png`) })

    await setReply(page, { empty: true })
    await page.waitForFunction(() => !document.querySelector('.message-activity-time'))
    assertContained(await measure(page, 180))
    assert.equal(await page.locator('.message-activity-detail').count(), 0, '新一轮没有等待详情')

    await page.setViewportSize({ width: 1280, height: 900 })
    await setReply(page, { elapsed: 4_000, endedAt: new Date(new Date().getFullYear() - 1, 11, 31, 15, 56).getTime() })
    for (const width of [180, 220, 640]) {
      const metrics = await page.locator('.message-footer-reply').evaluate((footer, width) => {
        footer.style.width = width + 'px'
        const time = footer.querySelector('.message-time').getBoundingClientRect()
        const duration = footer.querySelector('.message-duration').getBoundingClientRect()
        return { overflow: footer.scrollWidth - footer.clientWidth, sameLine: time.top === duration.top }
      }, width)
      assert.ok(metrics.overflow <= 1, `${lang} 跨年结束时间与用时应完整留在 ${width}px 内`)
      if (width === 640) assert.ok(metrics.sameLine, '宽栏的结束时间与用时应同行')
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  process.stdout.write(`活动行布局回归通过；截图：${output}\n`)
} finally {
  await browser?.close()
  await server.close()
}
