/**
 * [INPUT]: 依赖兼容版构建 CSS、Electron 22 与共享 Electron 启动环境。
 * [OUTPUT]: 验证九宫格在普通和减少动效模式下逐点绕亮，截图像素确实变化；中心与等待用户状态静止，文字扫光按偏好停止。
 * [POS]: Win7 活动行原生内核回归；隔离用户目录，覆盖默认与软件绘制、系统动效偏好，不代替 Win7 真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'

const project = resolve(import.meta.dirname, '../../..')
const assets = join(project, 'apps/web/dist-win7/assets')
const css = readdirSync(assets).filter(name => name.endsWith('.css')).map(name => readFileSync(join(assets, name), 'utf8')).join('\n')
assert.ok(css.includes('.activity-glyph'), '先构建 Win7 前端')
const temporary = mkdtempSync(join(tmpdir(), 'monkeyai-activity-'))

// -- 渲染线程采样 ------------------------------------------------------------
async function sample() {
  const rows = [...document.querySelectorAll('.message-activity')]
  const frames = []
  const start = performance.now()
  do {
    await new Promise(resolve => setTimeout(resolve, 50))
    frames.push(rows.map(row => ({
      opacity: [...row.querySelectorAll('.activity-glyph > i')].map(dot => Number(getComputedStyle(dot).opacity)),
      position: getComputedStyle(row.querySelector('.message-activity-verb')).backgroundPosition,
    })))
  } while (performance.now() - start < 1800)
  return rows.map((row, index) => {
    const glyph = row.querySelector('.activity-glyph')
    const box = glyph.getBoundingClientRect()
    const own = frames.map(frame => frame[index])
    return {
      dark: Boolean(row.closest('.dark')),
      paused: row.hasAttribute('data-paused'),
      stalled: row.hasAttribute('data-stalled'),
      size: [box.width, box.height],
      bounds: { x: Math.floor(box.x), y: Math.floor(box.y), width: Math.ceil(box.width), height: Math.ceil(box.height) },
      ranges: [...glyph.children].map((_, dot) => {
        const values = own.map(frame => frame.opacity[dot])
        return Math.max(...values) - Math.min(...values)
      }),
      synchronized: own.every(frame => frame.opacity.filter((_, dot) => dot !== 4).every(value => value === frame.opacity[0])),
      textMoves: new Set(own.map(frame => frame.position)).size > 1,
    }
  })
}

async function verify(software) {
  const input = join(temporary, 'input.json'), output = join(temporary, 'result.json'), main = join(temporary, 'main.cjs')
  const dots = Array.from({ length: 9 }, (_, index) => `<i${index === 4 ? ' data-hole' : ''}></i>`).join('')
  const html = [false, true].map(dark => `<section${dark ? ' class="dark"' : ''} style="padding:12px;background:var(--background);color:var(--foreground)">` + ['running', 'stalled', 'paused'].map(state =>
    `<div class="message-footer message-activity"${state === 'running' ? '' : ` data-${state}`}><span class="activity-glyph">${dots}</span><span class="message-activity-verb${state === 'paused' ? '' : ' activity-shine'}">正在调用模型…</span></div>`,
  ).join('') + '</section>').join('')
  writeFileSync(input, JSON.stringify({ css, html }))
  writeFileSync(main, `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const input = JSON.parse(fs.readFileSync(${JSON.stringify(input)}, 'utf8'));
app.setPath('userData', ${JSON.stringify(join(temporary, software ? 'software-profile' : 'default-profile'))});
if (${software}) app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  app.dock?.hide();
  const win = new BrowserWindow({ show: true, width: 480, height: 320, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  await win.webContents.insertCSS(input.css);
  await win.webContents.executeJavaScript('document.body.innerHTML=' + JSON.stringify(input.html));
  win.webContents.debugger.attach('1.3');
  const results = [];
  for (const motion of ['no-preference', 'reduce', 'no-preference']) {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
    const rows = await win.webContents.executeJavaScript('(' + ${JSON.stringify(sample.toString())} + ')()');
    const pixels = rows.map(() => new Set());
    for (let frame = 0; frame < 12; frame++) {
      await new Promise(resolve => setTimeout(resolve, 90));
      for (let index = 0; index < rows.length; index++) {
        const image = await win.webContents.capturePage(rows[index].bounds);
        if (image.isEmpty()) throw new Error('活动行截图为空');
        pixels[index].add(createHash('sha256').update(image.toBitmap()).digest('hex'));
      }
    }
    rows.forEach((row, index) => { row.pixelVariants = pixels[index].size; });
    results.push({ motion, rows });
  }
  fs.writeFileSync(${JSON.stringify(output)}, JSON.stringify({ versions: process.versions, results }));
  win.destroy();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
`)
  const executable = createRequire(new URL('../package.json', import.meta.url))('electron')
  const child = spawn(executable, [main], { env: electronEnvironment(), stdio: ['ignore', 'ignore', 'pipe'] })
  let errors = ''
  child.stderr.on('data', data => { errors += data })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30_000)
  try {
    assert.equal(await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) }), 0, errors)
  } finally { clearTimeout(timeout) }

  // -- 行为断言 --------------------------------------------------------------
  const report = JSON.parse(readFileSync(output, 'utf8'))
  assert.equal(report.versions.electron, '22.3.27')
  assert.match(report.versions.chrome, /^108\./)
  for (const { motion, rows } of report.results) for (const row of rows) {
    const context = JSON.stringify({ motion, dark: row.dark, paused: row.paused, stalled: row.stalled })
    assert.deepEqual(row.size, [14, 14], context)
    assert.equal(row.ranges[4], 0, `中心不参与动画：${context}`)
    const outer = row.ranges.filter((_, index) => index !== 4)
    assert.ok(outer.every(range => row.paused ? range === 0 : range > 0.65), `运行时每个点都有明显高亮，等用户时停止：${context}`)
    assert.ok(row.paused ? row.pixelVariants === 1 : row.pixelVariants > 1, `实际绘制与运行状态一致：${context}`)
    assert.equal(row.textMoves, !row.paused && motion === 'no-preference', `文字扫光遵循动效偏好：${context}`)
    if (!row.paused) assert.equal(row.synchronized, false, `运行时保留逐点绕亮：${context}`)
  }
  console.log(JSON.stringify({ electron: report.versions.electron, chromium: report.versions.chrome, software, scenarios: report.results.reduce((sum, result) => sum + result.rows.length, 0), passed: true }))
}

try {
  for (const software of [false, true]) await verify(software)
} finally {
  rmSync(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
