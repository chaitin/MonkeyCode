/**
 * [INPUT]: 使用桌面配对预览、随包语言资源与对应版本的 Electron。
 * [OUTPUT]: 实窗核对下载和登录二维码、十语切换、开关滑块位置与八格输码方向。
 * [POS]: 桌面配对的布局回归。默认运行标准宿主，--electron22 运行 Win7 渲染产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { build, preview } from 'vite'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs'
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs'

const legacy = process.argv.includes('--electron22')
const runtime = createRequire(new URL(legacy ? '../../desktop-win7/package.json' : '../../desktop/package.json', import.meta.url))
const root = fileURLToPath(new URL('..', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'monkeyai-pairing-'))
const entry = 'test/pairing-dialog-preview.html'
const outDir = join(temp, legacy ? 'dist-win7' : 'dist')
const config = { root, configFile: join(root, 'vite.config.ts'), mode: legacy ? 'win7' : 'production', logLevel: 'error' }
let server, electron
try {
  await build({ ...config, build: { outDir, cssCodeSplit: !legacy, rollupOptions: { input: join(root, entry) } } })
  if (legacy) await buildWin7Css(outDir, { pages: [entry], reportFile: join(temp, 'css.json') })
  server = await preview({ ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
  const url = server.resolvedUrls.local[0] + entry
  const main = join(temp, 'electron.cjs')
  writeFileSync(main, "const { app, BrowserWindow } = require('electron')\napp.setPath('userData', " + JSON.stringify(join(temp, 'profile')) +
    ")\napp.whenReady().then(() => { app.dock?.hide(); new BrowserWindow({ show: false, width: 390, height: 650, useContentSize: true, webPreferences: { backgroundThrottling: false } }).loadURL('about:blank') })")
  electron = await _electron.launch({ executablePath: runtime('electron'), args: [main], env: electronEnvironment() })
  const page = await electron.firstWindow()
  page.setDefaultTimeout(10_000)
  const dialog = page.getByRole('dialog')
  const qr = dialog.getByRole('img')
  const toggle = dialog.getByRole('switch')
  const field = dialog.getByRole('textbox')
  const changeLanguage = async locale => {
    await page.evaluate(value => { location.hash = value }, locale)
    await page.waitForFunction(value => document.documentElement.lang === value, locale)
  }
  await page.goto(url + '#de-DE')
  const download = await qr.innerHTML()
  await dialog.getByRole('button', { name: 'Ich habe die App installiert' }).click()
  await toggle.waitFor()
  const signin = await qr.innerHTML()
  assert.notEqual(signin, download)
  for (const { value } of DESKTOP_LOCALES) {
    await changeLanguage(value)
    assert.equal(await qr.innerHTML(), signin, value)
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), value)
    // 使用轨道与滑块的真实边界，同时验证选中位置及窄窗中的实际命中区域。
    await page.waitForFunction(() => {
      const control = document.querySelector('[role=switch]')
      const track = control.getBoundingClientRect()
      const thumb = control.querySelector('[data-slot=switch-thumb]').getBoundingClientRect()
      const inset = document.documentElement.dir === 'rtl' ? thumb.left - track.left : track.right - thumb.right
      return inset >= -0.5 && inset <= 3 && thumb.width > 0
    })
  }
  await page.goto(url + '?phase=joined#ar')
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await field.focus()
  await page.keyboard.type('abc')
  for (const { value } of DESKTOP_LOCALES) {
    await changeLanguage(value)
    assert.ok(await field.evaluate(el => {
      const slots = [...el.querySelectorAll('[data-pairing-code-slot]')]
      return el === document.activeElement && getComputedStyle(el).direction === 'ltr' &&
        slots.map(s => s.textContent).join('') === 'ABC' &&
        slots.every((s, i) => !i || s.getBoundingClientRect().left > slots[i - 1].getBoundingClientRect().left)
    }), value)
  }
  const paste = value => field.evaluate((el, text) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, value)
  await paste('ＡＢＣＤ-٢٣٤٥٦')
  assert.equal((await field.locator('[data-pairing-code-slot]').allTextContents()).join(''), 'ABC')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('d')
  assert.equal((await field.locator('[data-pairing-code-slot]').allTextContents()).join(''), 'ABD')
  await page.keyboard.type('e2345')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await field.getAttribute('aria-invalid'), 'true')
  await changeLanguage('en-US')
  assert.match(await dialog.getByRole('alert').innerText(), /code doesn’t match/i)
  await paste('ＷＸＹＺ‑٦۷８９')
  await dialog.getByRole('status').waitFor()
  assert.match(await dialog.getByRole('status').innerText(), /Waiting for your phone/)
  assert.equal(await field.count(), 0)
  console.log('Electron ' + (await electron.evaluate(() => process.versions.electron)) + ' verified ten languages, QR codes, switch geometry, code entry and retry')
} finally {
  await electron?.close()
  await server?.close()
  rmSync(temp, { recursive: true, force: true })
}
