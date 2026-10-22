/**
 * [INPUT]: 真实下载确认组件、生产样式、本机 Chromium 和带指针捕获的画布宿主。
 * [OUTPUT]: 验证鼠标、触摸和键盘一次操作关闭弹窗，滚动与按键不泄漏到画布。
 * [POS]: node apps/web/test/pptx-download-dialog.browser.mjs；不连接账号或保存真实文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { createServer } = require('vite')
const { chromium } = require('playwright')
const web = fileURLToPath(new URL('../', import.meta.url))
const output = mkdtempSync(join(tmpdir(), 'monkeyai-pptx-dialog-'))
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { PptxDownloadDialog } from '/src/features/design-canvas/PptxDownloadDialog.tsx';
import '/src/app/styles.css';
document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).get('theme') === 'dark');
window.answers = []; window.canvasEvents = [];
function App() {
  const [open, setOpen] = React.useState(true);
  const leak = event => { window.canvasEvents.push(event.type); event.preventDefault(); };
  return React.createElement('div', {
    style: {position:'fixed', inset:0},
    onPointerDown: event => { leak(event); event.currentTarget.setPointerCapture(event.pointerId); },
    onWheel: leak, onDoubleClick: leak, onKeyDown: leak,
  }, open && React.createElement(PptxDownloadDialog, {
    validation: {checkedSlides:12, totalSlides:12, issues:Array.from({length:20}, (_, index) => ({slide:index % 12 + 1, code:'layout', severity:'warning', message:'待检查问题 ' + index}))},
    proofread:false, onConfirm: accepted => { window.answers.push(accepted); setOpen(false); },
  }));
}
createRoot(document.getElementById('root')).render(React.createElement(App));`
const server = await createServer({
  root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'pptx-dialog-isolated-preview',
    resolveId(id) { if (id === '/__pptx_dialog_entry.js') return '\0' + id },
    load(id) { if (id === '\0/__pptx_dialog_entry.js') return entry },
    configureServer(server) {
      server.middlewares.use('/__pptx_dialog.html', async (_request, response) => {
        const html = await server.transformIndexHtml('/__pptx_dialog.html', '<!doctype html><html><body><div id="root"></div><script type="module" src="/__pptx_dialog_entry.js"></script></body></html>')
        response.setHeader('Content-Type', 'text/html'); response.end(html)
      })
    },
  }],
})
let browser
try {
  await server.listen()
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  assert.ok(executablePath, '没有可用的本机 Chromium')
  browser = await chromium.launch({ executablePath, headless: true })
  const errors = []
  for (const theme of ['light', 'dark']) for (const action of ['返回检查', '接受差异并下载', 'Space', 'Enter', 'Escape', 'touch']) {
    const page = await browser.newPage({ viewport: { width: 733, height: 650 }, hasTouch: true })
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(5000)
    await page.goto(new URL(`/__pptx_dialog.html?theme=${theme}`, server.resolvedUrls.local[0]).href)
    const dialog = page.getByRole('alertdialog')
    await dialog.waitFor()
    await dialog.getByText('待检查问题 0', { exact: true }).hover()
    await page.mouse.wheel(0, 120)
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.ok(await dialog.locator('.overflow-y-auto').evaluate(element => element.scrollTop > 0), '问题列表可滚动')
    if (action === 'Escape') await page.keyboard.press('Escape')
    else if (action === 'Space' || action === 'Enter') {
      await dialog.getByRole('button', { name: '接受差异并下载', exact: true }).focus()
      await page.keyboard.press(action)
    } else if (action === 'touch') await dialog.getByRole('button', { name: '接受差异并下载', exact: true }).tap()
    else await dialog.getByRole('button', { name: action, exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    const result = await page.evaluate(() => ({ answers: window.answers, canvasEvents: window.canvasEvents }))
    assert.equal(result.answers[0], action !== '返回检查' && action !== 'Escape')
    assert.deepEqual(result.canvasEvents, [], `${theme}/${action} 不应触发画布框选、缩放或快捷键`)
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('下载弹窗浏览器验收通过：明暗主题，鼠标单击、触摸、空格、回车、Esc 和问题列表滚动。')
} finally {
  await browser?.close()
  await server.close()
}
